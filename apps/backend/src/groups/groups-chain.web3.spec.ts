import { ConfigService } from '@nestjs/config';
import {
  Keypair,
  PublicKey,
  TransactionExpiredBlockheightExceededError,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';

import type { SettlementAuthoritySigner } from '../settlement/settlement-authority.interface';
import { Web3GroupsChain } from './groups-chain.web3';

const signed = Buffer.from(
  new VersionedTransaction(
    new TransactionMessage({
      payerKey: Keypair.generate().publicKey,
      recentBlockhash: PublicKey.default.toBase58(),
      instructions: [],
    }).compileToV0Message(),
  ).serialize(),
).toString('base64');

function chainWith(rpc: {
  confirmTransaction: jest.Mock;
  getSignatureStatuses?: jest.Mock;
}) {
  const chain = new Web3GroupsChain(
    {} as ConfigService,
    { address: '', signAndSend: jest.fn() } as SettlementAuthoritySigner,
  );
  Object.assign(chain, { rpc });
  return chain;
}

const expired = () =>
  jest
    .fn()
    .mockRejectedValue(new TransactionExpiredBlockheightExceededError('sig'));

describe('Web3GroupsChain.waitFor', () => {
  it('returns once the transaction lands, and fails when it landed failing', async () => {
    const landed = chainWith({
      confirmTransaction: jest.fn().mockResolvedValue({ value: { err: null } }),
    });
    await expect(landed.waitFor('sig', signed, 100)).resolves.toBeUndefined();

    const failed = chainWith({
      confirmTransaction: jest
        .fn()
        .mockResolvedValue({ value: { err: { InstructionError: [0, 1] } } }),
    });
    await expect(failed.waitFor('sig', signed, 100)).rejects.toMatchObject({
      code: 'GROUP_CHAIN_FAILED',
    });
  });

  it('says it is still confirming when the network cannot answer', async () => {
    const chain = chainWith({
      confirmTransaction: jest.fn().mockRejectedValue(new Error('timeout')),
    });
    await expect(chain.waitFor('sig', signed, 100)).rejects.toMatchObject({
      code: 'GROUP_STILL_CONFIRMING',
    });
  });

  it('reads the history once the transaction can no longer land', async () => {
    const landed = chainWith({
      confirmTransaction: expired(),
      getSignatureStatuses: jest.fn().mockResolvedValue({
        value: [{ confirmationStatus: 'confirmed', err: null }],
      }),
    });
    await expect(landed.waitFor('sig', signed, 100)).resolves.toBeUndefined();

    const lost = chainWith({
      confirmTransaction: expired(),
      getSignatureStatuses: jest.fn().mockResolvedValue({ value: [null] }),
    });
    await expect(lost.waitFor('sig', signed, 100)).rejects.toMatchObject({
      code: 'GROUP_CHAIN_FAILED',
    });

    const unsure = chainWith({
      confirmTransaction: expired(),
      getSignatureStatuses: jest.fn().mockResolvedValue({
        value: [{ confirmationStatus: 'processed', err: null }],
      }),
    });
    await expect(unsure.waitFor('sig', signed, 100)).rejects.toMatchObject({
      code: 'GROUP_STILL_CONFIRMING',
    });

    const unreachable = chainWith({
      confirmTransaction: expired(),
      getSignatureStatuses: jest.fn().mockRejectedValue(new Error('down')),
    });
    await expect(unreachable.waitFor('sig', signed, 100)).rejects.toMatchObject(
      { code: 'GROUP_STILL_CONFIRMING' },
    );
  });
});
