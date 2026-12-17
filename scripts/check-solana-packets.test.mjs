import { test } from "node:test";
import assert from "node:assert/strict";
import { violations } from "./check-solana-packets.mjs";

const check = (source) => violations("apps/backend/src/example.ts", source);
test("rejects unchecked wire boundaries even in a new builder", () => {
  for (const source of [
    "return new VersionedTransaction(message).serialize()",
    "const wire = tx['serialize']()",
    "const tx = VersionedTransaction.deserialize(wire)",
    "import {getBase64EncodedWireTransaction as encode} from '@solana/kit'; encode(tx)",
    "getTransactionEncoder().encode(tx)",
    "rpc.sendRawTransaction(bytes)",
    "rpc.sendTransaction(signed)",
  ])
    assert.equal(check(source).length, 1, source);
});
test("allows checked packets and message-only serialization for pinning", () => {
  assert.deepEqual(
    check(`
    const tx=readTransaction(bytes);
    const message=tx.message.serialize();
    await rpc.sendRawTransaction(serializePacket(tx));
    return checkedWire(getBase64EncodedWireTransaction(signed));
  `),
    [],
  );
});
test("allows encoding account state to compare with what the chain holds", () => {
  assert.deepEqual(
    check("const [bytes] = accounts.Policy.fromArgs(args).serialize();"),
    [],
  );
  assert.equal(check("tx.serialize()").length, 1);
});
