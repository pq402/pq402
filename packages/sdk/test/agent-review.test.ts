import { getEventListeners } from "node:events";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPq402Fetch, createPq402Tool, type Pq402MainnetOptions } from "../src/agents/index.js";
import {
  agentFromKeypair, createFacilitator, createPaywall, deriveMlDsa44Keypair, deriveMlDsa65Keypair, mainnetWalletFromSecretKey,
  MemoryPaymentStore, NETWORK_MAINNET_BRIDGE,
} from "../src/index.js";
import { createQavviBridgeReview } from "../src/qavvi/index.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { fakeEvidence } from "./fake-qavvi.js";
import { FakeRpc } from "./fake-rpc.js";

/** An agent's Mainnet payments with an optional review. The real `@qavvi/capsules` runs, unless a test sets an answer. */
type Asked = { sender: string; recipient: string; lamports: string; challenge: string };
const qavvi = vi.hoisted(() => ({ ask: null as null | ((asked: never) => Promise<unknown>) }));
vi.mock("@qavvi/capsules/payment", async (original) => {
  const real = await original<{ reviewMainnetPayment: (asked: never) => Promise<unknown> }>();
  return { ...real, reviewMainnetPayment: (asked: never) => (qavvi.ask ?? real.reviewMainnetPayment)(asked) };
});

const fill = (n: number) => new Uint8Array(32).fill(n);
const buyer = mainnetWalletFromSecretKey(fill(21));
const seller = mainnetWalletFromSecretKey(fill(22)).address;
const URL_A = "https://shop.test/report";
const API = "https://facilitator.test/api/v1";
const input = { url: URL_A, method: "GET" };

let chain: FakeMainnet;
let shop: typeof fetch;
let steps: string[];
let recentBlockhash: string;
beforeEach(() => {
  steps = [];
  chain = new FakeMainnet();
  chain.sol.set(buyer.address, 1_000_000_000n);
  const keypair = deriveMlDsa44Keypair(fill(1));
  const facilitator = createFacilitator({
    keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false },
    rpc: new FakeRpc(), store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false,
  });
  const paywall = createPaywall({ networks: [NETWORK_MAINNET_BRIDGE], payTo: seller, priceLamports: 1_000_000, facilitator });
  shop = (async (url, init) =>
    String(url) === `${API}/status` ? Response.json(await facilitator.getStatus()) : paywall(new Request(url, init), () => new Response("report"))) as typeof fetch;
  qavvi.ask = async (asked: Asked) => {
    steps.push("review");
    return { review: fakeEvidence(asked), transfer: { ...asked, recentBlockhash }, workerPin: "pin", expiresAt: Date.now() + 60_000 };
  };
});
afterEach(() => vi.unstubAllGlobals());

const options = (mainnet: Partial<Pq402MainnetOptions> = {}) => {
  const review = createQavviBridgeReview({ onReview: () => void steps.push("onReview") });
  return {
    allowedOrigins: ["https://shop.test"], maxPerCall: 0n, budget: 0n, fetch: shop,
    mainnet: {
      wallet: { address: buyer.address, signTransaction: (wire: Uint8Array) => (steps.push("sign"), buyer.signTransaction(wire)) },
      authorizationKey: deriveMlDsa65Keypair(fill(24)), rpc: chain.rpc(), api: API,
      maxPerCall: { lamports: 1_000_000n }, budget: { lamports: 1_500_000n },
      review: ((request) => ((recentBlockhash = request.recentBlockhash), review(request))) as Pq402MainnetOptions["review"],
      beforeSign: () => void steps.push("beforeSign"),
      ...mainnet,
    },
  };
};
const reserved = (tool: { budget(): Array<{ reserved: string }> }) => tool.budget()[1]!.reserved;
const nothingSent = () => expect(chain.calls).not.toContain("sendTransaction");

