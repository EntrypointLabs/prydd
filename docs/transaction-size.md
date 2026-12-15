# Solana transaction sizes

Measure the complete serialized transaction, including all signature slots. The [Solana packet limit](https://solana.com/docs/core/transactions) is 1,232 bytes. Base64 string lengths and serialized messages alone are unsuitable for this check.

Use readTransaction for incoming web3 transactions, serializePacket for outgoing ones, and checkedPacket for raw bytes. The backend's encodePacket and encodeKitPacket also warn once per builder and size above 1,150 bytes. The standalone relayer uses checkedWire. Check before signing and again before submission.

Run `node --test scripts/check-solana-packets.test.mjs` and `node scripts/check-solana-packets.mjs`. CI scans tracked app and package code for direct SDK calls. This is a syntactic check. Add real builder tests for the largest supported instruction set, including priority fees and every signer. Variable routes still require runtime checks.

## Provisioning

The checkout policy write measures 1,260 bytes with the price instruction and 1,216 without. The compiler tries the priced packet first. Only a leading compute unit price may be removed on overflow. The final message is pinned after compilation. The second packet retains its price.

A shared lookup of the System Program alone costs three extra bytes. Adding the account's settings address brings the priced packet to 1,232 bytes. Looking up all eligible addresses yields 1,201. Both smaller options require account-specific table management and a change to the mobile verifier, which currently rejects lookup tables for settings writes. Keep these measurements in provisioning.service.spec.ts when changing policy encoding.
