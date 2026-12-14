/**
 * Reads address lookup tables for the popup's check of a payment.
 *
 * Public Solana endpoints refuse browsers, and an RPC key cannot ship in the
 * page. This runs apart from the Prydd API on purpose: the popup checks what
 * that API asks the Consumer to sign, so the API must not also be the one
 * telling it what a table contains.
 */

const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';
const LOOKUP_TABLE_PROGRAM = 'AddressLookupTab1e1111111111111111111111111';
const ADDRESS_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const UPSTREAM_TIMEOUT_MS = 8_000;
const MAX_BODY_CHARS = 1_000;

interface RpcCall {
  id: string | number;
  address: string;
}

function parseCall(text: string): RpcCall | null {
  if (text.length > MAX_BODY_CHARS) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object') return null;
  const { id, method, params } = body as Record<string, unknown>;
  const address: unknown = Array.isArray(params) ? params[0] : undefined;
  if (
    (typeof id !== 'string' && typeof id !== 'number') ||
    method !== 'getAccountInfo' ||
    typeof address !== 'string' ||
    !ADDRESS_PATTERN.test(address)
  ) {
    return null;
  }
  return { id, address };
}

function fail(status: number, message: string, id: string | number | null) {
  return Response.json(
    { jsonrpc: '2.0', id, error: { code: -32000, message } },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(request: Request): Promise<Response> {
  const call = parseCall(await request.text());
  if (!call) return fail(400, 'Only lookup tables can be read here.', null);

  let upstream: Response;
  let body: {
    result?: { value?: { owner?: unknown } | null };
    error?: unknown;
  };
  try {
    upstream = await fetch(process.env.SOLANA_RPC_URL || PUBLIC_RPC, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: call.id,
        method: 'getAccountInfo',
        params: [call.address, { commitment: 'confirmed', encoding: 'base64' }],
      }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    // The page's Solana client waits and retries on a 429.
    if (upstream.status === 429) return fail(429, 'Busy. Try again.', call.id);
    body = (await upstream.json()) as typeof body;
  } catch {
    return fail(502, 'Solana could not be reached.', call.id);
  }
  if (!upstream.ok || body.error || !body.result) {
    return fail(502, 'Solana could not be read.', call.id);
  }
  const account = body.result.value;
  if (account && account.owner !== LOOKUP_TABLE_PROGRAM) {
    return fail(400, 'Only lookup tables can be read here.', call.id);
  }
  return Response.json(
    { jsonrpc: '2.0', id: call.id, result: body.result },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
