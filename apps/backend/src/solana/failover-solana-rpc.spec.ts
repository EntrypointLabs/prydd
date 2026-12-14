import {
  PublicKey,
  SendTransactionError,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { FailoverSolanaRpc } from './failover-solana-rpc';
import type { HeliusAdapter } from './helius.adapter';
import type { PublicMainnetAdapter } from './public-mainnet.adapter';
import type { SignatureStatus, TokenBalance } from './solana-rpc.interface';

/**
 * Unit tests for FailoverSolanaRpc.
 *
 * Hits the failover seam directly with stub adapters; no real Solana
 * connection.
 */

function makeStub(
  overrides: Partial<HeliusAdapter | PublicMainnetAdapter> = {},
) {
  return {
    getRecentBlockhash: jest.fn(),
    getSolBalance: jest.fn().mockResolvedValue(0n),
    getTokenBalances: jest.fn(),
    sendRawTransaction: jest.fn(),
    resendRawTransaction: jest.fn(),
    peekSignatureStatuses: jest.fn(),
    getSignatureStatuses: jest.fn(),
    accountExists: jest.fn(),
    getMinimumBalanceForRentExemption: jest.fn(),
    getTokenAccountOwner: jest.fn(),
    getTokenAccountBalanceRaw: jest.fn(),
    streamConfirmedTransfers: jest.fn(),
    registerWebhookAddress: jest.fn(),
    unregisterWebhookAddress: jest.fn(),
    verifyWebhookSignature: jest.fn(),
    ...overrides,
  };
}

function makeFailover(
  primary: ReturnType<typeof makeStub>,
  fallback: ReturnType<typeof makeStub>,
) {
  return new FailoverSolanaRpc(
    primary as unknown as HeliusAdapter,
    fallback as unknown as PublicMainnetAdapter,
  );
}

const sampleBalances: TokenBalance[] = [
  { mint: 'mint1', amountRaw: 1_000_000n, decimals: 6 },
];

describe('FailoverSolanaRpc', () => {
  describe('read paths fall back when primary throws', () => {
    it('getRecentBlockhash: falls back on primary throw', async () => {
      const primary = makeStub({
        getRecentBlockhash: jest
          .fn()
          .mockRejectedValue(new Error('helius down')),
      });
      const fallback = makeStub({
        getRecentBlockhash: jest.fn().mockResolvedValue({
          blockhash: 'abc',
          lastValidBlockHeight: 42,
        }),
      });
      const rpc = makeFailover(primary, fallback);
      const result = await rpc.getRecentBlockhash();
      expect(result.blockhash).toBe('abc');
      expect(primary.getRecentBlockhash).toHaveBeenCalledTimes(1);
      expect(fallback.getRecentBlockhash).toHaveBeenCalledTimes(1);
    });

    it('getTokenBalances: returns primary result without calling fallback when primary succeeds', async () => {
      const primary = makeStub({
        getTokenBalances: jest.fn().mockResolvedValue(sampleBalances),
      });
      const fallback = makeStub();
      const rpc = makeFailover(primary, fallback);
      const result = await rpc.getTokenBalances('owner');
      expect(result).toEqual(sampleBalances);
      expect(fallback.getTokenBalances).not.toHaveBeenCalled();
    });

    it('getTokenBalances: falls back on primary throw and returns multi-mint list', async () => {
      const multiMint: TokenBalance[] = [
        { mint: 'usdc', amountRaw: 1_000_000n, decimals: 6 },
        { mint: 'usdt', amountRaw: 2_000_000n, decimals: 6 },
        { mint: 'bonk', amountRaw: 100_000_000n, decimals: 5 },
      ];
      const primary = makeStub({
        getTokenBalances: jest.fn().mockRejectedValue(new Error('helius 429')),
      });
      const fallback = makeStub({
        getTokenBalances: jest.fn().mockResolvedValue(multiMint),
      });
      const rpc = makeFailover(primary, fallback);
      const result = await rpc.getTokenBalances('owner');
      expect(result).toHaveLength(3);
      expect(result.map((b) => b.mint)).toEqual(['usdc', 'usdt', 'bonk']);
    });

    it('getSignatureStatuses: falls back on primary throw', async () => {
      const statuses: SignatureStatus[] = [
        {
          signature: 'sig1',
          slot: 1n,
          confirmationStatus: 'confirmed',
          err: null,
        },
      ];
      const primary = makeStub({
        getSignatureStatuses: jest.fn().mockRejectedValue(new Error('boom')),
      });
      const fallback = makeStub({
        getSignatureStatuses: jest.fn().mockResolvedValue(statuses),
      });
      const rpc = makeFailover(primary, fallback);
      const result = await rpc.getSignatureStatuses(['sig1']);
      expect(result).toEqual(statuses);
    });

    it('getMinimumBalanceForRentExemption: falls back on primary throw', async () => {
      const primary = makeStub({
        getMinimumBalanceForRentExemption: jest
          .fn()
          .mockRejectedValue(new Error('helius down')),
      });
      const fallback = makeStub({
        getMinimumBalanceForRentExemption: jest
          .fn()
          .mockResolvedValue(2_039_280n),
      });
      const rpc = makeFailover(primary, fallback);
      const result = await rpc.getMinimumBalanceForRentExemption(165n);
      expect(result).toBe(2_039_280n);
      expect(primary.getMinimumBalanceForRentExemption).toHaveBeenCalledWith(
        165n,
      );
      expect(fallback.getMinimumBalanceForRentExemption).toHaveBeenCalledTimes(
        1,
      );
    });

    it('getTokenAccountOwner: falls back on primary throw', async () => {
      const primary = makeStub({
        getTokenAccountOwner: jest
          .fn()
          .mockRejectedValue(new Error('helius down')),
      });
      const fallback = makeStub({
        getTokenAccountOwner: jest.fn().mockResolvedValue('ownerAddr'),
      });
      const rpc = makeFailover(primary, fallback);
      const result = await rpc.getTokenAccountOwner('tokenAcct');
      expect(result).toBe('ownerAddr');
      expect(fallback.getTokenAccountOwner).toHaveBeenCalledTimes(1);
    });

    it('propagates the fallback error when BOTH fail', async () => {
      const primary = makeStub({
        getRecentBlockhash: jest.fn().mockRejectedValue(new Error('primary')),
      });
      const fallback = makeStub({
        getRecentBlockhash: jest.fn().mockRejectedValue(new Error('fallback')),
      });
      const rpc = makeFailover(primary, fallback);
      await expect(rpc.getRecentBlockhash()).rejects.toThrow('fallback');
    });
  });

  describe('sendRawTransaction', () => {
    const rejection = (message: string) =>
      new SendTransactionError({
        action: 'send',
        signature: '',
        transactionMessage: message,
      });
    const wire = Buffer.from(
      new VersionedTransaction(
        new TransactionMessage({
          payerKey: PublicKey.default,
          recentBlockhash: PublicKey.default.toBase58(),
          instructions: [],
        }).compileToV0Message(),
      ).serialize(),
    ).toString('base64');

    const leg = (send: jest.Mock, status: string | null = null) =>
      makeStub({
        sendRawTransaction: send,
        resendRawTransaction: jest.fn().mockResolvedValue('sig'),
        peekSignatureStatuses: jest
          .fn()
          .mockResolvedValue([{ confirmationStatus: status, err: null }]),
      });
    const accepts = () => jest.fn().mockResolvedValue('sig');
    const fails = (err: Error) => jest.fn().mockRejectedValue(err);

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('sends only through the primary when it accepts', async () => {
      const primary = leg(accepts());
      const fallback = leg(accepts());
      const rpc = makeFailover(primary, fallback);
      await expect(rpc.sendRawTransaction(wire)).resolves.toBe('sig');
      expect(fallback.sendRawTransaction).not.toHaveBeenCalled();
    });

    it('does not offer a rejected transaction to the fallback', async () => {
      const primary = leg(fails(rejection('insufficient funds for rent')));
      const fallback = leg(accepts());
      const rpc = makeFailover(primary, fallback);
      await expect(rpc.sendRawTransaction(wire)).rejects.toThrow('rent');
      await jest.advanceTimersByTimeAsync(10_000);
      expect(fallback.sendRawTransaction).not.toHaveBeenCalled();
      expect(primary.resendRawTransaction).not.toHaveBeenCalled();
    });

    it('uses the fallback when the primary is unreachable', async () => {
      const primary = leg(fails(new TypeError('fetch failed')));
      const fallback = leg(accepts());
      const rpc = makeFailover(primary, fallback);
      await expect(rpc.sendRawTransaction(wire)).resolves.toBe('sig');
    });

    it('treats "already processed" on the fallback as sent', async () => {
      const primary = leg(fails(new TypeError('fetch failed')));
      const fallback = leg(
        fails(rejection('This transaction has already been processed')),
      );
      const rpc = makeFailover(primary, fallback);
      await expect(rpc.sendRawTransaction(wire)).resolves.toBe('1'.repeat(64));
    });

    it('reports the primary error when neither is reachable', async () => {
      const primary = leg(fails(new Error('primary down')));
      const fallback = leg(fails(new Error('fallback down')));
      const rpc = makeFailover(primary, fallback);
      await expect(rpc.sendRawTransaction(wire)).rejects.toThrow('primary');
    });

    it('resends the same bytes through both until it confirms', async () => {
      const primary = leg(accepts());
      const fallback = leg(accepts());
      await makeFailover(primary, fallback).sendRawTransaction(wire);

      await jest.advanceTimersByTimeAsync(6_000);
      expect(primary.resendRawTransaction).toHaveBeenCalledTimes(3);
      expect(fallback.resendRawTransaction).toHaveBeenCalledTimes(3);
      expect(fallback.resendRawTransaction).toHaveBeenLastCalledWith(wire);

      (fallback.peekSignatureStatuses as jest.Mock).mockResolvedValue([
        { confirmationStatus: 'confirmed', err: null },
      ]);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(primary.resendRawTransaction).toHaveBeenCalledTimes(4);
    });

    it('stops resending once the blockhash has run out', async () => {
      const primary = leg(accepts());
      const fallback = leg(accepts());
      fallback.resendRawTransaction = fails(new Error('rate limited'));
      await makeFailover(primary, fallback).sendRawTransaction(wire);

      await jest.advanceTimersByTimeAsync(10 * 60_000);
      expect(primary.resendRawTransaction).toHaveBeenCalledTimes(45);
    });
  });

  describe('streamConfirmedTransfers', () => {
    it('yields from primary when primary primes successfully', async () => {
      const event = {
        signature: 'sig1',
        slot: 100n,
        mint: 'mint',
        amountRaw: 1n,
        decimals: 6,
        fromAddress: 'a',
        toAddress: 'b',
        confirmedAt: new Date(),
      };
      const primary = makeStub({
        streamConfirmedTransfers: jest.fn().mockImplementation(
          // eslint-disable-next-line @typescript-eslint/require-await
          async function* () {
            yield event;
          },
        ),
      });
      const fallback = makeStub();
      const rpc = makeFailover(primary, fallback);
      const out: unknown[] = [];
      for await (const e of rpc.streamConfirmedTransfers('owner', 0n)) {
        out.push(e);
      }
      expect(out).toEqual([event]);
      expect(fallback.streamConfirmedTransfers).not.toHaveBeenCalled();
    });

    it('falls back when the primary generator rejects on the first page', async () => {
      const event = {
        signature: 'sigF',
        slot: 200n,
        mint: 'mint',
        amountRaw: 2n,
        decimals: 6,
        fromAddress: 'a',
        toAddress: 'b',
        confirmedAt: new Date(),
      };
      // A real adapter is an async generator: calling it and taking its
      // iterator never throw; the RPC error surfaces only on the first
      // `.next()` (after an await inside the body). The failover must
      // trigger on that first pull, not on iterator construction.
      const primary = makeStub({
        streamConfirmedTransfers: jest.fn().mockImplementation(
          // eslint-disable-next-line require-yield
          async function* (): AsyncGenerator<never> {
            await Promise.resolve();
            throw new Error('helius down');
          },
        ),
      });
      const fallback = makeStub({
        streamConfirmedTransfers: jest.fn().mockImplementation(
          // eslint-disable-next-line @typescript-eslint/require-await
          async function* () {
            yield event;
          },
        ),
      });
      const rpc = makeFailover(primary, fallback);
      const out: unknown[] = [];
      for await (const e of rpc.streamConfirmedTransfers('owner', 0n)) {
        out.push(e);
      }
      expect(out).toEqual([event]);
      expect(fallback.streamConfirmedTransfers).toHaveBeenCalledTimes(1);
    });

    it('does NOT fall back once the primary has yielded (mid-stream errors propagate)', async () => {
      const event = {
        signature: 'sigMid',
        slot: 300n,
        mint: 'mint',
        amountRaw: 3n,
        decimals: 6,
        fromAddress: 'a',
        toAddress: 'b',
        confirmedAt: new Date(),
      };
      const primary = makeStub({
        streamConfirmedTransfers: jest.fn().mockImplementation(
          // eslint-disable-next-line @typescript-eslint/require-await
          async function* () {
            yield event;
            throw new Error('helius down mid-stream');
          },
        ),
      });
      const fallback = makeStub();
      const rpc = makeFailover(primary, fallback);
      const out: unknown[] = [];
      await expect(
        (async () => {
          for await (const e of rpc.streamConfirmedTransfers('owner', 0n)) {
            out.push(e);
          }
        })(),
      ).rejects.toThrow('helius down mid-stream');
      expect(out).toEqual([event]);
      expect(fallback.streamConfirmedTransfers).not.toHaveBeenCalled();
    });
  });

  describe('control plane (Helius-only) proxies to primary', () => {
    it('registerWebhookAddress hits primary only', async () => {
      const primary = makeStub({
        registerWebhookAddress: jest.fn().mockResolvedValue(undefined),
      });
      const fallback = makeStub();
      const rpc = makeFailover(primary, fallback);
      await rpc.registerWebhookAddress('addr');
      expect(primary.registerWebhookAddress).toHaveBeenCalledWith('addr');
      expect(fallback.registerWebhookAddress).not.toHaveBeenCalled();
    });

    it('unregisterWebhookAddress hits primary only', async () => {
      const primary = makeStub({
        unregisterWebhookAddress: jest.fn().mockResolvedValue(undefined),
      });
      const fallback = makeStub();
      const rpc = makeFailover(primary, fallback);
      await rpc.unregisterWebhookAddress('addr');
      expect(primary.unregisterWebhookAddress).toHaveBeenCalled();
      expect(fallback.unregisterWebhookAddress).not.toHaveBeenCalled();
    });

    it('verifyWebhookSignature delegates to primary', () => {
      const primary = makeStub({
        verifyWebhookSignature: jest.fn(),
      });
      const fallback = makeStub();
      const rpc = makeFailover(primary, fallback);
      rpc.verifyWebhookSignature(Buffer.from('body'), 'sig');
      expect(primary.verifyWebhookSignature).toHaveBeenCalledWith(
        Buffer.from('body'),
        'sig',
      );
      expect(fallback.verifyWebhookSignature).not.toHaveBeenCalled();
    });
  });
});
