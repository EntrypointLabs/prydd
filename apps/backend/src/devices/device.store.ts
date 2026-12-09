import { Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';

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
  /** Writes each key unless the sub-organization already holds it. */
  addKeys(rows: NewDeviceKey[]): Promise<void>;
  markRemoved(id: string, at: Date): Promise<void>;

  insertRequest(row: NewLinkRequest): Promise<LinkRequestRow>;
  findRequest(id: string): Promise<LinkRequestRow | null>;
  pendingRequests(userId: string): Promise<LinkRequestRow[]>;
  /** Decides a pending request; false when it was already decided. */
  decideRequest(
    id: string,
    status: 'approved' | 'declined',
    at: Date,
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

  async addKeys(rows: NewDeviceKey[]): Promise<void> {
    if (rows.length === 0) return;
    await this.db.client.insert(deviceKeys).values(rows).onConflictDoNothing();
  }

  async markRemoved(id: string, at: Date): Promise<void> {
    await this.db.client
      .update(deviceKeys)
      .set({ removedAt: at })
      .where(eq(deviceKeys.id, id));
  }

  async insertRequest(row: NewLinkRequest): Promise<LinkRequestRow> {
    const [inserted] = await this.db.client
      .insert(deviceLinkRequests)
      .values(row)
      .returning();
    return inserted;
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

  async decideRequest(
    id: string,
    status: 'approved' | 'declined',
    at: Date,
  ): Promise<boolean> {
    const updated = await this.db.client
      .update(deviceLinkRequests)
      .set({ status, decidedAt: at })
      .where(
        and(
          eq(deviceLinkRequests.id, id),
          eq(deviceLinkRequests.status, 'pending'),
        ),
      )
      .returning({ id: deviceLinkRequests.id });
    return updated.length === 1;
  }
}
