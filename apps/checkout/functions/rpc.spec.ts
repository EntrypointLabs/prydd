// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Connection, PublicKey } from '@solana/web3.js';
import { POST } from '../api/rpc';

const TABLE = 'ivg3HhVUNbRq2kraC7fiPyJWMVY69Mb1STp1bmL6uvY';
const TABLE_PROGRAM = 'AddressLookupTab1e1111111111111111111111111';
const LISTED = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');

const call = (body: unknown) =>
  POST(
    new Request('https://prydd.co/pay/rpc', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
const read = (address = TABLE, method = 'getAccountInfo') => ({
  jsonrpc: '2.0',
  id: 7,
  method,
  params: [address, { encoding: 'base64' }],
});

/** A table holding one address, as the program stores it on chain. */
function tableData(): string {
  const data = Buffer.alloc(56 + 32);
  data.writeUInt32LE(1, 0);
  data.writeBigUInt64LE(0xffffffffffffffffn, 4);
  LISTED.toBuffer().copy(data, 56);
  return data.toString('base64');
}

function upstream(value: unknown, status = 200) {
  const fetchMock = vi.fn<typeof fetch>(() =>
    Promise.resolve(
      Response.json(
        { jsonrpc: '2.0', id: 7, result: { context: { slot: 1 }, value } },
        { status },
      ),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const account = (owner = TABLE_PROGRAM) => ({
  data: [tableData(), 'base64'],
  executable: false,
  lamports: 1,
  owner,
  rentEpoch: 0,
  space: 88,
});

describe('lookup table reads', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('answers the Solana client the popup uses', async () => {
    upstream(account());
    const connection = new Connection('https://prydd.co/pay/rpc', {
      commitment: 'confirmed',
      fetch: ((_url: string, init: RequestInit) =>
        call(init.body as string)) as unknown as typeof fetch,
    });
    const { value } = await connection.getAddressLookupTable(
      new PublicKey(TABLE),
    );
    expect(value?.state.addresses.map(String)).toEqual([LISTED.toBase58()]);
  });

  it('reports a missing table as missing', async () => {
    upstream(null);
    const response = await call(read());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { value: null } });
  });

  it.each([
    ['another method', read(TABLE, 'sendTransaction')],
    ['a bad address', read('not-an-address')],
    ['a batch', [read()]],
    ['text that is not JSON', 'hello'],
    ['an oversized body', { ...read(), pad: 'x'.repeat(2_000) }],
  ])('refuses %s without asking Solana', async (_name, body) => {
    const fetchMock = upstream(account());
    expect((await call(body)).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses an account that is not a lookup table', async () => {
    upstream(account('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'));
    const response = await call(read());
    expect(response.status).toBe(400);
    expect(await response.json()).not.toHaveProperty('result');
  });

  it('never reveals the configured RPC address when it fails', async () => {
    vi.stubEnv('SOLANA_RPC_URL', 'https://rpc.test/?api-key=private');
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.reject(new Error('https://rpc.test/?api-key=private refused')),
    );
    vi.stubGlobal('fetch', fetchMock);
    const response = await call(read());
    expect(fetchMock.mock.calls[0]?.[0]).toContain('rpc.test');
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('private');
  });

  it('passes on a rate limit so the client waits and retries', async () => {
    upstream(null, 429);
    expect((await call(read())).status).toBe(429);
  });
});
