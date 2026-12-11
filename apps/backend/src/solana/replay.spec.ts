import { Keypair } from '@solana/web3.js';
import type { Connection } from '@solana/web3.js';
import { streamConfirmedTransfersViaConnection } from './web3-connection';

const owner = Keypair.generate().publicKey;
const tokenAccount = Keypair.generate().publicKey;
const now = Math.floor(Date.now() / 1000);

type Entry = { signature: string; slot: number; blockTime: number };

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
      return Promise.resolve(null);
    },
  } as unknown as Connection;
  return { conn, read };
}

async function replay(
  history: Parameters<typeof fakeConnection>[0],
  recorded: string[] = [],
  sinceSlot = 100n,
) {
  const { conn, read } = fakeConnection(history);
  const events = streamConfirmedTransfersViaConnection(
    conn,
    owner.toBase58(),
    sinceSlot,
    {
      since: new Date((now - 3600) * 1000),
      recorded: () => Promise.resolve(new Set(recorded)),
    },
  );
  for await (const event of events) void event;
  return read;
}

describe('streamConfirmedTransfersViaConnection with a lookback', () => {
  it('reads a deposit that only the token account shows', async () => {
    const read = await replay({
      owner: [],
      tokenAccount: [{ signature: 'deposit', slot: 120, blockTime: now }],
    });
    expect(read).toEqual(['deposit']);
  });

  it('finds a recent deposit behind the bookmark, oldest first', async () => {
    const read = await replay({
      owner: [{ signature: 'send', slot: 130, blockTime: now }],
      tokenAccount: [
        { signature: 'send', slot: 130, blockTime: now },
        { signature: 'lost', slot: 90, blockTime: now - 60 },
        { signature: 'ancient', slot: 10, blockTime: now - 86_400 },
      ],
    });
    expect(read).toEqual(['lost', 'send']);
  });

  it('leaves alone what a token account shows and is already recorded', async () => {
    const read = await replay(
      {
        owner: [],
        tokenAccount: [{ signature: 'delivered', slot: 120, blockTime: now }],
      },
      ['delivered'],
    );
    expect(read).toEqual([]);
  });
});
