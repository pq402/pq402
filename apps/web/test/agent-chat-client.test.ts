import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryPaymentStore, type Facilitator } from "@pq402xyz/sdk";
import { createChatEngine } from "../src/lib/agent-chat-client";
import { auditPreset, describeData, LOW_BUDGET, PRESETS, trimData } from "../src/lib/agent-chat-presets";
import { CHAT_LIMITS, CHAT_PATH, TOOLS, type ChatCall, type ChatEngine, type ChatRequest, type Payment } from "../src/lib/agent-chat-rules";
import { askPrice, payWithCertificate, RunError } from "../src/lib/agent-policy-client";
import { issueCertificate } from "../src/lib/agent-policy";
import { loadSdk, newAgent } from "../src/lib/live-payment";
import { AGENT_POLICY_PATH } from "../src/lib/agent-policy-rules";
import { resetRateLimiters } from "../src/lib/rate-limit";
import { checkSigned } from "../src/lib/quantum-proof";
import { stubFacilitator, StubEdgenet } from "./stub-edgenet";

/** Copies of every secret key and seed made in a test, taken before the owner's key is erased. */
const secrets = vi.hoisted(() => [] as Uint8Array[]);
vi.mock("@pq402xyz/sdk", async (original) => {
  const sdk = await original<typeof import("@pq402xyz/sdk")>();
  const keep = <T extends { secretKey: Uint8Array; seed?: Uint8Array }>(keys: T): T => { secrets.push(keys.secretKey.slice()); if (keys.seed) secrets.push(keys.seed.slice()); return keys; };
  return {
    ...sdk,
    generateMlDsa65Keypair: (seed?: Uint8Array) => keep(sdk.generateMlDsa65Keypair(seed)),
    deriveMlDsa44Keypair: (seed: Uint8Array) => keep(sdk.deriveMlDsa44Keypair(seed)),
  };
});

/** The real policy route, facilitator, certificate and signatures run. Only the network, the lookups and the model are stand-ins. */
const audit = { address: "a", exposure: { meaning: "The key is on Mainnet.", grade: { letter: "D" } }, account: { sol: "1.5" }, activity: { transactions: 1000, capped: true } };
const snapshot = { mainnet: { slot: 1234, epoch: { number: 9, percentComplete: 41.5 }, priorityFees: { median: 0 } } };
let chain: StubEdgenet, facilitator: Facilitator, payments: MemoryPaymentStore;
vi.mock("@/lib/facilitator", () => ({ getFacilitator: () => facilitator, neverSettle: async (id: string) => { await payments.claim(id, 86_400).catch(() => false); } }));
vi.mock("@/lib/agent-policy-endpoints", async (original) => ({
  ...(await original<object>()), readEndpoint: { "mainnet/quantum-audit": async () => audit, "mainnet/snapshot": async () => snapshot },
}));
/** Edgenet would take every payment. */
class Chain extends StubEdgenet {
  override async call<T>(method: string): Promise<T> { return method === "simulateTransaction" ? ({ value: { err: null } } as T) : super.call<T>(method); }
}
const { POST } = await import("../src/app/api/v1/agent-policy/execute/route");

const WALLET = "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";
type Json = Record<string, unknown>;
let model: (body: ChatRequest) => Response | Promise<Response>;
let status: Json;
let chats: ChatRequest[], paid: Json[], faucets: number, bodies: string[];
let policy: (body: Json, pass: () => Promise<Response>) => Promise<Response>;
const reply = (text: string, calls: ChatCall[] = [], messagesLeft = 7) => Response.json({ ok: true, conversation: "c1", text, calls, messagesLeft });
const auditCall = (id = "t1"): ChatCall => ({ id, name: "check_wallet", input: { address: WALLET } });
const paymentsOf = (engine: ChatEngine): Payment[] => engine.getState().entries.flatMap((entry) => (entry.kind === "payment" ? [entry.payment] : []));
const last = (engine: ChatEngine) => engine.getState().entries.at(-1)!;
const isPayment = (body: Json) => body.paymentPayload !== undefined;

