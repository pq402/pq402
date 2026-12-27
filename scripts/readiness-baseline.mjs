// Makes apps/web/src/content/readiness-baseline.json, which /readiness lists. It clones each repository, runs the real
// `pq402 scan` on it, and writes down what that said, with the commit and the time. Never edit the file by hand.
// Needs Node.js 24, a built SDK and the network: node scripts/readiness-baseline.mjs
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { toReport } from "../apps/web/src/lib/readiness-report.ts";

const REPOS = [
  "coinbase/x402", "anza-xyz/kit", "solana-foundation/solana-web3.js", "otter-sec/anchor", "helius-labs/helius-sdk",
  "jup-ag/jupiter-quote-api-node", "solana-foundation/kora", "metaplex-foundation/umi", "anza-xyz/wallet-adapter", "pq402/pq402",
];
const run = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, "packages/sdk/package.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "pq402-readiness-"));

try {
  const reports = await Promise.all(REPOS.map(async (repo, index) => {
    const clone = join(work, String(index));
    await run("git", ["clone", "--quiet", "--depth", "1", `https://github.com/${repo}.git`, clone], { env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1", GIT_TERMINAL_PROMPT: "0" } });
    const commitSha = (await run("git", ["-C", clone, "rev-parse", "HEAD"])).stdout.trim();
    const scannedAt = new Date().toISOString();
    const { stdout } = await run(process.execPath, [join(root, "packages/sdk/dist/cli.js"), "scan", clone, "--format", "json"], { maxBuffer: 100_000_000 });
    return toReport(JSON.parse(stdout), { repo, commitSha, scannedAt, engine: version });
  }));
  writeFileSync(join(root, "apps/web/src/content/readiness-baseline.json"), `${JSON.stringify({ engine: version, reports }, null, 1)}\n`);
  for (const { repo, commitSha, score, summary } of reports) console.log(repo, commitSha.slice(0, 7), score, JSON.stringify(summary));
} finally {
  rmSync(work, { recursive: true, force: true });
}
