#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dataPath = resolve(process.argv[2] ?? "");
if (!process.argv[2] || !existsSync(dataPath)) {
  console.error("usage: node scripts/social/bento/render.mjs <days/YYYY-MM-DD.json> [out-dir]");
  process.exit(1);
}

const name = dataPath.split("/").pop().replace(/\.json$/, "");
const outDir = resolve(process.argv[3] ?? join(here, "out"));
mkdirSync(outDir, { recursive: true });

const data = JSON.parse(readFileSync(dataPath, "utf8"));
const template = readFileSync(join(here, "template.html"), "utf8");

// Cloud machines without Chrome can run `npx -y playwright install chromium` first.
function playwrightChromes() {
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return [];
  return readdirSync(cache)
    .filter((d) => d.startsWith("chromium-"))
    .flatMap((d) => [join(cache, d, "chrome-linux64", "chrome"), join(cache, d, "chrome-linux", "chrome")]);
}

const chromeCandidates = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  ...playwrightChromes(),
].filter(Boolean);
const chrome = chromeCandidates.find((p) => existsSync(p));
if (!chrome) {
  console.error("No Chrome or Chromium found; set CHROME_PATH.");
  process.exit(1);
}

const variants = process.env.BENTO_BOTH ? ["bright", "dark"] : [data.variant ?? "bright"];
for (const variant of variants) {
  const outPath = join(outDir, `${name}-${variant}.png`);
  // Written beside the template so relative font and illustration paths resolve.
  const pagePath = join(here, `.render-${name}-${variant}.html`);
  writeFileSync(pagePath, template.replace(
    "<script>",
    `<script>window.__BENTO__ = ${JSON.stringify({ ...data, variant })};</script>\n<script>`,
  ));
  try {
  execFileSync(chrome, [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--allow-file-access-from-files",
    "--force-device-scale-factor=2",
    "--window-size=1100,615",
    "--virtual-time-budget=3000",
    `--screenshot=${outPath}`,
    `file://${pagePath}`,
  ], { stdio: "pipe" });
  } finally {
    rmSync(pagePath, { force: true });
  }
  console.log(outPath);
}
