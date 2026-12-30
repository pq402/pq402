// Checks the size of the built SDK: the npm package, and the library bundled for a browser
// with its dependencies. Run `pnpm --filter @pq402xyz/sdk build` first.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// Budgets in bytes. Linux compresses the package about 1 KB worse than macOS, so they leave room for that. Raise one only for a change that is worth it.
const NPM_PACKAGE_BUDGET = 526_000;
const BROWSER_GZIP_BUDGET = 74_000;

const sdk = fileURLToPath(new URL("../packages/sdk/", import.meta.url));

// esbuild comes with tsup, which builds the SDK.
const tsup = createRequire(`${sdk}package.json`).resolve("tsup");
const { buildSync } = createRequire(tsup)("esbuild");

const [pack] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: sdk, encoding: "utf8" }),
);
if (!pack.files.some((file) => file.path === "dist/index.js")) {
  console.error("dist/index.js is missing. Run `pnpm --filter @pq402xyz/sdk build` first.");
  process.exit(1);
}

// platform "browser" also fails the build if the library imports a Node.js module.
const bundle = buildSync({
  stdin: { contents: 'export * from "./dist/index.js";', resolveDir: sdk },
  bundle: true,
  minify: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  write: false,
});
const minified = bundle.outputFiles[0].contents;

const rows = [
  ["npm package, compressed", pack.size, NPM_PACKAGE_BUDGET],
  ["npm package, unpacked", pack.unpackedSize],
  ["Browser bundle, minified", minified.length],
  ["Browser bundle, minified and gzipped", gzipSync(minified, { level: 9 }).length, BROWSER_GZIP_BUDGET],
];
const n = (value) => (value === undefined ? "" : value.toLocaleString("en-US"));
console.log(`${"".padEnd(38)}${"Bytes".padStart(10)}${"Budget".padStart(10)}`);
for (const [name, bytes, budget] of rows) {
  console.log(`${name.padEnd(38)}${n(bytes).padStart(10)}${n(budget).padStart(10)}`);
}

const over = rows.filter(([, bytes, budget]) => budget !== undefined && bytes > budget);
for (const [name, bytes, budget] of over) console.error(`${name} is ${n(bytes - budget)} bytes over budget.`);
process.exit(over.length > 0 ? 1 : 0);
