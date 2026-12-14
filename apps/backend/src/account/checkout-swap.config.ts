import type { ConfigService } from '@nestjs/config';
import { getBase58Encoder } from '@solana/kit';
import { Keypair, PublicKey } from '@solana/web3.js';
import {
  associatedTokenAddress,
  TOKEN_PROGRAM_ID,
  type CheckoutSwapProvision,
} from '@prydd/smart-account';

import { CHECKOUT_SWAP_POLICY_SEED } from './account.interface';

export function checkoutSwapEnabled(config: ConfigService): boolean {
  return config.get<boolean>('CHECKOUT_SWAP_ENABLED') === true;
}

/**
 * Whether an Account can pay with other assets here: the venues and prices it
 * depends on exist only on mainnet.
 */
export function otherAssetsAvailable(config: ConfigService): boolean {
  return (
    checkoutSwapEnabled(config) &&
    config.get<string>('SOLANA_CLUSTER') === 'mainnet'
  );
}

/** The public key of a base58 secret held in config. Never log the secret. */
export function publicKeyOfSecret(
  config: ConfigService,
  name: 'CHECKOUT_GUARD_SECRET_KEY' | 'CHECKOUT_SETTLEMENT_OWNER_SECRET_KEY',
): PublicKey {
  const secret = config.getOrThrow<string>(name);
  return Keypair.fromSecretKey(
    Uint8Array.from(getBase58Encoder().encode(secret)),
  ).publicKey;
}

/**
 * The checkout-swap policy a new Account is provisioned with, or undefined
 * when the feature is off, in which case provisioning is exactly what it was
 * before the feature existed.
 */
export function checkoutSwapProvision(
  config: ConfigService,
  vault: PublicKey,
): CheckoutSwapProvision | undefined {
  if (!checkoutSwapEnabled(config)) return undefined;
  return checkoutSwapPolicyOf(config, vault);
}

/**
 * The checkout-swap policy as this deployment defines it, whether or not new
 * Accounts get one. An Account that already carries the policy has it
 * restated from here when its passkey is replaced.
 */
export function checkoutSwapPolicyOf(
  config: ConfigService,
  vault: PublicKey,
  seed: bigint = CHECKOUT_SWAP_POLICY_SEED,
): CheckoutSwapProvision {
  const usdc = new PublicKey(
    config.getOrThrow<string>('EXPO_PUBLIC_USDC_MINT_ADDRESS'),
  );
  return {
    seed,
    guard: publicKeyOfSecret(config, 'CHECKOUT_GUARD_SECRET_KEY'),
    terms: {
      settlementMint: usdc,
      settlementAccount: associatedTokenAddress(
        publicKeyOfSecret(config, 'CHECKOUT_SETTLEMENT_OWNER_SECRET_KEY'),
        usdc,
        TOKEN_PROGRAM_ID,
      ),
      vaultSettlementAccount: associatedTokenAddress(
        vault,
        usdc,
        TOKEN_PROGRAM_ID,
      ),
    },
  };
}
