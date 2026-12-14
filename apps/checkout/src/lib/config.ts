/**
 * The intended relying party, matching mobile enrollment. These constants do
 * not configure Privy's web SDK: it uses the server-returned rp.id. Verify the
 * actual browser request before assuming subdomain Checkout compatibility.
 */
export const RP_ID = 'prydd.co';
export const RP_ORIGIN = 'https://prydd.co';

/**
 * Base URL for the checkout HTTP endpoints. In production this is a same-origin
 * /pay/api path so the HttpOnly session cookie stays first-party on prydd.co.
 */
export const API_BASE = import.meta.env.VITE_API_BASE ?? '';

/** Public Privy app id. Public value, never a secret. */
export const PRIVY_APP_ID = import.meta.env.VITE_PRIVY_APP_ID ?? '';

/**
 * Who owns Prydd's pooled settlement account. A payment from any asset must
 * land in this owner's USDC account and nowhere else; unset, the popup refuses
 * to sign one.
 */
export const CHECKOUT_SETTLEMENT_OWNER =
  import.meta.env.VITE_CHECKOUT_SETTLEMENT_OWNER ?? '';

const PUBLIC_RPC: Record<string, string> = {
  devnet: 'https://api.devnet.solana.com',
  testnet: 'https://api.testnet.solana.com',
  'mainnet-beta': 'https://api.mainnet-beta.solana.com',
  mainnet: 'https://api.mainnet-beta.solana.com',
};

/**
 * The Solana RPC this page reads lookup tables from when checking a payment.
 * VITE_SOLANA_RPC_URL overrides it for the cluster the page is built for; it
 * ships in the bundle, so it must never carry a key. Production points it at
 * /pay/rpc, because public endpoints refuse browsers.
 */
export function solanaRpcUrl(cluster: string): string {
  const configured = import.meta.env.VITE_SOLANA_RPC_URL;
  if (configured) return configured;
  return PUBLIC_RPC[cluster] ?? PUBLIC_RPC['mainnet-beta']!;
}
