// Loads the built adapters as an installed package would be, without the network, and checks what npm would pack.
// The Vercel AI SDK needs Node.js 22, so its adapter is left out on older versions.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const folder = new URL("../packages/adapters/", import.meta.url);
const { name, version, exports } = JSON.parse(readFileSync(new URL("package.json", folder), "utf8"));
const node = Number(process.versions.node.split(".")[0]);
const args = { url: "https://other.example/", method: "GET" };
/** How each framework runs its tool. */
const run = {
  "./ai-sdk": ({ tools }) => tools.pay_and_fetch.execute(args, { toolCallId: "1", messages: [] }),
  "./langchain": async ({ tools }) => JSON.parse(await tools[0].invoke(args)),
  "./anthropic": async ({ tools }) => JSON.parse(await tools[0].run(args)),
};
assert.deepEqual(Object.keys(exports).sort(), Object.keys(run).sort());

// The example has the package installed, so this goes through `exports`.
const { resolve } = createRequire(new URL("../examples/agent-frameworks/package.json", import.meta.url));
const paths = Object.keys(exports).filter((path) => path !== "./ai-sdk" || node >= 22);
for (const path of paths) {
  const { createPayTools } = await import(pathToFileURL(resolve(`${name}${path.slice(1)}`)).href);
  const pay = createPayTools({
    allowedOrigins: ["https://shop.example"], maxPerCall: 1n, budget: 1n,
    fetch: () => assert.fail("It requested something"),
  });
  const { outcome, code } = await run[path](pay);
  assert.deepEqual([outcome, code], ["refused", "origin_not_allowed"], path);
}

const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: fileURLToPath(folder), encoding: "utf8" }));
const files = pack.files.map((file) => file.path);
for (const { types, default: code } of Object.values(exports)) for (const file of [types, code]) assert.ok(files.includes(file.slice(2)), file);
assert.deepEqual(files.filter((file) => !/^(dist\/[\w-]+(\.d)?\.[jt]s|package\.json|README\.md|LICENSE)$/.test(file)), []);
console.log(`ok: ${name} ${version}, ${paths.length} of ${Object.keys(exports).length} adapters, ${files.length} files, Node.js ${process.version}`);
