import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { base58Encode, createFacilitator, deriveMlDsa44Keypair, deriveMlDsa65Keypair, PQ402_API_BASE } from "@pq402xyz/sdk";
import { QavviPolicyError } from "@pq402xyz/sdk/qavvi";
import { createReviewedTool, REVIEW_LIMIT } from "../examples/qavvi-edgenet-agent/src/agent.js";
import { HIGH_PRICE, PRICE, startSeller } from "../examples/qavvi-edgenet-agent/src/seller.js";
import { fill, wallet } from "./support.js";

/** The seller and the agent of examples/qavvi-edgenet-agent, without the test network, pq402.com or Qavvi. */
let seller: Awaited<ReturnType<typeof startSeller>>;
let asked: string[];
beforeEach(async () => {
  asked = [];
  const real = fetch;
  // The facilitator reads its balance for its status, which the seller doesn't need.
  vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed"); });
  const keypair = deriveMlDsa44Keypair(fill(1));
  const status = await createFacilitator({
    keys: { mldsa44: { ...wallet(1), keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false }, autoAirdrop: false,
  }).getStatus();
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "127.0.0.1") return real(input, init);
    asked.push(url.hostname);
    if (url.href === `${PQ402_API_BASE}/status`) return Response.json(status);
    if (url.hostname === "edgenet.solana.com") {
      const { id, method } = JSON.parse(String(init?.body)) as { id: number; method: string };
      const hash = base58Encode(fill(5));
      if (method === "getGenesisHash") return Response.json({ jsonrpc: "2.0", id, result: hash });
      if (method === "getLatestBlockhash") return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 1 }, value: { blockhash: hash, lastValidBlockHeight: 100 } } });
    }
    throw new TypeError("fetch failed");
  });
  seller = await startSeller(base58Encode(wallet(5).address));
});
afterEach(() => {
  seller.close();
  vi.unstubAllGlobals();
});

/** Buys from the seller, and says whether the wallet's secret key was used. */
async function buy(path: string, options: Parameters<typeof createReviewedTool>[2] = {}) {
  let signed = 0;
  const refusals: unknown[] = [];
  const reviews: unknown[] = [];
  const { secretKey, ...rest } = wallet(3);
  const signer = Object.defineProperty({ ...rest }, "secretKey", { enumerable: true, get: () => ((signed += 1), secretKey) });
  const tool = createReviewedTool(seller.origin, { onReview: (review) => reviews.push(review), onRefused: (reason) => refusals.push(reason) }, { signer, ...options });
  const result = await tool.execute({ url: `${seller.origin}${path}`, method: "GET" });
  return { result, signed: signed > 0, refusals, reviews };
}

it("signs nothing if Qavvi can't be reached", async () => {
  const { result, signed, refusals, reviews } = await buy("/report");
  expect(result).toMatchObject({ ok: false, error: { code: "payment_not_made" }, payment: null });
  expect(asked).toContain("qavvi.xyz");
  expect([signed, refusals.length, reviews.length, seller.payments()]).toEqual([false, 1, 0, 0]);
});

it("signs nothing above the review's limit, and doesn't ask Qavvi", async () => {
  expect(BigInt(PRICE) <= REVIEW_LIMIT && BigInt(HIGH_PRICE) > REVIEW_LIMIT).toBe(true);
  const { result, signed, refusals } = await buy("/expensive");
  expect(result).toMatchObject({ ok: false, error: { code: "payment_not_made" }, payment: null });
  expect(refusals[0]).toBeInstanceOf(QavviPolicyError);
  expect(asked).not.toContain("qavvi.xyz");
  expect([signed, seller.payments()]).toEqual([false, 0]);
});

it("would sign and send both without the review, so the review is what stops them", async () => {
  for (const path of ["/report", "/expensive"]) expect((await buy(path, { beforeEdgenetSign: () => undefined })).signed).toBe(true);
  expect(seller.payments()).toBe(2);
});

it("the demo fails when it can't pay", () => {
  const folder = resolve(import.meta.dirname, "../examples/qavvi-edgenet-agent");
  const offline = `--import=data:text/javascript,${encodeURIComponent('const real = fetch; globalThis.fetch = async (url, init) => { if (new URL(url.url ?? url).hostname !== "127.0.0.1") throw new TypeError("offline"); return real(url, init); };')}`;
  const { status, stdout, stderr } = spawnSync(process.execPath, [offline, "--import=tsx", "src/index.ts"], { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH } });
  expect(stderr).toContain("The demo stopped. Not paid:");
  expect(stdout).not.toContain("paid  ");
  expect(status).toBe(1);
});
