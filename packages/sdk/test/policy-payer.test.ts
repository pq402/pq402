import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPq402Fetch, createPq402Tool, createSpendingPolicy, Pq402AgentError,
  type PolicyPayment, type PolicyStatus, type PolicyStore, type Pq402FetchOptions, type Pq402MainnetOptions, type SpendingPolicy,
} from "../src/agents/index.js";
import { startSimulator, type Simulator } from "../src/cli/dev/server.js";
import {
  agentFromKeypair, createFacilitator, deriveMlDsa44Keypair, deriveMlDsa65Keypair, encodeHeaderJson, mainnetWalletFromSecretKey, MemoryPaymentStore,
  NETWORK_MAINNET_BRIDGE, PAY_TO_SPLITS, SCHEME_EXACT_SPLIT, splitAmounts, base58Encode, type Facilitator, type FacilitatorRequest, type PaymentRequirements,
} from "../src/index.js";
import { base64ToBytes } from "../src/bytes.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { fakeEvidence } from "./fake-qavvi.js";
import { FakeRpc } from "./fake-rpc.js";

/** How the payer uses a policy: in which order, and what it does when the policy fails. Most tests use a fake that writes down its calls. */
let steps: string[];
let stopped: boolean;
const STATUS: PolicyStatus = { state: "active", expiresAt: null, blocked: 0, freezeAfter: 3, limits: [] };
interface Fake extends SpendingPolicy {
  reserved: PolicyPayment[];
  counted: Array<[PolicyPayment, string]>;
}
function fakePolicy(over: { reserve?: () => Promise<void>; release?: () => Promise<void>; sent?: () => Promise<void>; refused?: () => Promise<void>; confirm?: () => void } = {}): Fake {
  const reserved: Fake["reserved"] = [];
  const counted: Fake["counted"] = [];
  return {
    reserved,
    counted,
    async reserve(payment) {
      steps.push("reserve");
      await over.reserve?.();
      reserved.push(payment);
      return {
        confirm: () => {
          steps.push("confirm");
          over.confirm?.();
          if (stopped) throw new Pq402AgentError("policy_stopped");
        },
        release: () => (steps.push("release"), over.release?.() ?? Promise.resolve()),
        sent: () => (steps.push("sent"), over.sent?.() ?? Promise.resolve()),
      };
    },
    refused: (payment, reason) => (counted.push([payment, reason]), over.refused?.() ?? Promise.resolve()),
    stop: async () => void (stopped = true),
    resume: async () => void (stopped = false),
    status: async () => STATUS,
  };
}
const step = (name: string) => () => void steps.push(name);
const stopAt = (name: string) => () => void (steps.push(name), (stopped = true));
const failure = (promise: Promise<unknown>) => promise.then(() => expect.fail("expected an error"), (error: unknown) => error as Pq402AgentError);
/** A promise that a test resolves. */
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};
const never = () => new Promise<void>(() => undefined);
/** Every way in which a call that comes too late can go wrong. */
const BROKEN: Array<[string, () => Promise<void>]> = [
  ["rejects", () => Promise.reject(new Pq402AgentError("policy_unavailable"))],
  ["throws", () => { throw new Error("disk full"); }],
  ["hangs", never],
];
/** Real answers still arrive, and the wait for a policy that hangs passes quickly. */
let clock: ReturnType<typeof setInterval> | undefined;
const hurry = () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  clock = setInterval(() => vi.advanceTimersByTime(250), 5);
};

beforeEach(() => {
  steps = [];
  stopped = false;
});
afterEach(() => {
  clearInterval(clock);
  vi.useRealTimers();
});

