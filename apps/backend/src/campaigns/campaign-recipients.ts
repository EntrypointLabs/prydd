import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { pushDevices, squadsAccounts, users } from '../db/schema';

export const CAMPAIGN_RECIPIENTS = Symbol('CampaignRecipients');

export interface CampaignDevice {
  token: string;
  userId: string;
  /** The Account's vault, or null for a Consumer without one yet. */
  vault: string | null;
}

export interface CampaignRecipients {
  /** Every device of every Consumer who has notifications on. */
  reachable(): Promise<CampaignDevice[]>;
  /** Drops tokens the push provider called permanently dead. */
  forget(tokens: string[]): Promise<void>;
}

@Injectable()
export class DrizzleCampaignRecipients implements CampaignRecipients {
  constructor(private readonly db: DbService) {}

  async reachable(): Promise<CampaignDevice[]> {
    return this.db.client
      .select({
        token: pushDevices.token,
        userId: pushDevices.userId,
        vault: squadsAccounts.vaultAddress,
      })
      .from(pushDevices)
      .innerJoin(users, eq(users.id, pushDevices.userId))
      .leftJoin(squadsAccounts, eq(squadsAccounts.userId, pushDevices.userId))
      .where(
        and(eq(users.notificationsEnabled, true), isNull(users.deletedAt)),
      );
  }

  async forget(tokens: string[]): Promise<void> {
    if (tokens.length === 0) return;
    await this.db.client
      .delete(pushDevices)
      .where(inArray(pushDevices.token, tokens));
  }
}
