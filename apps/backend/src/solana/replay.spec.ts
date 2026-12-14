import { Keypair, PublicKey } from '@solana/web3.js';
import type { Connection } from '@solana/web3.js';
import { streamConfirmedTransfersViaConnection } from './web3-connection';

const owner = Keypair.generate().publicKey;
const tokenAccount = Keypair.generate().publicKey;
const now = Math.floor(Date.now() / 1000);

const sender = Keypair.generate().publicKey.toBase58();
const senderAccount = Keypair.generate().publicKey.toBase58();
const MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const TOKEN_PROGRAM = new PublicKey(
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
);

type Entry = { signature: string; slot: number; blockTime: number };

function deposit(signature: string) {
  const accounts = [senderAccount, tokenAccount.toBase58()];
  const balance = (account: string, accountOwner: string) => ({
    accountIndex: accounts.indexOf(account),
    owner: accountOwner,
    mint: MINT,
    uiTokenAmount: { decimals: 6, amount: '0', uiAmount: 0 },
  });
  return {
    slot: 120,
    blockTime: now,
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: accounts.map((account) => ({
          pubkey: new PublicKey(account),
        })),
        instructions: [
          {
            programId: TOKEN_PROGRAM,
            program: 'spl-token',
            parsed: {
              type: 'transferChecked',
              info: {
                source: senderAccount,
                destination: tokenAccount.toBase58(),
                authority: sender,
                mint: MINT,
                tokenAmount: { amount: '50000000', decimals: 6 },
              },
            },
          },
        ],
      },
    },
    meta: {
      err: null,
      innerInstructions: [],
      preTokenBalances: [
        balance(senderAccount, sender),
        balance(tokenAccount.toBase58(), owner.toBase58()),
      ],
      postTokenBalances: [],
    },
  };
}

function fakeConnection(history: { owner: Entry[]; tokenAccount: Entry[] }) {
  const read: string[] = [];
  const conn = {
    getSignaturesForAddress: (address: { equals(k: unknown): boolean }) =>
      Promise.resolve(
        address.equals(owner) ? history.owner : history.tokenAccount,
      ),
    getParsedTokenAccountsByOwner: () =>
      Promise.resolve({ value: [{ pubkey: tokenAccount }] }),
    getParsedTransaction: (signature: string) => {
      read.push(signature);
      return Promise.resolve(deposit(signature));
    },
  } as unknown as Connection;
  return { conn, read };
}

async function replay(
  history: Parameters<typeof fakeConnection>[0],
  recorded: string[] = [],
  sinceSlot = 100n,
) {
  const emitted: string[] = [];
  const { conn, read } = fakeConnection(history);
  const events = streamConfirmedTransfersViaConnection(
    conn,
    owner.toBase58(),
    sinceSlot,
    {
      since: new Date((now - 3600) * 1000),
      hasLeg: (leg) => Promise.resolve(recorded.includes(leg.signature)),
    },
  );
  for await (const event of events) emitted.push(event.signature);
  return { read, emitted };
}

describe('streamConfirmedTransfersViaConnection with a lookback', () => {
  it('reads a deposit that only the token account shows', async () => {
    const { emitted } = await replay({
      owner: [],
      tokenAccount: [{ signature: 'deposit', slot: 120, blockTime: now }],
    });
    expect(emitted).toEqual(['deposit']);
  });

  it('finds a recent deposit behind the bookmark, oldest first', async () => {
    const { read } = await replay({
      owner: [{ signature: 'send', slot: 130, blockTime: now }],
      tokenAccount: [
        { signature: 'send', slot: 130, blockTime: now },
        { signature: 'lost', slot: 90, blockTime: now - 60 },
        { signature: 'ancient', slot: 10, blockTime: now - 86_400 },
      ],
    });
    expect(read).toEqual(['lost', 'send']);
  });

  it('skips a leg that is already recorded and keeps one that is not', async () => {
    const history = {
      owner: [],
      tokenAccount: [{ signature: 'delivered', slot: 120, blockTime: now }],
    };
    expect((await replay(history, ['delivered'])).emitted).toEqual([]);
    expect((await replay(history, [])).emitted).toEqual(['delivered']);
  });

  it('takes a turn before every RPC request, and stops when refused one', async () => {
    const { conn, read } = fakeConnection({
      owner: [
        { signature: 'first', slot: 120, blockTime: now },
        { signature: 'second', slot: 130, blockTime: now },
      ],
      tokenAccount: [],
    });
    // The wallet's history, its accounts under each token program, the history
    // of the account each lists, then the first transaction.
    let turns = 6;
    const events = streamConfirmedTransfersViaConnection(
      conn,
      owner.toBase58(),
      100n,
      {
        since: new Date((now - 3600) * 1000),
        hasLeg: () => Promise.resolve(false),
        beforeRead: () =>
          turns-- > 0 ? Promise.resolve() : Promise.reject(new Error('stop')),
      },
    );

    await expect(
      (async () => {
        for await (const event of events) void event;
      })(),
    ).rejects.toThrow('stop');
    expect(read).toEqual(['first']);
  });
});