beforeEach(() => {
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers();
  for (const name of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "VERCEL"]) vi.stubEnv(name, "");
  resetRateLimiters();
  chain = new Chain(); payments = new MemoryPaymentStore(); facilitator = stubFacilitator(chain, payments);
  chats = []; paid = []; faucets = 0; bodies = [];
  status = { available: true, usedUp: false };
  model = () => reply("Hello.");
  policy = (_, pass) => pass();
  vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, "http://localhost");
    if (typeof init.body === "string") bodies.push(init.body);
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Json) : {};
    if (url.pathname === CHAT_PATH) {
      if (init.method !== "POST") return Response.json(status);
      chats.push(body as ChatRequest);
      return model(body as ChatRequest);
    }
    if (url.pathname === AGENT_POLICY_PATH) {
      if (isPayment(body)) paid.push(body);
      return policy(body, () => POST(new Request(url, init)));
    }
    if (url.pathname.endsWith("/faucet")) { faucets += 1; return Response.json({ signature: "f" }); }
    if (url.pathname.endsWith("/supported")) return new Response("{}", { headers: { date: new Date().toUTCString() } });
    return Response.json({ jsonrpc: "2.0", id: body.id, result: body.method === "getBalance" ? { value: 0 } : null });
  });
});

async function open(): Promise<ChatEngine> {
  const engine = createChatEngine();
  engine.start();
  await vi.waitFor(() => expect(engine.getState().chat).toBe(true));
  return engine;
}

describe("a conversation", () => {
  it("signs a budget, pays for the call and gives the model the answer", async () => {
    const engine = await open();
    model = (body) => ("text" in body ? reply("Checking.", [auditCall()]) : reply("The key is exposed."));
    const busy = new Set<unknown>();
    engine.subscribe(() => busy.add(engine.getState().busy));
    await engine.send(" Is this wallet exposed? ");

    const state = engine.getState();
    expect(state.entries.map(({ kind }) => kind)).toEqual(["user", "agent", "payment", "agent"]);
    expect(state.entries[0]).toMatchObject({ text: "Is this wallet exposed?" });
    expect(last(engine)).toMatchObject({ by: "model", text: "The key is exposed." });
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "settled", lamports: 2_000_000, bought: { receiptValid: true, data: audit } });
    expect(paymentsOf(engine)[0]!.reason).toBeUndefined();
    expect(state.session).toEqual({ cap: "10000000", spent: "2000000", remaining: "8000000" });
    expect(state.certificate!.fields.scope).toEqual(Object.values(TOOLS).map(({ endpoint }) => endpoint).sort());
    expect(state.certificate!.fields.agentAddress).toBe(state.agentAddress);
    expect(state).toMatchObject({ busy: null, messagesLeft: 7 });
    expect(chats).toEqual([
      { text: "Is this wallet exposed?" },
      { conversation: "c1", results: [{ id: "t1", status: "paid", lamports: 2_000_000, transaction: paymentsOf(engine)[0]!.bought!.transaction, data: audit }] },
    ]);
    expect([...busy]).toEqual([null, "signing", "funding", "thinking", "paying"]);
    expect(chain.sent).toHaveLength(1); expect(faucets).toBe(1);

    model = () => reply("Any time.");
    await engine.send("Thanks");
    expect(chats.at(-1)).toEqual({ conversation: "c1", text: "Thanks" });
    expect(faucets).toBe(1);
    expect(bodies.join()).not.toMatch(/secretKey|"seed"/i);
  });
  it("runs calls one after another, and reports the one the budget refused", async () => {
    const engine = await open();
    engine.setBudget(LOW_BUDGET);
    let now = 0, most = 0;
    policy = async (_, pass) => { most = Math.max(most, (now += 1)); try { return await pass(); } finally { now -= 1; } };
    model = (body) => ("text" in body ? reply("", [auditCall("a"), { id: "b", name: "read_solana", input: {} }]) : reply("Done."));
    await engine.send("Do both");
    expect(most).toBe(1);
    expect(paymentsOf(engine).map(({ state }) => state)).toEqual(["refused", "settled"]);
    expect(paymentsOf(engine)[0]!.reason).toMatch(/0\.002/);
    expect((chats[1] as { results: unknown[] }).results).toMatchObject([{ id: "a", status: "refused" }, { id: "b", status: "paid", data: snapshot }]);
    expect(chain.sent).toHaveLength(1);
  });
  it("ends a loop without paying for calls whose answer nobody would read", async () => {
    const engine = await open();
    let n = 0;
    model = () => reply("", [{ id: `t${(n += 1)}`, name: "read_solana", input: {} }]);
    await engine.send("Loop");
    expect(chats).toHaveLength(CHAT_LIMITS.turns);
    expect(chain.sent).toHaveLength(CHAT_LIMITS.turns - 1);
    expect(last(engine)).toMatchObject({ kind: "notice" });
  });
  it("pays for nothing when the reply names an unknown tool, repeats an ID or asks for too much", async () => {
    for (const calls of [[{ id: "x", name: "toString", input: {} }], [auditCall(), auditCall()], Array.from({ length: CHAT_LIMITS.calls + 1 }, (_, i) => auditCall(String(i))), "no"]) {
      const engine = await open();
      model = () => reply("", calls as ChatCall[]);
      await engine.send("Hi");
      expect(last(engine)).toMatchObject({ kind: "notice" });
    }
    expect(paid).toHaveLength(0);
  });
  it("shows the server's words when the chat fails, and drops a conversation it no longer has", async () => {
    const engine = await open();
    await engine.send("Hi");
    model = () => Response.json({ ok: false, error: "conversation_not_found", message: "Gone." }, { status: 404 });
    await engine.send("Still there?");
    expect(last(engine)).toMatchObject({ kind: "notice", text: "Gone." });
    model = () => reply("New.");
    await engine.send("Again");
    expect(chats.at(-1)).toEqual({ text: "Again" });
    model = () => Response.json({ ok: false, error: "chat_unavailable", message: "Off." }, { status: 503 });
    await engine.send("Hm");
    expect(engine.getState()).toMatchObject({ chat: false, busy: null });
  });
});

