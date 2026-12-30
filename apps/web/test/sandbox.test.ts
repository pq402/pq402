import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryPaymentStore, type Facilitator } from "@pq402xyz/sdk";
import { MCP_PATH, META } from "../src/lib/mcp-rules";
import { resetRateLimiters } from "../src/lib/rate-limit";
import { claimBack, GUARD_DEPOSITS, GUARD_LIMIT, idleRun, runSandbox, STEPS, type GuardCase, type Open, type SandboxRun, type Update } from "../src/lib/sandbox-client";
import { recover, recoverAbandoned, savedRuns } from "../src/lib/sandbox-recovery";
import { SESSION_ENDPOINTS, type SessionEndpoint } from "../src/lib/session-rules";
import { stubFacilitator, StubEdgenet } from "./stub-edgenet";

/**
 * The real guard runs, with the real policy check of @qavvi/capsules. Only a review by Qavvi's hosted worker needs a stand-in
 * here, because it can't be reached from a test: `approve` takes its place where a test sets it.
 */
const qavvi = vi.hoisted(() => ({ approve: null as null | ((request: { transaction: string; payer: string; amount: string }) => object), loaded: 0, asked: 0 }));
vi.mock("@pq402xyz/sdk/qavvi", async (original) => {
  qavvi.loaded += 1;
  const real = await original<typeof import("@pq402xyz/sdk/qavvi")>();
  return { ...real, createQavviEdgenetGuard: (options: Parameters<typeof real.createQavviEdgenetGuard>[0]) => async (request: Parameters<ReturnType<typeof real.createQavviEdgenetGuard>>[0]) => {
    if (!qavvi.approve) return real.createQavviEdgenetGuard(options)(request);
    await options.onReview?.(qavvi.approve(request) as never);
  } };
});

let chain: StubEdgenet, facilitator: Facilitator, payments: MemoryPaymentStore;
vi.mock("@/lib/facilitator", () => ({ getFacilitator: () => facilitator, paymentStore: () => payments }));
vi.mock("../src/lib/facilitator", () => ({ getFacilitator: () => facilitator, paymentStore: () => payments }));
const routes: Record<string, (request: Request) => Promise<Response>> = {
  [MCP_PATH]: (await import("../src/app/api/v1/mcp/route")).POST,
  "/api/v1/sessions/open": (await import("../src/app/api/v1/sessions/open/route")).POST,
  "/api/v1/sessions/close": (await import("../src/app/api/v1/sessions/close/route")).POST,
};
type Json = Record<string, unknown>;
type Call = { path: string; body: Json; init: RequestInit };
/** Runs instead of the server, or passes on. A network failure is a throw. */
let intercept: (call: Call, pass: () => Promise<Response>) => Promise<Response>;
let calls: Call[], storage: Map<string, string>, faucet: () => Response;
const isPaidCall = ({ body }: Call) => Boolean(((body.params as Json | undefined)?._meta as Json | undefined)?.[META.voucher]);
const isDeposit = ({ path, body }: Call) => path.endsWith("/open") && Boolean(body.open);
const offline = () => { throw new TypeError("fetch failed"); };

beforeEach(() => {
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  for (const name of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "VERCEL"]) vi.stubEnv(name, "");
  resetRateLimiters();
  qavvi.approve = null; qavvi.asked = 0;
  chain = new StubEdgenet(); payments = new MemoryPaymentStore(); facilitator = stubFacilitator(chain, payments);
  calls = []; storage = new Map(); intercept = (_, pass) => pass(); faucet = () => Response.json({ ok: true, signature: "f" });
  vi.stubGlobal("location", { origin: "http://localhost" });
  vi.stubGlobal("addEventListener", vi.fn()); vi.stubGlobal("removeEventListener", vi.fn());
  vi.stubGlobal("navigator", { locks: { request: async (_: string, __: object, work: (lock: object) => unknown) => work({}) } });
  vi.stubGlobal("localStorage", { get length() { return storage.size; }, key: (i: number) => [...storage.keys()][i] ?? null, getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
  // Pauses are over at once. The time limits on an answer, 10 seconds and more, aren't pauses and never run out.
  vi.stubGlobal("setTimeout", ((run: () => void, ms = 0) => { if (ms < 10_000) queueMicrotask(run); return 0; }) as unknown as typeof setTimeout);
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, "http://localhost"), body = init.body ? (JSON.parse(String(init.body)) as Json) : {};
    if (url.hostname === "qavvi.xyz") { qavvi.asked += 1; return offline(); }
    if (body.method === "getGenesisHash") return Response.json({ jsonrpc: "2.0", id: body.id, result: "AE5oKD8UMTERYvmqBFaUepp6YFXUHzaeZfsxm4swKqFC" });
    if (url.hostname !== "localhost") return Response.json({ jsonrpc: "2.0", id: body.id, result: body.method === "getBalance" ? { value: 1_000_000_000 } : null });
    if (url.pathname.endsWith("/faucet")) return faucet();
    const call = { path: url.pathname, body, init };
    calls.push(call);
    return intercept(call, () => routes[url.pathname]!(new Request(url, init)));
  });
});

