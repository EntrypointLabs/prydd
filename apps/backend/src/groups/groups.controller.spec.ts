import { HttpException } from '@nestjs/common';
import {
  PresenceProofInvalidError,
  PresenceProofRequiredError,
} from '../transfer/transfer.errors';
import {
  CreateGroupSchema,
  GroupsController,
  PreparePaymentSchema,
} from './groups.controller';
import { GroupError } from './groups.errors';
import type { GroupsService } from './groups.service';

const ID = '6f1e1c1e-7a52-4a8e-9a39-2b8a4a1f0c11';
const req = { user: { userId: 'ada' } } as never;

function refusing(err: Error) {
  const service = {
    submit: jest.fn().mockRejectedValue(err),
    preparePayment: jest.fn().mockRejectedValue(err),
  };
  return new GroupsController(service as unknown as GroupsService);
}

async function statusOf(promise: Promise<unknown>) {
  const err: unknown = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  return {
    status: (err as HttpException).getStatus(),
    body: (err as HttpException).getResponse(),
  };
}

describe('GroupsController', () => {
  it('asks for a presence proof with 428, and refuses a bad one with 403', async () => {
    const body = { signedTransactionBase64: 'tx' };
    await expect(
      statusOf(
        refusing(new PresenceProofRequiredError('needs the device key')).submit(
          req,
          ID,
          body,
        ),
      ),
    ).resolves.toMatchObject({
      status: 428,
      body: { code: 'PRESENCE_REQUIRED' },
    });
    await expect(
      statusOf(
        refusing(new PresenceProofInvalidError('does not match')).submit(
          req,
          ID,
          body,
        ),
      ),
    ).resolves.toMatchObject({
      status: 403,
      body: { code: 'PRESENCE_INVALID' },
    });
  });

  it('maps group errors to their status with the code and detail', async () => {
    await expect(
      statusOf(
        refusing(
          new GroupError('GROUP_BALANCE_SHORT', 'Not enough', {
            balanceRaw: '5',
          }),
        ).preparePayment(req, ID, { recipientName: 'tolu', amountRaw: '9' }),
      ),
    ).resolves.toEqual({
      status: 409,
      body: {
        code: 'GROUP_BALANCE_SHORT',
        message: 'Not enough',
        balanceRaw: '5',
      },
    });
  });

  it('takes a jar mark for art and a daily limit of 1 to 10,000 USDC', () => {
    const group = {
      name: 'Home',
      kind: 'joint',
      art: 'home',
      memberNames: ['bayo'],
      dailyLimitRaw: '1000000',
    };
    expect(CreateGroupSchema.safeParse(group).success).toBe(true);
    expect(
      CreateGroupSchema.safeParse({ ...group, dailyLimitRaw: '10000000000' })
        .success,
    ).toBe(true);
    for (const change of [
      { art: 'boat' },
      { kind: 'family' },
      { dailyLimitRaw: '999999' },
      { dailyLimitRaw: '10000000001' },
      { memberNames: [] },
      { memberNames: ['a', 'b', 'c', 'd', 'e'] },
    ])
      expect(CreateGroupSchema.safeParse({ ...group, ...change }).success).toBe(
        false,
      );
  });

  it('takes exactly one recipient', () => {
    expect(
      PreparePaymentSchema.safeParse({ recipientName: 'tolu', amountRaw: '1' })
        .success,
    ).toBe(true);
    expect(PreparePaymentSchema.safeParse({ amountRaw: '1' }).success).toBe(
      false,
    );
    expect(
      PreparePaymentSchema.safeParse({
        recipientName: 'tolu',
        recipientAddress: '11111111111111111111111111111111',
        amountRaw: '1',
      }).success,
    ).toBe(false);
  });
});