describe("a payment that goes wrong", () => {
  const audited = async () => { const engine = await open(); await engine.run(PRESETS[0]!); return engine; };

  it("signs nothing when the price isn't the listed one", async () => {
    policy = async (body, pass) => {
      const response = await pass();
      if (isPayment(body)) return response;
      const terms = (await response.json()) as { accepts: { amount: string }[] };
      terms.accepts[0]!.amount = "9000000";
      return Response.json(terms, { status: 402 });
    };
    expect(paymentsOf(await audited())[0]).toMatchObject({ state: "refused" });
    expect(paid).toHaveLength(0);
  });
  it("signs nothing for a payment flow that the SDK doesn't know", async () => {
    policy = async (body, pass) => {
      const response = await pass();
      if (isPayment(body)) return response;
      const terms = (await response.json()) as { accepts: { extra: object }[] };
      Object.assign(terms.accepts[0]!.extra, { paymentFlow: "escrow" });
      return Response.json(terms, { status: 402 });
    };
    expect(paymentsOf(await audited())[0]).toMatchObject({ state: "failed" });
    expect(paid).toHaveLength(0);
  });
  it("never repeats a payment with an unknown outcome, and keeps it counted", async () => {
    policy = async (body, pass) => { if (!isPayment(body)) return pass(); await pass(); throw new TypeError("fetch failed"); };
    const engine = await audited();
    // Its ID is known before it is sent, so it can be looked up.
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "unknown", transaction: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(paid).toHaveLength(1);
    expect(engine.getState().session).toMatchObject({ spent: "2000000", remaining: "8000000" });
    expect(last(engine)).toMatchObject({ by: "preset", text: expect.stringMatching(/may still settle/) });
  });
  it("tells the model about an unknown outcome", async () => {
    const engine = await open();
    policy = (body, pass) => (isPayment(body) ? Promise.resolve(Response.json({ error: "service_unavailable" }, { status: 503 })) : pass());
    model = (body) => ("text" in body ? reply("", [auditCall()]) : reply("Unsure."));
    await engine.send("Check it");
    expect((chats[1] as { results: unknown[] }).results).toMatchObject([{ status: "unknown", reason: expect.stringMatching(/won’t be sent again/) }]);
  });
  it("tells a held reservation from one that was given back", async () => {
    const answer = (spent: number, held: boolean) => async (body: Json, pass: () => Promise<Response>) => (isPayment(body)
      ? Response.json({ reservationHeld: held, session: { cap: "10000000", spent: String(spent), remaining: String(10_000_000 - spent) } }, { status: 402 }) : pass());
    const engine = await open();
    policy = answer(0, false); await engine.run(PRESETS[0]!);
    policy = answer(2_000_000, true); await engine.run(PRESETS[0]!);
    policy = answer(2_000_000, false); await engine.run(PRESETS[0]!);
    expect(paymentsOf(engine).map(({ state }) => state)).toEqual(["failed", "unknown", "failed"]);
    expect(engine.getState().session!.spent).toBe("2000000");
  });
  it("calls a payment failed when the server says that nothing was paid", async () => {
    policy = (body, pass) => (isPayment(body) ? Promise.resolve(Response.json({ error: "resource_unavailable" }, { status: 503 })) : pass());
    const engine = await audited();
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "failed" });
    expect(engine.getState().session).toBeNull();
  });
  it("knows whether money may have moved, after each way a sent payment can fail", async () => {
    const sdk = await loadSdk(), { agent } = newAgent(sdk);
    const order = { endpoint: "mainnet/snapshot", amount: 1_000_000 } as const;
    const session = { cap: "10000000", spent: "1000000", remaining: "9000000" };
    const certificate = issueCertificate(agent, { maxPerRequest: 5_000_000, sessionCap: 10_000_000, lifetimeMs: 60_000, scope: ["mainnet/snapshot"] });
    const answers: [string, "not_paid" | "unknown", () => Response][] = [
      ["network error", "unknown", () => { throw new TypeError("fetch failed"); }],
      ["200, not JSON", "unknown", () => new Response("<html>")], ["200, null", "unknown", () => Response.json(null)],
      ["200, another transaction", "unknown", () => Response.json({ transaction: "ab", receipt: { fields: {} } })],
      ["403 from a proxy", "unknown", () => new Response("Forbidden", { status: 403 })], ["403 without checks", "unknown", () => Response.json({ error: "forbidden" }, { status: 403 })],
      ["402, held", "unknown", () => Response.json({ reservationHeld: true, session }, { status: 402 })], ["402, silent", "unknown", () => Response.json({}, { status: 402 })],
      ["402, given back", "not_paid", () => Response.json({ reservationHeld: false, session }, { status: 402 })],
      ["500", "unknown", () => new Response("", { status: 500 })], ["502", "unknown", () => new Response("Bad gateway", { status: 502 })], ["504", "unknown", () => Response.json(null, { status: 504 })],
      ["429 from a proxy", "unknown", () => new Response("Slow down", { status: 429 })],
      ["503, unavailable", "unknown", () => Response.json({ error: "service_unavailable" }, { status: 503 })],
      ...["resource_unavailable", "policy_store_unavailable"].map((error) => [error, "not_paid", () => Response.json({ error }, { status: 503 })] as [string, "not_paid", () => Response]),
      ...["invalid_payment", "resource_mismatch", "invalid_amount"].map((error) => [error, "not_paid", () => Response.json({ error }, { status: 400 })] as [string, "not_paid", () => Response]),
      ["rate_limited", "not_paid", () => Response.json({ error: "rate_limited" }, { status: 429 })],
    ];
    const required = await askPrice(order);
    for (const [name, outcome, answer] of answers) {
      policy = async () => answer();
      const caught = await payWithCertificate(order, required, agent, certificate).catch((error: unknown) => error);
      expect(caught, name).toBeInstanceOf(RunError);
      expect((caught as RunError).outcome, name).toBe(outcome);
      if (outcome === "unknown") expect((caught as RunError).message, name).not.toMatch(/try again|nothing was paid/i);
      if (name.startsWith("402, held")) expect((caught as RunError).session).toEqual(session);
    }
    // Before a payment is signed, no failure can have cost anything.
    policy = async () => new Response("", { status: 500 });
    expect(await askPrice(order).catch((error: unknown) => error)).toMatchObject({ outcome: "not_paid" });
    const sent = paid.length;
    expect(await payWithCertificate({ ...order, amount: 5 }, required, agent, certificate).catch((error: unknown) => error)).toMatchObject({ outcome: "not_paid" });
    expect(paid).toHaveLength(sent);
  });
  it("treats a payment that arrived twice as unknown, not as refused", async () => {
    policy = async (body, pass) => { if (isPayment(body)) await pass(); return pass(); };
    const engine = await audited();
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "unknown" });
    expect(engine.getState().session!.spent).toBe("2000000");
    expect(chain.sent).toHaveLength(1);
  });
  it("doesn't pay again in the same message for what an unknown payment may have bought", async () => {
    const engine = await open();
    policy = async (body, pass) => { if (!isPayment(body)) return pass(); await pass(); throw new TypeError("fetch failed"); };
    let n = 0;
    model = () => (n < 2 ? reply("", [auditCall(`t${(n += 1)}`)]) : reply("Unsure."));
    await engine.send("Check it");
    expect(paid).toHaveLength(1);
    expect(paymentsOf(engine).map(({ state }) => state)).toEqual(["unknown", "refused"]);
    expect((chats[2] as { results: unknown[] }).results).toMatchObject([{ id: "t2", status: "refused", reason: expect.stringMatching(/unconfirmed/) }]);
    // Asking again is the visitor's decision.
    n = 1;
    await engine.send("Try it again");
    expect(paid).toHaveLength(2);
  });
  it("doesn't accept a valid receipt for something else", async () => {
    policy = async (body, pass) => {
      if (!isPayment(body)) return pass();
      const payment = body.paymentPayload as { resource: { url: string } };
      const other = payment.resource.url.replace(WALLET, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
      return POST(new Request("http://localhost" + AGENT_POLICY_PATH, { method: "POST", body: JSON.stringify({ ...body, input: { address: new URL(other).searchParams.get("address") }, paymentPayload: { ...payment, resource: { ...payment.resource, url: other } } }) }));
    };
    const engine = await audited();
    expect(paymentsOf(engine)[0]).toMatchObject({ bought: { receiptValid: false }, reason: expect.stringMatching(/didn’t verify/) });
  });
  it("says so when the receipt doesn't verify", async () => {
    policy = async (body, pass) => {
      const response = await pass();
      if (!isPayment(body)) return response;
      const bought = (await response.json()) as { receipt: { fields: { payer: string } } };
      bought.receipt.fields.payer = "someone else";
      return Response.json(bought);
    };
    const engine = await audited();
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "settled", bought: { receiptValid: false }, reason: expect.stringMatching(/didn’t verify/) });
    expect(last(engine)).toMatchObject({ text: expect.stringMatching(/didn’t verify/) });
  });
});

