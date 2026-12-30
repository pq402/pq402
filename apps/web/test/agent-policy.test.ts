import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair, base58Encode, base64ToBytes, bytesToBase64, computeTransactionId, createFacilitator, createPaymentPayload, deriveMlDsa44Keypair, deriveMlDsa65Keypair,
  EdgenetRpc, encodeHeaderJson, MemoryPaymentStore, RpcError, verifyDeliveryReceipt, type Facilitator, type PaymentPayload, type PaymentRequired,
} from "@pq402xyz/sdk";
import { certificateId, issueCertificate, readCertificate, signCertificate, validity } from "../src/lib/agent-policy";
import { release, reserve, RELEASE_SCRIPT, RESERVE_SCRIPT } from "../src/lib/agent-policy-budget";
import { broadcastNothing } from "../src/lib/agent-policy-check";
import { TOOLS } from "../src/lib/agent-chat-rules";
import { summarize } from "../src/lib/agent-policy-client";
import { CHECKS, fixedPrice, formatSol, type CertificateFields, type PolicyCheck } from "../src/lib/agent-policy-rules";
import { Unavailable } from "../src/lib/paid";
import { resetRateLimiters } from "../src/lib/rate-limit";

const CONFIRMED = { slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" as const };
/** Stands in for the network only. Every signature and check below is real. */
class StubRpc extends EdgenetRpc {
  sent: string[] = [];
  sendError: Error | null = null;
  resourceError = false;
  epoch: object = {};
  /** What a simulation of the payment finds wrong with it. */
  simulated: unknown = null;
  override async getLatestBlockhash() { return { blockhash: base58Encode(crypto.getRandomValues(new Uint8Array(32))), lastValidBlockHeight: 1 }; }
  override async getBalance() { return 1_000_000_000n; }
  override async getSignatureStatus() { return null; }
  override async sendTransaction(wire: Uint8Array) {
    if (this.sendError) throw this.sendError;
    this.sent.push(computeTransactionId(wire));
    return "";
  }
  override async confirm() { await new Promise((done) => setTimeout(done, 5)); return CONFIRMED; }
  override async call<T>(method: string): Promise<T> {
    if (method === "simulateTransaction") return { value: this.simulated === undefined ? undefined : { err: this.simulated } } as T;
    if (this.resourceError) throw new Error("https://rpc.example/?key=secret");
    return { absoluteSlot: 9, blockHeight: 8, epoch: 1, slotIndex: 1, slotsInEpoch: 10, transactionCount: 5, ...this.epoch } as T;
  }
}
class BrokenStore extends MemoryPaymentStore { override async claim(): Promise<boolean> { throw new Error("down"); } }

let rpc: StubRpc, facilitator: Facilitator, payments: MemoryPaymentStore;
vi.mock("@/lib/facilitator", () => ({ getFacilitator: () => facilitator, neverSettle: async (id: string) => { await payments.claim(id, 86_400).catch(() => false); } }));
const lookups = { audit: vi.fn(), snapshot: vi.fn() };
vi.mock("@/lib/paid-audit", async (original) => ({ ...(await original<object>()), audit: (address: string) => lookups.audit(address) }));
vi.mock("../src/lib/paid-audit", async (original) => ({ ...(await original<object>()), audit: (address: string) => lookups.audit(address) }));
vi.mock("../src/lib/paid-snapshot", () => ({ snapshot: () => lookups.snapshot() }));
const { POST } = await import("../src/app/api/v1/agent-policy/execute/route");

const facilitatorKey = agentFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(11)));
const newFacilitator = (store = new MemoryPaymentStore()) => (payments = store, createFacilitator({
  keys: { ephemeral: false, mldsa44: { ...facilitatorKey, keypair: deriveMlDsa44Keypair(new Uint8Array(32).fill(11)) }, mldsa65: deriveMlDsa65Keypair(new Uint8Array(32).fill(12)) } as never,
  rpc, store, autoAirdrop: false,
}));
const agent = agentFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(21)));
const stranger = agentFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(22)));
const owner = deriveMlDsa65Keypair(new Uint8Array(32).fill(23));
const HOUR = 3_600_000;
const limits = { maxPerRequest: 5_000_000, sessionCap: 10_000_000, lifetimeMs: HOUR, scope: ["edgenet/epoch", "edgenet/blockhash"] as const };
const issue = (change: Partial<typeof limits> = {}, now?: number) => issueCertificate(agent, { ...limits, ...change }, now);