describe("a policy on the test network", () => {
  let simulator: Simulator;
  let url: string;
  beforeAll(async () => {
    simulator = await startSimulator({ port: 0 });
    url = `${simulator.origin}/protected`;
  });
  afterAll(() => simulator.close());

  /** Sees when the paid request leaves. */
  const watched = (answer?: () => Promise<Response>): typeof fetch => (input, init) => {
    if (String(input) !== url || !init?.body) return fetch(input, init);
    steps.push("send");
    return answer ? answer() : fetch(input, init);
  };
  const base = (policy: SpendingPolicy | undefined, over: Partial<Pq402FetchOptions> = {}): Pq402FetchOptions => ({
    allowedOrigins: [simulator.origin], maxPerCall: 1_000n, budget: 2_500n, fetch: watched(), ...(policy !== undefined && { policy }),
    beforeEdgenetSign: step("beforeEdgenetSign"), onPayment: step("onPayment"), ...over,
  });

  it("holds the money before the owner's hook, and asks again right before the paid request", async () => {
    const policy = fakePolicy();
    const pay = createPq402Fetch(base(policy));
    expect((await pay(url)).status).toBe(200);
    expect(steps).toEqual(["reserve", "beforeEdgenetSign", "confirm", "send", "onPayment", "sent"]);
    expect(policy.reserved).toEqual([{ seller: simulator.origin, network: "test", asset: "SOL", amount: 1_000n }]);
    expect(policy.counted).toEqual([]);
    expect(pay.budget()[0]!.reserved).toBe("1000");
  });

  it("sends nothing after a stop during a slow hook, and gives the money back once", async () => {
    const pay = createPq402Fetch(base(fakePolicy(), { beforeEdgenetSign: stopAt("beforeEdgenetSign") }));
    expect(await failure(pay(url))).toMatchObject({ code: "policy_stopped", paid: "no", payment: null });
    expect(steps).toEqual(["reserve", "beforeEdgenetSign", "confirm", "release"]);
    expect(pay.budget()[0]!.reserved).toBe("0");
  });

  it("gives the money back if the owner's hook refuses or the caller cancels", async () => {
    const abort = new AbortController();
    for (const [hook, init] of [[() => { throw new Error("no"); }, {}], [() => abort.abort(), { signal: abort.signal }]] as const) {
      steps = [];
      const pay = createPq402Fetch(base(fakePolicy(), { beforeEdgenetSign: hook }));
      expect(await failure(pay(url, init))).toMatchObject({ code: "payment_not_made", paid: "no" });
      expect(steps).toEqual(["reserve", "release"]);
      expect(pay.budget()[0]!.reserved).toBe("0");
    }
  });

  it("asks nobody to review what the policy refuses, gives the budget back and counts nothing itself", async () => {
    const policy = fakePolicy({ reserve: () => Promise.reject(new Pq402AgentError("over_day_limit")) });
    const pay = createPq402Fetch(base(policy));
    expect(await failure(pay(url))).toMatchObject({ code: "over_day_limit", paid: "no" });
    expect([steps, policy.counted, pay.budget()[0]!.reserved]).toEqual([["reserve"], [], "0"]);
  });

  it("refuses if the policy fails in a way of its own", async () => {
    for (const over of [{ reserve: () => Promise.reject(new Error("secret path")) }, { confirm: () => { throw new Error("secret path"); } }]) {
      const tool = createPq402Tool(base(fakePolicy(over)));
      const result = await tool.execute({ url, method: "GET" });
      expect(result).toMatchObject({ error: { code: "policy_unavailable" }, payment: null });
      expect(JSON.stringify(result)).not.toContain("secret");
      expect(steps).not.toContain("send");
      expect(tool.budget()[0]!.reserved).toBe("0");
    }
  });

  it.each([["over_call_limit", { maxPerCall: 999n }], ["over_budget", { budget: 999n }]] as const)("counts %s once, for the seller after a redirect", async (reason, over) => {
    const policy = fakePolicy();
    const start = "https://start.test/go";
    const pay = createPq402Fetch(base(policy, {
      ...over,
      allowedOrigins: ["https://start.test", simulator.origin],
      fetch: async (input, init) => (String(input) === start ? new Response(null, { status: 302, headers: { location: url } }) : fetch(input, init)),
    }));
    expect(await failure(pay(start))).toMatchObject({ code: reason, paid: "no" });
    expect(policy.counted).toEqual([[{ seller: simulator.origin, network: "test", asset: "SOL", amount: 1_000n }, reason]]);
    expect(steps).toEqual([]);
  });

  it.each(BROKEN)("keeps the result of the payment if a late call to the policy %s", async (_name, broken) => {
    hurry();
    const good = createPq402Fetch(base(fakePolicy({ sent: broken })));
    expect((await good(url)).status).toBe(200);
    const lost = createPq402Fetch(base(fakePolicy({ sent: broken }), { fetch: watched(() => Promise.reject(new Error("gone"))) }));
    expect(await failure(lost(url))).toMatchObject({ code: "payment_outcome_unknown", paid: "unknown", payment: { amount: "1000" } });
    expect(steps).not.toContain("release");
    const refused = createPq402Fetch(base(fakePolicy({ release: broken }), { beforeEdgenetSign: () => Promise.reject(new Error("no")) }));
    expect(await failure(refused(url))).toMatchObject({ code: "payment_not_made", paid: "no", cause: { message: "no" } });
    const over = createPq402Fetch(base(fakePolicy({ refused: broken }), { maxPerCall: 1n }));
    expect(await failure(over(url))).toMatchObject({ code: "over_call_limit" });
  });

  it("gives the model the code and the message, and only the owner the status", async () => {
    const policy = fakePolicy({ reserve: () => Promise.reject(new Pq402AgentError("policy_frozen")) });
    const tool = createPq402Tool(base(policy));
    const result = await tool.execute({ url, method: "GET" });
    expect(result.error).toEqual({ code: "policy_frozen", message: "Payments are frozen after too many blocked ones in a row, and only a person can allow them again. Don't request it again, and tell the user. Nothing was paid." });
    expect(Object.keys(result).sort()).toEqual(["body", "bodyTruncated", "budget", "contentType", "error", "ok", "payment", "status"]);
    const seen = JSON.stringify([result, tool.openai, tool.openaiChat, tool.anthropic]);
    expect(seen).not.toMatch(/resume|freezeAfter|stop/i);
    // Reading is all that the tool offers, also to the owner's code.
    expect(tool).not.toHaveProperty("stop");
    expect(tool).not.toHaveProperty("resume");
    expect(await tool.policy()).toEqual(STATUS);
    expect(await createPq402Fetch(base(policy)).policy()).toEqual(STATUS);
    expect(await createPq402Tool(base(undefined)).policy()).toBeNull();
  });

  it("ends when the caller cancels while the policy doesn't answer, and releases a hold that comes too late", async () => {
    let answer!: () => void;
    const asked = gate();
    const policy = fakePolicy({ reserve: () => new Promise<void>((resolve) => ((answer = resolve), asked.resolve())) });
    const abort = new AbortController();
    const tool = createPq402Tool(base(policy));
    const result = tool.execute({ url, method: "GET" }, { signal: abort.signal });
    await asked.promise;
    abort.abort();
    expect(await result).toMatchObject({ error: { code: "payment_not_made" }, payment: null });
    expect([steps, tool.budget()[0]!.reserved]).toEqual([["reserve"], "0"]);
    answer();
    await vi.waitFor(() => expect(steps).toEqual(["reserve", "release"]));
  });

  describe("with the real policy", () => {
    const memory = () => {
      const store = { text: null as string | null, fail: false, read: async () => store.text, write: async (text: string) => (store.fail ? Promise.reject(new Error("disk full")) : void (store.text = text)) };
      return store satisfies PolicyStore;
    };
    const used = async (policy: SpendingPolicy) => (await policy.status()).limits[0]!.used;

    it("shares one daily limit between parallel calls and two payers, and freezes after repeated blocks", async () => {
      const policy = createSpendingPolicy({ test: { perDay: { lamports: 2_000n } }, freezeAfter: 3 });
      const pay = createPq402Fetch(base(policy, { budget: 99_999n }));
      const tool = createPq402Tool(base(policy, { budget: 99_999n }));
      const results = await Promise.all([pay(url), pay(url)]);
      expect(results.map((item) => item.status)).toEqual([200, 200]);
      const codes = [];
      for (let i = 0; i < 4; i += 1) codes.push((await tool.execute({ url, method: "GET" })).error?.code);
      expect(codes).toEqual(["over_day_limit", "over_day_limit", "over_day_limit", "policy_frozen"]);
      expect(await tool.policy()).toMatchObject({ state: "frozen", blocked: 3, limits: [{ used: "2000", remaining: "0" }] });
      expect(steps.filter((name) => name === "send")).toHaveLength(2);
    });

    it("counts each refusal by maxPerCall and budget once, and a sent payment ends the row", async () => {
      const policy = createSpendingPolicy({ freezeAfter: 3 });
      expect(await failure(createPq402Fetch(base(policy, { maxPerCall: 1n }))(url))).toMatchObject({ code: "over_call_limit" });
      expect(await failure(createPq402Fetch(base(policy, { budget: 1n }))(url))).toMatchObject({ code: "over_budget" });
      expect((await policy.status()).blocked).toBe(2);
      // Also if nothing says what became of it.
      const lost = createPq402Fetch(base(policy, { fetch: watched(() => Promise.reject(new Error("gone"))) }));
      expect(await failure(lost(url))).toMatchObject({ code: "payment_outcome_unknown" });
      expect((await policy.status()).blocked).toBe(0);
    });

    it("obeys a stop during the hook, gives the money back, and keeps what may have been paid", async () => {
      const policy = createSpendingPolicy({ test: { perDay: { lamports: 9_000n } } });
      const pay = createPq402Fetch(base(policy, { beforeEdgenetSign: () => policy.stop() }));
      expect(await failure(pay(url))).toMatchObject({ code: "policy_stopped", paid: "no" });
      expect([steps, await used(policy)]).toEqual([[], "0"]);
      await policy.resume();
      const lost = createPq402Fetch(base(policy, { fetch: watched(() => Promise.reject(new Error("gone"))) }));
      expect(await failure(lost(url))).toMatchObject({ code: "payment_outcome_unknown" });
      expect(await used(policy)).toBe("1000");
    });

    it("pays nothing if the hold can't be saved, and returns what was paid if only the end can't be", async () => {
      const store = memory();
      const policy = createSpendingPolicy({ test: { perDay: { lamports: 9_000n } }, store });
      const pay = createPq402Fetch(base(policy, { fetch: watched(async () => { store.fail = true; return new Response("late"); }) }));
      expect(await (await pay(url)).text()).toBe("late");
      steps = [];
      expect(await failure(pay(url))).toMatchObject({ code: "policy_unavailable", paid: "no" });
      expect(steps).toEqual([]);
      store.fail = false;
      expect(await used(policy)).toBe("1000");
    });

    it("can be cancelled while its store hangs", async () => {
      const read = gate();
      const policy = createSpendingPolicy({ freezeAfter: 1, store: { read: () => (read.resolve(), new Promise(() => undefined)), write: async () => undefined } });
      const abort = new AbortController();
      const paying = createPq402Tool(base(policy)).execute({ url, method: "GET" }, { signal: abort.signal });
      await read.promise;
      abort.abort();
      expect(await paying).toMatchObject({ error: { code: "payment_not_made" }, payment: null });
      expect(steps).toEqual([]);
    });

    /** Room for exactly one payment, so money that is lost or counted twice shows. A new one with the same store is a restart. */
    const one = (store: PolicyStore) => createSpendingPolicy({ test: { perDay: { lamports: 1_000n } }, store });

    it("gives everything back once if the caller cancels while the policy holds the money, also after a restart", async () => {
      const store = memory();
      const policy = one(store);
      const abort = new AbortController();
      const pay = createPq402Fetch(base(policy, {
        async beforeEdgenetSign() {
          expect(await used(policy)).toBe("1000");
          abort.abort();
        },
      }));
      expect(await failure(pay(url, { signal: abort.signal }))).toMatchObject({ code: "payment_not_made", paid: "no" });
      expect([steps, pay.budget()[0]!.reserved, await used(policy), await used(one(store))]).toEqual([[], "0", "0", "0"]);
      // Once: the limit still allows one payment, and no more.
      const again = createPq402Fetch(base(one(store)));
      expect((await again(url)).status).toBe(200);
      expect(await failure(again(url))).toMatchObject({ code: "over_day_limit" });
    });

    it("gives everything back if the caller cancels while the hold is being saved", async () => {
      const [writing, saved] = [gate(), gate()];
      const plain = memory();
      let slow = true;
      const store: PolicyStore = { read: plain.read, write: async (text) => (slow && (writing.resolve(), await saved.promise), plain.write(text)) };
      const policy = one(store);
      const abort = new AbortController();
      const pay = createPq402Fetch(base(policy));
      const paying = failure(pay(url, { signal: abort.signal }));
      await writing.promise;
      abort.abort();
      expect(await paying).toMatchObject({ code: "payment_not_made", paid: "no" });
      slow = false;
      saved.resolve();
      await vi.waitFor(async () => expect(await used(policy)).toBe("0"));
      expect([steps, pay.budget()[0]!.reserved, await used(one(store))]).toEqual([[], "0", "0"]);
    });

    it("counts a payment once if a stop comes while the seller's answer stalls, and stays stopped after a restart", async () => {
      const store = memory();
      const policy = one(store);
      const [left, answer] = [gate(), gate()];
      const pay = createPq402Fetch(base(policy, { fetch: watched(async () => (left.resolve(), await answer.promise, new Response("late"))) }));
      const paying = pay(url);
      await left.promise;
      await policy.stop();
      // As a process that is killed now would leave it.
      expect(await used(one({ ...memory(), read: async () => store.text }))).toBe("1000");
      answer.resolve();
      expect(await (await paying).text()).toBe("late");
      for (const now of [policy, one(store)]) expect(await now.status()).toMatchObject({ state: "stopped", limits: [{ used: "1000" }] });
      const restarted = one(store);
      expect(await failure(createPq402Fetch(base(restarted))(url))).toMatchObject({ code: "policy_stopped" });
      await restarted.resume();
      expect(await failure(createPq402Fetch(base(restarted))(url))).toMatchObject({ code: "over_day_limit" });
      expect(await used(restarted)).toBe("1000");
    });

    it("keeps a payment counted once if its caller cancels after it left, also after a restart", async () => {
      const store = memory();
      const policy = one(store);
      const left = gate();
      const abort = new AbortController();
      const stalled = () => new Promise<Response>((_, reject) => (abort.signal.addEventListener("abort", () => reject(abort.signal.reason)), left.resolve()));
      const pay = createPq402Fetch(base(policy, { fetch: watched(stalled) }));
      const paying = failure(pay(url, { signal: abort.signal }));
      await left.promise;
      abort.abort();
      expect(await paying).toMatchObject({ code: "payment_outcome_unknown", paid: "unknown", payment: { amount: "1000" } });
      expect([pay.budget()[0]!.reserved, await used(policy), await used(one(store))]).toEqual(["1000", "1000", "1000"]);
      steps = [];
      expect(await failure(createPq402Fetch(base(one(store)))(url))).toMatchObject({ code: "over_day_limit", paid: "no" });
      expect(steps).toEqual([]);
    });
  });

  it("changes nothing without a policy", async () => {
    const pay = createPq402Fetch(base(undefined));
    expect((await pay(url)).status).toBe(200);
    const own = new Pq402AgentError("over_budget");
    expect(await failure(createPq402Fetch(base(undefined, { beforeEdgenetSign: () => Promise.reject(own) }))(url))).toMatchObject({ code: "payment_not_made", cause: own });
    // As before, the budget is checked after the hook.
    steps = [];
    expect(await failure(createPq402Fetch(base(undefined, { budget: 1n }))(url))).toMatchObject({ code: "over_budget" });
    expect(steps).toEqual(["beforeEdgenetSign"]);
  });

  it("refuses plain rules when it is created", () => {
    for (const policy of [{ test: { perDay: { lamports: 1n } } }, {}, null, "policy"]) {
      expect(() => createPq402Fetch(base(policy as never))).toThrow("createSpendingPolicy");
      expect(() => createPq402Tool(base(policy as never))).toThrow("createSpendingPolicy");
    }
    // An empty variable must not mean "no limits".
    expect(() => createPq402Fetch(base(undefined, { policy: undefined }))).toThrow("createSpendingPolicy");
    expect(() => createPq402Tool(base(undefined, { policy: undefined }))).toThrow("createSpendingPolicy");
  });
});

