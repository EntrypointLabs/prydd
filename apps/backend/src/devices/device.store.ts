import { Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, isNull } from 'drizzle-orm';

import { DbService } from '../db/db.service';
import {
  approvalSigners,
  deviceKeys,
  deviceLinkRequests,
  squadsAccounts,
} from '../db/schema';

export const DEVICE_STORE = Symbol('DEVICE_STORE');

export type DeviceKeyRow = typeof deviceKeys.$inferSelect;
export type NewDeviceKey = typeof deviceKeys.$inferInsert;
export type LinkRequestRow = typeof deviceLinkRequests.$inferSelect;
export type NewLinkRequest = typeof deviceLinkRequests.$inferInsert;

export interface AccountSigner {
  subOrganizationId: string;
  /** The key the Account was made with, from its enrolment record. */
  firstKey: { hardwarePublicKey: string; security: string | null } | null;
}

export interface DeviceStore {
  /** The sub-organization behind this Consumer's approval signer. */
  accountSigner(userId: string): Promise<AccountSigner | null>;
  /** Phones still able to approve on this sub-organization. */
  activeKeys(subOrganizationId: string): Promise<DeviceKeyRow[]>;
  /**
   * Reserves a phone for removal while another active phone stays: one with no
   * removal of its own under way since `freshSince` and whose key is in
   * `onSigner`. False when none would. Reserving changes nothing about what
   * the phone may do; two phones removing each other cannot both reserve.
   */
  reserveRemoval(
    id: string,
    subOrganizationId: string,
    at: Date,
    freshSince: Date,
    onSigner: ReadonlySet<string>,
  ): Promise<boolean>;
  /** Marks a phone removed; false when it already was. */
  markRemoved(id: string, at: Date): Promise<boolean>;

  insertRequest(row: NewLinkRequest): Promise<LinkRequestRow>;
  /** Declines every request still pending for this Consumer. */
  declinePending(userId: string, at: Date): Promise<void>;
  findRequest(id: string): Promise<LinkRequestRow | null>;
  pendingRequests(userId: string): Promise<LinkRequestRow[]>;
  /** Declines a pending request; false when it was already decided. */
  declineRequest(id: string, at: Date): Promise<boolean>;
  /** Requests still pending or declined, whose key may yet be on the signer. */
  unapprovedRequests(userId: string): Promise<LinkRequestRow[]>;
  /**
   * Approves a request still pending and unexpired at `at`, and records the
   * phones, together or not at all. False when the request was closed. With
   * `settle`, a declined or expired request is recorded too: its key is
   * already on the signer.
   */
  approveRequest(
    id: string,
    at: Date,
    rows: NewDeviceKey[],
    options?: { settle?: boolean },
  ): Promise<boolean>;
}

@Injectable()
export class DrizzleDeviceStore implements DeviceStore {
  constructor(private readonly db: DbService) {}

  async accountSigner(userId: string): Promise<AccountSigner | null> {
    const [account] = await this.db.client
      .select({ subOrganizationId: squadsAccounts.approvalSubOrgId })
      .from(squadsAccounts)
      .where(eq(squadsAccounts.userId, userId))
      .limit(1);
    if (!account) return null;
    const [first] = await this.db.client
      .select({
        hardwarePublicKey: approvalSigners.hardwarePublicKey,
        security: approvalSigners.security,
      })
      .from(approvalSigners)
      .where(eq(approvalSigners.subOrganizationId, account.subOrganizationId))
      .limit(1);
    return {
      subOrganizationId: account.subOrganizationId,
      firstKey: first ?? null,
    };
  }

  activeKeys(subOrganizationId: string): Promise<DeviceKeyRow[]> {
    return this.db.client
      .select()
      .from(deviceKeys)
      .where(
        and(
          eq(deviceKeys.subOrganizationId, subOrganizationId),
          isNull(deviceKeys.removedAt),
        ),
      );
  }