const post = (body: unknown, headers: HeadersInit = {}) =>
  POST(new Request("https://pq402.com/api/v1/agent-policy/execute", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
type Order = { endpoint?: string; amount?: string };
async function payment({ endpoint = "edgenet/epoch", amount = "2000000" }: Order = {}, signer = agent, moves = amount): Promise<PaymentPayload> {
  const required = (await (await post({ endpoint, amount })).json()) as PaymentRequired;
  const accepted = required.accepts[0]!;
  const payload = await createPaymentPayload({ required, requirements: { ...accepted, amount: moves }, keys: { agent: signer } });
  return { ...payload, accepted };
}
const send = (certificate: unknown, paymentPayload: PaymentPayload, { endpoint = "edgenet/epoch", amount = "2000000" }: Order = {}) => post({ endpoint, amount, certificate, paymentPayload });
type Body = { ok?: boolean; error?: string; message?: string; checks: PolicyCheck[]; session: { spent: string; remaining: string }; transaction: string; receipt: Parameters<typeof verifyDeliveryReceipt>[0]; reservationHeld?: boolean };
async function refused(response: Response, code: string, check: string) {
  const body = (await response.json()) as Body;
  expect([response.status, body.error]).toEqual([403, code]);
  expect(body.checks.map(({ id }) => id)).toEqual(Object.keys(CHECKS));
  const at = body.checks.findIndex(({ id }) => id === check);
  expect(body.checks.map(({ outcome }) => outcome)).toEqual(body.checks.map((_, i) => (i < at ? "pass" : i === at ? "fail" : "not_run")));
  return body;
}

beforeEach(() => {
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
  for (const name of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "VERCEL"]) vi.stubEnv(name, "");
  resetRateLimiters();
  rpc = new StubRpc();
  facilitator = newFacilitator();
  lookups.audit.mockReset().mockImplementation(async (address: string) => ({ address, exposure: { status: "exposed" }, account: { sol: "1.5" } }));
  lookups.snapshot.mockReset().mockResolvedValue({ mainnet: { slot: 1234, epoch: { number: 9, percentComplete: 12.5 } } });
});

describe("delegation certificate", () => {
  it("is accepted as issued, with a new owner and nonce each time", () => {
    const [a, b] = [issue(), issue()];
    expect(readCertificate(JSON.parse(JSON.stringify(a)))).toEqual({ certificate: a });
    expect(a.id).not.toBe(b.id);
    expect(a.fields.ownerPublicKey).not.toBe(b.fields.ownerPublicKey);
    expect(a.fields.scope).toEqual(["edgenet/blockhash", "edgenet/epoch"]);
  });

  it("refuses unknown, missing and non-canonical fields, even when the owner signed them", () => {
    const base = issue();
    const withoutNonce = Object.fromEntries(Object.entries(base.fields).filter(([key]) => key !== "nonce"));
    const signed = (fields: object) => signCertificate(fields as CertificateFields, owner.secretKey);
    const change = (fields: object) => signed({ ...base.fields, ...fields });
    const spaced = base.fields.agentPublicKey.replace(/.$/, "\n");
    const bad: unknown[] = [
      null, [], "x", {}, { ...base, extra: 1 }, { fields: base.fields, signature: base.signature }, { ...base, id: "0".repeat(64) }, { ...base, signature: base.signature.slice(4) },
      signed(withoutNonce), change({ note: "x" }), change({ nonce: "A".repeat(32) }), change({ type: "x" }), change({ version: "1" }), change({ network: "solana-mainnet-bridge" }),
      change({ maxPerRequest: 5_000_000 }), change({ maxPerRequest: "05000000" }), change({ maxPerRequest: "5e6" }), change({ maxPerRequest: "999999" }), change({ maxPerRequest: "100000001" }),
      change({ sessionCap: "250000001" }), change({ sessionCap: "9999999" }), change({ maxPerRequest: "20000000" }),
      change({ scope: [] }), change({ scope: ["edgenet/epoch", "edgenet/blockhash"] }), change({ scope: ["edgenet/epoch", "edgenet/epoch"] }), change({ scope: ["*"] }), change({ scope: "edgenet/epoch" }),
      change({ expiresAt: new Date(Date.parse(base.fields.issuedAt) + 24 * HOUR + 1).toISOString() }), change({ expiresAt: base.fields.issuedAt }), change({ expiresAt: "2030-01-01" }), change({ issuedAt: 0 }),
      change({ agentAddress: base58Encode(stranger.address) }), change({ agentPublicKey: spaced }), change({ ownerPublicKey: base.fields.agentPublicKey }),
    ];
    for (const value of bad) expect(readCertificate(value), JSON.stringify(value)?.slice(0, 80)).toHaveProperty("problem");
  });

  it("allows a small clock difference for issuedAt and none for the expiry", () => {
    const { fields } = issue({}, 1_800_000_000_000);
    expect(validity(fields, 1_800_000_000_000 - 60_000)).toBe("valid");
    expect(validity(fields, 1_800_000_000_000 - 60_001)).toBe("not_yet_valid");
    expect(validity(fields, 1_800_000_000_000 + HOUR - 1)).toBe("valid");
    expect(validity(fields, 1_800_000_000_000 + HOUR)).toBe("expired");
  });

  it("writes lamports as SOL exactly", () => {
    expect(["1000000", "2000000", "250000000", "1", "1000000000", "0"].map(formatSol)).toEqual(["0.001", "0.002", "0.250", "0.000000001", "1.000", "0.000"]);
  });
});

describe("POST /api/v1/agent-policy/execute", () => {
  it("asks for the requested amount, then settles a payment inside the limits", async () => {
    const asked = await post({ endpoint: "edgenet/epoch", amount: "2000000" });
    const required = (await asked.json()) as PaymentRequired;
    expect([asked.status, required.accepts[0]!.amount, required.resource.url]).toEqual([402, "2000000", "https://pq402.com/api/v1/agent-policy/execute?endpoint=edgenet/epoch"]);
    const response = await send(issue(), await payment());
    const body = (await response.json()) as Body;
    expect(response.status).toBe(200);
    expect(body.checks.every(({ outcome }) => outcome === "pass")).toBe(true);
    expect(body.session).toMatchObject({ spent: "2000000", remaining: "8000000" });
    expect(verifyDeliveryReceipt(body.receipt).valid).toBe(true);
    expect(body.receipt.fields).toMatchObject({ transaction: body.transaction, amount: "2000000", payer: base58Encode(agent.address) });
    expect(rpc.sent).toEqual([body.transaction]);
  });

  it("refuses an overspend without co-signing it", async () => {
    const settle = vi.spyOn(facilitator, "settle");
    const body = await refused(await send(issue(), await payment({ amount: "5000001" }), { amount: "5000001" }), "over_max_per_request", "per_request");
    expect(body.message).toContain("0.005");
    expect(settle).not.toHaveBeenCalled();
    expect(rpc.sent).toEqual([]);
  });

  it("refuses tampered, foreign, expired and early certificates", async () => {
    const good = issue(), paid = await payment();
    await refused(await send(undefined, paid), "certificate_invalid", "certificate");
    const raised = { ...good.fields, maxPerRequest: "9000000" };
    await refused(await send({ ...good, fields: raised }, paid), "certificate_invalid", "certificate");
    await refused(await send({ fields: raised, signature: good.signature, id: certificateId(raised) }, paid), "owner_signature_invalid", "owner_signature");
    await refused(await send({ ...good, signature: issue().signature }, paid), "owner_signature_invalid", "owner_signature");
    await refused(await send(issue({}, Date.now() - HOUR - 1), paid), "certificate_expired", "validity");
    await refused(await send(issue({}, Date.now() + 120_000), paid), "certificate_not_yet_valid", "validity");
    expect(rpc.sent).toEqual([]);
  });

  it("never co-signs a payment it refused, on any route", async () => {
    const certificate = issue();
    const settleDirectly = (paymentPayload: PaymentPayload) => facilitator.settle({ x402Version: 2, paymentPayload, paymentRequirements: paymentPayload.accepted });
    const over = await payment({ amount: "6000000" });
    expect((await send(certificate, over, { amount: "6000000" })).status).toBe(403);
    const outside = await payment({ endpoint: "edgenet/performance" });
    expect((await send(certificate, outside, { endpoint: "edgenet/performance" })).status).toBe(403);
    for (const refusedPayment of [over, outside]) expect(await settleDirectly(refusedPayment)).toMatchObject({ success: false, errorReason: "transaction_replayed" });
    // Someone else's payment under this certificate isn't the agent's to spoil.
    const foreign = await payment({}, stranger);
    expect((await send(certificate, foreign)).status).toBe(403);
    expect(await settleDirectly(foreign)).toMatchObject({ success: true });
    expect(rpc.sent).toHaveLength(1);
  });

  it("refuses an endpoint outside the scope", async () => {
    const order = { endpoint: "edgenet/performance" };
    await refused(await send(issue(), await payment(order), order), "endpoint_out_of_scope", "scope");
  });

  it("judges the signed transaction, not the caller's description of it", async () => {
    const certificate = issue();
    await refused(await send(certificate, await payment({}, stranger)), "agent_mismatch", "agent");
    const posing = await payment({}, stranger);
    await refused(await send(certificate, { ...posing, payload: { ...posing.payload, payer: base58Encode(agent.address) } as never }), "payment_invalid", "payment");
    // The facilitator alone accepts overpayment, so a price inside the limit could hide a larger transfer.
    await refused(await send(certificate, await payment({}, agent, "9000000")), "amount_mismatch", "amount");
    await refused(await send(certificate, await payment({}, agent, "1000000")), "payment_invalid", "payment");
    const broken = await payment();
    const wire = base64ToBytes((broken.payload as { transaction: string }).transaction);
    wire[wire.length - 1]! ^= 1;
    await refused(await send(certificate, { ...broken, payload: { ...broken.payload, transaction: bytesToBase64(wire) } as never }), "payment_invalid", "payment");
    expect(rpc.sent).toEqual([]);
  });

  it("ignores a payment in a header, which has no certificate", async () => {
    const header = encodeHeaderJson(await payment({ amount: "900000000" }));
    const response = await post({ endpoint: "edgenet/epoch", amount: "900000000" }, { "PAYMENT-SIGNATURE": header, "X-PAYMENT": header });
    expect(response.status).toBe(402);
    expect(rpc.sent).toEqual([]);
  });

  it("counts a replayed payment once", async () => {
    const certificate = issue(), paid = await payment();
    expect((await send(certificate, paid)).status).toBe(200);
    const body = await refused(await send(certificate, paid), "payment_already_used", "replay");
    expect(body.session.spent).toBe("2000000");
    expect(rpc.sent).toHaveLength(1);
  });

  it("never settles more than the session cap when requests arrive together", async () => {
    const certificate = issue();
    const paid = await Promise.all(Array.from({ length: 8 }, () => payment()));
    const answers = await Promise.all([...paid, paid[0]!].map((one) => send(certificate, one)));
    const bodies = (await Promise.all(answers.map((answer) => answer.json()))) as Body[];
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(5);
    expect(bodies.map(({ error }) => error).filter(Boolean).sort()).toEqual(["payment_already_used", "session_cap_reached", "session_cap_reached", "session_cap_reached"]);
    expect(rpc.sent).toHaveLength(5);
  });

  it("gives the budget back only when nothing was broadcast", async () => {
    const certificate = issue();
    facilitator = newFacilitator(new BrokenStore());
    const paid = await payment();
    const unsent = (await (await send(certificate, paid)).json()) as Body;
    expect(unsent).toMatchObject({ error: "payment_store_unavailable", reservationHeld: false, session: { spent: "0" } });

    facilitator = newFacilitator();
    rpc.sendError = new RpcError("https://rpc.example/?key=secret timed out");
    const unclear = await send(certificate, paid);
    const text = await unclear.text();
    expect(unclear.status).toBe(402);
    expect(JSON.parse(text)).toMatchObject({ error: "settlement_failed", reservationHeld: true, session: { spent: "2000000" } });
    expect(text).not.toContain("secret");
  });

  it("reads settlement results conservatively", () => {
    const failed = (errorReason: string, transaction = "ab") => ({ success: false, errorReason, transaction, network: "" });
    expect(broadcastNothing(failed("invalid_agent_signature", ""))).toBe(true);
    expect(broadcastNothing(failed("payment_store_unavailable"))).toBe(true);
    expect(broadcastNothing(failed("settlement_failed"))).toBe(false);
    expect(broadcastNothing(failed("transaction_replayed"))).toBe(false);
    expect(broadcastNothing({ ...failed(""), success: true })).toBe(false);
  });

  it("sells no performance sample that isn't whole numbers", async () => {
    const { readEndpoint } = await import("../src/lib/agent-policy-endpoints");
    const sample = { slot: 9, numSlots: 4, numTransactions: 5, samplePeriodSecs: 2 };
    const reading = (samples: unknown) => readEndpoint["edgenet/performance"]({ call: async () => samples } as unknown as EdgenetRpc, {});
    expect(await reading([sample])).toEqual({ samples: [{ slot: 9, seconds: 2, slots: 4, transactions: 5, averageSlotMs: 500 }] });
    for (const bad of [null, [], [null], [sample, { ...sample, slot: -1 }], [{ ...sample, numSlots: "4" }], [{ ...sample, numTransactions: 2 ** 53 }], [{ ...sample, samplePeriodSecs: undefined }]]) {
      await expect(reading(bad), JSON.stringify(bad)).rejects.toThrow();
    }
  });

  it("takes no payment when the lookup or the session store fails", async () => {
    const certificate = issue(), paid = await payment();
    rpc.resourceError = true;
    const lookup = await send(certificate, paid);
    expect([lookup.status, await lookup.text()]).toEqual([503, '{"ok":false,"error":"resource_unavailable"}']);
    rpc.resourceError = false;
    for (const bad of [{ absoluteSlot: -9 }, { transactionCount: -1 }]) {
      rpc.epoch = bad;
      expect((await send(certificate, paid)).status).toBe(503);
    }
    rpc.epoch = {};
    vi.stubEnv("VERCEL", "1");
    const unshared = await send(certificate, paid);
    expect([unshared.status, ((await unshared.json()) as Body).error]).toEqual([503, "policy_store_unavailable"]);
    vi.stubEnv("KV_REST_API_URL", "https://redis.example"); vi.stubEnv("KV_REST_API_TOKEN", "t");
    for (const reply of [() => Response.json({ error: "x" }, { status: 500 }), () => Response.json({ result: null }), () => { throw new Error("offline"); }]) {
      vi.stubGlobal("fetch", vi.fn(async () => reply()));
      expect(((await (await send(certificate, paid)).json()) as Body).error).toBe("policy_store_unavailable");
    }
    expect(rpc.sent).toEqual([]);
  });

  it("refuses malformed requests", async () => {
    const cases: [unknown, number, string][] = [
      ["{", 400, "invalid_json"], [[], 400, "invalid_request"], [{ endpoint: "edgenet/epoch", amount: "1", policy: 1 }, 400, "invalid_request"],
      [{ endpoint: "toString", amount: "1" }, 400, "unknown_endpoint"], [{ endpoint: "edgenet/epoch", amount: 1 }, 400, "invalid_amount"], [{ endpoint: "edgenet/epoch", amount: "0" }, 400, "invalid_amount"],
      [{ endpoint: "edgenet/epoch", amount: "1000000001" }, 400, "invalid_amount"], [{ endpoint: "edgenet/epoch", amount: "1", paymentPayload: null }, 400, "invalid_payment"],
      [{ endpoint: "edgenet/epoch", amount: "1", paymentPayload: { accepted: {}, payload: { transaction: 5 } } }, 400, "invalid_payment"], ["x".repeat(65_537), 413, "body_too_large"],
    ];
    for (const [body, status, error] of cases) {
      const response = await post(body);
      expect([response.status, ((await response.json()) as Body).error]).toEqual([status, error]);
    }
  });
});

describe("Mainnet lookups under a certificate", () => {
  const [ALICE, BOB] = [base58Encode(agent.address), base58Encode(stranger.address)];
  const audit = (address: string, more: object = {}) => ({ endpoint: "mainnet/quantum-audit", amount: "2000000", input: { address }, ...more });
  const snap = { endpoint: "mainnet/snapshot", amount: "1000000" };
  const certify = (change: object = {}) => issueCertificate(agent, { ...limits, scope: ["mainnet/quantum-audit", "mainnet/snapshot"], ...change });
  async function sign(order: { endpoint: string; amount: string }, moves = order.amount): Promise<PaymentPayload> {
    const required = (await (await post(order)).json()) as PaymentRequired;
    const accepted = required.accepts[0]!;
    return { ...(await createPaymentPayload({ required, requirements: { ...accepted, amount: moves }, keys: { agent } })), accepted };
  }
  const buy = async (certificate: unknown, order: ReturnType<typeof audit> | typeof snap) => post({ ...order, certificate, paymentPayload: await sign(order) });
  const error = async (response: Response) => [response.status, ((await response.json()) as Body).error];

  it("has the prices the agent chat shows", () => {
    for (const { endpoint, lamports } of Object.values(TOOLS)) expect(fixedPrice(endpoint)).toBe(lamports);
    expect(fixedPrice("edgenet/epoch")).toBeNull();
  });

  it("sells both, and the receipt names the audited address", async () => {
    const certificate = certify();
    const first = await buy(certificate, audit(ALICE));
    const body = (await first.json()) as Body & { data: Record<string, unknown> };
    expect(first.status).toBe(200);
    expect(body.receipt.fields).toMatchObject({ amount: "2000000", resource: `https://pq402.com/api/v1/agent-policy/execute?endpoint=mainnet/quantum-audit&address=${ALICE}` });
    expect(verifyDeliveryReceipt(body.receipt).valid).toBe(true);
    expect(lookups.audit.mock.calls).toEqual([[ALICE]]);
    expect(summarize(body.data)).toBe(`${ALICE.slice(0, 4)}…${ALICE.slice(-4)}: public key on Mainnet, 1.5 SOL`);
    const second = (await (await buy(certificate, snap)).json()) as typeof body;
    expect(second.session).toMatchObject({ spent: "3000000" });
    expect(summarize(second.data)).toBe("Mainnet slot 1,234, epoch 9, 12.5% complete");
  });

  it("refuses any other price before it quotes one", async () => {
    for (const order of [audit(ALICE, { amount: "1" }), audit(ALICE, { amount: "1999999" }), { ...snap, amount: "2000000" }]) expect(await error(await post(order))).toEqual([400, "invalid_amount"]);
    // A larger transfer behind the right price is refused too.
    const paid = await sign(audit(ALICE), "3000000");
    await refused(await post({ ...audit(ALICE), certificate: certify(), paymentPayload: paid }), "amount_mismatch", "amount");
    expect(rpc.sent).toEqual([]);
  });

  it("refuses a missing, wrong or unexpected input before it asks for payment", async () => {
    const cases: [object, string][] = [
      [{ ...audit(ALICE), input: undefined }, "address_required"], [{ ...audit(ALICE), input: {} }, "address_required"], [{ ...audit(ALICE), input: null }, "invalid_request"],
      [{ ...audit(ALICE), input: { address: ALICE, history: true } }, "invalid_request"], [audit("0x12"), "invalid_address"], [audit("1".repeat(101)), "invalid_address"],
      [{ ...audit(ALICE), input: { address: 5 } }, "invalid_address"], [audit(`${ALICE}&endpoint=x`), "invalid_address"],
      [{ ...snap, input: { address: ALICE } }, "invalid_request"], [{ endpoint: "edgenet/epoch", amount: "1", input: {} }, "invalid_request"],
    ];
    for (const [order, code] of cases) expect(await error(await post(order)), JSON.stringify(order)).toEqual([400, code]);
    expect(lookups.audit).not.toHaveBeenCalled();
  });

  it("refuses a very long resource URL without parsing it", async () => {
    const certificate = certify(), paid = await sign(audit(ALICE)), url = (paid as { resource: { url: string } }).resource.url;
    const send = (long: string) => post({ ...audit(ALICE), certificate, paymentPayload: { ...paid, resource: { url: long } } });
    // Both match the order. Only their length differs.
    const padded = (length: number) => url.replace("https://", `https://${"a".repeat(length - url.length - 1)}@`);
    expect(await error(await send(padded(2_049)))).toEqual([400, "resource_mismatch"]);
    expect((await send(padded(2_048))).status).toBe(200);
  });

  it("doesn't let a payment quoted for one lookup buy another", async () => {
    const certificate = certify(), paid = await sign(audit(ALICE));
    expect(await error(await post({ ...audit(BOB), certificate, paymentPayload: paid }))).toEqual([400, "resource_mismatch"]);
    expect(await error(await post({ ...audit(ALICE), certificate, paymentPayload: { ...paid, resource: undefined } }))).toEqual([400, "resource_mismatch"]);
    expect(lookups.audit).not.toHaveBeenCalled();
    // The mistake cost nothing, and the payment still buys what it was quoted for, once.
    expect((await post({ ...audit(ALICE), certificate, paymentPayload: paid })).status).toBe(200);
    const again = { ...paid, resource: { ...paid.resource!, url: paid.resource!.url.replace(ALICE, BOB) } };
    await refused(await post({ ...audit(BOB), certificate, paymentPayload: again }), "payment_already_used", "replay");
    expect(rpc.sent).toHaveLength(1);
  });

  it("takes no payment when the lookup fails, and passes on how long to wait", async () => {
    const certificate = certify(), paid = await sign(audit(ALICE));
    lookups.audit.mockRejectedValueOnce(new Unavailable("lookup_busy", 42));
    const busy = await post({ ...audit(ALICE), certificate, paymentPayload: paid });
    expect([busy.status, busy.headers.get("retry-after"), await busy.text()]).toEqual([503, "42", '{"ok":false,"error":"resource_unavailable"}']);
    expect(rpc.sent).toEqual([]);
    expect(((await (await post({ ...audit(ALICE), certificate, paymentPayload: paid })).json()) as Body).session.spent).toBe("2000000");
  });

  it("looks nothing up for a payment that was used, under this certificate or another", async () => {
    const certificate = certify(), paid = await sign(audit(ALICE));
    expect((await post({ ...audit(ALICE), certificate, paymentPayload: paid })).status).toBe(200);
    const forBob = { ...paid, resource: { ...paid.resource!, url: paid.resource!.url.replace(ALICE, BOB) } };
    await refused(await post({ ...audit(BOB), certificate, paymentPayload: forBob }), "payment_already_used", "replay");
    // Anyone can sign themselves another certificate, whose budget has never seen the payment.
    rpc.simulated = "AlreadyProcessed";
    const again = await post({ ...audit(BOB), certificate: certify(), paymentPayload: forBob });
    expect([again.status, await again.json()]).toMatchObject([402, { error: "transaction_replayed", reservationHeld: true }]);
    expect(lookups.audit.mock.calls).toEqual([[ALICE]]);
    expect(rpc.sent).toHaveLength(1);
  });

  it("looks nothing up for a payment above the total", async () => {
    const certificate = certify();
    for (let i = 0; i < 5; i++) expect((await buy(certificate, audit(ALICE))).status).toBe(200);
    await refused(await buy(certificate, audit(BOB)), "session_cap_reached", "session_cap");
    expect(lookups.audit).toHaveBeenCalledTimes(5);
  });

  it("looks nothing up for a payment that can't settle, and gives its amount back", async () => {
    const certificate = certify();
    for (const problem of [{ InstructionError: [0, { Custom: 1 }] }, { InsufficientFundsForRent: { account_index: 1 } }, "BlockhashNotFound"]) {
      rpc.simulated = problem;
      const response = await buy(certificate, audit(ALICE));
      expect([response.status, await response.json()]).toMatchObject([402, { error: "settlement_failed", reservationHeld: false, session: { spent: "0" } }]);
    }
    // Without a clear answer there is no lookup either.
    rpc.simulated = undefined;
    expect(await error(await buy(certificate, audit(ALICE)))).toEqual([503, "resource_unavailable"]);
    expect(lookups.audit).not.toHaveBeenCalled();
    expect(rpc.sent).toEqual([]);
    // The facilitator tops itself up while it settles, so its own low balance is no reason to stop.
    rpc.simulated = "InsufficientFundsForFee";
    const body = (await (await buy(certificate, audit(ALICE))).json()) as Body;
    expect(body).toMatchObject({ ok: true, session: { spent: "2000000" } });
  });

  it("looks up one answer when the same payment arrives many times at once", async () => {
    const certificate = certify(), paid = await sign(audit(ALICE));
    const answers = await Promise.all(Array.from({ length: 6 }, () => post({ ...audit(ALICE), certificate, paymentPayload: paid })));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 403, 403, 403, 403, 403]);
    expect(lookups.audit).toHaveBeenCalledTimes(1);
  });

  it("keeps to the scope, the limit for one payment and the total", async () => {
    await refused(await buy(issue(), snap), "endpoint_out_of_scope", "scope");
    await refused(await buy(certify({ maxPerRequest: 1_000_000 }), audit(ALICE)), "over_max_per_request", "per_request");
    expect(lookups.audit).not.toHaveBeenCalled();
    const certificate = certify();
    for (let i = 0; i < 5; i++) expect((await buy(certificate, audit(ALICE))).status).toBe(200);
    await refused(await buy(certificate, snap), "session_cap_reached", "session_cap");
    expect(rpc.sent).toHaveLength(5);
  });
});

describe("session budget in Redis", () => {
  const entry = { certificateId: "c".repeat(64), transaction: "a".repeat(64), lamports: 2, cap: 10, expiresAt: 5_000, now: 1_000 };
  it("reserves and releases with one script each, under its own prefix, and outlives the certificate", async () => {
    vi.stubEnv("KV_REST_API_URL", "https://redis.example"); vi.stubEnv("KV_REST_API_TOKEN", "t");
    const fetched = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ result: [1, 2] }));
    vi.stubGlobal("fetch", fetched);
    expect(await reserve(entry)).toEqual({ outcome: "reserved", spent: 2 });
    await release(entry.certificateId, entry.transaction);
    const key = `pq402:agent-policy:v1:${entry.certificateId}`;
    expect(fetched.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
      ["EVAL", RESERVE_SCRIPT, "1", key, entry.transaction, "2", "10", String(4_000 + HOUR)],
      ["EVAL", RELEASE_SCRIPT, "1", key, entry.transaction],
    ]);
  });
});
