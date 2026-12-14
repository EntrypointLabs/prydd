import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { bankBeneficiaries } from '../db/schema';
import type { BankAccountLookupBody, SaveBeneficiaryBody } from './dtos';

export const BENEFICIARY_LIMIT = 100;

@Injectable()
export class BeneficiariesService {
  constructor(private readonly db: DbService) {}

  async list(userId: string) {
    const beneficiaries = await this.db.client
      .select({
        bankCode: bankBeneficiaries.bankCode,
        accountNumber: bankBeneficiaries.accountNumber,
        accountName: bankBeneficiaries.accountName,
      })
      .from(bankBeneficiaries)
      .where(eq(bankBeneficiaries.userId, userId))
      .orderBy(desc(bankBeneficiaries.createdAt));
    return { beneficiaries };
  }

  async save(userId: string, input: SaveBeneficiaryBody) {
    const { beneficiaries } = await this.list(userId);
    const known = beneficiaries.some(
      (b) =>
        b.bankCode === input.bankCode &&
        b.accountNumber === input.accountNumber,
    );
    if (!known && beneficiaries.length >= BENEFICIARY_LIMIT)
      throw new HttpException(
        'Your saved accounts are full. Remove one to add another.',
        HttpStatus.CONFLICT,
      );
    await this.db.client
      .insert(bankBeneficiaries)
      .values({ userId, ...input })
      .onConflictDoUpdate({
        target: [
          bankBeneficiaries.userId,
          bankBeneficiaries.bankCode,
          bankBeneficiaries.accountNumber,
        ],
        set: { accountName: input.accountName },
      });
    return { saved: true };
  }

  async remove(userId: string, input: BankAccountLookupBody) {
    await this.db.client
      .delete(bankBeneficiaries)
      .where(
        and(
          eq(bankBeneficiaries.userId, userId),
          eq(bankBeneficiaries.bankCode, input.bankCode),
          eq(bankBeneficiaries.accountNumber, input.accountNumber),
        ),
      );
    return { removed: true };
  }
}