  reserveRemoval(
    id: string,
    subOrganizationId: string,
    at: Date,
    freshSince: Date,
    onSigner: ReadonlySet<string>,
  ): Promise<boolean> {
    return this.db.client.transaction(async (tx) => {
      // Locks the active phones, so a second reservation waits here and then
      // sees this one instead of the state before it.
      const active = await tx
        .select()
        .from(deviceKeys)
        .where(
          and(
            eq(deviceKeys.subOrganizationId, subOrganizationId),
            isNull(deviceKeys.removedAt),
          ),
        )
        .for('update');
      if (!active.some((row) => row.id === id)) return false;
      const remaining = active.filter(
        (row) =>
          row.id !== id &&
          onSigner.has(row.hardwarePublicKey) &&
          !(row.removalStartedAt && row.removalStartedAt > freshSince),
      );
      if (remaining.length === 0) return false;
      await tx
        .update(deviceKeys)
        .set({ removalStartedAt: at })
        .where(eq(deviceKeys.id, id));
      return true;
    });
  }

  async markRemoved(id: string, at: Date): Promise<boolean> {
    const updated = await this.db.client
      .update(deviceKeys)
      .set({ removedAt: at })
      .where(and(eq(deviceKeys.id, id), isNull(deviceKeys.removedAt)))
      .returning({ id: deviceKeys.id });
    return updated.length === 1;
  }

  async insertRequest(row: NewLinkRequest): Promise<LinkRequestRow> {
    const [inserted] = await this.db.client
      .insert(deviceLinkRequests)
      .values(row)
      .returning();
    return inserted;
  }

  async declinePending(userId: string, at: Date): Promise<void> {
    await this.db.client
      .update(deviceLinkRequests)
      .set({ status: 'declined', decidedAt: at })
      .where(
        and(
          eq(deviceLinkRequests.userId, userId),
          eq(deviceLinkRequests.status, 'pending'),
        ),
      );
  }

  async findRequest(id: string): Promise<LinkRequestRow | null> {
    const [row] = await this.db.client
      .select()
      .from(deviceLinkRequests)
      .where(eq(deviceLinkRequests.id, id))
      .limit(1);
    return row ?? null;
  }

  pendingRequests(userId: string): Promise<LinkRequestRow[]> {
    return this.db.client
      .select()
      .from(deviceLinkRequests)
      .where(
        and(
          eq(deviceLinkRequests.userId, userId),
          eq(deviceLinkRequests.status, 'pending'),
        ),
      );
  }

  async declineRequest(id: string, at: Date): Promise<boolean> {
    const updated = await this.db.client
      .update(deviceLinkRequests)
      .set({ status: 'declined', decidedAt: at })
      .where(
        and(
          eq(deviceLinkRequests.id, id),
          eq(deviceLinkRequests.status, 'pending'),
        ),
      )
      .returning({ id: deviceLinkRequests.id });
    return updated.length === 1;
  }

  unapprovedRequests(userId: string): Promise<LinkRequestRow[]> {
    return this.db.client
      .select()
      .from(deviceLinkRequests)
      .where(
        and(
          eq(deviceLinkRequests.userId, userId),
          inArray(deviceLinkRequests.status, ['pending', 'declined']),
        ),
      );
  }

  approveRequest(
    id: string,
    at: Date,
    rows: NewDeviceKey[],
    options: { settle?: boolean } = {},
  ): Promise<boolean> {
    return this.db.client.transaction(async (tx) => {
      const updated = await tx
        .update(deviceLinkRequests)
        .set({ status: 'approved', decidedAt: at })
        .where(
          and(
            eq(deviceLinkRequests.id, id),
            options.settle
              ? inArray(deviceLinkRequests.status, ['pending', 'declined'])
              : and(
                  eq(deviceLinkRequests.status, 'pending'),
                  gt(deviceLinkRequests.expiresAt, at),
                ),
          ),
        )
        .returning({ id: deviceLinkRequests.id });
      if (updated.length !== 1) return false;
      if (rows.length > 0) {
        await tx.insert(deviceKeys).values(rows).onConflictDoNothing();
      }
      return true;
    });
  }
}
