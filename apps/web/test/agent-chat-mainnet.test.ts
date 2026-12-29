import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chat, type ModelMessage } from "../src/lib/agent-chat";
import { createChatEngine } from "../src/lib/agent-chat-client";
import { PRESETS } from "../src/lib/agent-chat-presets";
import { CHAT_PATH, MAINNET_TOOLS, MAINNET_TOTAL, type ChatEngine, type ChatError, type ConnectedWallet, type MainnetAsset, type MainnetStage, type Payment, type Signed } from "../src/lib/agent-chat-rules";
import { resetChatMemory } from "../src/lib/agent-chat-store";
import type { MainnetOrder, MainnetOutcome, MainnetProof } from "../src/lib/agent-mainnet-client";
import type { Bought } from "../src/lib/agent-policy-client";
import { resetRateLimiters } from "../src/lib/rate-limit";

/** The payer is a stand-in, so nothing here can pay. The chat server is the real one, with a scripted model. */
const payer = vi.hoisted(() => ({
  payOnMainnet: vi.fn<(order: MainnetOrder) => Promise<MainnetOutcome>>(),
  resumePayment: vi.fn<(proof: MainnetProof, onStage?: (stage: MainnetStage) => void) => Promise<MainnetOutcome>>(),
  pendingPayments: vi.fn<() => MainnetProof[]>(),
  mainnetStatus: vi.fn<() => Promise<{ available: boolean; assets: MainnetAsset[] }>>(),
}));
vi.mock("../src/lib/agent-mainnet-client", () => payer);