async function run(endpoint: SessionEndpoint = "edgenet/slot", stopAt?: string, guard: GuardCase | null = null) {
  let last: SandboxRun = idleRun(endpoint, guard), open: Open | null = null;
  // As in React, an update runs later than the line that asked for it.
  const waiting: Parameters<Update>[0][] = [];
  const update: Update = (change) => void waiting.push(change);
  const read = () => { for (const change of waiting.splice(0)) last = { ...last, ...(typeof change === "function" ? change(last) : change) }; return last; };
  const keep = (next: Open | null) => { open = next; };
  await runSandbox(endpoint, { update, keep, stopped: () => stopAt !== undefined && STEPS.indexOf(read().step as (typeof STEPS)[number]) >= STEPS.indexOf(stopAt as (typeof STEPS)[number]) }, guard);
  return { get state() { return read(); }, get open() { return open; }, retry: () => claimBack(open!, { update, keep }) };
}
/** Deposit and refund, or none at all. */
const movedAndReturned = (state: SandboxRun, spent: number) => {
  expect(state).toMatchObject({ refund: "done", refunded: { refunded: String(1_000_000 - spent) } });
  // Two requests at once may send the same stored refund twice. It has one ID, so Edgenet takes it once.
  expect(new Set(chain.sent).size).toBe(2);
  expect(storage.size).toBe(0);
};

describe("the sandbox's run", () => {
  it.each(Object.keys(SESSION_ENDPOINTS) as SessionEndpoint[])("buys %s and is refunded", async (endpoint) => {
    const { state, open } = await run(endpoint);
    expect([state.error, state.step, open]).toEqual(["", "done", null]);
    movedAndReturned(state, SESSION_ENDPOINTS[endpoint].lamports);
    expect(Object.keys(state.times)).toEqual([...STEPS]);
    for (const step of STEPS) expect(state.checks[step]!.length, step).toBeGreaterThan(0);
    for (const step of ["list", "ask", "open", "call", "close"] as const) expect(state.times[step]!.serverMs, step).toEqual(expect.any(Number));
    expect(state.deposit!.transaction).toBe(chain.sent[0]);
    // What the page shows is what was sent, and the paid answer is nowhere in clear.
    const paid = state.exchanges.find(({ label }) => label === "tools/call, paid")!;
    expect(paid.request).toEqual(calls.find(isPaidCall)!.body);
    expect(JSON.stringify(paid.response)).not.toContain(Object.keys(state.answer!)[0]);
  });

  it("stops before a deposit without paying", async () => {
    const { state } = await run("edgenet/slot", "ask");
    expect(state).toMatchObject({ failedAt: "fund", error: "You stopped the run.", refund: "none" });
    expect([chain.sent.length, storage.size]).toEqual([0, 0]);
  });
  it("stops after a deposit and is refunded in full", async () => {
    const { state } = await run("edgenet/slot", "open");
    expect(state.error).toBe("You stopped the run.");
    movedAndReturned(state, 0);
  });
  it("says that the faucet failed, and pays nothing", async () => {
    faucet = () => Response.json({ ok: false }, { status: 503 });
    const { state } = await run();
    expect([state.failedAt, state.error]).toEqual(["fund", "The test network’s faucet didn’t send test SOL. Try again in a few minutes."]);
    expect(chain.sent).toEqual([]);
  });
  it("asks for no test SOL if the terms name a payment flow that the SDK doesn't know", async () => {
    const asked = vi.fn(faucet);
    faucet = asked;
    intercept = async (_, pass) => { const answer = await pass(); return new Response((await answer.text()).replaceAll('"feePayer":', '"paymentFlow":"escrow","feePayer":'), answer); };
    const { state } = await run();
    expect([state.failedAt, chain.sent.length]).toEqual(["ask", 0]);
    expect(asked).not.toHaveBeenCalled();
  });
  it("refuses a price that differs from the listed one", async () => {
    intercept = async ({ body }, pass) => { const answer = await pass(); return body.method === "tools/list" ? new Response((await answer.text()).replaceAll('"lamports":"10000"', '"lamports":"9999"')) : answer; };
    const { state } = await run();
    expect([state.failedAt, state.error, chain.sent.length]).toEqual(["ask", "The price in the terms isn’t the listed one.", 0]);
  });
});