describe("what was signed", () => {
  const stepsOf = (payment: Payment | undefined) => payment?.signed?.map(({ step }) => step);
  const verified = async (payment: Payment) => {
    for (const signed of payment.signed!) {
      expect((await checkSigned(signed)).valid, signed.step).toBe(true);
      expect((await checkSigned(signed, true)).valid, signed.step).toBe(false);
    }
  };

  it("has the real budget, payment and receipt signatures, and each one verifies", async () => {
    const engine = await open();
    await engine.run(PRESETS[1]!); await engine.run(PRESETS[1]!);
    const [first, second] = paymentsOf(engine) as [Payment, Payment];
    for (const payment of [first, second]) {
      expect(stepsOf(payment)).toEqual(["budget", "payment", "receipt"]);
      await verified(payment);
      expect(payment.signed!.map(({ signMs }) => signMs)).toEqual([expect.any(Number), expect.any(Number), null]);
      expect(payment.signed![0]!.signMs).toBeGreaterThan(0); expect(payment.signed![1]!.signMs).toBeGreaterThan(0);
      expect(payment.signed![2]).toMatchObject({ signature: payment.bought!.receipt.signature, publicKey: payment.bought!.receipt.publicKey });
    }
    const { certificate } = engine.getState();
    expect(first.signed![0]).toMatchObject({ signature: certificate!.signature, publicKey: certificate!.fields.ownerPublicKey });
    expect(second.signed![0]).toBe(first.signed![0]);
    expect(first.signed![1]!.publicKey).toBe(certificate!.fields.agentPublicKey);
    expect(second.signed![1]!.signature).not.toBe(first.signed![1]!.signature);
    expect(paid).toHaveLength(2); expect(chain.sent).toHaveLength(2);
  });
  it("shows the payment's signature while the payment is still being settled", async () => {
    const engine = await open();
    let settle = () => {};
    policy = async (body, pass) => { if (isPayment(body)) await new Promise<void>((done) => { settle = done; }); return pass(); };
    const running = engine.run(PRESETS[1]!);
    await vi.waitFor(() => expect(paid).toHaveLength(1));
    const waiting = paymentsOf(engine)[0]!;
    expect(waiting.state).toBe("paying");
    expect(stepsOf(waiting)).toEqual(["budget", "payment"]);
    expect(chain.sent).toHaveLength(0);
    await verified(waiting);
    settle(); await running;
    expect(paymentsOf(engine)[0]!.signed!.slice(0, 2)).toEqual(waiting.signed);
  });
  it("keeps the budget and the payment when the payment is refused or its result is unknown", async () => {
    const engine = await open();
    engine.setBudget(LOW_BUDGET);
    await engine.run(PRESETS[0]!);
    expect(paymentsOf(engine)[0]!.state).toBe("refused");
    policy = async (body, pass) => { if (isPayment(body)) throw new TypeError("fetch failed"); return pass(); };
    await engine.run(PRESETS[1]!);
    expect(paymentsOf(engine)[1]!.state).toBe("unknown");
    for (const payment of paymentsOf(engine)) { expect(stepsOf(payment)).toEqual(["budget", "payment"]); await verified(payment); }
  });
  it("shows only the budget when the agent signed nothing", async () => {
    policy = async (body, pass) => (isPayment(body) ? pass() : Response.json({ accepts: [] }, { status: 402 }));
    const engine = await open();
    await engine.run(PRESETS[1]!);
    expect(stepsOf(paymentsOf(engine)[0])).toEqual(["budget"]);
  });
  it("shows a receipt that doesn't verify as it arrived", async () => {
    policy = async (body, pass) => {
      const response = await pass();
      if (!isPayment(body)) return response;
      const bought = (await response.json()) as { receipt: { fields: { payer: string } } };
      bought.receipt.fields.payer = "someone else";
      return Response.json(bought);
    };
    const engine = await open();
    await engine.run(PRESETS[1]!);
    const payment = paymentsOf(engine)[0]!;
    expect(payment).toMatchObject({ state: "settled", bought: { receiptValid: false } });
    expect(stepsOf(payment)).toEqual(["budget", "payment", "receipt"]);
    expect(Buffer.from(payment.signed![2]!.message, "base64").toString()).toContain("someone else");
    expect((await checkSigned(payment.signed![2]!)).valid).toBe(false);
  });
  it("still pays once when showing the signature throws", async () => {
    const engine = await open();
    let thrown = 0;
    engine.subscribe(() => { if (!thrown && paymentsOf(engine)[0]?.state === "paying" && stepsOf(paymentsOf(engine)[0])!.length === 2) { thrown += 1; throw new Error("render"); } });
    await engine.run(PRESETS[1]!);
    expect(thrown).toBe(1); expect(paid).toHaveLength(1);
    expect(paymentsOf(engine)[0]!.state).toBe("settled");
  });
  it("sends nothing when the visitor starts over as the signature appears", async () => {
    const engine = await open();
    engine.subscribe(() => { if (stepsOf(paymentsOf(engine)[0])?.length === 2) engine.reset(); });
    await engine.run(PRESETS[1]!);
    expect(paid).toHaveLength(0); expect(engine.getState().entries).toEqual([]);
  });
  it("puts no secret key bytes in the state", async () => {
    secrets.length = 0;
    const engine = await open(), states: unknown[] = [];
    engine.subscribe(() => states.push(engine.getState()));
    await engine.run(PRESETS[1]!);
    // Every string in every state, as text and decoded. Nothing in the state may be raw bytes.
    const texts = new Set<string>(), seen = new Set<unknown>();
    const walk = (value: unknown) => {
      if (typeof value === "string") texts.add(value);
      if (typeof value !== "object" || value === null || seen.has(value)) return;
      seen.add(value);
      expect(ArrayBuffer.isView(value)).toBe(false);
      Object.values(value).forEach(walk);
    };
    states.forEach(walk);
    const readings = [...texts].flatMap((text) => [Buffer.from(text), Buffer.from(text, "base64"), Buffer.from(text, "hex")]);
    const holds = (bytes: Uint8Array) => readings.some((reading) => reading.includes(Buffer.from(bytes)));
    expect(holds(Buffer.from(engine.getState().certificate!.fields.ownerPublicKey, "base64"))).toBe(true);
    expect(secrets.map(({ length }) => length).sort((a, b) => a - b)).toEqual([32, 2560, 4032]);
    for (const secret of secrets) {
      // A secret key starts with 32 bytes that its public key has too, and bytes 64 to 128 are a hash of the public key.
      const parts = secret.length === 32 ? [secret] : [secret.subarray(32, 64), ...Array.from({ length: Math.floor((secret.length - 128) / 32) }, (_, i) => secret.subarray(128 + i * 32, 160 + i * 32))];
      expect(parts.some(holds)).toBe(false);
    }
  });
});

