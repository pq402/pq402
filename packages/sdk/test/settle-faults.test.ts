import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  agentFromKeypair, base58Encode, base64ToBytes, bytesToBase64, computeTransactionId, createFacilitator, createPaymentPayload, deriveMlDsa44Keypair, deriveMlDsa65Keypair, EdgenetRpc,
  NETWORK_EDGENET_PQ, type FacilitatorRequest,
} from "../src/index.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const keypair = deriveMlDsa44Keypair(fill(1));
const feePayer = agentFromKeypair(keypair);
const keys = { mldsa44: { ...feePayer, keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false };
const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(3)));
const seller = base58Encode(fill(4));

type Answer = { result?: unknown; error?: { code: number; message: string } } | Response | "drop";
/** A node behind `fetch`, so that the real `EdgenetRpc` runs. An answer can be replaced after the node has done its work. */
class Node {
  readonly calls: string[] = [];
  readonly landed = new Map<string, { err: unknown; slot: number }>();
  balance = 1_000_000_000;
  err: unknown = null;
  slot = 100;
  instead: (method: string, nth: number) => Answer | undefined = () => undefined;
  count = (method: string) => this.calls.filter((name) => name === method).length;
  readonly rpc = new EdgenetRpc({
    url: "https://node.test",
    fetch: (async (_url, init) => {
      const { method, params } = JSON.parse(String(init!.body)) as { method: string; params: unknown[] };
      this.calls.push(method);
      const result = this.run(method, params);
      const answer = this.instead(method, this.count(method)) ?? { result };
      if (answer === "drop") throw new TypeError("socket hang up");
      return answer instanceof Response ? answer : Response.json(answer);
    }) as typeof fetch,
  });
  private run(method: string, params: unknown[]): unknown {
    if (method === "getBalance") return { value: this.balance };
    if (method === "getSlot") return this.slot;
    if (method === "getSignatureStatuses") {
      const found = this.landed.get((params[0] as string[])[0]!);
      return { value: [found ? { slot: found.slot, confirmations: 1, err: found.err, confirmationStatus: "confirmed" } : null] };
    }
    if (method === "sendTransaction") {
      const id = computeTransactionId(base64ToBytes(params[0] as string));
      if (this.instead(method, 0) === undefined) if (!this.landed.has(id)) this.landed.set(id, { err: this.err, slot: (this.slot += 1) });
      return id;
    }
    throw new Error(`Unexpected call ${method}`);
  }
}

let node: Node;
beforeEach(() => {
  vi.useFakeTimers();
  node = new Node();
});
afterEach(() => vi.useRealTimers());

async function payment(): Promise<FacilitatorRequest> {
  const requirements = {
    scheme: "exact", network: NETWORK_EDGENET_PQ, amount: "1000", asset: "SOL", payTo: seller, maxTimeoutSeconds: 60,
    extra: { feePayer: base58Encode(feePayer.address), feePayerPublicKey: bytesToBase64(feePayer.publicKey), feePayerBump: feePayer.bump, recentBlockhash: base58Encode(fill(5)) },
  };
  const paymentPayload = await createPaymentPayload({ required: { x402Version: 2, resource: { url: "https://shop.test/a" }, accepts: [requirements] }, requirements, keys: { agent } });
  return { x402Version: 2, paymentPayload, paymentRequirements: requirements };
}

/** Settles, and says how long that took on the clock of the test. */
async function settle(request: FacilitatorRequest, facilitator = createFacilitator({ keys, rpc: node.rpc, autoAirdrop: false })) {
  const started = Date.now();
  let done = false;
  const work = facilitator.settle(request).finally(() => (done = true));
  while (!done) await vi.advanceTimersByTimeAsync(250);
  return { ...(await work), took: Date.now() - started };
}
const http = (status: number) => () => new Response("busy", { status });
/** The facilitator never passes on the text of the RPC server. */
const REFUSED = "The network didn't accept or confirm the payment";
/** Two status requests come before the transaction is sent. */
const POLL = 3;

it.each<[string, () => Answer]>([
  ["HTTP 429", http(429)], ["a dropped connection", () => "drop"], ["a JSON-RPC error", () => ({ error: { code: -32005, message: "Node is behind" } })], ["an answer without a result", () => ({})],
])("keeps asking after %s", async (_name, answer) => {
  node.instead = (method, nth) => (method === "getSignatureStatuses" && nth >= POLL && nth < POLL + 5 ? answer() : undefined);
  const request = await payment();
  expect(await settle(request)).toMatchObject({ success: true });
  expect(node.count("sendTransaction")).toBe(1);
});