describe("the optional Qavvi guard", () => {
  const review = ({ transaction, payer, amount }: { transaction: string; payer: string; amount: string }) => ({
    reviewIds: ["1d".repeat(32)], transaction, payer, amount, maxLamports: String(GUARD_LIMIT), challenge: "c".repeat(64), workerPin: "e".repeat(64), reviewedAt: 1, expiresAt: Date.now() + 60_000,
  });

  it("isn't even loaded unless it is on", async () => {
    const { state } = await run();
    expect([state.step, state.guard, qavvi.loaded, qavvi.asked]).toEqual(["done", null, 0, 0]);
    expect(JSON.stringify(state.checks)).not.toContain("Qavvi");
  });
  it("reviews the deposit within the limit before it is signed, then buys the call", async () => {
    qavvi.approve = (request) => { expect(calls.some(isDeposit)).toBe(false); return review(request); };
    const { state } = await run("edgenet/slot", undefined, "within");
    expect([state.error, state.step]).toEqual(["", "done"]);
    expect(state.guard).toMatchObject({ state: "passed", limit: GUARD_LIMIT, ms: expect.any(Number) as number, refused: null, review: { transaction: state.deposit!.transaction, amount: String(GUARD_DEPOSITS.within) } });
    expect(state.checks.open![0]).toContain("Qavvi review passed before the wallet signed");
    expect(state.answer).not.toBeNull();
    movedAndReturned(state, 10_000);
  });
  it("blocks a deposit over the limit with the policy's own reason, and leaves nothing behind", async () => {
    const { state, open } = await run("edgenet/slot", undefined, "over");
    expect(state).toMatchObject({ step: "blocked", failedAt: "open", error: "", refund: "none", deposit: null, answer: null });
    expect(state.guard).toMatchObject({ state: "blocked", review: null, refused: { reason: "Transfer exceeds the lamport limit.", amount: "5000000", maxLamports: "2000000", balance: "1000000000" } });
    // The server had offered terms for that deposit. Nothing was signed, sent or stored, and no worker was asked.
    expect(state.exchanges.at(-1)).toMatchObject({ label: "Terms of the deposit", status: 402 });
    expect([calls.some(isDeposit), chain.sent.length, storage.size, open, qavvi.asked]).toEqual([false, 0, 0, null, 0]);
  });
  it("signs nothing if Qavvi can't be reached", async () => {
    const { state, open } = await run("edgenet/slot", undefined, "within");
    expect(state).toMatchObject({ failedAt: "open", refund: "none", guard: { state: "failed", review: null } });
    expect(state.error).toContain("nothing was signed");
    expect(qavvi.asked).toBeGreaterThan(0);
    expect([calls.some(isDeposit), chain.sent.length, storage.size, open]).toEqual([false, 0, 0, null]);
  });
  it("claims the deposit back if another transaction was reviewed", async () => {
    qavvi.approve = (request) => ({ ...review(request), transaction: "0".repeat(64) });
    const { state } = await run("edgenet/slot", undefined, "within");
    expect([state.failedAt, state.error]).toEqual(["open", "The deposit isn’t the transaction that was reviewed."]);
    movedAndReturned(state, 0);
  });
});

