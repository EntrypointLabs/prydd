import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import {
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  buildAuthorizeNonce,
  buildCloseNonce,
  buildCreateNonceAccount,
  NONCE_ACCOUNT_SPACE,
  readNonce,
  readTransaction,
  serializePacket,
  wrapWithNonce,
} from '@prydd/smart-account';

import {
  SETTLEMENT_AUTHORITY_SIGNER,
  type SettlementAuthoritySigner,
} from '../settlement/settlement-authority.interface';
import { withPriorityFee } from '../solana/priority-fee';
import {
  compilePricedPacket,
  encodePacket,
} from '../solana/transaction-packet';
import type {
  OpenedNonce,
  ScheduledChain,
  SendOutcome,
} from './scheduled.interface';

/** Each nonce adds a signature and two instructions; four fit with room. */
const NONCES_PER_TRANSACTION = 4;
/** Hand-overs are one small instruction each. */
const HAND_OVERS_PER_TRANSACTION = 10;

@Injectable()
export class Web3ScheduledChain implements ScheduledChain, OnModuleInit {
  private readonly logger = new Logger(Web3ScheduledChain.name);
  private rpc!: Connection;

  constructor(
    private readonly config: ConfigService,
    @Inject(SETTLEMENT_AUTHORITY_SIGNER)
    private readonly authority: SettlementAuthoritySigner,
  ) {}

  onModuleInit(): void {
    this.rpc = new Connection(
      this.config.getOrThrow<string>('HELIUS_RPC_URL'),
      'confirmed',
    );
  }

  get feePayer(): string {
    return this.authority.address;
  }

  private get payer(): PublicKey {
    return new PublicKey(this.authority.address);
  }

  async openNonces(count: number): Promise<OpenedNonce[]> {
    const rent =
      await this.rpc.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_SPACE);
    const keys = Array.from({ length: count }, () => Keypair.generate());
    const batches: Keypair[][] = [];
    for (let i = 0; i < keys.length; i += NONCES_PER_TRANSACTION) {
      batches.push(keys.slice(i, i + NONCES_PER_TRANSACTION));
    }
    await Promise.all(
      batches.map((batch) =>
        this.sendAsFeePayer(
          batch.flatMap((nonce) =>
            buildCreateNonceAccount({
              payer: this.payer,
              nonce: nonce.publicKey,
              authority: this.payer,
              lamports: rent,
            }),
          ),
          batch,
        ),
      ),
    );