describe("the engine", () => {
  it("keeps one state object until something changes", async () => {
    const engine = await open(), before = engine.getState();
    expect(engine.getState()).toBe(before);
    engine.setBudget({ cap: 1, maxPerRequest: 1 }); engine.setBudget({ cap: 10_000_000, maxPerRequest: 20_000_000 });
    expect(engine.getState()).toBe(before);
    engine.setBudget(LOW_BUDGET);
    expect(engine.getState().budget).toEqual(LOW_BUDGET);
    await engine.run(PRESETS[1]!);
    engine.setBudget({ cap: 20_000_000, maxPerRequest: 5_000_000 });
    expect(engine.getState().budget).toEqual(LOW_BUDGET);
  });
  it("runs a preset without the model and marks its words", async () => {
    const engine = await open();
    await engine.run(PRESETS[1]!);
    expect(chats).toHaveLength(0);
    expect(last(engine)).toMatchObject({ by: "preset", text: expect.stringMatching(/slot 1,234, in epoch 9, which is 41\.5% complete.*paid 0\.001 test SOL/) });
    await engine.run(auditPreset(WALLET));
    expect(paid.at(-1)).toMatchObject({ endpoint: "mainnet/quantum-audit", amount: "2000000", input: { address: WALLET } });
  });
  it("runs one thing at a time", async () => {
    const engine = await open();
    await Promise.all([engine.run(PRESETS[1]!), engine.run(PRESETS[1]!), engine.send("Hi")]);
    expect(paid).toHaveLength(1); expect(chats).toHaveLength(0);
    // The second time nothing is left to sign or fund, so both start in the same moment.
    await Promise.all([engine.run(PRESETS[1]!), engine.run(PRESETS[1]!)]);
    expect(paid).toHaveLength(2);
  });
  it("drops the limit that shows a refusal when the visitor starts over, and keeps a chosen one", () => {
    const engine = createChatEngine(), normal = engine.getState().budget;
    engine.setBudget(LOW_BUDGET);
    engine.reset();
    expect(engine.getState().budget).toEqual(normal);
    engine.setBudget({ cap: 25_000_000, maxPerRequest: 2_000_000 });
    engine.reset();
    expect(engine.getState().budget).toEqual({ cap: 25_000_000, maxPerRequest: 2_000_000 });
  });
  it("ignores late answers after a reset, and signs a new budget next time", async () => {
    const engine = await open();
    let answer = (_: Response) => {};
    model = () => new Promise<Response>((done) => { answer = done; });
    const sent = engine.send("Slow");
    await vi.waitFor(() => expect(chats).toHaveLength(1));
    const first = engine.getState().certificate!.id;
    engine.reset();
    expect(engine.getState()).toMatchObject({ entries: [], certificate: null, busy: null, chat: true });
    const clean = engine.getState();
    answer(reply("Late.", [auditCall()]));
    await sent;
    expect(engine.getState()).toBe(clean);
    expect(paid).toHaveLength(0);
    await engine.run(PRESETS[1]!);
    expect(engine.getState().certificate!.id).not.toBe(first);
  });
  it("sends no payment after a reset, even one that is being signed", async () => {
    const engine = await open();
    engine.subscribe(() => { if (paymentsOf(engine)[0]?.state === "paying") engine.reset(); });
    await engine.run(PRESETS[1]!);
    expect(paid).toHaveLength(0);
    expect(engine.getState()).toMatchObject({ entries: [], certificate: null, session: null, busy: null });
  });
  it("asks for a new budget when the old one has expired", async () => {
    const engine = await open();
    await engine.run(PRESETS[1]!);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 3_700_000);
    await engine.run(PRESETS[1]!);
    vi.mocked(Date.now).mockRestore();
    expect(last(engine)).toMatchObject({ kind: "notice", text: expect.stringMatching(/expired/) });
    expect(paid).toHaveLength(1);
  });
});