describe("a deposit is never lost", () => {
  it("claims it back when the paid call keeps failing", async () => {
    intercept = (call, pass) => (isPaidCall(call) ? Promise.resolve().then(offline) : pass());
    const { state } = await run();
    expect(state.failedAt).toBe("call");
    movedAndReturned(state, 0);
  });
  it("counts a call that was charged although its answer was lost", async () => {
    intercept = async (call, pass) => { const answer = await pass(); return isPaidCall(call) ? offline() : answer; };
    movedAndReturned((await run()).state, 10_000);
  });
  it("claims it back when the answer isn't the one that was bought", async () => {
    intercept = async (call, pass) => { const answer = await pass(); return isPaidCall(call) ? new Response((await answer.text()).replace(/"ciphertext":"..../, '"ciphertext":"AAAA')) : answer; };
    const { state } = await run();
    expect([state.failedAt, state.answer]).toEqual(["call", null]);
    movedAndReturned(state, 10_000);
  });
  it("finishes a deposit whose answer was lost, and then closes", async () => {
    let lost = 0;
    intercept = async (call, pass) => { if (!isDeposit(call)) return pass(); const answer = await pass(); return (lost += 1) <= 8 ? offline() : answer; };
    const { state } = await run();
    expect(state.failedAt).toBe("open");
    movedAndReturned(state, 0);
  });
  it("keeps what is needed when nothing can be reached, and the button then works", async () => {
    let up = true;
    intercept = (call, pass) => { if (isPaidCall(call)) up = false; return up ? pass() : Promise.resolve().then(offline); };
    const run_ = await run();
    expect([run_.state.refund, run_.open !== null, savedRuns().length]).toEqual(["later", true, 1]);
    up = true; intercept = (_, pass) => pass();
    await run_.retry();
    expect(run_.open).toBeNull();
    movedAndReturned(run_.state, 0);
  });
  it("is claimed on the next visit after the tab went away", async () => {
    let gone = false;
    intercept = (call, pass) => { if (isPaidCall(call)) gone = true; return gone ? Promise.resolve().then(offline) : pass(); };
    await run();
    gone = false; intercept = (_, pass) => pass();
    expect(await recoverAbandoned()).toMatchObject([{ outcome: "refunded", refunded: "1000000" }]);
    expect([chain.sent.length, storage.size, (await recoverAbandoned()).length]).toEqual([2, 0, 0]);
  });
  it("leaves a run alone that another tab holds", async () => {
    intercept = (call, pass) => (isPaidCall(call) || call.path.endsWith("/close") ? Promise.resolve().then(offline) : pass());
    await run();
    intercept = (_, pass) => pass();
    vi.stubGlobal("navigator", { locks: { request: async (_: string, __: object, work: (lock: null) => unknown) => work(null) } });
    expect([await recoverAbandoned(), savedRuns().length]).toEqual([[], 1]);
    // Without the Locks API, only an old run counts as abandoned.
    vi.stubGlobal("navigator", {});
    expect(await recoverAbandoned()).toEqual([]);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
    expect(await recoverAbandoned()).toMatchObject([{ outcome: "refunded" }]);
  });
  it("still refunds in a browser that stores nothing", async () => {
    vi.stubGlobal("localStorage", { get length() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } });
    intercept = (call, pass) => (isPaidCall(call) ? Promise.resolve().then(offline) : pass());
    expect((await run()).state).toMatchObject({ refund: "done", refunded: { refunded: "1000000" } });
  });
  it("forgets a deposit that was refused, and keeps one after a false statement", async () => {
    intercept = (call, pass) => (isDeposit(call) ? Promise.resolve(Response.json({ ok: false, error: "deposit_expired", message: "Too old.", charged: false }, { status: 409 })) : pass());
    const { state } = await run();
    expect([state.failedAt, state.refund, storage.size, chain.sent.length]).toEqual(["open", "none", 0, 0]);

    intercept = (call, pass) => (isPaidCall(call) || call.path.endsWith("/close") ? Promise.resolve().then(offline) : pass());
    await run();
    const [saved] = savedRuns();
    const lie = async (path: string, body: object) => {
      const answer = await routes[`/api/v1${path}`]!(new Request(`http://localhost/api/v1${path}`, { method: "POST", body: JSON.stringify(body) }));
      const parsed = (await answer.json()) as Json & { statement?: { fields: Json } };
      if (parsed.statement) parsed.statement.fields.refunded = "0";
      return { status: answer.status, body: parsed };
    };
    expect(await recover(saved!, lie, 0)).toMatchObject({ outcome: "later", message: expect.stringContaining("statement is wrong") as string });
    expect(savedRuns()).toHaveLength(1);
  });
  it("keeps a deposit that is on the chain but that PQ402 can't account for", async () => {
    intercept = (call, pass) => (isDeposit(call) ? Promise.resolve(Response.json({ ok: false, error: "deposit_already_used", message: "This deposit has already been used.", charged: "unknown" }, { status: 409 })) : pass());
    const { state, open } = await run();
    expect([state.failedAt, state.error, state.refund, open !== null, savedRuns().length]).toEqual(["open", "PQ402 can’t tell what the deposit was used for.", "later", true, 1]);
    expect(new Set(calls.filter(isDeposit).map(({ body }) => (body.open as { fields: { depositTransaction: string } }).fields.depositTransaction)).size).toBe(1);
  });
  it("sends the signed close when the page goes away", async () => {
    let leave = () => {};
    vi.stubGlobal("addEventListener", (type: string, listener: () => void) => { if (type === "pagehide") leave = listener; });
    intercept = async (call, pass) => { if (isPaidCall(call)) { leave(); return offline(); } return pass(); };
    movedAndReturned((await run()).state, 0);
    expect(calls.find(({ path, init }) => path.endsWith("/close") && init.keepalive)).toBeDefined();
  });
});
