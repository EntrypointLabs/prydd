import { serializePacket, readTransaction } from '@prydd/smart-account';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getBase58Encoder } from '@solana/kit';
import { Keypair } from '@solana/web3.js';

import { checkoutSwapEnabled } from '../account/checkout-swap.config';
import { SettlementMessageMismatchError } from './settlement.errors';

/**
 * Prydd's guard key on every Account's checkout-swap policy.
 *
 * The passkey alone could sell the Account's tokens at any price the route's
 * builder chose, so the policy also needs this key, and this key only ever
 * signs a message the backend priced and pinned itself. It is handed the
 * pinned bytes alongside the transaction and refuses anything else.
 */
@Injectable()
export class CheckoutGuardSigner {
  private readonly keypair: Keypair | null;
  private readonly enabled: boolean;

  constructor(config: ConfigService) {
    this.enabled = checkoutSwapEnabled(config);
    const secret = config.get<string>('CHECKOUT_GUARD_SECRET_KEY');
    this.keypair = secret
      ? Keypair.fromSecretKey(
          Uint8Array.from(getBase58Encoder().encode(secret)),
        )
      : null;
  }

  /**
   * Known whenever the key is configured, even with paying from held tokens
   * switched off: proofs of Payments already made still name it.
   */
  get address(): string | null {
    return this.keypair?.publicKey.toBase58() ?? null;
  }

  signPinned(wireTxBase64: string, pinnedMessageBase64: string): string {
    if (!this.keypair || !this.enabled) {
      throw new Error('paying from held tokens is switched off');
    }
    const tx = readTransaction(Buffer.from(wireTxBase64, 'base64'));
    const message = Buffer.from(tx.message.serialize()).toString('base64');
    if (message !== pinnedMessageBase64) {
      throw new SettlementMessageMismatchError(
        'the guard signs only the message it pinned',
      );
    }
    const required = tx.message.staticAccountKeys.slice(
      0,
      tx.message.header.numRequiredSignatures,
    );
    if (!required.some((key) => key.equals(this.keypair!.publicKey))) {
      throw new SettlementMessageMismatchError(
        'the pinned message does not ask for the guard',
      );
    }
    tx.sign([this.keypair]);
    return Buffer.from(serializePacket(tx)).toString('base64');
  }
}
