import { checkedWire } from "./packet";
import { InstructionNotAllowedError } from "./cosign/cosign.errors";
it("checks decoded bytes before signing or forwarding a settlement", () => {
  const full = Buffer.alloc(1232).toString("base64");
  expect(checkedWire(full)).toBe(full);
  expect(() => checkedWire(Buffer.alloc(1233).toString("base64"))).toThrow(
    InstructionNotAllowedError,
  );
});