describe("trimmed data", () => {
  it("stays valid and within the limit", () => {
    const long = { ...audit, readiness: { thisAddress: [{ id: "public_key" }], generalGuidance: ["x".repeat(8_000)] } };
    expect(trimData("check_wallet", audit, CHAT_LIMITS.result)).toBe(audit);
    expect(trimData("check_wallet", long, CHAT_LIMITS.result)).toMatchObject({ exposure: audit.exposure, findings: [{ id: "public_key" }] });
    const huge = { exposure: { meaning: "é\n\"".repeat(9_000) } };
    expect(JSON.stringify(trimData("check_wallet", huge, CHAT_LIMITS.result)).length).toBeLessThanOrEqual(CHAT_LIMITS.result);
  });
  it("leaves out what the answer doesn't have", () => {
    expect(describeData("check_wallet", audit)).toBe("The key is on Mainnet. It holds 1.5 SOL on Mainnet. It has at least 1,000 transactions. PQ402 grades its exposure D.");
    expect(describeData("read_solana", null)).toBe("The answer arrived. Its data is with the payment.");
  });
});

describe("a chat that can't answer now", () => {
  const stop = (error: string) => Response.json({ ok: false, error, message: "Stop.", ...(error === "chat_busy" && { retryAfterSeconds: 0.01 }) }, { status: 503 });
  /** The model asks for one audit. What it does with the results is up to the test. */
  const buying = (after: (tries: number) => Response) => { let tries = 0; model = (body) => ("text" in body ? reply("Checking.", [auditCall()]) : after((tries += 1))); };
  const results = () => chats.filter((body) => "results" in body);

  it("knows from the start, or from a refusal, that the day is used up", async () => {
    status = { available: true, usedUp: true };
    const full = await open();
    expect(full.getState().usedUp).toBe(true);
    await full.send("Hi");
    expect(chats).toHaveLength(0);
    await full.run(PRESETS[0]!);
    expect(paid).toHaveLength(1);
    full.reset();
    expect(full.getState().usedUp).toBe(true);

    status = { available: true, usedUp: false };
    const engine = await open();
    model = () => stop("daily_limit");
    expect(await engine.send("Hi")).toBe(true);
    expect(engine.getState()).toMatchObject({ chat: true, usedUp: true });
  });

  it("gives the message back when it is busy before a purchase", async () => {
    const engine = await open();
    model = () => stop("chat_busy");
    expect(await engine.send("Hi")).toBe(false);
    expect(engine.getState()).toMatchObject({ usedUp: false, unanswered: false, busy: null });
    expect(engine.getState().entries.map(({ kind }) => kind)).toEqual(["notice"]);
    expect(chats).toHaveLength(1); expect(paid).toHaveLength(0);
  });

  it("sends the same results again when it is busy after a purchase, and pays once", async () => {
    const engine = await open();
    buying((tries) => (tries < 3 ? stop("chat_busy") : reply("Done.")));
    expect(await engine.send("Audit it")).toBe(true);
    expect(last(engine)).toMatchObject({ by: "model", text: "Done." });
    expect(results()).toHaveLength(3);
    expect(new Set(results().map((body) => JSON.stringify(body))).size).toBe(1);
    expect(paid).toHaveLength(1);
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "settled", bought: { receiptValid: true } });
  });

  it("keeps the answer for a click when it stays busy, and still pays once", async () => {
    const engine = await open();
    buying(() => stop("chat_busy"));
    await engine.send("Audit it");
    expect(engine.getState()).toMatchObject({ unanswered: true, usedUp: false, busy: null });
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "settled" });
    // A new message would end the open purchase on the server, so it waits.
    const before = chats.length;
    expect(await engine.send("Hello?")).toBe(false);
    expect(chats).toHaveLength(before);
    buying(() => reply("Done."));
    await engine.getAnswer();
    expect(last(engine)).toMatchObject({ by: "model", text: "Done." });
    expect(engine.getState().unanswered).toBe(false);
    expect(new Set(results().map((body) => JSON.stringify(body))).size).toBe(1);
    expect(paid).toHaveLength(1);
    await engine.getAnswer();
    expect(chats).toHaveLength(before + 1);
  });

  it("shows the purchased data when the day ends after a purchase, and pays once", async () => {
    const engine = await open();
    buying(() => stop("daily_limit"));
    await engine.send("Audit it");
    const data = engine.getState().entries.find((entry) => entry.kind === "agent" && entry.by === "data");
    expect(data).toMatchObject({ text: expect.stringContaining("The key is on Mainnet.") });
    expect(engine.getState()).toMatchObject({ usedUp: true, unanswered: false });
    expect(paymentsOf(engine)[0]).toMatchObject({ state: "settled", bought: { receiptValid: true } });
    expect(paid).toHaveLength(1);
  });

  it("forgets an owed answer when the visitor starts over", async () => {
    const engine = await open();
    buying(() => stop("chat_busy"));
    await engine.send("Audit it");
    engine.reset();
    expect(engine.getState().unanswered).toBe(false);
    const before = chats.length;
    await engine.getAnswer();
    expect(chats).toHaveLength(before); expect(paid).toHaveLength(1);
  });
});

