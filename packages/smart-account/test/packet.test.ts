import { describe, expect, it } from "vitest";
import {
  Keypair,
  PACKET_DATA_SIZE,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  checkedPacket,
  readTransaction,
  serializePacket,
  TransactionSizeError,
} from "../src/packet.js";

describe("Solana wire packet", () => {
  const payer = Keypair.generate();
  const approval = Keypair.generate();
  function packet(bytes: number) {
    const ix = new TransactionInstruction({
      programId: Keypair.generate().publicKey,
      keys: [{ pubkey: approval.publicKey, isSigner: true, isWritable: false }],
      data: Buffer.alloc(bytes),
    });
    return new VersionedTransaction(
      new TransactionMessage({
        payerKey: payer.publicKey,
        recentBlockhash: payer.publicKey.toBase58(),
        instructions: [ix],
      }).compileToV0Message(),
    );
  }
  // Keep the compact data length prefix two bytes in both measurements.
  const payload = 256 + PACKET_DATA_SIZE - packet(256).serialize().length;
  it("allows exactly one full packet before and after both signatures", () => {
    const tx = packet(payload);
    expect(serializePacket(tx)).toHaveLength(1232);
    tx.sign([payer, approval]);
    expect(serializePacket(tx)).toHaveLength(1232);
    expect(readTransaction(serializePacket(tx)).signatures).toHaveLength(2);
  });
  it("counts signatures even when the message itself fits", () => {
    const tx = packet(payload + 1);
    expect(tx.message.serialize().length).toBeLessThan(PACKET_DATA_SIZE);
    expect(() => serializePacket(tx)).toThrow(TransactionSizeError);
    expect(() => readTransaction(tx.serialize())).toThrow(TransactionSizeError);
  });
  it("checks the decoded wire length even when base64 lengths match", () => {
    const full = Buffer.alloc(1232),
      over = Buffer.alloc(1233);
    expect(full.toString("base64").length).toBe(over.toString("base64").length);
    expect(checkedPacket(full)).toBe(full);
    expect(() => checkedPacket(over)).toThrow(TransactionSizeError);
  });
  it("handles a web3 serialization buffer overflow", () => {
    expect(() => serializePacket(packet(3000))).toThrow(TransactionSizeError);
  });
});