const [AUDIT, READ] = [PRESETS[0]!, PRESETS[1]!];
const OTHER = { ...AUDIT, input: { address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" } };
const wallet = (address = "wallet-1"): ConnectedWallet => ({ name: "Test", address, signTransaction: vi.fn(async () => { throw new Error("The payer signs, not the engine"); }) });
const signedAs = (step: Signed["step"]): Signed => ({ step, scheme: "ML-DSA-65", message: step, publicKey: "k", signature: "s", signMs: step === "receipt" ? null : 1 });
const DATA = { address: AUDIT.input.address, exposure: { meaning: "The key is on Mainnet." } };
const settled = (transaction = "tx"): MainnetOutcome =>
  ({ kind: "settled", bought: { transaction, data: DATA, receipt: {}, receiptValid: true } as unknown as Bought, signed: [signedAs("payment"), signedAs("receipt")] });
const proofOf = ({ tool, address, asset }: Pick<MainnetOrder, "tool" | "address" | "asset">, transaction = "tx") =>
  ({ v: 1, at: 1, tool, ...(address && { address }), asset, amount: MAINNET_TOOLS[tool].price[asset], transaction }) as unknown as MainnetProof;
const unknown = (proof?: MainnetProof): MainnetOutcome => ({ kind: "unknown", reason: "Not known.", signed: [signedAs("payment")], ...(proof && { proof }) });
const STOPPED: MainnetOutcome = { kind: "refused", reason: "Stopped before the payment was sent, so nothing was paid.", signed: [] };

let bodies: Record<string, unknown>[], errors: string[], script: unknown[][];
const text = (words: string) => ({ type: "text", text: words, citations: null });
const call = (id: string, name = "check_wallet", input: unknown = AUDIT.input) => ({ type: "tool_use", id, name, input });
const model = async () => {
  const content = script.shift() ?? [text("Done.")];
  return { content, stop_reason: content.some((block) => (block as { type: string }).type === "tool_use") ? "tool_use" : "end_turn", model: "claude-opus-5-6",
    usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } as unknown as ModelMessage;
};
const paymentsOf = (engine: ChatEngine): Payment[] => engine.getState().entries.flatMap((entry) => (entry.kind === "payment" ? [entry.payment] : []));
const idOf = (engine: ChatEngine) => engine.getState().entries.find((entry) => entry.kind === "payment")!.id;
const last = (engine: ChatEngine) => engine.getState().entries.at(-1)!;
async function open({ connect = true } = {}): Promise<ChatEngine> {
  const engine = createChatEngine();
  engine.start();
  await vi.waitFor(() => { expect(engine.getState().chat).toBe(true); expect(engine.getState().mainnet).not.toBeNull(); });
  if (connect) engine.setWallet(wallet());
  return engine;
}

beforeEach(() => {
  resetChatMemory(); resetRateLimiters();
  for (const name of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "VERCEL", "PQ402_AGENT_MODEL", "PQ402_AGENT_DAILY_USD", "PQ402_AGENT_VISITOR_DAILY_USD"]) vi.stubEnv(name, "");
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
  bodies = []; errors = []; script = [];
  payer.payOnMainnet.mockReset().mockImplementation(async () => settled());
  payer.resumePayment.mockReset().mockImplementation(async (proof) => unknown(proof));
  payer.pendingPayments.mockReset().mockReturnValue([]);
  payer.mainnetStatus.mockReset().mockResolvedValue({ available: true, assets: ["SOL", "USDC"] });
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    // The faucet, the certificate and the policy route all go through fetch, so none of them can be used unnoticed.
    if (input !== CHAT_PATH) throw new Error(`Unexpected request to ${input}`);
    if (init.method !== "POST") return Response.json({ available: true });
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    bodies.push(body);
    const answer = await chat(body, "1.1.1.1", model);
    if (!answer.body.ok) errors.push((answer.body as ChatError).error);
    return Response.json(answer.body, { status: answer.status });
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("the network", () => {
  it("is Mainnet once that is available, and the test network otherwise", async () => {
    expect(createChatEngine().getState()).toMatchObject({ network: "test", mainnet: null, wallet: null });
    expect((await open()).getState()).toMatchObject({ network: "mainnet", mainnet: true });
    payer.mainnetStatus.mockResolvedValue({ available: false, assets: [] });
    const engine = await open();
    engine.setNetwork("mainnet");
    expect(engine.getState()).toMatchObject({ network: "test", mainnet: false });
    payer.mainnetStatus.mockRejectedValue(new Error("no"));
    expect((await open()).getState().mainnet).toBe(false);
  });
  it("stays as the visitor chose", async () => {
    const engine = await open();
    engine.setNetwork("test");
    engine.start();
    await new Promise((done) => setTimeout(done, 5));
    expect(engine.getState().network).toBe("test");
  });
});

describe("the assets", () => {
  it("are SOL alone at launch, with its limit in lamports, and another one can't be chosen", async () => {
    payer.mainnetStatus.mockResolvedValue({ available: true, assets: ["SOL"] });
    const engine = await open();
    engine.setAsset("USDC");
    expect(engine.getState()).toMatchObject({ assets: ["SOL"], asset: "SOL", limit: 200_000 });
    await engine.run(AUDIT);
    expect(payer.payOnMainnet.mock.calls[0]![0]).toMatchObject({ asset: "SOL", limit: 200_000 });
  });
  it("start with the first one offered, and nothing can be chosen before the server has answered", async () => {
    payer.mainnetStatus.mockResolvedValue({ available: true, assets: ["USDC"] });
    const early = createChatEngine();
    early.setAsset("USDC");
    expect(early.getState()).toMatchObject({ assets: [], asset: "SOL" });
    expect((await open()).getState()).toMatchObject({ assets: ["USDC"], asset: "USDC", limit: 20_000 });
  });
});

describe("the free try, after asking without a wallet", () => {
  it("runs the same task with test SOL, and pays nothing on Mainnet", async () => {
    const engine = await open({ connect: false });
    expect(await engine.tryFree()).toBe(false);
    await engine.run(AUDIT);
    expect(last(engine)).toMatchObject({ kind: "notice", free: true });
    expect(await engine.tryFree()).toBe(true);
    const { network, entries } = engine.getState();
    expect(network).toBe("test");
    expect(entries.filter((entry) => entry.kind === "user")).toMatchObject([{ text: expect.stringContaining(AUDIT.label) }]);
    // It went as far as the test network, which this file doesn't have.
    expect(last(engine)).toMatchObject({ kind: "notice", text: expect.stringContaining("Unexpected request") });
    expect(last(engine)).not.toHaveProperty("free");
    expect(payer.payOnMainnet).not.toHaveBeenCalled();
  });
  it("gives a typed message back, and is gone once the conversation starts over", async () => {
    const engine = await open({ connect: false });
    expect(await engine.send("Is my wallet exposed?")).toBe(false);
    expect(last(engine)).toMatchObject({ kind: "notice", free: true });
    expect(bodies).toEqual([]);
    engine.reset();
    expect(await engine.tryFree()).toBe(false);
    expect(engine.getState()).toMatchObject({ network: "mainnet", entries: [] });
  });
});

describe("paying on Mainnet", () => {
  it("asks for a wallet and signs nothing without one", async () => {
    const engine = await open({ connect: false });
    await engine.run(AUDIT); await engine.send("Check it");
    expect(engine.getState().entries.map(({ kind }) => kind)).toEqual(["user", "notice", "user", "notice"]);
    expect(last(engine)).toMatchObject({ text: expect.stringMatching(/Connect a wallet/) });
    expect(payer.payOnMainnet).not.toHaveBeenCalled(); expect(bodies).toEqual([]);
  });
  it("pays through the payer, and keeps the card current without a certificate or the faucet", async () => {
    const engine = await open(), mine = engine.getState().wallet;
    const seen: Partial<Payment>[] = [];
    let secret = new Uint8Array(), bytes = 0;
    engine.setLimit(500_000);
    payer.payOnMainnet.mockImplementation(async ({ onStage, onSigned, onTransaction, authorizationKey }) => {
      const now = () => { const { state, stage, signed } = paymentsOf(engine)[0]!; seen.push({ state, stage, signed }); };
      secret = authorizationKey.secretKey as typeof secret; bytes = secret.filter(Boolean).length;
      for (const stage of ["price", "authorizing"] as const) { onStage!(stage); now(); }
      onSigned!(signedAs("payment")); now();
      onStage!("approving"); now();
      expect(paymentsOf(engine)[0]!.transaction).toBeUndefined();
      onTransaction!("tx");
      expect(paymentsOf(engine)[0]!.transaction).toBe("tx");
      for (const stage of ["settling", "receipt"] as const) { onStage!(stage); now(); }
      return settled();
    });
    await engine.run(AUDIT);
    expect(payer.payOnMainnet.mock.calls[0]![0]).toMatchObject({ tool: "check_wallet", address: AUDIT.input.address, asset: "SOL", limit: 500_000 });
    expect(payer.payOnMainnet.mock.calls[0]![0].wallet).toBe(mine);
    expect(seen.map(({ state, stage }) => `${state} ${stage}`)).toEqual(["price price", "paying authorizing", "paying authorizing", "paying approving", "paying settling", "paying receipt"]);
    expect(seen.map(({ signed }) => signed?.length ?? 0)).toEqual([0, 0, 1, 1, 1, 1]);
    const [payment] = paymentsOf(engine);
    expect(payment).toMatchObject({ network: "mainnet", asset: "SOL", amount: 200_000, state: "settled", bought: { transaction: "tx" }, ms: expect.any(Number) });
    expect(payment!.stage).toBeUndefined(); expect(payment!.signed!.map(({ step }) => step)).toEqual(["payment", "receipt"]);
    expect(engine.getState()).toMatchObject({ certificate: null, session: null, busy: null });
    expect(last(engine)).toMatchObject({ by: "preset", text: expect.stringMatching(/0\.0002 SOL/) });
    // The key was real while it signed, and it is erased now.
    expect(bytes).toBeGreaterThan(3000); expect(secret.some(Boolean)).toBe(false);
  });
  it.each(["refused", "failed"] as const)("shows a %s payment, which spends nothing", async (kind) => {
    const engine = await open();
    payer.payOnMainnet.mockResolvedValue({ kind, reason: "Nothing was paid.", signed: [] });
    for (let i = 0; i <= MAINNET_TOTAL; i += 1) await engine.run(AUDIT);
    expect(paymentsOf(engine).every(({ state, reason }) => state === kind && reason === "Nothing was paid.")).toBe(true);
    expect(payer.payOnMainnet).toHaveBeenCalledTimes(MAINNET_TOTAL + 1); expect(payer.resumePayment).not.toHaveBeenCalled();
  });
  it("stops at five times the limit, until the limit is raised or the visitor starts over", async () => {
    const engine = await open();
    for (let i = 0; i <= MAINNET_TOTAL; i += 1) await engine.run(AUDIT);
    expect(payer.payOnMainnet).toHaveBeenCalledTimes(MAINNET_TOTAL);
    expect(paymentsOf(engine).at(-1)).toMatchObject({ state: "refused", reason: expect.stringMatching(/0\.001 SOL of the 0\.001 SOL.*nothing was signed or paid/) });
    engine.setLimit(400_000);
    await engine.run(AUDIT);
    expect(payer.payOnMainnet).toHaveBeenCalledTimes(MAINNET_TOTAL + 1);
    engine.reset(); engine.setLimit(200_000);
    await engine.run(AUDIT);
    expect(paymentsOf(engine)).toMatchObject([{ state: "settled" }]);
  });
});

describe("with the chat server", () => {
  it.each(["SOL", "USDC"] as const)("sends requests that it accepts, in %s", async (asset) => {
    const engine = await open();
    engine.setAsset(asset);
    const ends: MainnetOutcome[] = [settled("ab12"), { kind: "refused", reason: "x".repeat(900), signed: [] }, unknown()];
    payer.payOnMainnet.mockImplementation(async () => ends.shift()!);
    script = [[call("a"), call("b", "read_solana", {})], [call("c", "check_wallet", OTHER.input)], [text("Done.")], [call("d", "check_wallet", OTHER.input)], [text("Can’t.")]];
    await engine.send("Check both");
    await engine.send("Again");
    expect(errors).toEqual([]);
    expect(bodies[0]).toEqual({ text: "Check both", network: "mainnet", asset });
    const price = (name: keyof typeof MAINNET_TOOLS) => MAINNET_TOOLS[name].price[asset];
    expect(bodies[1]!.results).toMatchObject([{ id: "a", status: "paid", asset, amount: price("check_wallet"), transaction: "ab12" }, { id: "b", status: "refused", asset, amount: price("read_solana") }]);
    expect(bodies[2]!.results).toMatchObject([{ id: "c", status: "unknown", asset, amount: price("check_wallet") }]);
    expect(bodies[3]).toEqual({ conversation: expect.any(String), text: "Again", network: "mainnet", asset });
    // Neither the server nor the page buys the unknown one again.
    expect(payer.payOnMainnet).toHaveBeenCalledTimes(3);
    expect(last(engine)).toMatchObject({ by: "model" });
  });
});

/** Lets promises settle while the timers are fake. */
const turns = async (until: () => boolean) => { for (let i = 0; i < 100 && !until(); i += 1) await new Promise((done) => setImmediate(done)); expect(until()).toBe(true); };

describe("a wallet that changes during a payment", () => {
  /** A payment that stops at `stage`, and ends when the signal does or the test says so. */
  async function during(stage: MainnetStage) {
    const engine = await open();
    let finish = (_: MainnetOutcome) => {}, signal: AbortSignal;
    payer.payOnMainnet.mockImplementation((order) => new Promise((done) => {
      finish = done; signal = order.signal!;
      order.onStage!(stage);
      signal.addEventListener("abort", () => done(STOPPED));
    }));
    const running = engine.run(AUDIT);
    await turns(() => payer.payOnMainnet.mock.calls.length === 1);
    return { engine, running, finish: (outcome: MainnetOutcome) => finish(outcome), aborted: () => signal.aborted };
  }

  it.each([["price", null], ["authorizing", null], ["approving", null], ["approving", "wallet-2"]] as const)("stops it at %s, before it is sent, for %s", async (stage, next) => {
    const { engine, running } = await during(stage);
    engine.setWallet(next && wallet(next));
    await running;
    expect(paymentsOf(engine)).toMatchObject([{ state: "refused", reason: expect.stringMatching(/nothing was paid/) }]);
    expect(engine.getState()).toMatchObject({ busy: null }); expect(engine.getState().wallet?.address ?? null).toBe(next);
  });
  it.each(["settling", "receipt"] as const)("follows it to its end at %s, once it is sent", async (stage) => {
    const { engine, running, finish, aborted } = await during("settling");
    if (stage === "receipt") payer.payOnMainnet.mock.calls[0]![0].onStage!("receipt");
    engine.setWallet(null);
    expect(aborted()).toBe(false);
    expect(paymentsOf(engine)).toMatchObject([{ state: "paying", stage }]);
    finish(settled()); await running;
    expect(engine.getState().wallet).toBeNull();
    expect(paymentsOf(engine)).toMatchObject([{ state: "settled", bought: { transaction: "tx" } }]);
  });
  it("keeps asking about it, and keeps its proof when nothing is known", async () => {
    const { engine, running, finish } = await during("settling");
    const proof = proofOf({ tool: "check_wallet", address: AUDIT.input.address, asset: "SOL" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    engine.setWallet(null);
    finish(unknown(proof));
    await turns(() => vi.getTimerCount() > 0);
    await vi.advanceTimersByTimeAsync(95_000); await running;
    expect(payer.resumePayment.mock.calls.length).toBeGreaterThan(10);
    expect(paymentsOf(engine)).toMatchObject([{ state: "unknown" }]);
    // Claiming needs no wallet.
    payer.resumePayment.mockResolvedValue(settled());
    await engine.resume(idOf(engine));
    expect(payer.resumePayment.mock.calls.at(-1)![0]).toBe(proof);
    expect(paymentsOf(engine)[0]!.state).toBe("settled");
  });
  it("isn't disturbed by the same address again", async () => {
    const { engine, running, finish, aborted } = await during("approving");
    engine.setWallet(wallet("wallet-1"));
    expect(aborted()).toBe(false);
    finish(settled()); await running;
    expect(paymentsOf(engine)).toMatchObject([{ state: "settled" }]);
  });
  it("makes no further payment in that message, and the next one starts a new conversation", async () => {
    const engine = await open();
    script = [[call("a"), call("b", "read_solana", {})]];
    payer.payOnMainnet.mockImplementationOnce(async ({ onStage }) => { onStage!("settling"); engine.setWallet(wallet("wallet-2")); return settled(); });
    await engine.send("Both");
    expect(payer.payOnMainnet).toHaveBeenCalledTimes(1);
    expect(engine.getState()).toMatchObject({ wallet: { address: "wallet-2" }, busy: null });
    expect(paymentsOf(engine)).toMatchObject([{ state: "settled" }]);
    expect(last(engine)).toMatchObject({ kind: "notice", text: expect.stringMatching(/wallet changed/) });
    await engine.send("Hello");
    expect(bodies.at(-1)).toEqual({ text: "Hello", network: "mainnet", asset: "SOL" });
    expect(engine.getState().entries.map(({ kind }) => kind)).toEqual(["user", "agent"]); expect(errors).toEqual([]);
  });
});

describe("a payment without a known result", () => {
  /** Runs an audit that is sent and not confirmed, with the clock in the test's hands. */
  async function slow(resume?: (proof: MainnetProof) => Promise<MainnetOutcome>) {
    const engine = await open();
    if (resume) payer.resumePayment.mockImplementation(resume);
    payer.payOnMainnet.mockImplementation(async (order) => unknown(proofOf(order)));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const running = engine.run(AUDIT);
    await turns(() => paymentsOf(engine)[0]?.stage === "settling");
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "paying", stage: "settling", signed: [{ step: "payment" }] });
    return { engine, running };
  }

  it("asks again on its own about the same payment, and settles it", async () => {
    let asks = 0;
    const { engine, running } = await slow(async (proof) => ((asks += 1) < 3 ? unknown(proof) : settled()));
    await vi.advanceTimersByTimeAsync(4_900);
    expect(asks).toBe(0);
    await vi.advanceTimersByTimeAsync(5_200);
    expect(asks).toBe(2);
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "paying", stage: "settling" }); expect(paymentsOf(engine)[0]!.reason).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5_000);
    await running;
    expect(paymentsOf(engine)).toMatchObject([{ state: "settled", signed: [{ step: "payment" }, { step: "receipt" }] }]);
    expect(new Set(payer.resumePayment.mock.calls.map(([proof]) => proof)).size).toBe(1);
    expect(payer.payOnMainnet).toHaveBeenCalledTimes(1);
  });
  it("shows it as unknown after 90 seconds, never repeats it, and claims it by hand", async () => {
    const { engine, running } = await slow();
    await vi.advanceTimersByTimeAsync(89_000);
    expect(engine.getState().busy).toBe("paying");
    await vi.advanceTimersByTimeAsync(1_500);
    await running;
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "unknown", reason: "Not known.", transaction: "tx" });
    const asks = payer.resumePayment.mock.calls.length;
    expect(asks).toBe(17);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(payer.resumePayment).toHaveBeenCalledTimes(asks);

    await engine.run(AUDIT);
    expect(paymentsOf(engine)[1]).toMatchObject({ state: "refused", reason: expect.stringMatching(/earlier payment/i) });
    await engine.resume(idOf(engine));
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "unknown", reason: "Not known.", transaction: "tx" });
    payer.resumePayment.mockResolvedValue(settled());
    await engine.resume(idOf(engine));
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "settled" });
    expect(last(engine)).toMatchObject({ by: "preset", text: expect.stringMatching(/The key is on Mainnet/) });
    expect(payer.payOnMainnet).toHaveBeenCalledTimes(1);
    // Claimed, so the same thing can be bought again.
    payer.payOnMainnet.mockResolvedValue(settled());
    await engine.run(AUDIT);
    expect(payer.payOnMainnet).toHaveBeenCalledTimes(2);
  });
  it("ends when the payer has given up the proof, keeps the transaction, and can be bought again", async () => {
    const { engine, running } = await slow(async () => ({ kind: "unknown", reason: "The result is no longer kept.", signed: [] }));
    await vi.advanceTimersByTimeAsync(5_100); await running;
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "unknown", transaction: "tx", reason: "The result is no longer kept." });
    await engine.resume(idOf(engine));
    expect(payer.resumePayment).toHaveBeenCalledTimes(1);
    payer.payOnMainnet.mockResolvedValue(settled("tx2"));
    await engine.run(AUDIT);
    expect(paymentsOf(engine)[1]).toMatchObject({ state: "settled", transaction: "tx2" });
  });
  it("shows no transaction for a payment that was signed and not sent, or that never landed", async () => {
    const engine = await open();
    payer.payOnMainnet.mockImplementation(async ({ onTransaction }) => { onTransaction!("tx"); return STOPPED; });
    await engine.run(AUDIT);
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "refused" }); expect(paymentsOf(engine)[0]!.transaction).toBeUndefined();
    engine.reset();
    const { engine: other, running } = await slow(async () => ({ kind: "failed", reason: "Nothing was paid.", signed: [] }));
    await vi.advanceTimersByTimeAsync(5_100); await running;
    expect(paymentsOf(other)[0]).toMatchObject({ state: "failed", reason: "Nothing was paid." }); expect(paymentsOf(other)[0]!.transaction).toBeUndefined();
  });
  it("isn't shown twice when the page asks for open payments while one is on its way", async () => {
    const engine = await open();
    payer.payOnMainnet.mockImplementation(async (order) => { order.onTransaction!("tx"); payer.pendingPayments.mockReturnValue([proofOf(order)]); engine.start(); return settled(); });
    await engine.run(AUDIT);
    expect(paymentsOf(engine)).toMatchObject([{ state: "settled" }]);
  });
  it("gives up after 90 seconds on an answer that never comes, and still takes it when it does", async () => {
    let answer = (_: MainnetOutcome) => {};
    const { engine, running } = await slow(() => new Promise((done) => { answer = done; }));
    await vi.advanceTimersByTimeAsync(90_500);
    await running;
    expect(payer.resumePayment).toHaveBeenCalledTimes(1);
    expect(paymentsOf(engine)[0]!.state).toBe("unknown");
    answer(settled());
    await vi.advanceTimersByTimeAsync(1);
    expect(paymentsOf(engine)[0]!.state).toBe("settled");
  });
  it("stops asking when the visitor starts over, and keeps the proof", async () => {
    const { engine, running } = await slow();
    await vi.advanceTimersByTimeAsync(5_100);
    engine.reset();
    await running;
    expect(engine.getState()).toMatchObject({ busy: null, entries: [{ kind: "payment", payment: { state: "unknown", transaction: "tx", reason: expect.stringMatching(/Check it before you pay again/) } }] });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(payer.resumePayment).toHaveBeenCalledTimes(1);
    await engine.run(AUDIT);
    expect(payer.payOnMainnet).toHaveBeenCalledTimes(1);
    const [proof] = payer.resumePayment.mock.calls[0]!;
    payer.resumePayment.mockResolvedValue(settled());
    await engine.resume(idOf(engine));
    expect(payer.resumePayment.mock.calls.at(-1)![0]).toBe(proof);
    expect(paymentsOf(engine)[0]!.state).toBe("settled");
  });
  it.each([["unknown", 1], ["settled", 1], ["refused", 0]] as const)("after a reset in the middle, a payment that ends as %s leaves %i on the page", async (kind, left) => {
    const engine = await open();
    payer.payOnMainnet.mockImplementation((order) => new Promise((done) => order.signal!.addEventListener("abort", () =>
      done(kind === "unknown" ? unknown(proofOf(order)) : kind === "settled" ? settled() : STOPPED))));
    const running = engine.run(AUDIT);
    await vi.waitFor(() => expect(payer.payOnMainnet).toHaveBeenCalled());
    engine.reset(); await running;
    expect(paymentsOf(engine).map(({ state }) => state)).toEqual(left ? [kind] : []);
    expect(engine.getState().entries).toHaveLength(left); expect(payer.resumePayment).not.toHaveBeenCalled();
  });
  it("shows open payments from another tab or an earlier visit once, and never as this conversation's result", async () => {
    payer.pendingPayments.mockReturnValue([proofOf({ tool: "check_wallet", address: AUDIT.input.address, asset: "USDC" }, "old")]);
    const engine = await open();
    engine.start();
    expect(paymentsOf(engine)).toMatchObject([{ state: "unknown", network: "mainnet", asset: "USDC", amount: 20_000, transaction: "old", reason: expect.stringMatching(/^An earlier payment from this browser/), call: { name: "check_wallet", input: AUDIT.input } }]);
    await engine.run(AUDIT);
    expect(payer.payOnMainnet).not.toHaveBeenCalled();
    // It uses none of this conversation's total, and the model isn't told about it.
    for (let i = 0; i < MAINNET_TOTAL; i += 1) await engine.run(READ);
    expect(payer.payOnMainnet).toHaveBeenCalledTimes(MAINNET_TOTAL);
    await engine.send("Hi");
    expect(JSON.stringify(bodies)).not.toContain("old");
    payer.resumePayment.mockResolvedValue(settled("old"));
    await engine.resume(idOf(engine));
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "settled", transaction: "old" });
    expect(last(engine)).toMatchObject({ by: "preset", text: expect.stringMatching(/^From an earlier payment: /) });
  });
  it("shows the earlier payment when the payer refuses because of it", async () => {
    const engine = await open();
    payer.payOnMainnet.mockImplementation(async (order) => ({ kind: "refused", reason: "An earlier payment isn’t confirmed.", signed: [], proof: proofOf(order) }));
    await engine.run(AUDIT);
    expect(paymentsOf(engine).map(({ state }) => state)).toEqual(["refused", "unknown"]);
  });
  it("counts it toward the total, and treats a payer that throws the same way", async () => {
    const engine = await open();
    payer.payOnMainnet.mockRejectedValueOnce(new Error("bug"));
    await engine.run(OTHER);
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "unknown", reason: expect.stringMatching(/may have gone through/) });
    await engine.resume(idOf(engine));
    expect(payer.resumePayment).not.toHaveBeenCalled();
    payer.payOnMainnet.mockResolvedValue(settled());
    for (let i = 0; i < MAINNET_TOTAL; i += 1) await engine.run(AUDIT);
    expect(payer.payOnMainnet).toHaveBeenCalledTimes(MAINNET_TOTAL);
  });
});