it("a refusal on purpose is refused by its own signed budget and leaves the conversation's alone", async () => {
  const engine = await open();
  await engine.run(PRESETS[1]!);
  const before = engine.getState();
  await engine.run(PRESETS[0]!, LOW_BUDGET);
  const [first, second] = paymentsOf(engine);
  expect(second).toMatchObject({ state: "refused" });
  expect(second!.signed!.map(({ step }) => step)).toEqual(["budget", "payment"]);
  expect(second!.signed![0]!.signature).not.toBe(first!.signed![0]!.signature);
  expect(engine.getState()).toMatchObject({ budget: before.budget, session: before.session, certificate: before.certificate });
  expect(chain.sent).toHaveLength(1); expect(faucets).toBe(1);
  await engine.run(PRESETS[0]!);
  expect(paymentsOf(engine)[2]).toMatchObject({ state: "settled" });
});

it("a snapshot leads with a number that says something, and never with a fee of zero", () => {
  const read = (priorityFees: object) => describeData("read_solana", { mainnet: { slot: 1234, epoch: { number: 9, percentComplete: 41.5 }, priorityFees } });
  expect(read({ zeroSlots: 131, sampledSlots: 150, median: 0 })).toBe("In 131 of 150 recent blocks, a transaction got in without a priority fee. Mainnet is at slot 1,234, in epoch 9, which is 41.5% complete.");
  expect(read({ zeroSlots: 0, sampledSlots: 150, median: 12 })).toMatch(/^Mainnet is at slot 1,234.*12 micro-lamports/);
  expect(read({ median: 0 })).not.toContain("micro-lamports");
});
