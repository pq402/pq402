import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as sdk from "@pq402xyz/sdk";
import { ed25519 } from "@noble/curves/ed25519.js";
import { run } from "../scripts/mainnet-bridge-smoke.mjs";
import { FakeMainnet } from "../packages/sdk/test/fake-mainnet.js";
import { fill } from "./support.js";

const address = (n: number) => sdk.base58Encode(ed25519.getPublicKey(fill(n)));
const [payer, recipient] = [address(21), address(22)];
const FEE = 6_000n;
const keypair = sdk.deriveMlDsa44Keypair(fill(1));
const keys: sdk.FacilitatorKeys = {
  mldsa44: { ...sdk.signerFromKeypair(keypair), keypair },
  mldsa65: sdk.deriveMlDsa65Keypair(fill(3)),
  ephemeral: false,
};

let dir: string;
let chain: FakeMainnet;
let output: string;
let settles: number;
let feed: string[];
/** Replaces an answer of pq402.com, by path. Undefined lets the real facilitator code answer. */
let intercept: (path: string) => Response | undefined;
let facilitator: sdk.Facilitator;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pq402-smoke-"));
  chain = new FakeMainnet();
  chain.sol.set(payer, 50_000_000n);
  chain.sol.set(recipient, 10_000_000n);
  output = "";
  settles = 0;
  feed = [];
  intercept = () => undefined;
  facilitator = sdk.createFacilitator({ keys, mainnetRpc: new sdk.MainnetRpc({ url: chain.url, fetch: chain.fetch, pollMs: 1 }), store: new sdk.MemoryPaymentStore(), autoAirdrop: false });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(input);
  if (url.host !== "pq402.com") {
    const { method } = JSON.parse(String(init!.body)) as { method: string };
    const wire = { getBalance: (p: unknown[]) => ({ value: Number(chain.sol.get(p[0] as string) ?? 0n) }), getMinimumBalanceForRentExemption: () => 890_880, getFeeForMessage: () => ({ value: Number(FEE) }), simulateTransaction: () => ({ value: { err: null } }) }[method];
    if (!wire) return chain.fetch(input, init);
    chain.calls.push(method);
    return Response.json({ result: wire((JSON.parse(String(init!.body)) as { params: unknown[] }).params) });
  }
  const path = url.pathname.replace("/api/v1", "");
  if (path === "/settle") settles += 1;
  const replaced = intercept(path);
  if (replaced) return replaced;
  if (path === "/status") return Response.json({ receiptPublicKey: sdk.bytesToBase64(keys.mldsa65.publicKey), modes: ["solana-mainnet-bridge"], replayProtection: { ready: true } });
  if (path === "/feed") return Response.json({ items: feed.map((id) => ({ id, mode: "solana-mainnet-bridge" })) });
  if (path !== "/settle") throw new Error(`Unexpected request to ${path}`);
  const result = await facilitator.settle(JSON.parse(String(init!.body)) as sdk.FacilitatorRequest);
  if (result.success) feed.push(result.transaction);
  return Response.json(result, { status: result.success ? 200 : 400 });
}) as typeof fetch;

const pinned = { ...sdk, HOSTED_RECEIPT_KEY: sdk.receiptKeyFingerprint(keys.mldsa65.publicKey) };
const secret = sdk.base58Encode(fill(21));
const base = { PQ402_MAINNET_KEYPAIR: secret, PQ402_SMOKE_RECIPIENT: recipient };
const start = (argv: string[] = [], env: Record<string, string> = base, using: object = pinned) =>
  run({ argv, env, sdk: using, dir, fetch: fakeFetch, print: (text: string) => (output += `${text}\n`), pollMs: 0 });
const sent = () => chain.calls.filter((name) => name === "sendTransaction").length;
const signature = () => /solscan\.io\/tx\/(\w+)/.exec(output)![1]!;

it("a dry run shows everything, and signs and sends nothing", async () => {
  expect(await start()).toBe(0);
  for (const text of [payer, recipient, "0.0005 SOL", "Network fee 0.000006 SOL", "Balance     0.05 SOL", "Solana Mainnet", sdk.BRIDGE_NOTICE]) expect(output).toContain(text);
  expect([sent(), settles, readdirSync(dir)]).toEqual([0, 0, []]);
});

it("--send pays once, shows the link before it sends, checks the receipt and finds the feed row", async () => {
  chain.before = (method) => {
    if (method === "sendTransaction") expect(output).toContain("https://solscan.io/tx/");
  };
  expect(await start(["--send"])).toBe(0);
  expect([sent(), settles]).toEqual([1, 1]);
  expect(chain.sol.get(recipient)).toBe(10_500_000n);
  expect(chain.landed.has(signature())).toBe(true);
  expect(output).toContain("valid ML-DSA-65 signature");
  expect(output).toContain("Feed        listed");
  const path = join(dir, `${signature()}.json`);
  expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ state: "settled", receipt: { fields: { payTo: recipient, amount: "500000" } } });
  expect(statSync(path).mode & 0o777).toBe(0o600);
  // A finished payment doesn't block the next one.
  expect(await start(["--send"])).toBe(0);
  expect(sent()).toBe(2);
});

