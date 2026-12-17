// Keep wire encoding at checked boundaries. A message alone excludes signature slots.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import ts from "typescript";

function name(expr) {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  if (
    ts.isElementAccessExpression(expr) &&
    ts.isStringLiteral(expr.argumentExpression)
  )
    return expr.argumentExpression.text;
}

export function violations(file, source) {
  const errors = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const kitEncoders = new Set([
    "getBase64EncodedWireTransaction",
    "getTransactionEncoder",
  ]);
  for (const stmt of tree.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    const imports = stmt.importClause?.namedBindings;
    if (imports && ts.isNamedImports(imports)) {
      for (const item of imports.elements)
        if (kitEncoders.has(item.propertyName?.text))
          kitEncoders.add(item.name.text);
    }
  }
  function visit(node, owner) {
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node))
      owner = node.name?.getText(tree);
    if (ts.isCallExpression(node)) {
      const callee = name(node.expression);
      const parent = node.parent;
      const wrapped =
        ts.isCallExpression(parent) &&
        ["checkedPacket", "checkedWire"].includes(name(parent.expression));
      const receiver = node.expression.expression;
      const message =
        receiver &&
        ["message", "messageV0", "rebuilt"].includes(name(receiver));
      const synthetic =
        file === "apps/mobile/utils/verifyTransaction.ts" &&
        owner === "withInstructions";
      // A generated account class encodes account state, never a transaction.
      const accountState =
        receiver &&
        ts.isCallExpression(receiver) &&
        name(receiver.expression) === "fromArgs";
      if (
        callee === "serialize" &&
        receiver &&
        !message &&
        !synthetic &&
        !accountState &&
        !wrapped
      )
        reject(node, "serializePacket or encodePacket");
      if (
        kitEncoders.has(callee) &&
        !wrapped &&
        !(
          file === "apps/backend/src/solana/transaction-packet.ts" &&
          owner === "encodeKitPacket"
        )
      )
        reject(node, "encodeKitPacket or checkedWire");
      if (
        callee === "deserialize" &&
        receiver &&
        name(receiver) === "VersionedTransaction" &&
        file !== "packages/smart-account/src/packet.ts" &&
        // The description parser also reads synthetic, non-broadcast messages.
        !(
          file === "packages/smart-account/src/describe.ts" &&
          owner === "describe"
        )
      )
        reject(node, "readTransaction");
      // SolanaRpc is the base64 adapter. The actual RPC boundaries and
      // standalone scripts must check bytes even for previously signed data.
      const viaAdapter =
        (file.startsWith("apps/backend/src/") &&
          receiver &&
          name(receiver) === "solana") ||
        (file === "apps/backend/src/solana/failover-solana-rpc.ts" &&
          receiver &&
          ["primary", "fallback"].includes(name(receiver))) ||
        (file === "apps/relayer/src/cosign/cosign.service.ts" &&
          receiver &&
          name(receiver) === "rpc");
      if (
        (callee === "sendTransaction" ||
          (callee === "sendRawTransaction" && !viaAdapter)) &&
        !["checkedWire", "checkedPacket", "serializePacket"].includes(
          name(node.arguments[0]?.expression ?? node),
        )
      )
        reject(node, "a checked wire transaction");
    }
    ts.forEachChild(node, (child) => visit(child, owner));
  }
  function reject(node, guard) {
    const line =
      tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
    errors.push(
      `${file}:${line} use ${guard} to enforce the Solana packet limit`,
    );
  }
  visit(tree);
  return errors;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--", "apps", "packages"],
    { encoding: "utf8" },
  ).split("\0");
  const errors = [];
  for (const file of files) {
    if (
      !/\.[cm]?[jt]sx?$/.test(file) ||
      /\.(test|spec|e2e-spec)\.|\/(test|__tests__|vendor|dist)\//.test(file)
    )
      continue;
    const source = readFileSync(file, "utf8");
    if (
      !/serialize|send(?:Raw)?Transaction|getBase64EncodedWireTransaction|getTransactionEncoder/.test(
        source,
      )
    )
      continue;
    errors.push(...violations(file, source));
  }
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
