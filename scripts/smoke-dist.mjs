// Loads the built package as ESM and CommonJS, and pays the local simulator with the built
// command. Plain JavaScript, so CI can run it on the oldest Node.js the SDK supports.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const esm = await import("@pq402xyz/sdk");
const cjs = createRequire(import.meta.url)("@pq402xyz/sdk");
assert.deepEqual(Object.keys(cjs).sort(), Object.keys(esm).sort(), "ESM and CommonJS exports differ");

for (const sdk of [esm, cjs]) {
  const seed = (n) => new Uint8Array(32).fill(n);
  const feePayer = sdk.signerFromKeypair(sdk.deriveMlDsa44Keypair(seed(1)));
  const payer = sdk.signerFromKeypair(sdk.deriveMlDsa44Keypair(seed(2)));
  const { message } = sdk.buildDualSignedPaymentMessage({
    feePayer: feePayer.address,
    payer: payer.address,
    payTo: feePayer.address,
    lamports: 1000n,
    recentBlockhash: seed(5),
  });
  const wire = sdk.signTransactionV2Message(message, [feePayer, payer]);
  const parsed = sdk.parseTransactionV2(wire);
  assert.equal(wire.length, 7632);
  assert.ok(sdk.verifyTypedSignature(parsed, 0) && sdk.verifyTypedSignature(parsed, 1));
  assert.equal(sdk.computeTransactionId(wire), "0394e583e821b82502eed80d47d37d49e793c8688455239ac29f1ef760b3a061");
}

// The subpaths load the library next to them, in the same module format.
for (const [path, ...names] of [["next", "PQ402OptionsError", "requireReceipt", "withPQ402", "withPaywall"], ["hono", "PQ402OptionsError", "paywall", "pq402Middleware", "requireReceipt"], ["express", "PQ402OptionsError", "paywall", "pq402Middleware", "requireReceipt"], ["react", "Pq402CheckoutButton", "openCheckout"], ["agents", "Pq402AgentError", "createPq402Fetch", "createPq402Tool", "createSpendingPolicy"]]) {
  for (const module of [await import(`@pq402xyz/sdk/${path}`), createRequire(import.meta.url)(`@pq402xyz/sdk/${path}`)]) {
    assert.deepEqual(Object.keys(module).filter((name) => name !== "default" && name !== "module.exports").sort(), names, path);
  }
  for (const extension of [".js", ".cjs"]) {
    const code = readFileSync(new URL(`../packages/sdk/dist/${path}${extension}`, import.meta.url), "utf8");
    // The React button needs nothing from the library.
    assert.ok((path === "react" || code.includes(`./index${extension}`)) && !code.includes("@noble/"), `${path}${extension} carries its own copy of the library`);
  }
}

// Every path in package.json is there. The types of the ES modules come from the CommonJS ones, so both formats have the same.
const { exports: entries } = JSON.parse(readFileSync(new URL("../packages/sdk/package.json", import.meta.url), "utf8"));
for (const { import: module, require: common } of Object.values(entries)) {
  for (const path of [...Object.values(module), ...Object.values(common)]) assert.ok(existsSync(new URL(`../packages/sdk/${path}`, import.meta.url)), `${path} is missing`);
  const name = common.default.replace("./dist/", "./");
  assert.equal(readFileSync(new URL(`../packages/sdk/${module.types}`, import.meta.url), "utf8"), `export * from "${name}";\n`);
}