describe("the settings", () => {
  it("are ignored during a run, except the wallet", async () => {
    const engine = await open(), { limit } = engine.getState();
    let finish = (_: MainnetOutcome) => {};
    payer.payOnMainnet.mockImplementation(() => new Promise((done) => { finish = done; }));
    const running = engine.run(AUDIT);
    await vi.waitFor(() => expect(payer.payOnMainnet).toHaveBeenCalled());
    engine.setNetwork("test"); engine.setAsset("USDC"); engine.setLimit(900_000);
    finish(settled()); await running;
    expect(engine.getState()).toMatchObject({ network: "mainnet", asset: "SOL", limit });
  });
  it("start a new conversation for another wallet, asset or network, but not for the same wallet again", async () => {
    const engine = await open();
    await engine.send("Hi");
    engine.setWallet(null); engine.setWallet(wallet("wallet-1"));
    expect(engine.getState().entries).toHaveLength(2);
    const changes = [() => engine.setWallet(wallet("wallet-2")), () => engine.setAsset("USDC"), () => engine.setNetwork("test")];
    for (const change of changes) {
      change();
      expect(engine.getState().entries).toEqual([]);
      if (engine.getState().network === "mainnet") await engine.send("Hi");
    }
    expect(bodies.every((body) => body.conversation === undefined)).toBe(true); expect(errors).toEqual([]);
  });
  it("take an asset and then its limit in one tick, before and after a conversation has begun", async () => {
    const engine = await open();
    expect(engine.getState()).toMatchObject({ asset: "SOL", limit: 200_000 });
    engine.setAsset("USDC"); engine.setLimit(50_000);
    expect(engine.getState()).toMatchObject({ asset: "USDC", limit: 50_000 });
    await engine.run(AUDIT);
    expect(payer.payOnMainnet.mock.calls[0]![0]).toMatchObject({ asset: "USDC", limit: 50_000 });
    engine.setAsset("SOL"); engine.setLimit(1_000_000);
    expect(engine.getState()).toMatchObject({ asset: "SOL", limit: 1_000_000, entries: [] });
    // Without a limit of its own, a new asset gets the lowest that covers every tool.
    engine.setAsset("USDC");
    expect(engine.getState().limit).toBe(20_000);
    for (const limit of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) engine.setLimit(limit);
    expect(engine.getState().limit).toBe(20_000);
  });
});