    const infos = await this.rpc.getMultipleAccountsInfo(
      keys.map((k) => k.publicKey),
      'confirmed',
    );
    return keys.map((key, i) => {
      const state = infos[i] ? readNonce(infos[i].data) : null;
      if (!state) {
        throw new Error(`nonce ${key.publicKey.toBase58()} did not open`);
      }
      return { address: key.publicKey.toBase58(), value: state.value };
    });
  }

  async handOver(nonces: string[], primarySigner: string): Promise<void> {
    const primary = new PublicKey(primarySigner);
    const batches: string[][] = [];
    for (let i = 0; i < nonces.length; i += HAND_OVERS_PER_TRANSACTION) {
      batches.push(nonces.slice(i, i + HAND_OVERS_PER_TRANSACTION));
    }
    await Promise.all(
      batches.map((batch) =>
        this.sendAsFeePayer(
          batch.map((nonce) =>
            buildAuthorizeNonce({
              nonce: new PublicKey(nonce),
              authority: this.payer,
              newAuthority: primary,
            }),
          ),
          [],
        ),
      ),
    );
  }

  async compileOnNonce(params: {
    instructions: TransactionInstruction[];
    nonce: OpenedNonce;
    primarySigner: string;
  }): Promise<{ unsignedTxBase64: string; messageBase64: string }> {
    // The price is fixed now, for a transaction that runs later. It is the
    // fee payer's money either way, and a price too low only risks a slow
    // landing, which a scheduled payment can absorb.
    const priced = await withPriorityFee(
      this.rpc,
      this.config,
      this.payer,
      params.instructions,
    );
    const instructions = wrapWithNonce({
      nonce: new PublicKey(params.nonce.address),
      authority: new PublicKey(params.primarySigner),
      reclaimer: this.payer,
      inner: priced,
    });
    const message = new TransactionMessage({
      payerKey: this.payer,
      recentBlockhash: params.nonce.value,
      instructions,
    }).compileToV0Message();
    return {
      unsignedTxBase64: encodePacket(
        new VersionedTransaction(message),
        'scheduled',
      ),
      messageBase64: Buffer.from(message.serialize()).toString('base64'),
    };
  }

  async prepareClose(
    nonce: string,
    primarySigner: string,
  ): Promise<{ unsignedTxBase64: string; messageBase64: string } | null> {
    const address = new PublicKey(nonce);
    const info = await this.rpc.getAccountInfo(address, 'confirmed');
    const state = info ? readNonce(info.data) : null;
    if (
      !info ||
      !state ||
      !state.authority.equals(new PublicKey(primarySigner))
    )
      return null;
    const { blockhash } = await this.rpc.getLatestBlockhash('confirmed');
    return compilePricedPacket('scheduled-cancel', this.payer, blockhash, [
      buildCloseNonce({
        nonce: address,
        authority: state.authority,
        to: this.payer,
        lamports: info.lamports,
      }),
    ]);
  }

  async reclaim(nonce: string): Promise<boolean> {
    const address = new PublicKey(nonce);
    const info = await this.rpc.getAccountInfo(address, 'confirmed');
    const state = info ? readNonce(info.data) : null;
    if (!info || !state || !state.authority.equals(this.payer)) return false;
    await this.sendAsFeePayer(
      [
        buildCloseNonce({
          nonce: address,
          authority: this.payer,
          to: this.payer,
          lamports: info.lamports,
        }),
      ],
      [],
    );
    return true;
  }

  async send(signedTxBase64: string): Promise<SendOutcome> {
    const complete = await this.authority.signTransaction!(signedTxBase64);
    const tx = readTransaction(Buffer.from(complete, 'base64'));
    const simulated = await this.rpc.simulateTransaction(tx, {
      sigVerify: true,
      commitment: 'confirmed',
    });
    if (simulated.value.err !== null) {
      const logs = (simulated.value.logs ?? []).join('\n');
      this.logger.warn(
        `scheduled.simulation_refused err=${JSON.stringify(simulated.value.err)}`,
      );
      return {
        kind: 'refused',
        reason: /insufficient (funds|lamports)/i.test(logs)
          ? 'insufficient_balance'
          : 'refused',
      };
    }
    const signature = await this.rpc.sendRawTransaction(serializePacket(tx), {
      skipPreflight: true,
    });
    return { kind: 'sent', signature };
  }

  async ensureFeeAccount(mint: string): Promise<void> {
    const mintKey = new PublicKey(mint);
    const info = await this.rpc.getAccountInfo(mintKey, 'confirmed');
    if (!info) throw new Error(`mint ${mint} does not exist`);
    const ata = getAssociatedTokenAddressSync(
      mintKey,
      this.payer,
      false,
      info.owner,
    );
    if (await this.rpc.getAccountInfo(ata, 'confirmed')) return;
    await this.sendAsFeePayer(
      [
        createAssociatedTokenAccountIdempotentInstruction(
          this.payer,
          ata,
          this.payer,
          mintKey,
          info.owner,
        ),
      ],
      [],
    );
  }

  /** Signed by the fee payer and any throwaway keys, sent, and confirmed. */
  private async sendAsFeePayer(
    instructions: TransactionInstruction[],
    extraSigners: Keypair[],
  ): Promise<string> {
    const { blockhash, lastValidBlockHeight } =
      await this.rpc.getLatestBlockhash('confirmed');
    const priced = await withPriorityFee(
      this.rpc,
      this.config,
      this.payer,
      instructions,
    );
    const tx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: this.payer,
        recentBlockhash: blockhash,
        instructions: priced,
      }).compileToV0Message(),
    );
    if (extraSigners.length) tx.sign(extraSigners);
    const signature = await this.authority.signAndSend(
      Buffer.from(serializePacket(tx)).toString('base64'),
    );
    const confirmed = await this.rpc.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      'confirmed',
    );
    if (confirmed.value.err) {
      throw new Error(
        `fee payer transaction ${signature} failed: ${JSON.stringify(confirmed.value.err)}`,
      );
    }
    this.logger.log(`scheduled.fee_payer_tx signature=${signature}`);
    return signature;
  }
}
