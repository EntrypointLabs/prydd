import type { ConfigService } from '@nestjs/config';
import { getBase58Decoder } from '@solana/kit';
import {
  Keypair,
  TransactionMessage,
  VersionedTransaction,
  SystemProgram,
} from '@solana/web3.js';

import type { DbService } from '../db/db.service';
import type { SolanaRpc } from '../solana/solana-rpc.interface';
import { CheckoutGuardSigner } from './checkout-guard.signer';
import {
  CheckoutForwardPendingError,
  CheckoutSwapSettlement,
} from './checkout-swap-settlement';
import type { SettlementAuthoritySigner } from './settlement-authority.interface';
import { SettlementMessageMismatchError } from './settlement.errors';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const b58 = (k: Keypair) => getBase58Decoder().decode(k.secretKey);
const authorityKey = Keypair.generate();
const guardKey = Keypair.generate();
const ownerKey = Keypair.generate();
const primary = Keypair.generate();
const MERCHANT = Keypair.generate().publicKey.toBase58();
const BLOCKHASH = '11111111111111111111111111111111';

function config(enabled = true): ConfigService {
  const values: Record<string, unknown> = {
    CHECKOUT_SWAP_ENABLED: enabled,
    CHECKOUT_GUARD_SECRET_KEY: b58(guardKey),
    CHECKOUT_SETTLEMENT_OWNER_SECRET_KEY: b58(ownerKey),
    EXPO_PUBLIC_USDC_MINT_ADDRESS: USDC,
    HELIUS_RPC_URL: 'http://127.0.0.1:1',
  };
  return {
    get: (k: string) => values[k],
    getOrThrow: (k: string) => {
      if (!(k in values)) throw new Error(k);
      return values[k];
    },
  } as unknown as ConfigService;
}

function authority(): SettlementAuthoritySigner & {
  signAndSend: jest.Mock<Promise<string>, [string]>;
} {
  const signTransaction = (wire: string) => {
    const tx = VersionedTransaction.deserialize(Buffer.from(wire, 'base64'));
    tx.sign([authorityKey]);
    return Promise.resolve(Buffer.from(tx.serialize()).toString('base64'));
  };
  return {
    address: authorityKey.publicKey.toBase58(),
    signTransaction,
    signAndSend: jest.fn<Promise<string>, [string]>((wire: string) =>
      signTransaction(wire).then(() => 'SWAP_SIG'),
    ),
  };
}

type Row = Record<string, unknown> | undefined;

function fakeDb() {
  const state: { row: Row } = { row: undefined };
  const db = {
    withAdvisoryLock: (_k: string, fn: () => Promise<unknown>) => fn(),
    client: {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve(state.row ? [state.row] : []),
          }),
        }),
      }),
      insert: () => ({
        values: (v: Record<string, unknown>) => ({
          onConflictDoNothing: () => ({
            returning: () => {
              state.row = {
                signature: null,
                signedTxBase64: null,
                lastValidBlockHeight: null,
                confirmedAt: null,
                ...v,
              };
              return Promise.resolve([state.row]);
            },
          }),
        }),
      }),
      update: () => ({
        set: (v: Record<string, unknown>) => ({
          where: () => {
            state.row = { ...state.row, ...v };
            return Promise.resolve();
          },
        }),
      }),
    },
  };
  return { db: db as unknown as DbService, state };
}

function setup(
  opts: {
    statuses?: (string | null)[];
    height?: number;
    enabled?: boolean;
  } = {},
) {
  const { db, state } = fakeDb();
  const cfg = config(opts.enabled);
  const statuses = [...(opts.statuses ?? ['confirmed'])];
  const solana = {
    getRecentBlockhash: jest
      .fn()
      .mockResolvedValue({ blockhash: BLOCKHASH, lastValidBlockHeight: 100 }),
    sendRawTransaction: jest
      .fn<Promise<string>, [string]>()
      .mockResolvedValue('ignored'),
    getSignatureStatuses: jest.fn(() => {
      const next = statuses.length > 1 ? statuses.shift() : statuses[0];
      return Promise.resolve([
        next ? { confirmationStatus: next, err: null } : null,
      ]);
    }),
  };
  const auth = authority();
  const guard = new CheckoutGuardSigner(cfg);
  const settlement = new CheckoutSwapSettlement(
    db,
    cfg,
    solana as unknown as SolanaRpc,
    auth,
    guard,
  );
  settlement.onModuleInit();
  const history = { value: [] as unknown[] };
  (settlement as unknown as { rpc: unknown }).rpc = {
    getSignatureStatuses: jest.fn(() => Promise.resolve(history)),
    getBlockHeight: jest.fn(() => Promise.resolve(opts.height ?? 50)),
  };
  return { settlement, solana, auth, state, history };
}

