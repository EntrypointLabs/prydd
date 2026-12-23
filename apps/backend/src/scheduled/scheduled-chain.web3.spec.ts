import type { ConfigService } from '@nestjs/config';
import {
  Keypair,
  NONCE_ACCOUNT_LENGTH,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { getBase58Decoder, getBase58Encoder } from '@solana/kit';
import {
  buildAuthorizeNonce,
  readTransaction,
  wrapWithNonce,
} from '@prydd/smart-account';

import type { SettlementAuthoritySigner } from '../settlement/settlement-authority.interface';
import { Web3ScheduledChain } from './scheduled-chain.web3';

const VALUE = Keypair.generate().publicKey.toBase58();
const MOVED = Keypair.generate().publicKey.toBase58();

function nonceAccount(authority: PublicKey, value = VALUE) {
  const data = Buffer.alloc(NONCE_ACCOUNT_LENGTH);
  data.writeUInt32LE(1, 0);
  data.writeUInt32LE(1, 4);
  authority.toBuffer().copy(data, 8);
  Buffer.from(getBase58Encoder().encode(value)).copy(data, 40);
  data.writeBigUInt64LE(5000n, 72);
  return { data, lamports: 1_447_680, owner: SystemProgram.programId };
}

describe('Web3ScheduledChain', () => {
  const feePayer = Keypair.generate();
  const primary = Keypair.generate();
  const nonce = Keypair.generate().publicKey;
  const address = nonce.toBase58();

  let accounts: Map<string, ReturnType<typeof nonceAccount>>;
  let status: { err: unknown; confirmationStatus: string } | null;
  let simulated: { err: unknown; logs: string[] };
  let raw: number;
  let feePayerTxs: VersionedTransaction[];
  let failSend: (tx: VersionedTransaction) => boolean;
  let chain: Web3ScheduledChain;

  beforeEach(() => {
    accounts = new Map();
    status = null;
    simulated = { err: null, logs: [] };
    raw = 0;
    feePayerTxs = [];
    failSend = () => false;

    const signTransaction = (wire: string) => {
      const tx = readTransaction(Buffer.from(wire, 'base64'));
      tx.sign([feePayer]);
      return Promise.resolve(Buffer.from(tx.serialize()).toString('base64'));
    };
    const authority: SettlementAuthoritySigner = {
      address: feePayer.publicKey.toBase58(),
      signTransaction: jest.fn(signTransaction),
      signAndSend: (wire) => {
        const tx = readTransaction(Buffer.from(wire, 'base64'));
        if (failSend(tx)) return Promise.reject(new Error('dropped'));
        feePayerTxs.push(tx);
        return Promise.resolve('sig');
      },
    };
    const config = { getOrThrow: () => 1 } as unknown as ConfigService;
    chain = new Web3ScheduledChain(config, authority);
    const account = (key: PublicKey) => accounts.get(key.toBase58()) ?? null;
    (chain as unknown as { rpc: unknown }).rpc = {
      getMultipleAccountsInfo: (keys: PublicKey[]) =>
        Promise.resolve(keys.map(account)),
      getAccountInfo: (key: PublicKey) => Promise.resolve(account(key)),
      getSignatureStatuses: () => Promise.resolve({ value: [status] }),
      simulateTransaction: () => Promise.resolve({ value: simulated }),
      sendRawTransaction: () => {
        raw++;
        return Promise.resolve('sig');
      },
      getLatestBlockhash: () =>
        Promise.resolve({ blockhash: VALUE, lastValidBlockHeight: 1 }),
      getRecentPrioritizationFees: () => Promise.resolve([]),
      getMinimumBalanceForRentExemption: () => Promise.resolve(1_447_680),
      confirmTransaction: () => Promise.resolve({ value: { err: null } }),
    };
  });

  /** Advance, price, (open account), Spend, hand back, as a run is built. */
  const run = () => {
    const transfer = SystemProgram.transfer({
      fromPubkey: primary.publicKey,
      toPubkey: feePayer.publicKey,
      lamports: 1,
    });
    const tx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: feePayer.publicKey,
        recentBlockhash: VALUE,
        instructions: wrapWithNonce({
          nonce,
          authority: primary.publicKey,
          reclaimer: feePayer.publicKey,
          inner: [transfer, transfer, transfer],
        }),
      }).compileToV0Message(),
    );
    tx.sign([primary]);
    return Buffer.from(tx.serialize()).toString('base64');
  };

  describe('opening a token account', () => {
    const mint = Keypair.generate().publicKey;
    const owner = Keypair.generate().publicKey;
    const ata = getAssociatedTokenAddressSync(mint, owner);
    const reserve = jest.fn(() => Promise.resolve());
    const open = () =>
      chain.openTokenAccount(mint.toBase58(), owner.toBase58(), reserve);

    beforeEach(() => {
      reserve.mockReset().mockResolvedValue(undefined);
      accounts.set(mint.toBase58(), {
        ...nonceAccount(owner),
        owner: TOKEN_PROGRAM_ID,
      });
    });

    it('reserves the rent before spending it', async () => {
      reserve.mockImplementation(() => {
        expect(feePayerTxs).toHaveLength(0);
        return Promise.resolve();
      });
      await open();
      expect(reserve).toHaveBeenCalledTimes(1);
      expect(feePayerTxs).toHaveLength(1);
    });

    it('spends nothing when refused, or when there is one already', async () => {
      reserve.mockRejectedValueOnce(new Error('limit'));
      await expect(open()).rejects.toThrow('limit');
      accounts.set(ata.toBase58(), nonceAccount(owner));
      await open();
      expect(reserve).toHaveBeenCalledTimes(1);
      expect(feePayerTxs).toHaveLength(0);
    });

    it('reserves nothing the fee payer cannot afford', async () => {
      simulated = { err: 'InsufficientFundsForFee', logs: [] };
      await expect(open()).rejects.toThrow('cannot open');
      expect(reserve).not.toHaveBeenCalled();
    });
  });

  describe('outcome', () => {
    const outcome = () =>
      chain.outcome({
        signedTxBase64: run(),
        signature: 'sig',
        nonce: address,
      });

    it.each([
      ['confirmed', null, 'landed'],
      ['finalized', { InstructionError: [3, 'x'] }, 'dead'],
      ['processed', null, 'landing'],
      ['processed', { InstructionError: [3, 'x'] }, 'landing'],
    ])(
      'reads a %s signature with error %j as %s',
      async (at, err, expected) => {
        status = { err, confirmationStatus: at };
        await expect(outcome()).resolves.toBe(expected);
      },
    );

    it('asks the nonce when no node knows the signature', async () => {
      accounts.set(address, nonceAccount(primary.publicKey));
      await expect(outcome()).resolves.toBe('unlanded');
      accounts.set(address, nonceAccount(primary.publicKey, MOVED));
      await expect(outcome()).resolves.toBe('dead');
      accounts.set(address, nonceAccount(feePayer.publicKey, MOVED));
      await expect(outcome()).resolves.toBe('landed');
      accounts.delete(address);
      await expect(outcome()).resolves.toBe('dead');
    });
  });

  describe('handOver', () => {
    const nonces = Array.from({ length: 12 }, () =>
      Keypair.generate().publicKey.toBase58(),
    );

    it('leaves alone what the primary signer already holds', async () => {
      accounts.set(nonces[0], nonceAccount(primary.publicKey));
      accounts.set(nonces[1], nonceAccount(feePayer.publicKey));
      const { held, lost } = await chain.handOver(
        nonces.slice(0, 3),
        primary.publicKey.toBase58(),
      );
      expect(held.sort()).toEqual(nonces.slice(0, 2).sort());
      expect(lost).toEqual([nonces[2]]);
      expect(feePayerTxs).toHaveLength(1);
      const authorize = buildAuthorizeNonce({
        nonce: new PublicKey(nonces[1]),
        authority: feePayer.publicKey,
        newAuthority: primary.publicKey,
      });
      const handed = feePayerTxs[0].message.compiledInstructions.filter((ix) =>
        Buffer.from(ix.data).equals(authorize.data),
      );
      expect(handed).toHaveLength(1);
    });

    it('reports the batches that went through when another did not', async () => {
      for (const n of nonces) accounts.set(n, nonceAccount(feePayer.publicKey));
      // The first batch carries ten, the second two.
      failSend = (tx) => tx.message.compiledInstructions.length > 5;
      const { held, lost } = await chain.handOver(
        nonces,
        primary.publicKey.toBase58(),
      );
      expect(held).toEqual(nonces.slice(10));
      expect(lost).toEqual([]);
    });
  });

  describe('openNonces', () => {
    it('reports the addresses before it spends anything', async () => {
      const record = jest.fn(() => Promise.reject(new Error('cancelled')));
      await expect(chain.openNonces(3, record)).rejects.toThrow('cancelled');
      expect(record).toHaveBeenCalledWith([
        expect.any(String),
        expect.any(String),
        expect.any(String),
      ]);
      expect(feePayerTxs).toHaveLength(0);
    });
  });

  describe('complete and broadcast', () => {
    it('signs once, and names the signature before anything is sent', async () => {
      const first = await chain.complete(run());
      const again = await chain.complete(first.signedTxBase64);
      expect(again).toEqual(first);
      const { signatures } = readTransaction(
        Buffer.from(first.signedTxBase64, 'base64'),
      );
      expect(first.signature).toBe(getBase58Decoder().decode(signatures[0]));
      expect(raw).toBe(0);
    });

    it('sends nothing the simulation refuses', async () => {
      simulated = {
        err: { InstructionError: [3, { Custom: 1 }] },
        logs: ['Error: insufficient funds'],
      };
      const { signedTxBase64 } = await chain.complete(run());
      await expect(chain.broadcast(signedTxBase64)).resolves.toEqual({
        kind: 'refused',
        reason: 'insufficient_balance',
      });
      expect(raw).toBe(0);
    });

    it.each([
      ['its own fee', 'InsufficientFundsForFee', ''],
      ['its rent', { InsufficientFundsForRent: { account_index: 0 } }, ''],
      [
        "the recipient's account",
        { InstructionError: [2, { Custom: 1 }] },
        'Transfer: insufficient lamports 1, need 2',
      ],
    ])(
      'does not blame the Consumer when Prydd cannot pay for %s',
      async (_, err, log) => {
        simulated = { err, logs: [log] };
        const { signedTxBase64 } = await chain.complete(run());
        await expect(chain.broadcast(signedTxBase64)).rejects.toThrow(
          'the fee payer is short of SOL',
        );
      },
    );
  });

  describe('closing', () => {
    it('counts a close only once it is confirmed', async () => {
      status = { err: null, confirmationStatus: 'confirmed' };
      await expect(chain.close(run())).resolves.toBe(true);
      status = { err: 'x', confirmationStatus: 'confirmed' };
      await expect(chain.close(run())).resolves.toBe(false);
    });

    it('tells a nonce that is gone from one someone else holds', async () => {
      await expect(chain.reclaim(address)).resolves.toBe('gone');
      accounts.set(address, nonceAccount(primary.publicKey));
      await expect(chain.reclaim(address)).resolves.toBe('held');
      accounts.set(address, nonceAccount(feePayer.publicKey));
      await expect(chain.reclaim(address)).resolves.toBe('reclaimed');
      expect(feePayerTxs).toHaveLength(1);
    });
  });
});