it("gives up when the attempts run out", async () => {
  node.instead = (method, nth) => (method === "getSignatureStatuses" && nth >= POLL ? http(503)() : undefined);
  const result = await settle(await payment());
  expect(result).toMatchObject({ success: false, errorReason: "settlement_failed", errorMessage: REFUSED });
  expect(node.count("getSignatureStatuses")).toBe(POLL - 1 + 40);
  expect(node.count("sendTransaction")).toBe(1);
});

it("doesn't wait through every attempt for a node that hangs", async () => {
  let polls = 0;
  let ended = 0;
  const started = Date.now();
  const rpc = new EdgenetRpc({ fetch: () => new Promise((_, reject) => { polls += 1; setTimeout(() => reject(new Error("timeout")), 20_000); }) });
  const failed = expect(rpc.confirm("ab".repeat(32)).finally(() => (ended = Date.now() - started))).rejects.toThrow("Timed out");
  await vi.advanceTimersByTimeAsync(60_000);
  await failed;
  expect(polls).toBe(1);
  expect(ended).toBeLessThan(21_000);
});

it.each<[string, () => Answer]>([
  ["HTTP 502", http(502)], ["a dropped connection", () => "drop"], ["a page that isn't JSON", () => new Response("<html>")],
])("asks for the status if sending ends with %s, and never sends again", async (_name, answer) => {
  node.instead = (method, nth) => (method === "sendTransaction" && nth > 0 ? answer() : undefined);
  const request = await payment();
  expect(await settle(request)).toMatchObject({ success: true, receipt: { fields: { amount: "1000" } } });
  expect(node.count("sendTransaction")).toBe(1);
});

it.each(["before", "if getSlot fails", "if getSlot has no answer"])("doesn't take a payment for new that landed %s, when the node forgot it and then lost the answer", async (when) => {
  const request = await payment();
  expect(await settle(request)).toMatchObject({ success: true });
  // The first claim has expired, or was kept in a store that is gone.
  node.calls.length = 0;
  node.instead = (method, nth) => (method === "sendTransaction" && nth > 0 ? "drop" : method === "getSlot" && when !== "before" ? (when.includes("fails") ? "drop" : { result: null }) : method === "getSignatureStatuses" && nth < POLL ? { result: { value: [null] } } : undefined);
  expect(await settle(request)).toMatchObject({ success: false, errorReason: "settlement_failed" });
  expect(node.count("sendTransaction")).toBe(1);
});

it("keeps the claim if the answer is lost and the payment doesn't land in time", async () => {
  const facilitator = createFacilitator({ keys, rpc: node.rpc, autoAirdrop: false });
  // Nothing landed.
  node.instead = (method) => (method === "sendTransaction" ? "drop" : undefined);
  const request = await payment();
  expect(await settle(request, facilitator)).toMatchObject({ success: false, errorReason: "settlement_failed" });
  node.instead = () => undefined;
  expect(await settle(request, facilitator)).toMatchObject({ success: false, errorReason: "transaction_replayed" });
  expect(node.count("sendTransaction")).toBe(1);
});

it("stops at once if the node refuses, or the transaction failed on the chain", async () => {
  node.instead = (method) => (method === "sendTransaction" ? { error: { code: -32003, message: "Transaction signature verification failure" } } : undefined);
  expect(await settle(await payment())).toMatchObject({ errorReason: "settlement_failed", errorMessage: REFUSED, took: 250 });
  node = new Node();
  node.err = { InstructionError: [0, { Custom: 1 }] };
  node.instead = (method, nth) => (method === "sendTransaction" && nth > 0 ? "drop" : undefined);
  const failed = await settle(await payment());
  expect(failed).toMatchObject({ success: false, errorReason: "settlement_failed", errorMessage: REFUSED, took: 250 });
  expect(node.count("getSignatureStatuses")).toBe(POLL);
});

it.each<[string, (method: string) => Answer | undefined]>([
  ["refuses", (method) => (method === "requestAirdrop" ? { error: { code: -32603, message: "airdrop request failed: rate limit" } } : undefined)],
  ["can't be followed", (method) => (method === "requestAirdrop" ? { result: "airdrop" } : undefined)],
])("goes on if the faucet %s, as long as the fee payer can pay", async (how, answer) => {
  const facilitator = createFacilitator({ keys, rpc: node.rpc, autoAirdrop: true });
  const request = await payment();
  node.instead = (method, nth) => answer(method) ?? (how === "can't be followed" && method === "getSignatureStatuses" && nth === POLL ? "drop" : undefined);
  node.balance = 9_999;
  expect(await settle(request, facilitator)).toMatchObject({ success: false, errorReason: "settlement_failed" });
  expect(node.count("sendTransaction")).toBe(0);
  // Nothing was sent, so the same payment is still good.
  node.calls.length = 0;
  node.balance = 10_000;
  expect(await settle(request, facilitator)).toMatchObject({ success: true });
  expect(node.count("requestAirdrop")).toBe(1);
  expect(node.count("sendTransaction")).toBe(1);
});
