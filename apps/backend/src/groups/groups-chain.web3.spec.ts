import { ConfigService } from '@nestjs/config';
import { getBase58Decoder } from '@solana/kit';
import {
  ACCOUNT_SIZE,
  AccountLayout,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import {
  Keypair,
  PublicKey,
  SendTransactionError,
  SystemProgram,
  TransactionExpiredBlockheightExceededError,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  buildCloseGroupPayment,
  buildDeclineGroupPayment,
} from '@prydd/smart-account';

import type { SettlementAuthoritySigner } from '../settlement/settlement-authority.interface';
import type { SolanaRpc } from '../solana/solana-rpc.interface';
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
  getMultipleAccountsInfo?: jest.Mock;
}) {
  const chain = new Web3GroupsChain(
    {} as ConfigService,
    { address: '', signAndSend: jest.fn() } as SettlementAuthoritySigner,
    {} as SolanaRpc,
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

describe('Web3GroupsChain.broadcast', () => {
  const chainSending = (sendRawTransaction: jest.Mock) =>
    new Web3GroupsChain(
      {} as ConfigService,
      { address: '', signAndSend: jest.fn() } as SettlementAuthoritySigner,
      { sendRawTransaction } as unknown as SolanaRpc,
    );

  it('says a refused transaction failed, since it cannot land', async () => {
    const chain = chainSending(
      jest.fn().mockRejectedValue(
        new SendTransactionError({
          action: 'send',
          signature: 'sig',
          transactionMessage: 'Transaction simulation failed',
        }),
      ),
    );
    await expect(chain.broadcast('wire', 'sig')).rejects.toMatchObject({
      code: 'GROUP_CHAIN_FAILED',
    });
  });

  it('says one no endpoint answered for is still being confirmed, since it may land', async () => {
    const chain = chainSending(
      jest.fn().mockRejectedValue(new Error('fetch failed')),
    );
    await expect(chain.broadcast('wire', 'sig')).rejects.toMatchObject({
      code: 'GROUP_STILL_CONFIRMING',
    });
  });
});

describe('Web3GroupsChain.sign', () => {
  it('names the transaction by the fee payer signature before it is sent', async () => {
    const feePayer = Keypair.generate();
    const tx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: feePayer.publicKey,
        recentBlockhash: PublicKey.default.toBase58(),
        instructions: [],
      }).compileToV0Message(),
    );
    const unsigned = Buffer.from(tx.serialize()).toString('base64');
    tx.sign([feePayer]);
    const wire = Buffer.from(tx.serialize()).toString('base64');
    const sendRawTransaction = jest.fn();
    const chain = new Web3GroupsChain(
      {} as ConfigService,
      {
        address: feePayer.publicKey.toBase58(),
        signAndSend: jest.fn(),
        signTransaction: jest.fn().mockResolvedValue(wire),
      } as SettlementAuthoritySigner,
      { sendRawTransaction } as unknown as SolanaRpc,
    );
    await expect(chain.sign(unsigned)).resolves.toEqual({
      wire,
      signature: getBase58Decoder().decode(tx.signatures[0]),
    });
    expect(sendRawTransaction).not.toHaveBeenCalled();
  });
});

describe('Web3GroupsChain.closedPayment', () => {
  const policy = Keypair.generate().publicKey;
  const payer = Keypair.generate().publicKey;
  const payment = { policy, transactionIndex: 1n };
  const close = buildCloseGroupPayment({ ...payment, rentCollector: payer });
  const decline = buildDeclineGroupPayment({ ...payment, signer: payer });
  const read = (
    history: { signature: string; err: unknown }[],
    transactions: Record<string, (typeof close)[]>,
  ) => {
    const chain = new Web3GroupsChain(
      {} as ConfigService,
      { address: '', signAndSend: jest.fn() } as SettlementAuthoritySigner,
      {} as SolanaRpc,
    );
    Object.assign(chain, {
      rpc: {
        getSignaturesForAddress: jest.fn().mockResolvedValue(history),
        getTransaction: jest.fn((signature: string) =>
          Promise.resolve(
            transactions[signature]
              ? {
                  transaction: {
                    message: new TransactionMessage({
                      payerKey: payer,
                      recentBlockhash: PublicKey.default.toBase58(),
                      instructions: transactions[signature],
                    }).compileToV0Message(),
                  },
                  meta: {},
                }
              : null,
          ),
        ),
      },
    });
    return chain.closedPayment(policy.toBase58(), 1n);
  };
  const landed = (signature: string) => ({ signature, err: null });

  it('says a payment closed without going out only once it saw it close', async () => {
    await expect(
      read([landed('b'), landed('a')], { a: [decline], b: [close] }),
    ).resolves.toBe('unexecuted');
    await expect(read([landed('a')], { a: [decline] })).resolves.toBeNull();
    await expect(read([], {})).resolves.toBeNull();
    await expect(
      read([{ signature: 'b', err: {} }], { b: [close] }),
    ).resolves.toBeNull();
    await expect(
      read([landed('b'), landed('missing')], { b: [close] }),
    ).resolves.toBeNull();
  });
});

describe('Web3GroupsChain.tokenBalances', () => {
  it('reads an address that only holds SOL as empty, and still reads the rest', async () => {
    const [prefunded, funded, missing] = Array.from(
      { length: 3 },
      () => Keypair.generate().publicKey,
    );
    const mint = Keypair.generate().publicKey;
    const data = Buffer.alloc(ACCOUNT_SIZE);
    AccountLayout.encode(
      {
        mint,
        owner: funded,
        amount: 7n,
        delegateOption: 0,
        delegate: PublicKey.default,
        state: 1,
        isNativeOption: 0,
        isNative: 0n,
        delegatedAmount: 0n,
        closeAuthorityOption: 0,
        closeAuthority: PublicKey.default,
      },
      data,
    );
    const chain = chainWith({
      confirmTransaction: jest.fn(),
      getMultipleAccountsInfo: jest.fn().mockResolvedValue([
        {
          owner: SystemProgram.programId,
          data: Buffer.alloc(0),
          lamports: 1,
        },
        { owner: TOKEN_PROGRAM_ID, data, lamports: 1 },
        null,
      ]),
    });
    const balances = await chain.tokenBalances(
      [prefunded, funded, missing].map((k) => k.toBase58()),
      mint,
      TOKEN_PROGRAM_ID,
    );
    expect([...balances.values()]).toEqual([0n, 7n, 0n]);
  });
});