/** A pinned checkout-swap message: fee payer, then passkey, then guard. */
function pinnedSwap() {
  const message = new TransactionMessage({
    payerKey: authorityKey.publicKey,
    recentBlockhash: BLOCKHASH,
    instructions: [
      {
        programId: SystemProgram.programId,
        keys: [
          { pubkey: primary.publicKey, isSigner: true, isWritable: false },
          { pubkey: guardKey.publicKey, isSigner: true, isWritable: false },
        ],
        data: Buffer.alloc(0),
      },
    ],
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  const pinned = Buffer.from(message.serialize()).toString('base64');
  return { tx, pinned };
}

describe('CheckoutSwapSettlement.submit', () => {
  it('adds the guard, then the fee payer, to what the shopper signed', async () => {
    const { settlement, auth } = setup();
    const { tx, pinned } = pinnedSwap();
    tx.sign([primary]);

    await expect(
      settlement.submit(Buffer.from(tx.serialize()).toString('base64'), pinned),
    ).resolves.toBe('SWAP_SIG');
    const sent = VersionedTransaction.deserialize(
      Buffer.from(auth.signAndSend.mock.calls[0][0], 'base64'),
    );
    const guardIndex = sent.message.staticAccountKeys.findIndex((k) =>
      k.equals(guardKey.publicKey),
    );
    expect(sent.signatures[guardIndex].some((b) => b !== 0)).toBe(true);
  });

  it('broadcasts nothing new while switched off, but still names the guard', async () => {
    const { settlement, auth } = setup({ enabled: false });
    const { tx, pinned } = pinnedSwap();
    tx.sign([primary]);
    expect(settlement.guardAddress).toBe(guardKey.publicKey.toBase58());
    await expect(
      Promise.resolve().then(() =>
        settlement.submit(
          Buffer.from(tx.serialize()).toString('base64'),
          pinned,
        ),
      ),
    ).rejects.toThrow('switched off');
    expect(auth.signAndSend).not.toHaveBeenCalled();
  });

  it('refuses a transaction the shopper did not sign', async () => {
    const { settlement, auth } = setup();
    const { tx, pinned } = pinnedSwap();
    await expect(
      settlement.submit(Buffer.from(tx.serialize()).toString('base64'), pinned),
    ).rejects.toThrow(SettlementMessageMismatchError);
    expect(auth.signAndSend).not.toHaveBeenCalled();
  });

  it('never lets the guard sign anything but the pinned message', async () => {
    const { settlement, auth } = setup();
    const { tx } = pinnedSwap();
    tx.sign([primary]);
    await expect(
      settlement.submit(
        Buffer.from(tx.serialize()).toString('base64'),
        Buffer.from('some other message').toString('base64'),
      ),
    ).rejects.toThrow(SettlementMessageMismatchError);
    expect(auth.signAndSend).not.toHaveBeenCalled();
  });
});

describe('CheckoutSwapSettlement.forward', () => {
  it('pays the order from the pool to the Merchant and records it before sending', async () => {
    const { settlement, solana, state } = setup();
    const signature = await settlement.forward('pi_1', '12000000', MERCHANT);

    expect(state.row).toMatchObject({
      intentId: 'pi_1',
      amountRaw: '12000000',
      destination: MERCHANT,
      signature,
      lastValidBlockHeight: 100,
    });
    expect(state.row?.confirmedAt).toBeInstanceOf(Date);
    const sent = VersionedTransaction.deserialize(
      Buffer.from(solana.sendRawTransaction.mock.calls[0][0], 'base64'),
    );
    const keys = sent.message.staticAccountKeys;
    expect(keys[0].equals(authorityKey.publicKey)).toBe(true);
    expect(keys.some((k) => k.equals(ownerKey.publicKey))).toBe(true);
    expect(keys.some((k) => k.toBase58() === MERCHANT)).toBe(true);
    expect(sent.signatures.every((s) => s.some((b) => b !== 0))).toBe(true);
  });

  it('still pays out a Payment already in the pool once new ones are switched off', async () => {
    const { settlement, solana } = setup({ enabled: false });
    await settlement.forward('pi_1', '12000000', MERCHANT);
    expect(solana.sendRawTransaction).toHaveBeenCalledTimes(1);
  });

  it('gives two same-sized forwards to one merchant different signatures', async () => {
    const first = await setup().settlement.forward(
      'pi_1',
      '12000000',
      MERCHANT,
    );
    const second = await setup().settlement.forward(
      'pi_2',
      '12000000',
      MERCHANT,
    );
    expect(second).not.toBe(first);
  });

  it('does nothing more once the forward is confirmed', async () => {
    const { settlement, solana } = setup();
    const first = await settlement.forward('pi_1', '12000000', MERCHANT);
    const again = await settlement.forward('pi_1', '12000000', MERCHANT);
    expect(again).toBe(first);
    expect(solana.sendRawTransaction).toHaveBeenCalledTimes(1);
  });

  it('rebroadcasts the same bytes while its blockhash can still land', async () => {
    const { settlement, solana, state } = setup({ statuses: [null] });
    (settlement as unknown as { awaitForward: unknown }).awaitForward = jest
      .fn()
      .mockRejectedValue(new CheckoutForwardPendingError('slow'));
    await expect(
      settlement.forward('pi_1', '12000000', MERCHANT),
    ).rejects.toThrow(CheckoutForwardPendingError);
    const recorded = state.row?.signature;

    await expect(
      settlement.forward('pi_1', '12000000', MERCHANT),
    ).rejects.toThrow(CheckoutForwardPendingError);
    expect(state.row?.signature).toBe(recorded);
    expect(solana.sendRawTransaction.mock.calls[1][0]).toBe(
      solana.sendRawTransaction.mock.calls[0][0],
    );
    expect(solana.getRecentBlockhash).toHaveBeenCalledTimes(1);
  });

  it('replaces a forward that can no longer land and was never seen', async () => {
    const { settlement, solana, state } = setup({
      statuses: [null],
      height: 500,
    });
    (settlement as unknown as { awaitForward: unknown }).awaitForward = jest
      .fn()
      .mockRejectedValue(new CheckoutForwardPendingError('slow'));
    await expect(
      settlement.forward('pi_1', '12000000', MERCHANT),
    ).rejects.toThrow();
    const first = state.row?.signature;
    solana.getRecentBlockhash.mockResolvedValue({
      blockhash: 'GfVcyD4kkTrj4bKc7WA9sZCin9JDbdT4Zkd3EittNR1W',
      lastValidBlockHeight: 600,
    });
    await expect(
      settlement.forward('pi_1', '12000000', MERCHANT),
    ).rejects.toThrow();
    expect(state.row?.signature).not.toBe(first);
  });

  it('waits on a forward that landed but is not confirmed, even past its blockhash', async () => {
    const { settlement, solana, history } = setup({
      statuses: [null],
      height: 500,
    });
    (settlement as unknown as { awaitForward: unknown }).awaitForward = jest
      .fn()
      .mockRejectedValue(new CheckoutForwardPendingError('slow'));
    await expect(
      settlement.forward('pi_1', '12000000', MERCHANT),
    ).rejects.toThrow();
    history.value = [{ confirmationStatus: 'processed', err: null }];
    await expect(
      settlement.forward('pi_1', '12000000', MERCHANT),
    ).rejects.toThrow(CheckoutForwardPendingError);
    expect(solana.getRecentBlockhash).toHaveBeenCalledTimes(1);
  });

  it('replaces a failed forward only once the failure is confirmed', async () => {
    const { settlement, solana, state, history } = setup({
      statuses: [null],
      height: 500,
    });
    (settlement as unknown as { awaitForward: unknown }).awaitForward = jest
      .fn()
      .mockRejectedValue(new CheckoutForwardPendingError('slow'));
    const run = () =>
      expect(settlement.forward('pi_1', '12000000', MERCHANT)).rejects.toThrow(
        CheckoutForwardPendingError,
      );
    await run();
    const recorded = state.row?.signature;

    const err = { InstructionError: [0, 'Custom'] };
    history.value = [{ confirmationStatus: 'processed', err }];
    await run();
    expect(state.row?.signature).toBe(recorded);
    expect(solana.getRecentBlockhash).toHaveBeenCalledTimes(1);

    history.value = [{ confirmationStatus: 'confirmed', err }];
    await run();
    expect(solana.getRecentBlockhash).toHaveBeenCalledTimes(2);
  });

  it('keeps paying the endpoint it first recorded', async () => {
    const { settlement, solana, state } = setup({
      statuses: [null],
      height: 500,
    });
    (settlement as unknown as { awaitForward: unknown }).awaitForward = jest
      .fn()
      .mockRejectedValue(new CheckoutForwardPendingError('slow'));
    await expect(
      settlement.forward('pi_1', '12000000', MERCHANT),
    ).rejects.toThrow();
    const elsewhere = Keypair.generate().publicKey.toBase58();
    await expect(
      settlement.forward('pi_1', '12000000', elsewhere),
    ).rejects.toThrow();
    expect(state.row?.destination).toBe(MERCHANT);
    const last = VersionedTransaction.deserialize(
      Buffer.from(solana.sendRawTransaction.mock.calls.at(-1)![0], 'base64'),
    );
    expect(
      last.message.staticAccountKeys.some((k) => k.toBase58() === elsewhere),
    ).toBe(false);
  });
});
