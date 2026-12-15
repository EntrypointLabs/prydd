import { AccountCreationError } from '../account/account.errors';
import { Logger } from '@nestjs/common';
import {
  getBase64EncodedWireTransaction,
  type Transaction as KitTransaction,
} from '@solana/kit';
import {
  checkedPacket,
  serializePacket,
  TransactionSizeError,
} from '@prydd/smart-account';
import {
  ComputeBudgetInstruction,
  ComputeBudgetProgram,
  PACKET_DATA_SIZE,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';

const logger = new Logger('TransactionPacket');
const warned = new Set<string>();

/** Warn once per builder and size per process, without logging the transaction. */
function reportSize(builder: string, bytes: number) {
  if (bytes <= 1150) return;
  const key = `${builder}:${bytes}`;
  if (warned.has(key)) return;
  warned.add(key);
  logger.warn(
    `transaction.near_limit builder=${builder} bytes=${bytes} remaining=${PACKET_DATA_SIZE - bytes}`,
  );
}

export function encodePacket(
  transaction: VersionedTransaction,
  builder: string,
) {
  const wire = serializePacket(transaction);
  reportSize(builder, wire.byteLength);
  return Buffer.from(wire).toString('base64');
}

export function encodeKitPacket(tx: KitTransaction) {
  const encoded = getBase64EncodedWireTransaction(tx);
  const wire = checkedPacket(Buffer.from(encoded, 'base64'));
  reportSize('settlement', wire.byteLength);
  return encoded;
}

/** Only the optional fee instruction can be removed. Sign and pin the same final message. */
export function compilePricedPacket(
  builder: string,
  payerKey: PublicKey,
  recentBlockhash: string,
  priced: TransactionInstruction[],
) {
  const compile = (instructions: TransactionInstruction[]) => {
    const message = new TransactionMessage({
      payerKey,
      recentBlockhash,
      instructions,
    }).compileToV0Message();
    const unsignedTxBase64 = encodePacket(
      new VersionedTransaction(message),
      builder,
    );
    return {
      unsignedTxBase64,
      messageBase64: Buffer.from(message.serialize()).toString('base64'),
    };
  };
  try {
    return compile(priced);
  } catch (error) {
    if (!(error instanceof TransactionSizeError)) throw error;
    const price = priced[0];
    if (
      price?.programId.equals(ComputeBudgetProgram.programId) &&
      ComputeBudgetInstruction.decodeInstructionType(price) ===
        'SetComputeUnitPrice'
    ) {
      try {
        return compile(priced.slice(1));
      } catch (fallbackError) {
        if (!(fallbackError instanceof TransactionSizeError))
          throw fallbackError;
        throw new AccountCreationError(fallbackError.message);
      }
    }
    throw new AccountCreationError(error.message);
  }
}
