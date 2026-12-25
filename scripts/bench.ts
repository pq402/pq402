/**
 * Measures ML-DSA latency and TransactionV2 sizes on this computer.
 *
 *   pnpm bench                 print the tables
 *   pnpm bench --write         also replace the tables in README.md
 *   pnpm bench --check         short run; fail if the sizes in README.md are wrong (CI)
 *
 * Signing repeats an internal loop until it finds a valid signature, so its time
 * varies from message to message. Every sample uses a new random message, and
 * signing is randomized, as it is in the SDK.
 */
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { randomBytes } from "node:crypto";
import { ml_dsa44, ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  base58Encode,
  bytesToBase64,
  buildDualSignedPaymentMessage,
  createPaymentPayload,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  NETWORK_EDGENET_PQ,
  parseTransactionV2,
  signDeliveryReceipt,
  signerFromKeypair,
  signTransactionV2Message,
  verifyTypedSignature,
} from "@pq402xyz/sdk";

const write = process.argv.includes("--write");
const check = process.argv.includes("--check");
const SAMPLES = check ? 20 : 2000;
const WARMUP = check ? 5 : 300;
const README = new URL("../README.md", import.meta.url);

type Row = { name: string; median: number; mean: number; p95: number };

/** Times `run` only; `prepare` makes fresh input for each sample outside the clock. */
function measure<T>(name: string, prepare: () => T, run: (input: T) => unknown): Row {
  for (let i = 0; i < WARMUP; i += 1) run(prepare());
  const times: number[] = [];
  for (let i = 0; i < SAMPLES; i += 1) {
    const input = prepare();
    const start = performance.now();
    const result = run(input);
    times.push(performance.now() - start);
    if (result === false) throw new Error(`${name} returned false`);
  }
  times.sort((a, b) => a - b);
  const at = (q: number) => times[Math.min(times.length - 1, Math.floor(q * times.length))]!;
  return { name, median: at(0.5), mean: times.reduce((a, b) => a + b, 0) / times.length, p95: at(0.95) };
}

const rows: Row[] = [];
for (const [label, scheme] of [["ML-DSA-44", ml_dsa44], ["ML-DSA-65", ml_dsa65]] as const) {
  const keys = scheme.keygen(randomBytes(32));
  // 164 bytes: the size of a PQ402 payment message.
  const message = () => new Uint8Array(randomBytes(164));
  rows.push(measure(`${label} keygen`, () => new Uint8Array(randomBytes(32)), (seed) => scheme.keygen(seed)));
  rows.push(measure(`${label} sign`, message, (m) => scheme.sign(m, keys.secretKey)));
  rows.push(
    measure(
      `${label} verify`,
      () => {
        const m = message();
        return { m, signature: scheme.sign(m, keys.secretKey) };
      },
      ({ m, signature }) => scheme.verify(signature, m, keys.publicKey),
    ),
  );
}

const fill = (n: number) => new Uint8Array(32).fill(n);
const feePayer = signerFromKeypair(deriveMlDsa44Keypair(fill(1)));
const payer = signerFromKeypair(deriveMlDsa44Keypair(fill(2)));
function payment(payTo: Uint8Array, blockhash: Uint8Array = fill(5)) {
  return buildDualSignedPaymentMessage({
    feePayer: feePayer.address,
    payer: payer.address,
    payTo,
    lamports: 1000n,
    recentBlockhash: blockhash,
  }).message;
}
rows.push(
  measure(
    "TransactionV2: parse and verify both signatures",
    () => signTransactionV2Message(payment(feePayer.address, new Uint8Array(randomBytes(32))), [feePayer, payer]),
    (wire) => {
      const parsed = parseTransactionV2(wire);
      return verifyTypedSignature(parsed, 0) && verifyTypedSignature(parsed, 1);
    },
  ),
);

