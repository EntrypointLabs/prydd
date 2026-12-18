import { PACKET_DATA_SIZE, VersionedTransaction } from "@solana/web3.js";

/** Limit applies to the entire legacy or v0 wire transaction, not its message. */
export class TransactionSizeError extends Error {
  constructor(bytes?: number) {
    super(
      `Solana transaction exceeds the ${PACKET_DATA_SIZE}-byte packet limit${bytes === undefined ? "" : ` (${bytes} bytes)`}`,
    );
    this.name = "TransactionSizeError";
  }
}

export function checkedPacket<T extends { readonly byteLength: number }>(
  wire: T,
): T {
  if (wire.byteLength > PACKET_DATA_SIZE)
    throw new TransactionSizeError(wire.byteLength);
  return wire;
}

/** Check before decoding. A decoder can discard trailing bytes. */
export function readTransaction(wire: Uint8Array): VersionedTransaction {
  return VersionedTransaction.deserialize(checkedPacket(wire));
}

/** web3 reserves space for every signature even before the first signer. */
export function serializePacket(tx: { serialize(): Uint8Array }): Uint8Array {
  try {
    return checkedPacket(tx.serialize());
  } catch (error) {
    // A large message can overflow web3's scratch buffer before returning bytes.
    if (error instanceof RangeError) throw new TransactionSizeError();
    throw error;
  }
}