it("never prints or saves the key, in either format", async () => {
  const pair = [...fill(21), ...ed25519.getPublicKey(fill(21))];
  expect(await start(["--send"], { ...base, PQ402_MAINNET_KEYPAIR: JSON.stringify(pair) })).toBe(0);
  expect(await start([], { ...base, PQ402_MAINNET_KEYPAIR: `${secret}0` })).toBe(1);
  expect(await start([secret])).toBe(1);
  const saved = readdirSync(dir).map((name) => readFileSync(join(dir, name), "utf8")).join();
  for (const text of [secret, pair.join(","), pair.slice(0, 32).join(",")]) expect(output + saved).not.toContain(text);
});

it.each([
  ["a price above the limit", { ...base, PQ402_SMOKE_LAMPORTS: "5000001" }, "hard limit"],
  ["an amount that isn't a number", { ...base, PQ402_SMOKE_LAMPORTS: "0.0005" }, "whole number"],
  ["no key", { PQ402_SMOKE_RECIPIENT: recipient }, "Set PQ402_MAINNET_KEYPAIR"],
  ["no recipient", { PQ402_MAINNET_KEYPAIR: secret }, "Set PQ402_SMOKE_RECIPIENT"],
  ["a payment to itself", { ...base, PQ402_SMOKE_RECIPIENT: payer }, "is the paying wallet"],
  ["a program address", { ...base, PQ402_SMOKE_RECIPIENT: sdk.usdcAccount(recipient) }, "ordinary Mainnet wallet"],
])("refuses %s before it contacts anyone", async (_name, env, message) => {
  expect(await start(["--send"], env)).toBe(1);
  expect(output).toContain(message);
  expect(chain.calls).toEqual([]);
});

it("refuses balances that Mainnet's rent rule would reject", async () => {
  chain.sol.set(payer, 1_000_000n);
  chain.sol.delete(recipient);
  expect(await start(["--send"])).toBe(1);
  expect(output).toContain("The payer would keep");
  expect(output).toContain("The recipient would hold");
  chain.sol.set(payer, 0n);
  expect(await start()).toBe(1);
  expect(output).toContain("The payer has 0.0 SOL");
  expect(sent()).toBe(0);
});

it("refuses another receipt key, another network and a facilitator without Bridge Mode", async () => {
  expect(await start(["--send"], base, sdk)).toBe(1);
  expect(output).toContain("another receipt key");
  chain.genesis = "devnet";
  expect(await start(["--send"])).toBe(1);
  expect(output).toContain("not on Solana Mainnet");
  chain.genesis = new FakeMainnet().genesis;
  intercept = (path) => (path === "/status" ? Response.json({ receiptPublicKey: sdk.bytesToBase64(keys.mldsa65.publicKey), modes: [] }) : undefined);
  expect(await start(["--send"])).toBe(1);
  expect(output).toContain("can't check Mainnet payments");
  expect(sent()).toBe(0);
});

it("after a lost answer, blocks a new payment until --resume settles the first one", async () => {
  intercept = (path) => (path === "/settle" ? new Response("busy", { status: 502 }) : undefined);
  expect(await start(["--send"])).toBe(2);
  expect(output).toContain("Don't pay again");
  const first = signature();
  expect(await start(["--send"])).toBe(2);
  expect(output).toContain("no new one was sent");
  expect(sent()).toBe(1);
  intercept = () => undefined;
  // Needs no key.
  expect(await start(["--resume", first], {})).toBe(0);
  expect(sent()).toBe(1);
  expect(chain.sol.get(recipient)).toBe(10_500_000n);
});

it("--resume says when a payment never landed, and says nothing is known while it could", async () => {
  intercept = (path) => (path === "/settle" ? new Response("busy", { status: 502 }) : undefined);
  await start(["--send"]);
  const first = signature();
  const landed = chain.landed.get(first)!;
  chain.landed.delete(first);
  expect(await start(["--resume", first], {})).toBe(2);
  expect(output).toContain("outcome is unknown");
  chain.height = 1_000;
  expect(await start(["--resume", first], {})).toBe(1);
  expect(output).toContain("Not paid. The transfer didn't land");
  expect(settles).toBe(1);
  chain.landed.set(first, landed);
});

it("a payment settled in an unseen answer is reported as paid, without a receipt", async () => {
  const settle = facilitator.settle.bind(facilitator);
  facilitator.settle = async (request) => {
    await settle(request);
    throw new Error("The answer is lost");
  };
  expect(await start(["--send"])).toBe(2);
  facilitator.settle = settle;
  expect(await start(["--resume", signature()], {})).toBe(2);
  expect(output).toContain("Paid, and settled before");
});

it("doesn't accept a receipt for another payment", async () => {
  const settle = facilitator.settle.bind(facilitator);
  facilitator.settle = async (request) => {
    const result = await settle(request);
    return { ...result, receipt: sdk.signDeliveryReceipt({ ...result.receipt!.fields, payTo: payer }, keys.mldsa65) };
  };
  expect(await start(["--send"])).toBe(2);
  expect(output).toContain("it names another payTo");
});

