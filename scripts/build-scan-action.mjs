// Bundles the scanner into .github/actions/solana3-scan/scan.mjs, so the action runs without installing
// anything, and into the thread that pq402.com scans in. With --check, it only fails if a committed file
// differs from the source.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const sdk = fileURLToPath(new URL("../packages/sdk/", import.meta.url));

// esbuild comes with tsup, which builds the SDK.
const { buildSync } = createRequire(createRequire(`${sdk}package.json`).resolve("tsup"))("esbuild");
const bundle = (entry, format) =>
  buildSync({
    entryPoints: [`src/cli/scan/${entry}.ts`],
    absWorkingDir: sdk,
    bundle: true,
    format,
    platform: "node",
    target: "node20.19",
    charset: "utf8",
    legalComments: "none",
    banner: { js: "// Made by scripts/build-scan-action.mjs from packages/sdk/src/cli/scan. Don't edit it here." },
    write: false,
  }).outputFiles[0].text;

const outputs = {
  "../.github/actions/solana3-scan/scan.mjs": bundle("action", "esm"),
  // A string, because a bundler can't lose the file of a thread that has none.
  "../apps/web/src/content/readiness-worker.json": `${JSON.stringify({ source: bundle("worker", "cjs") })}\n`,
};

for (const [path, code] of Object.entries(outputs)) {
  const file = new URL(path, import.meta.url);
  if (process.argv.includes("--check")) {
    let committed = "";
    try {
      committed = readFileSync(file, "utf8");
    } catch {
      // Reported below, like a file that differs.
    }
    if (committed !== code) {
      console.error(`${path.slice(3)} doesn't match its source. Run \`node scripts/build-scan-action.mjs\` and commit the result.`);
      process.exitCode = 1;
    }
  } else {
    writeFileSync(file, code);
    console.log(`${path.slice(3)}: ${code.length.toLocaleString("en-US")} characters written`);
  }
}
