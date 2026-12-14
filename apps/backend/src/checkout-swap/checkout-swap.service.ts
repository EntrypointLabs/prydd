import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createAssociatedTokenAccountIdempotentInstruction } from '@solana/spl-token';
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
} from '@solana/web3.js';
import {
  ROUTE_TERMS_UNREADABLE,
  TOKEN_PROGRAM_ID,
  VENUE_TAKES_VAULT_SIGNATURE,
  associatedTokenAddress,
  buildCheckoutSwap,
  deriveAccountAddresses,
  derivePolicyAddress,
  minimumAmountOut,
} from '@prydd/smart-account';

import {
  checkoutSwapSeed,
  SQUADS_ACCOUNT_STORE,
  type SquadsAccountStore,
} from '../account/account.interface';
import { publicKeyOfSecret } from '../account/checkout-swap.config';
import { UnknownConsumerError } from '../capability/capability.errors';
import { CheckoutGuardSigner } from '../settlement/checkout-guard.signer';
import { NoSwapRouteError, SwapPriceMovedError } from '../swap/swap.errors';
import {
  SWAP_CHAIN,
  SWAP_PROVIDER,
  type SwapChain,
  type SwapPrice,
  type SwapProvider,
} from '../swap/swap.interface';
import { CheckoutSwapUnavailableError } from './checkout-swap.errors';
import type { RankedOption } from './pay-options';

const USDC_DECIMALS = 6;

/**
 * Wider than a Send's swap: the tokens people pay with are thinner than the
 * pairs people trade, and the price buffer the shopper already holds above
 * the order is what absorbs it.
 */
const SLIPPAGE_BPS = 100;

/** Round trips a shopper waits through before being told to pick another asset. */
const MAX_ATTEMPTS = 6;

/** Overshoot when a quote's floor came in short, so the next one clears it. */
const RESIZE_MARGIN_BPS = 50n;

export interface BuiltCheckoutSwap {
  unsignedTxBase64: string;
  messageBase64: string;
  blockhash: string;
  signerAddress: string;
  payWith: { mint: string; label: string; amountRaw: string; decimals: number };
}

/**
 * Builds the one transaction that pays a merchant from a held token: a
 * Jupiter route into the vault's USDC, then exactly the order's USDC from the
 * vault to Prydd's pool, both under the checkout-swap policy.
 *
 * The route is sized so its guaranteed output covers the order, not its
 * quoted output. A price that drifts inside the slippage then still pays the
 * merchant in full, and whatever the swap returns above the order stays in
 * the shopper's Dollars.
 */
@Injectable()
export class CheckoutSwapService {
  private readonly logger = new Logger(CheckoutSwapService.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(SQUADS_ACCOUNT_STORE) private readonly store: SquadsAccountStore,
    @Inject(SWAP_PROVIDER) private readonly provider: SwapProvider,
    @Inject(SWAP_CHAIN) private readonly chain: SwapChain,
    private readonly guard: CheckoutGuardSigner,
  ) {}