it("retries only the refusals that leave the payment good, and never the transfer", async () => {
  let busy = 2;
  intercept = (path) => (path === "/settle" && busy-- > 0 ? Response.json({ success: false, errorReason: "transaction_not_finalized" }, { status: 400 }) : undefined);
  expect(await start(["--send"])).toBe(0);
  expect([sent(), settles]).toEqual([1, 3]);
});

it("says so when the feed doesn't list the payment", async () => {
  intercept = (path) => (path === "/feed" ? Response.json({ items: [] }) : undefined);
  expect(await start(["--send"])).toBe(2);
  expect(output).toContain("it isn't in");
});

describe("--qavvi", () => {
  let problem: string | null;
  let asked: number;
  beforeEach(() => {
    problem = null;
    asked = 0;
  });
  /** Stands in for a review by Qavvi's server. The shape of its evidence is real, and nothing in it is signed. */
  const qavvi = {
    createQavviBridgeReview: () => async ({ payer: sender, fields, challenge, transaction }: sdk.BridgeReviewRequest) => {
      asked += 1;
      if (problem) throw new Error(problem);
      const { transactionDigest: txDigest } = sdk.inspectBridgeTransaction(transaction);
      const terms = { payer: sender, payTo: fields.payTo, amount: fields.amount, asset: fields.asset };
      const verdict = { verdictId: "1d".repeat(32), policyHash: sdk.qavviPolicyHash(terms), txDigest, reviewedAt: "2026-12-26T12:00:00.000Z" };
      const evidence = {
        version: "qavvi-private-solana-review-v1", challenge, secret: "private evidence",
        capsule: { evidence: { receipt: { id: verdict.verdictId, issuedAt: Date.parse(verdict.reviewedAt), expiresAt: Date.now() + 90_000 } } },
        policy: { genesisHash: chain.genesis, sender, recipient: fields.payTo, maxLamports: fields.amount },
      };
      return { evidence, verdict };
    },
  };
  const review = (argv: string[]) => run({ argv, env: base, sdk: pinned, qavvi, dir, fetch: fakeFetch, print: (text: string) => (output += `${text}\n`), pollMs: 0 });
  const saved = () => JSON.parse(readFileSync(join(dir, `${signature()}.json`), "utf8")) as { qavvi: { evidence: object; verdict: sdk.QavviVerdict }; receipt: sdk.SignedDeliveryReceipt };

  it("with a dry run shows the verdict and every instruction, and signs, sends and saves nothing", async () => {
    expect(await review(["--qavvi"])).toBe(0);
    for (const text of ["the review passed", "1d".repeat(32), "2026-12-26T12:00:00.000Z", "compute unit limit", "priority fee", `transfer 500000 lamports from ${payer} to ${recipient}`, "memo pq402:"]) expect(output).toContain(text);
    expect(output).not.toContain("private evidence");
    expect([asked, sent(), settles, readdirSync(dir)]).toEqual([1, 0, 0, []]);
  });

  it.each([[["--send", "--qavvi"]], [["--qavvi", "--send"]]])("%j pays once, and the receipt and the saved evidence prove the review", async (argv) => {
    expect(await review(argv)).toBe(0);
    expect([asked, sent(), settles]).toEqual([1, 1, 1]);
    const { qavvi: kept, receipt } = saved();
    expect(receipt.fields.qavviVerdict).toEqual(kept.verdict);
    expect(kept.evidence).toMatchObject({ secret: "private evidence" });
    expect(output).not.toContain("private evidence");
    expect(output).toContain("names the same review");
    expect(output).toContain("Feed        listed");
    expect(statSync(join(dir, `${signature()}.json`)).mode & 0o777).toBe(0o600);
  });

  it("signs and sends nothing if the review fails", async () => {
    problem = "Transfer exceeds the lamport limit.\u001b[2J";
    expect(await review(["--send", "--qavvi"])).toBe(1);
    expect(output).toContain("Qavvi's review didn't pass: Transfer exceeds the lamport limit.?[2J\nYour Mainnet key signed nothing");
    expect([sent(), settles, readdirSync(dir)]).toEqual([0, 0, []]);
  });

  it("reports a receipt that leaves the verdict out, also after --resume", async () => {
    const settle = facilitator.settle.bind(facilitator);
    facilitator.settle = async (request) => {
      const result = await settle(request);
      const fields = { ...result.receipt!.fields };
      delete fields.qavviVerdict;
      return { ...result, receipt: sdk.signDeliveryReceipt(fields, keys.mldsa65) };
    };
    expect(await review(["--send", "--qavvi"])).toBe(2);
    expect(await review(["--resume", signature()])).toBe(2);
    expect(output.split("leaves out the Qavvi verdict")).toHaveLength(3);
    expect(sent()).toBe(1);
  });

  it("asks nobody without the flag, and refuses it twice or with --resume", async () => {
    expect(await review([])).toBe(0);
    for (const argv of [["--qavvi", "--qavvi"], ["--resume", "1".repeat(64), "--qavvi"]]) expect(await review(argv)).toBe(1);
    expect(asked).toBe(0);
  });
});
