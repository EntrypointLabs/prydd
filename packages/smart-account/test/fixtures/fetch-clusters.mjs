/*
 * Pulls the Squads program ELF and its ProgramConfig from both clusters, so a
 * suite can run the same assertions against each build. Mainnet and devnet run
 * different builds of the program.
 *
 *   node test/fixtures/fetch-clusters.mjs
 *
 * Writes test/fixtures/clusters/<cluster>/{program.so,program-config.json}.
 * Override either endpoint with MAINNET_RPC_URL or DEVNET_RPC_URL.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Connection, PublicKey } from "@solana/web3.js";
import { getProgramConfigPda, PROGRAM_ID } from "@sqds/smart-account";

const here = dirname(fileURLToPath(import.meta.url));
const PROGRAM_DATA_HEADER = 45;

const CLUSTERS = {
  mainnet: process.env.MAINNET_RPC_URL ?? "https://api.mainnet-beta.solana.com",
  devnet: process.env.DEVNET_RPC_URL ?? "https://api.devnet.solana.com",
};

for (const [cluster, rpc] of Object.entries(CLUSTERS)) {
  const connection = new Connection(rpc, "confirmed");
  const program = await connection.getAccountInfo(PROGRAM_ID);
  if (!program) throw new Error(`program not found on ${cluster}`);
  const programData = await connection.getAccountInfo(
    new PublicKey(program.data.subarray(4, 36)),
  );
  if (!programData) throw new Error(`program data not found on ${cluster}`);

  const [configPda] = getProgramConfigPda({});
  const config = await connection.getAccountInfo(configPda);
  if (!config) throw new Error(`program config not found on ${cluster}`);

  const out = join(here, "clusters", cluster);
  mkdirSync(out, { recursive: true });
  const elf = programData.data.subarray(PROGRAM_DATA_HEADER);
  writeFileSync(join(out, "program.so"), elf);
  writeFileSync(
    join(out, "program-config.json"),
    JSON.stringify(
      {
        address: configPda.toBase58(),
        owner: config.owner.toBase58(),
        lamports: config.lamports,
        data: config.data.toString("base64"),
      },
      null,
      2,
    ),
  );
  console.log(`${cluster.padEnd(8)} program.so ${elf.length} bytes`);
}