  async build(params: {
    /** Names the Payment, so no two ever share one transaction. */
    reference: string;
    consumerId: string;
    usdcSettlementRaw: string;
    option: RankedOption;
    /** The most the shopper agreed to sell, when they were shown an amount. */
    maxAmountInRaw?: bigint;
  }): Promise<BuiltCheckoutSwap> {
    const { option } = params;
    if (option.verdict !== 'payable' || option.amountNeededRaw === undefined) {
      throw new CheckoutSwapUnavailableError(`${option.mint} cannot pay`);
    }
    const account = await this.store.findByUserId(params.consumerId);
    if (!account) {
      throw new UnknownConsumerError(
        `no Account for consumer ${params.consumerId}`,
      );
    }
    const seed = checkoutSwapSeed(account);
    if (seed === null) {
      throw new CheckoutSwapUnavailableError(
        'this Account cannot pay with other assets',
      );
    }
    const guard = this.guard.address;
    if (!guard) {
      throw new CheckoutSwapUnavailableError('the checkout guard is off');
    }

    const addresses = deriveAccountAddresses(account.settingsSeed);
    const usdcMint = this.config.getOrThrow<string>(
      'EXPO_PUBLIC_USDC_MINT_ADDRESS',
    );
    const usdc = new PublicKey(usdcMint);
    const poolOwner = publicKeyOfSecret(
      this.config,
      'CHECKOUT_SETTLEMENT_OWNER_SECRET_KEY',
    );
    const pool = associatedTokenAddress(poolOwner, usdc, TOKEN_PROGRAM_ID);
    const feePayer = new PublicKey(this.chain.feePayer);
    const [opens, ownTable] = await Promise.all([
      this.opens(addresses.vault, usdc, poolOwner, feePayer),
      this.ownLookupTable(),
    ]);
    const named = namesPayment(params.reference);
    const owed = BigInt(params.usdcSettlementRaw);

    const ceiling =
      params.maxAmountInRaw !== undefined &&
      params.maxAmountInRaw < option.holdingRaw
        ? params.maxAmountInRaw
        : option.holdingRaw;
    let amountIn =
      option.amountNeededRaw > ceiling ? ceiling : option.amountNeededRaw;
    let directOnly = false;
    const avoid = new Set<string>();
    // A refused multi-venue route names every venue it passes through, not
    // the one at fault, so those exclusions are only suspicion. The
    // single-venue search starts clean: there a refusal names its venue
    // exactly, and an innocent venue excluded earlier may be the only pool
    // deep enough to pay from.
    const goDirect = () => {
      directOnly = true;
      avoid.clear();
    };
    let refusal = 'No route for this token';

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      let price: SwapPrice;
      try {
        price = await this.provider.quote({
          inputMint: option.mint,
          outputMint: usdcMint,
          amountInRaw: amountIn.toString(),
          slippageBps: SLIPPAGE_BPS,
          directOnly,
          excludeVenues: [...avoid],
        });
      } catch (err) {
        if (!(err instanceof NoSwapRouteError)) throw err;
        refusal = err.message;
        if (directOnly) break;
        goDirect();
        continue;
      }
      if (price.amountInRaw !== amountIn.toString()) break;

      const floor = minimumAmountOut(
        BigInt(price.amountOutRaw),
        price.slippageBps,
      );
      if (floor < owed) {
        if (amountIn >= ceiling || floor === 0n) {
          refusal =
            ceiling < option.holdingRaw
              ? 'the price moved past the amount the shopper confirmed'
              : 'the holding no longer covers the order';
          break;
        }
        const resized = ceilDiv(
          amountIn * owed * (10_000n + RESIZE_MARGIN_BPS),
          floor * 10_000n,
        );
        amountIn = resized > ceiling ? ceiling : resized;
        continue;
      }

      let instruction: TransactionInstruction;
      let lookupTables: string[];
      try {
        const route = await this.provider.route(price, addresses.vault);
        instruction = buildCheckoutSwap({
          addresses,
          policy: derivePolicyAddress(addresses.settings, seed),
          signers: [new PublicKey(account.primarySigner), new PublicKey(guard)],
          route: route.instruction,
          settlementMint: usdc,
          settlementAccount: pool,
          decimals: USDC_DECIMALS,
          amount: owed,
        });
        lookupTables = route.lookupTables;
      } catch (err) {
        refusal = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `checkout_swap.route_refused direct=${directOnly} venues=${price.venues.join('>') || 'unknown'} reason=${refusal}`,
        );
        const unseen = price.venues.filter((v) => !avoid.has(v));
        if (VENUE_REFUSALS.has(refusal) && unseen.length > 0) {
          unseen.forEach((v) => avoid.add(v));
        } else if (!directOnly) {
          goDirect();
        } else {
          break;
        }
        continue;
      }
      assertFeePayerOutside(instruction, feePayer);

      let tables: AddressLookupTableAccount[];
      try {
        tables = withOwnTable(
          await this.chain.lookupTables(lookupTables),
          ownTable,
        );
        // Measured before the chain is asked to simulate it. A message past
        // the packet size cannot be serialized at all, and web3.js throws a
        // bare RangeError there instead of refusing the route, which would
        // fail the payment rather than fall back to a single-venue route.
        this.chain.draft({
          instructions: [named, ...opens, instruction],
          lookupTables: tables,
        });
      } catch (err) {
        if (!(err instanceof NoSwapRouteError)) throw err;
        refusal = err.message;
        if (directOnly) break;
        goDirect();
        continue;
      }