// TypeScript finds every subpath with "module": "commonjs" too, where versions before 6 don't read `exports`.
const probe = fileURLToPath(new URL("../types-probe.ts", import.meta.url));
const imports = Object.keys(entries).map((path, i) => `import * as m${i} from "@pq402xyz/sdk${path.slice(1)}";\nexport const n${i}: 0 extends 1 & typeof m${i} ? never : object = m${i};`).join("\n");
const options = { module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10, target: ts.ScriptTarget.ES2022, strict: true, noEmit: true, types: ["node"] };
const host = ts.createCompilerHost(options);
const { fileExists, getSourceFile } = host;
host.fileExists = (file) => file === probe || fileExists(file);
host.getSourceFile = (file, ...rest) => (file === probe ? ts.createSourceFile(file, imports, options.target) : getSourceFile(file, ...rest));
const problems = ts.getPreEmitDiagnostics(ts.createProgram([probe], options, host));
assert.deepEqual(problems.map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n")), [], "The types don't compile in a CommonJS project");
// Before 5.7, Uint8Array takes no type argument.
for (const file of readdirSync(new URL("../packages/sdk/dist/", import.meta.url)).filter((name) => /\.d\.c?ts$/.test(name))) {
  assert.ok(!readFileSync(new URL(`../packages/sdk/dist/${file}`, import.meta.url), "utf8").includes("Uint8Array<"), `${file} doesn't compile before TypeScript 5.7`);
}

// The Qavvi module loads without its optional peer, and says what is missing only when it is used.
const alone = mkdtempSync(join(tmpdir(), "pq402-"));
try {
  const names = ["QavviPolicyError", "createQavviBridgeGuard", "createQavviBridgeReview", "createQavviEdgenetGuard", "requireQavvi", "reviewBridgeSolPaymentWithQavvi", "reviewBridgeUsdcPaymentWithQavvi"];
  // The library's own dependencies are there, and @qavvi/capsules isn't.
  mkdirSync(join(alone, "node_modules"));
  symlinkSync(fileURLToPath(new URL("../packages/sdk/node_modules/@noble", import.meta.url)), join(alone, "node_modules/@noble"), "dir");
  writeFileSync(join(alone, "package.json"), '{ "type": "module" }');
  for (const extension of [".js", ".cjs"]) {
    const file = join(alone, `qavvi${extension}`);
    for (const name of ["index", "qavvi"]) copyFileSync(new URL(`../packages/sdk/dist/${name}${extension}`, import.meta.url), join(alone, `${name}${extension}`));
    const module = await import(pathToFileURL(file).href);
    for (const name of names) assert.equal(typeof module[name], "function", name);
    for (const review of [module.reviewBridgeSolPaymentWithQavvi, module.reviewBridgeUsdcPaymentWithQavvi]) {
      await assert.rejects(review({ lamports: 1n, amount: 1n }), /npm install @qavvi\/capsules/);
    }
    await assert.rejects(module.requireQavvi(), /npm install @qavvi\/capsules/);
  }
  assert.deepEqual(Object.keys(await import("@pq402xyz/sdk/qavvi")).sort(), names);
  assert.equal(typeof createRequire(import.meta.url)("@pq402xyz/sdk/qavvi").createQavviBridgeGuard, "function");
} finally {
  rmSync(alone, { recursive: true });
}

// The command, as npm runs it.
const manifest = new URL("../packages/sdk/package.json", import.meta.url);
const { version, bin } = JSON.parse(readFileSync(manifest, "utf8"));
const program = fileURLToPath(new URL(bin.pq402, manifest));
const pq402 = (...args) =>
  execFileSync(process.execPath, [program, ...args], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });

/** Runs `pq402 dev`, pays it, and stops it the way Ctrl+C does. */
async function paySimulator(receipt) {
  const simulator = spawn(process.execPath, [program, "dev", "--port", "0"], {
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 30_000,
    killSignal: "SIGKILL",
  });
  // Whatever fails here, the simulator must not outlive this script.
  const kill = () => simulator.kill("SIGKILL");
  process.once("exit", kill);
  const exited = once(simulator, "exit");
  let origin;
  simulator.stdout.setEncoding("utf8");
  for await (const text of simulator.stdout.iterator({ destroyOnReturn: false })) {
    origin = /http:\/\/localhost:\d+/.exec(text)?.[0];
    if (origin) break;
  }
  assert.ok(origin, "pq402 dev did not start");
  simulator.stdout.resume();

  const paid = JSON.parse(pq402("pay", `${origin}/protected`, "--json", "--receipt", receipt));
  assert.equal(paid.receiptValid, true);
  assert.equal(paid.payment.network, "local-sim");
  const { receiptPublicKey } = JSON.parse(pq402("status", "--json", "--api", `${origin}/api/v1`));
  assert.match(pq402("verify", receipt, "--key", receiptPublicKey), /proves no real payment/);

  simulator.kill("SIGINT");
  assert.deepEqual(await exited, [0, null]);
  process.off("exit", kill);
}

assert.equal(pq402("--version").trim(), version);
const dir = mkdtempSync(join(tmpdir(), "pq402-"));
try {
  const file = join(dir, "key.json");
  assert.equal(JSON.parse(pq402("keygen", "--json", "--out", file)).address, JSON.parse(readFileSync(file, "utf8")).address);
  await paySimulator(join(dir, "receipt.json"));
} finally {
  rmSync(dir, { recursive: true });
}
console.log(`ok: ${Object.keys(esm).length} exports, ESM and CommonJS, pq402 ${version}, Node.js ${process.version}`);
