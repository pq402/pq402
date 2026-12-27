// Bundles the scanner into .github/actions/solana3-scan/scan.mjs, so the action runs without installing
// anything. With --check, it only fails if the committed file differs from the source.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const file = new URL("../.github/actions/solana3-scan/scan.mjs", import.meta.url);
const sdk = fileURLToPath(new URL("../packages/sdk/", import.meta.url));

// esbuild comes with tsup, which builds the SDK.
const { buildSync } = createRequire(createRequire(`${sdk}package.json`).resolve("tsup"))("esbuild");
const { outputFiles } = buildSync({
  entryPoints: ["src/cli/scan/action.ts"],
  absWorkingDir: sdk,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20.19",
  charset: "utf8",
  legalComments: "none",
  banner: { js: "// Made by scripts/build-scan-action.mjs from packages/sdk/src/cli/scan. Don't edit it here." },
  write: false,
});
const code = outputFiles[0].text;

if (process.argv.includes("--check")) {
  let committed = "";
  try {
    committed = readFileSync(file, "utf8");
  } catch {
    // Reported below, like a file that differs.
  }
  if (committed !== code) {
    console.error("The scan action doesn't match its source. Run `node scripts/build-scan-action.mjs` and commit the result.");
    process.exit(1);
  }
} else {
  writeFileSync(file, code);
  console.log(`${code.length.toLocaleString("en-US")} characters written`);
}