      try {
        const compiled = await this.chain.compile({
          instructions: [named, ...opens, instruction],
          lookupTables: tables,
        });
        this.logger.log(
          `checkout_swap.built consumer_id=${params.consumerId} in=${option.mint}` +
            ` amount_in=${price.amountInRaw} venues=${price.venues.join('>') || 'unknown'}`,
        );
        return {
          unsignedTxBase64: compiled.unsignedTxBase64,
          messageBase64: compiled.messageBase64,
          blockhash: compiled.blockhash,
          signerAddress: account.primarySigner,
          payWith: {
            mint: option.mint,
            label: option.label,
            amountRaw: price.amountInRaw,
            decimals: option.decimals,
          },
        };
      } catch (err) {
        if (err instanceof SwapPriceMovedError) {
          refusal = err.message;
          continue;
        }
        if (!(err instanceof NoSwapRouteError)) throw err;
        refusal = err.message;
        if (directOnly) break;
        goDirect();
      }
    }
    throw new CheckoutSwapUnavailableError(refusal);
  }

  /**
   * Prydd's own table of the accounts every payment names, when one is
   * configured. A payment never waits on it: without it a route is only
   * larger, so a table that cannot be read is left out.
   */
  private async ownLookupTable(): Promise<AddressLookupTableAccount | null> {
    const address = this.config.get<string>('CHECKOUT_LOOKUP_TABLE_ADDRESS');
    if (!address) return null;
    try {
      const [table] = await this.chain.lookupTables([address]);
      if (table?.isActive()) return table;
      this.logger.warn(
        `checkout_swap.lookup_table_inactive address=${address}`,
      );
      return null;
    } catch (err) {
      this.logger.warn(
        `checkout_swap.lookup_table_unreadable address=${address} reason=${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * The vault's USDC account and the pool's, opened by the fee payer when
   * missing. Outside the policy call: the policy admits only the route and
   * the transfer, and opening an account moves nobody's money.
   */
  private async opens(
    vault: PublicKey,
    usdc: PublicKey,
    poolOwner: PublicKey,
    feePayer: PublicKey,
  ): Promise<TransactionInstruction[]> {
    const pool = associatedTokenAddress(poolOwner, usdc, TOKEN_PROGRAM_ID);
    const vaultUsdc = associatedTokenAddress(vault, usdc, TOKEN_PROGRAM_ID);
    const [vaultUsdcExists, poolExists] = await this.chain.exists([
      vaultUsdc,
      pool,
    ]);
    const opens: TransactionInstruction[] = [];
    if (!vaultUsdcExists) {
      opens.push(
        createAssociatedTokenAccountIdempotentInstruction(
          feePayer,
          vaultUsdc,
          vault,
          usdc,
          TOKEN_PROGRAM_ID,
        ),
      );
    }
    if (!poolExists) {
      opens.push(
        createAssociatedTokenAccountIdempotentInstruction(
          feePayer,
          pool,
          poolOwner,
          usdc,
          TOKEN_PROGRAM_ID,
        ),
      );
    }
    return opens;
  }
}

/**
 * Prydd's table goes last, so it supplies only what the route's own tables
 * lack and is left off the message when they already cover everything.
 */
function withOwnTable(
  routeTables: AddressLookupTableAccount[],
  ownTable: AddressLookupTableAccount | null,
): AddressLookupTableAccount[] {
  if (!ownTable) return routeTables;
  return [...routeTables.filter((t) => !t.key.equals(ownTable.key)), ownTable];
}

/** Refusals about the venues on a route, so a route around them may pass. */
const VENUE_REFUSALS = new Set([
  VENUE_TAKES_VAULT_SIGNATURE,
  ROUTE_TERMS_UNREADABLE,
]);

/**
 * The fee payer signs every Checkout transaction, so it must never be an
 * account the policy call touches: a route that named it could spend from it
 * under a signature it gave only for fees.
 */
function assertFeePayerOutside(
  instruction: TransactionInstruction,
  feePayer: PublicKey,
): void {
  if (instruction.keys.some((key) => key.pubkey.equals(feePayer))) {
    throw new CheckoutSwapUnavailableError('the route touches the fee payer');
  }
}

const SET_LOADED_ACCOUNTS_DATA_SIZE_LIMIT = 4;
/** The most account data a transaction may load, and what it gets unasked. */
const MAX_LOADED_ACCOUNTS_DATA_SIZE = 64 * 1024 * 1024;

/**
 * Binds a Payment's reference into its transaction. Every swap pays the same
 * pool, so two like Payments under one blockhash would otherwise be the same
 * transaction, with one signature between them.
 *
 * Solana lowers any limit above the maximum to the maximum, so the digest
 * changes the bytes and nothing else. A memo would name the Payment outright,
 * but costs some fifty more bytes than this of a packet routes often fill.
 */
function namesPayment(reference: string): TransactionInstruction {
  const digest = createHash('sha256').update(reference).digest().readUInt32LE();
  const room = 0xffffffff - MAX_LOADED_ACCOUNTS_DATA_SIZE;
  const data = Buffer.alloc(5);
  data.writeUInt8(SET_LOADED_ACCOUNTS_DATA_SIZE_LIMIT, 0);
  data.writeUInt32LE(MAX_LOADED_ACCOUNTS_DATA_SIZE + (digest % room), 1);
  return new TransactionInstruction({
    programId: ComputeBudgetProgram.programId,
    keys: [],
    data,
  });
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}