describe("a policy on Mainnet", () => {
  const fill = (n: number) => new Uint8Array(32).fill(n);
  const buyer = mainnetWalletFromSecretKey(fill(21));
  const [seller, partner] = [31, 32].map((n) => mainnetWalletFromSecretKey(fill(n)).address) as [string, string];
  const keypair = deriveMlDsa44Keypair(fill(1));
  const receiptKeys = deriveMlDsa65Keypair(fill(2));
  const SHOP = "https://shop.test";
  const URL_A = `${SHOP}/report`;
  const API = "https://facilitator.test/api/v1";
  const input = { url: URL_A, method: "GET" };
  let chain: FakeMainnet;
  let facilitator: Facilitator;
  beforeEach(() => {
    chain = new FakeMainnet();
    chain.before = (method) => void (method === "sendTransaction" && steps.push("broadcast"));
    chain.sol.set(buyer.address, 1_000_000_000n);
    chain.usdc.set(buyer.address, 5_000_000n);
    for (const wallet of [seller, partner]) chain.usdc.set(wallet, 0n);
    facilitator = createFacilitator({
      keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: receiptKeys, ephemeral: false },
      rpc: new FakeRpc(), store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false,
    });
  });

  const terms = ({ asset = "SOL", split = false, server = false } = {}): PaymentRequirements => ({
    scheme: split ? SCHEME_EXACT_SPLIT : "exact", network: NETWORK_MAINNET_BRIDGE, amount: "1000000", asset,
    payTo: split ? PAY_TO_SPLITS : seller, maxTimeoutSeconds: 60,
    extra: {
      receiptPublicKey: Buffer.from(receiptKeys.publicKey).toString("base64"),
      ...(split && { splits: splitAmounts("1000000", [{ payTo: seller, bps: 7_500 }, { payTo: partner, bps: 2_500 }]) }),
      ...(server && { submit: "server", recentBlockhash: base58Encode(fill(8)), lastValidBlockHeight: 250 }),
    },
  });
  /** Settles through the real facilitator. If its terms say so, it sends the transfer itself. */
  const shop = (offer: PaymentRequirements, answer?: () => Promise<Response>): typeof fetch => (async (url, init) => {
    if (String(url) === `${API}/status`) return Response.json(await facilitator.getStatus());
    const refuse = (error?: string) =>
      Response.json({}, { status: 402, headers: { "payment-required": encodeHeaderJson({ x402Version: 2, error, resource: { url: URL_A }, accepts: [offer] }) } });
    if (!init?.body) return refuse();
    steps.push("send");
    if (answer) return answer();
    const { paymentPayload } = JSON.parse(String(init.body)) as { paymentPayload: FacilitatorRequest["paymentPayload"] };
    const { signedTransaction } = paymentPayload.payload as { signedTransaction?: string };
    if (signedTransaction) await chain.rpc().sendTransaction(base64ToBytes(signedTransaction));
    const settled = await facilitator.settle({ x402Version: 2, paymentPayload, paymentRequirements: offer });
    if (!settled.success) return refuse(settled.errorReason);
    return new Response("report", { headers: { "x-pq402-receipt": encodeHeaderJson(settled.receipt) } });
  }) as typeof fetch;

  const wallet = (then: () => void = step("sign")) => ({
    address: buyer.address,
    signTransaction: (wire: Uint8Array) => (then(), buyer.signTransaction(wire)),
  });
  const reviewed = (then: () => void = step("review")): Pq402MainnetOptions["review"] => ({ challenge, terms: asked }) => {
    then();
    return { evidence: fakeEvidence({ sender: buyer.address, recipient: seller, lamports: asked.amount, challenge }) };
  };
  const make = (policy: SpendingPolicy | undefined, mainnet: Partial<Pq402MainnetOptions> = {}, offer = terms(), over: Partial<Pq402FetchOptions> = {}) =>
    createPq402Tool({
      allowedOrigins: [SHOP], maxPerCall: 0n, budget: 0n, fetch: shop(offer), ...(policy !== undefined && { policy }), onPayment: step("onPayment"), ...over,
      mainnet: {
        wallet: wallet(), authorizationKey: deriveMlDsa65Keypair(fill(24)), rpc: chain.rpc(), api: API,
        maxPerCall: { lamports: 1_000_000n, usdc: 1_000_000n }, budget: { lamports: 1_500_000n, usdc: 1_500_000n },
        beforeSign: step("beforeSign"), onSigned: step("onSigned"), ...mainnet,
      },
    });
  const reserved = (tool: { budget(): Array<{ reserved: string }> }) => tool.budget().map((line) => line.reserved);

  const SIGNING = ["beforeSign", "confirm", "sign", "onSigned", "confirm"];

  it("holds the money before the review, and asks before the signature and right before the broadcast", async () => {
    const policy = fakePolicy();
    const tool = make(policy, { review: reviewed() });
    expect(await tool.execute(input)).toMatchObject({ ok: true, body: "report", payment: { paid: "yes", receiptVerified: true } });
    expect(steps).toEqual(["reserve", "review", ...SIGNING, "broadcast", "send", "onPayment", "sent"]);
    expect(policy.reserved).toEqual([{ seller: SHOP, network: "mainnet", asset: "SOL", amount: 1_000_000n }]);
    expect(reserved(tool)).toEqual(["0", "1000000", "0"]);
  });

  it("does the same without a review, for a split in USDC, with its total", async () => {
    const policy = fakePolicy();
    const tool = make(policy, {}, terms({ asset: "USDC", split: true }));
    expect(await tool.execute(input)).toMatchObject({ ok: true, payment: { paid: "yes", splits: [{ amount: "750000" }, { amount: "250000" }] } });
    expect(steps).toEqual(["reserve", ...SIGNING, "broadcast", "send", "onPayment", "sent"]);
    expect(policy.reserved).toEqual([{ seller: SHOP, network: "mainnet", asset: "USDC", amount: 1_000_000n }]);
  });

  it("asks before the signed transfer goes to a seller that sends it itself", async () => {
    const tool = make(fakePolicy(), {}, terms({ split: true, server: true }));
    expect(await tool.execute(input)).toMatchObject({ ok: true, payment: { paid: "yes" } });
    expect(steps).toEqual(["reserve", ...SIGNING, "send", "broadcast", "onPayment", "sent"]);
  });

  it.each([
    ["review", { review: reviewed(stopAt("review")) }, ["reserve", "review", "beforeSign", "confirm", "release"]],
    ["beforeSign", { beforeSign: stopAt("beforeSign") }, ["reserve", "beforeSign", "confirm", "release"]],
    ["sign", { wallet: wallet(stopAt("sign")) }, ["reserve", ...SIGNING, "release"]],
    ["onSigned", { onSigned: stopAt("onSigned") }, ["reserve", ...SIGNING, "release"]],
  ])("sends nothing after a stop during %s", async (_name, over, expected) => {
    for (const server of [false, true]) {
      steps = [];
      stopped = false;
      const tool = make(fakePolicy(), over, terms({ server }));
      expect(await tool.execute(input)).toMatchObject({ error: { code: "policy_stopped" }, payment: null });
      expect(steps).toEqual(expected);
      expect(reserved(tool)).toEqual(["0", "0", "0"]);
    }
  });

  it.each([
    ["over_call_limit", "SOL", { maxPerCall: { lamports: 999_999n } }],
    ["over_call_limit", "USDC", { maxPerCall: { lamports: 9_999_999n, usdc: 999_999n } }],
    ["over_budget", "SOL", { budget: { lamports: 999_999n } }],
    ["over_budget", "USDC", { budget: { lamports: 9_999_999n, usdc: 999_999n } }],
  ])("counts %s in %s once, and asks for no review", async (reason, asset, limits) => {
    const policy = fakePolicy();
    const tool = make(policy, { ...limits, review: reviewed() }, terms({ asset }));
    expect(await tool.execute(input)).toMatchObject({ error: { code: reason }, payment: null });
    expect(policy.counted).toEqual([[{ seller: SHOP, network: "mainnet", asset, amount: 1_000_000n }, reason]]);
    expect(steps).toEqual([]);
  });

  it("gives the budget back if the policy refuses", async () => {
    const policy = fakePolicy({ reserve: () => Promise.reject(new Pq402AgentError("over_seller_limit")) });
    const tool = make(policy, { review: reviewed() });
    expect(await tool.execute(input)).toMatchObject({ error: { code: "over_seller_limit" } });
    expect([steps, policy.counted, reserved(tool)]).toEqual([["reserve"], [], ["0", "0", "0"]]);
  });

  it("releases a transfer that certainly wasn't paid, and keeps one that may have been", async () => {
    chain.sol.set(buyer.address, 10n);
    const poor = make(fakePolicy());
    expect(await poor.execute(input)).toMatchObject({ error: { code: "payment_not_made" }, payment: null });
    expect(steps.slice(-2)).toEqual(["broadcast", "release"]);
    expect(reserved(poor)[1]).toBe("0");

    chain.sol.set(buyer.address, 1_000_000_000n);
    const gone = () => Promise.reject(new Error("gone"));
    steps = [];
    const paid = make(fakePolicy(), {}, terms(), { fetch: shop(terms(), gone) });
    expect(await paid.execute(input)).toMatchObject({ error: { code: "paid_without_answer" }, payment: { paid: "yes" } });
    expect(steps.slice(-3)).toEqual(["send", "onPayment", "sent"]);
    expect(steps).not.toContain("release");
    expect(reserved(paid)[1]).toBe("1000000");

    // The seller has the transfer, and nothing says what it did with it.
    steps = [];
    const abort = new AbortController();
    const offer = terms({ server: true });
    const unknown = make(fakePolicy(), {}, offer, { fetch: shop(offer, () => (abort.abort(), gone())) });
    expect(await unknown.execute(input, { signal: abort.signal })).toMatchObject({ error: { code: "payment_outcome_unknown" }, payment: { paid: "unknown" } });
    expect(steps.slice(-2)).toEqual(["onPayment", "sent"]);
    expect(steps).not.toContain("release");
    expect(reserved(unknown)[1]).toBe("1000000");
  });

  it.each(BROKEN)("keeps the result of the payment if a late call to the policy %s", async (_name, broken) => {
    hurry();
    expect(await make(fakePolicy({ sent: broken })).execute(input)).toMatchObject({ ok: true, payment: { paid: "yes", receiptVerified: true } });
    const lost = make(fakePolicy({ sent: broken }), {}, terms(), { fetch: shop(terms(), () => Promise.reject(new Error("gone"))) });
    expect(await lost.execute(input)).toMatchObject({ error: { code: "paid_without_answer" }, payment: { paid: "yes" } });
    const declined = make(fakePolicy({ release: broken }), { wallet: wallet(() => { throw new Error("declined"); }) });
    expect(await declined.execute(input)).toMatchObject({ error: { code: "payment_not_made" }, payment: null });
    const over = make(fakePolicy({ refused: broken }), { budget: { lamports: 1n } });
    expect(await over.execute(input)).toMatchObject({ error: { code: "over_budget" } });
  });

  it("ends when the caller cancels while the policy doesn't answer, before a review or signature", async () => {
    const asked = gate();
    const abort = new AbortController();
    const tool = make(fakePolicy({ reserve: () => (asked.resolve(), never()) }), { review: reviewed() });
    const result = tool.execute(input, { signal: abort.signal });
    await asked.promise;
    abort.abort();
    expect(await result).toMatchObject({ error: { code: "payment_not_made" }, payment: null });
    expect([steps, reserved(tool)]).toEqual([["reserve"], ["0", "0", "0"]]);
  });

  it("obeys the real policy: a stop while the wallet signs, and an asset that has no limit", async () => {
    const policy = createSpendingPolicy({ mainnet: { perDay: { lamports: 1_000_000n } } });
    const slow = make(policy, { wallet: wallet(() => void policy.stop()) });
    expect(await slow.execute(input)).toMatchObject({ error: { code: "policy_stopped" }, payment: null });
    expect(chain.calls).not.toContain("sendTransaction");
    await policy.resume();
    expect(await make(policy, {}, terms({ asset: "USDC" })).execute(input)).toMatchObject({ error: { code: "over_day_limit" } });
    expect(await make(policy).execute(input)).toMatchObject({ ok: true, payment: { paid: "yes" } });
    expect(await make(policy).execute(input)).toMatchObject({ error: { code: "over_day_limit" }, payment: null });
    expect((await policy.status()).limits[0]).toMatchObject({ asset: "SOL", used: "1000000", remaining: "0" });
  });

  it.each([false, true])("counts once after a cancel, a stop and a restart, if the seller sends the transfer: %s", async (server) => {
    let text: string | null = null;
    const store: PolicyStore = { read: async () => text, write: async (state) => void (text = state) };
    const one = () => createSpendingPolicy({ mainnet: { perDay: { lamports: 1_000_000n } }, store });
    const used = async (policy: SpendingPolicy) => (await policy.status()).limits[0]!.used;
    const offer = terms({ server });
    const policy = one();

    // Cancelled while the wallet signs: nothing left, so nothing counts.
    const early = new AbortController();
    const cancelled = make(policy, { wallet: wallet(() => early.abort()) }, offer);
    expect(await cancelled.execute(input, { signal: early.signal })).toMatchObject({ error: { code: "payment_not_made" }, payment: null });
    expect([reserved(cancelled)[1], await used(policy), await used(one())]).toEqual(["0", "0", "0"]);
    expect(chain.calls).not.toContain("sendTransaction");

    // Stopped and cancelled while the seller's answer stalls: the transfer left, so it counts once.
    const late = new AbortController();
    const stalled = async () => {
      await policy.stop();
      late.abort();
      throw new Error("gone");
    };
    const lost = make(policy, {}, offer, { fetch: shop(offer, stalled) });
    expect(await lost.execute(input, { signal: late.signal })).toMatchObject({ error: { code: server ? "payment_outcome_unknown" : "paid_without_answer" }, payment: { paid: server ? "unknown" : "yes" } });
    expect([reserved(lost)[1], await used(policy)]).toEqual(["1000000", "1000000"]);

    const restarted = one();
    expect(await make(restarted, {}, offer).execute(input)).toMatchObject({ error: { code: "policy_stopped" } });
    await restarted.resume();
    expect(await make(restarted, {}, offer).execute(input)).toMatchObject({ error: { code: "over_day_limit" }, payment: null });
    expect(await used(restarted)).toBe("1000000");
  });

  it("asks for no review above the budget without a policy too", async () => {
    const tool = make(undefined, { review: reviewed(), budget: { lamports: 1n } });
    expect(await tool.execute(input)).toMatchObject({ error: { code: "over_budget" } });
    expect(steps).toEqual([]);
  });

  it("gives the budget and the policy's money back once if the review fails or is cancelled", async () => {
    const abort = new AbortController();
    const reviews: Array<Pq402MainnetOptions["review"]> = [() => Promise.reject(new Error("no")), () => (abort.abort(), new Promise<never>(() => undefined))];
    for (const review of reviews) {
      steps = [];
      const policy = fakePolicy();
      const tool = make(policy, { review });
      expect(await tool.execute(input, { signal: abort.signal })).toMatchObject({ error: { code: "review_failed" }, payment: null });
      expect([steps, policy.counted, reserved(tool)]).toEqual([["reserve", "release"], [], ["0", "0", "0"]]);
    }
  });
});