describe("an agent's Mainnet payment with a review", () => {
  it("checks the review before the wallet signs, and names it in the receipt", async () => {
    let receipt: { fields: { qavviVerdict?: unknown; qavviCapsuleReview?: string } } | null = null;
    const tool = createPq402Tool({ ...options(), onPayment: (payment) => void (receipt = payment.receipt) });
    expect(await tool.execute(input)).toMatchObject({ ok: true, body: "report", payment: { paid: "yes", receiptVerified: true } });
    expect(steps).toEqual(["review", "onReview", "beforeSign", "sign"]);
    expect(receipt!.fields).toMatchObject({ qavviCapsuleReview: expect.stringMatching(/^[0-9a-f]{64}$/), qavviVerdict: { verdictId: "1d".repeat(32) } });
    expect(reserved(tool)).toBe("1000000");
  });

  it("signs nothing if the review refuses the payment, and says so", async () => {
    qavvi.ask = () => Promise.reject(new Error("Policy refused"));
    const tool = createPq402Tool(options());
    expect(await tool.execute(input)).toMatchObject({ ok: false, error: { code: "review_failed" }, payment: null });
    await expect(createPq402Fetch(options())(URL_A)).rejects.toMatchObject({ code: "review_failed", paid: "no", cause: { message: "Policy refused" } });
    expect([steps, reserved(tool)]).toEqual([[], "0"]);
    nothingSent();
  });

  it("signs nothing if Qavvi can't be reached", async () => {
    qavvi.ask = null;
    const offline = vi.fn(() => Promise.reject(new TypeError("fetch failed")));
    vi.stubGlobal("fetch", offline);
    const tool = createPq402Tool(options());
    expect(await tool.execute(input)).toMatchObject({ error: { code: "review_failed" }, payment: null });
    expect(offline).toHaveBeenCalled();
    expect([steps, reserved(tool)]).toEqual([[], "0"]);
    nothingSent();
  });

  it("signs nothing if whoever sees the review declines", async () => {
    const review = createQavviBridgeReview({ onReview: () => Promise.reject(new Error("declined")) });
    const tool = createPq402Tool(options({ review: (request) => ((recentBlockhash = request.recentBlockhash), review(request)) }));
    expect(await tool.execute(input)).toMatchObject({ error: { code: "review_failed" }, payment: null });
    expect([steps, reserved(tool)]).toEqual([["review"], "0"]);
    nothingSent();
  });

  it("sends nothing if the payment changes after the review", async () => {
    // The terms changed, so the review names another authorization.
    const old = reviewOf("cd".repeat(32));
    const swapped = createPq402Tool(options({ review: () => old }));
    expect(await swapped.execute(input)).toMatchObject({ error: { code: "payment_not_made" }, payment: null });
    expect(steps).toEqual([]);
    // A wallet that changes the reviewed transaction.
    const tool = createPq402Tool(options({ wallet: { address: buyer.address, signTransaction: (wire) => buyer.signTransaction(changeAmount(wire)) } }));
    expect(await tool.execute(input)).toMatchObject({ error: { code: "payment_not_made" }, payment: null });
    expect([reserved(swapped), reserved(tool)]).toEqual(["0", "0"]);
    nothingSent();
  });

  it("asks for no review above a limit or the budget, also in parallel", async () => {
    const above = createPq402Tool(options({ maxPerCall: { lamports: 999_999n } }));
    expect(await above.execute(input)).toMatchObject({ error: { code: "over_call_limit" }, payment: null });
    const poor = createPq402Tool(options({ budget: { lamports: 999_999n } }));
    expect(await poor.execute(input)).toMatchObject({ error: { code: "over_budget" }, payment: null });
    expect(steps).toEqual([]);
    nothingSent();
    const tool = createPq402Tool(options());
    const results = await Promise.all([tool.execute(input), tool.execute(input)]);
    expect(results.map((result) => result.error?.code ?? "paid").sort()).toEqual(["over_budget", "paid"]);
    expect(steps).toEqual(["review", "onReview", "beforeSign", "sign"]);
  });

  it("gives the money back if the caller stops waiting for a review", async () => {
    const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
    const abort = new AbortController();
    let first = true;
    const review = options().mainnet.review!;
    const tool = createPq402Tool(options({ review: (request) => (first ? ((first = false), new Promise<never>(() => undefined)) : review(request)) }));
    const stuck = tool.execute(input, { signal: abort.signal });
    await vi.waitFor(() => expect(reserved(tool)).toBe("1000000"));
    abort.abort();
    expect(await Promise.race([stuck, wait()])).toMatchObject({ error: { code: "review_failed" }, payment: null });
    expect([steps, reserved(tool)]).toEqual([[], "0"]);
    // There is room for one payment only, and the next one gets it.
    expect(await tool.execute(input, { signal: new AbortController().signal })).toMatchObject({ ok: true });
  });

  it("leaves no listener on the caller's signal after a review", async () => {
    const { signal } = new AbortController();
    const count = { during: 0, after: 0 };
    const review = createQavviBridgeReview({ onReview: () => void (count.during = getEventListeners(signal, "abort").length) });
    const tool = createPq402Tool(options({
      review: (request) => ((recentBlockhash = request.recentBlockhash), review(request)),
      beforeSign: () => void (count.after = getEventListeners(signal, "abort").length),
    }));
    expect(await tool.execute(input, { signal })).toMatchObject({ ok: true });
    expect(count.during - count.after).toBe(1);
  });

  it("hears the abort of createPq402Fetch after memory was cleaned up", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    for (const ask of [(signal: AbortSignal): Parameters<typeof fetch> => [URL_A, { signal }], (signal: AbortSignal): Parameters<typeof fetch> => [new Request(URL_A, { signal })]]) {
      const abort = new AbortController();
      let giveUp: NodeJS.Timeout | undefined;
      const pay = createPq402Fetch(options({ review: () => new Promise((_, reject) => (giveUp = setTimeout(reject, 2_000, new Error("waited too long")))) }));
      const refused = pay(...ask(abort.signal)).catch((error: unknown) => error);
      await vi.waitFor(() => expect(giveUp).toBeDefined());
      for (let round = 0; round < 3; round += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        gc();
      }
      abort.abort();
      expect(await refused).toMatchObject({ code: "review_failed", cause: { name: "AbortError" } });
      expect(reserved(pay)).toBe("0");
      clearTimeout(giveUp);
    }
  });

  it("never asks the wallet if the abort comes during the review, however the review ends", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    for (const end of ["inside", "resolves", "rejects"] as const) {
      const abort = new AbortController();
      let settled = false;
      const review = createQavviBridgeReview({
        onReview: async () => {
          abort.abort();
          if (end === "inside") return;
          await new Promise((resolve) => setTimeout(resolve, 5));
          settled = true;
          if (end === "rejects") throw new Error("too late");
        },
      });
      const tool = createPq402Tool(options({ review: (request) => ((recentBlockhash = request.recentBlockhash), review(request)) }));
      expect(await tool.execute(input, { signal: abort.signal })).toMatchObject({ error: { code: "review_failed" }, payment: null });
      expect(reserved(tool)).toBe("0");
      if (end !== "inside") await vi.waitFor(() => expect(settled).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(steps).toEqual(["review", "review", "review"]);
    nothingSent();
  });
});

const reviewOf = (challenge: string) => ({ evidence: fakeEvidence({ sender: buyer.address, recipient: seller, lamports: "1000000", challenge }) });

/** Adds one lamport to the transfer. */
function changeAmount(wire: Uint8Array): Uint8Array {
  const amount = Buffer.alloc(12);
  amount.writeUInt32LE(2, 0);
  amount.writeBigUInt64LE(1_000_000n, 4);
  const at = Buffer.from(wire).indexOf(amount);
  expect(at).toBeGreaterThan(0);
  const changed = wire.slice();
  changed[at + 4]! += 1;
  return changed;
}
