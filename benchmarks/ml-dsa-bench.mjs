/**
 * Times ML-DSA-44 through @pq402xyz/sdk, and adds up the bytes of a payment.
 *
 *   pnpm install && pnpm --filter @pq402xyz/sdk build
 *   node benchmarks/ml-dsa-bench.mjs            print the tables
 *   node benchmarks/ml-dsa-bench.mjs --write    also replace the tables in benchmarks/README.md
 *   node benchmarks/ml-dsa-bench.mjs --check    short run; fail if the byte budget in the README is wrong (CI)
 *
 * Every sample signs a new random message, because signing time depends on the message.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { performance } from "node:perf_hooks";
import {
  buildDualSignedPaymentMessage,
  deriveMlDsa44Keypair,
  MAX_TX_V2_BYTES,
  parseTransactionV2,
  signerFromKeypair,
  signMlDsa44,
  signTransactionV2Message,
  verifyMlDsa44,
  verifyTypedSignature,
} from "@pq402xyz/sdk";

const check = process.argv.includes("--check");
const write = process.argv.includes("--write");
const SAMPLES = check ? 20 : 2000;
const WARMUP = check ? 5 : 300;
const README = new URL("README.md", import.meta.url);

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

/** Times `run` only. `prepare` makes new input for each sample, outside the clock. */
function measure(name, prepare, run) {
  for (let i = 0; i < WARMUP; i += 1) run(prepare());
  const times = [];
  for (let i = 0; i < SAMPLES; i += 1) {
    const input = prepare();
    const start = performance.now();
    const result = run(input);
    times.push(performance.now() - start);
    assert(result !== false, `${name} returned false`);
  }
  times.sort((a, b) => a - b);
  const at = (q) => times[Math.min(times.length - 1, Math.floor(q * times.length))];
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  return { name, median: at(0.5), mean, p95: at(0.95) };
}

// Fixed, public seeds. Never use them for a real wallet.
const seed = (n) => new Uint8Array(32).fill(n);
const feePayer = signerFromKeypair(deriveMlDsa44Keypair(seed(1)));
const payer = signerFromKeypair(deriveMlDsa44Keypair(seed(2)));
const payment = (payTo) =>
  signTransactionV2Message(
    buildDualSignedPaymentMessage({
      feePayer: feePayer.address,
      payer: payer.address,
      payTo,
      lamports: 1000n,
      recentBlockhash: seed(5),
    }).message,
    [feePayer, payer],
  );

// The byte budget, read from a real signed transaction.
const wire = payment(feePayer.address);
const tx = parseTransactionV2(wire);
assert(wire[0] === 0x82 || tx.message[0] === 0x82, "not a 0x82 transaction");
assert(tx.signatures.length === 2, "expected two signatures");
assert(verifyTypedSignature(tx, 0) && verifyTypedSignature(tx, 1), "a signature is invalid");
const { publicKey, signature } = tx.signatures[0];
const typed = 2 + publicKey.length + signature.length;
assert(2 * typed + tx.message.length === wire.length, "the parts don't add up to the whole");
assert(wire.length <= MAX_TX_V2_BYTES, "over the limit");
const withSeller = payment(seed(7));

const n = (value) => value.toLocaleString("en-US");
const bytes = [
  ["ML-DSA-44 public key", publicKey.length],
  ["ML-DSA-44 signature", signature.length],
  ["Signature scheme and address bump", 2],
  ["One typed signature", typed],
  ["**Both typed signatures**", 2 * typed],
  ["Payment message", tx.message.length],
  ["**Whole transaction**", wire.length],
  ["**Edgenet's limit**", MAX_TX_V2_BYTES],
  ["Left over", MAX_TX_V2_BYTES - wire.length],
  ["Whole transaction, when the seller isn't the facilitator", withSeller.length],
];
const sizeTable = ["| Part | Bytes |", "|---|---:|", ...bytes.map(([name, size]) => `| ${name} | ${n(size)} |`)].join("\n");

// The length of a payment message.
const message = () => new Uint8Array(randomBytes(tx.message.length));
const rows = [
  measure("Sign", message, (m) => signMlDsa44(m, payer.secretKey)),
  measure(
    "Verify",
    () => {
      const m = message();
      return { m, s: signMlDsa44(m, payer.secretKey) };
    },
    ({ m, s }) => verifyMlDsa44(s, m, payer.publicKey),
  ),
];
const ms = (value) => value.toFixed(2);
const timeTable = [
  "| ML-DSA-44 | Median (ms) | Mean (ms) | 95th percentile (ms) |",
  "|---|---:|---:|---:|",
  ...rows.map((r) => `| ${r.name} | ${ms(r.median)} | ${ms(r.mean)} | ${ms(r.p95)} |`),
].join("\n");
const setup = `Measured on ${os.cpus()[0]?.model ?? "an unknown CPU"}, ${os.platform()} ${os.arch()}, Node.js ${process.version}, one thread, ${n(SAMPLES)} samples each after ${n(WARMUP)} warm-up runs, ${new Date().toISOString().slice(0, 10)}.`;

console.log(`${timeTable}\n\n${setup}\n\n${sizeTable}\n`);

/** Splits the README around the block called `name`. */
function around(text, name) {
  const open = `<!-- bench:${name} -->\n`;
  const start = text.indexOf(open);
  const end = text.indexOf(`\n<!-- /bench:${name} -->`);
  assert(start >= 0 && end > start, `benchmarks/README.md has no ${name} block`);
  return [text.slice(0, start + open.length), text.slice(start + open.length, end), text.slice(end)];
}

if (write) {
  let text = readFileSync(README, "utf8");
  for (const [name, content] of [["times", `${timeTable}\n\n${setup}`], ["sizes", sizeTable]]) {
    const [before, , after] = around(text, name);
    text = before + content + after;
  }
  writeFileSync(README, text);
  console.log("benchmarks/README.md updated");
}
if (check) {
  if (around(readFileSync(README, "utf8"), "sizes")[1] !== sizeTable) {
    console.error("The byte budget in benchmarks/README.md is out of date. Run it again with --write.");
    process.exit(1);
  }
  console.log("benchmarks/README.md sizes match");
}