// Sizes come from real serialized objects, not from constants.
const toFacilitator = signTransactionV2Message(payment(feePayer.address), [feePayer, payer]);
const toSeller = signTransactionV2Message(payment(fill(7)), [feePayer, payer]);
const parsed = parseTransactionV2(toSeller);
const typed = 2 + parsed.signatures[0]!.publicKey!.length + parsed.signatures[0]!.signature.length;
const requirements = {
  scheme: "exact",
  network: NETWORK_EDGENET_PQ,
  amount: "1000",
  asset: "SOL",
  payTo: base58Encode(fill(7)),
  maxTimeoutSeconds: 60,
  extra: {
    feePayer: base58Encode(feePayer.address),
    feePayerPublicKey: bytesToBase64(feePayer.publicKey),
    feePayerBump: feePayer.bump,
    recentBlockhash: base58Encode(fill(5)),
  },
};
const paymentPayload = await createPaymentPayload({
  required: { x402Version: 2, resource: { url: "https://example.com/report" }, accepts: [requirements] },
  requirements,
  keys: { agent: payer },
});
const receipt = signDeliveryReceipt(
  {
    mode: NETWORK_EDGENET_PQ,
    network: NETWORK_EDGENET_PQ,
    transaction: "0".repeat(64),
    payer: base58Encode(payer.address),
    payTo: requirements.payTo,
    amount: "1000",
    asset: "SOL",
    resource: "https://example.com/report",
    settledAt: "2026-12-25T00:00:00.000Z",
  },
  deriveMlDsa65Keypair(fill(3)),
);

const sizes: [string, number][] = [
  ["ML-DSA-44 typed signature (scheme, bump, key, signature)", typed],
  ["Two typed signatures", 2 * typed],
  ["Payment message, facilitator is the recipient", toFacilitator.length - 2 * typed],
  ["Payment message, separate recipient", parsed.message.length],
  ["**Whole transaction, facilitator is the recipient**", toFacilitator.length],
  ["**Whole transaction, separate recipient**", toSeller.length],
  ["The same transaction in base64", bytesToBase64(toSeller).length],
  ["Example payment request body (JSON)", JSON.stringify({ paymentPayload }).length],
  ["The same payment as a base64 header", encodeHeaderJson(paymentPayload).length],
  ["Example receipt header (base64)", encodeHeaderJson(receipt).length],
];

const n = (value: number) => value.toLocaleString("en-US");
const ms = (value: number) => value.toFixed(2);
const sizeTable = ["| Object | Bytes |", "|---|---:|", ...sizes.map(([name, bytes]) => `| ${name} | ${n(bytes)} |`)].join("\n");
const timeTable = [
  "| Operation | Median (ms) | Mean (ms) | 95th percentile (ms) | Per second |",
  "|---|---:|---:|---:|---:|",
  ...rows.map((r) => `| ${r.name} | ${ms(r.median)} | ${ms(r.mean)} | ${ms(r.p95)} | ${n(Math.round(1000 / r.mean))} |`),
].join("\n");
const setup = `${os.cpus()[0]?.model ?? "Unknown CPU"}, ${os.platform()} ${os.arch()}, Node.js ${process.version}, one thread, ${n(SAMPLES)} samples each after ${n(WARMUP)} warm-up runs, ${new Date().toISOString().slice(0, 10)}`;

console.log(`${setup}\n\n${timeTable}\n\n${sizeTable}\n`);

function block(name: string, text: string, content?: string): string {
  const [open, close] = [`<!-- bench:${name} -->`, `<!-- /bench:${name} -->`];
  const start = text.indexOf(open), end = text.indexOf(close);
  if (start < 0 || end < 0) throw new Error(`README.md has no ${open} block`);
  if (content === undefined) return text.slice(start + open.length, end).trim();
  return `${text.slice(0, start + open.length)}\n${content}\n${text.slice(end)}`;
}

if (write) {
  let text = readFileSync(README, "utf8");
  text = block("times", text, `${timeTable}\n\nMeasured on ${setup}.`);
  text = block("sizes", text, sizeTable);
  writeFileSync(README, text);
  console.log("README.md updated");
}
if (check) {
  if (block("sizes", readFileSync(README, "utf8")) !== sizeTable) {
    console.error("The sizes in README.md are out of date. Run `pnpm bench --write`.");
    process.exit(1);
  }
  console.log("README.md sizes match");
}
