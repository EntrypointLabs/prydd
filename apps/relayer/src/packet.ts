import {
  getBase64Encoder,
  type Base64EncodedWireTransaction,
} from "@solana/kit";
import { InstructionNotAllowedError } from "./cosign/cosign.errors";

// The relayer is deployed standalone without web3.js. It accepts legacy and v0 only.
export function checkedWire(wire: string): Base64EncodedWireTransaction {
  if (getBase64Encoder().encode(wire).byteLength > 1232) {
    throw new InstructionNotAllowedError(
      "Transaction exceeds the 1232-byte Solana packet limit",
    );
  }
  return wire as Base64EncodedWireTransaction;
}
