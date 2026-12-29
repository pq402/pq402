import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair, base58Encode, base64ToBytes, bytesToBase64, bytesToUtf8, computeTransactionId, createFacilitator, createPaymentPayload, createSessionClient, deriveMlDsa44Keypair, deriveMlDsa65Keypair,
  EdgenetRpc, encodeHeaderJson, findSystemTransfer, MemoryPaymentStore, parseTransactionV2, RpcError, sessionRequestHash, signSessionClose, signSessionOpen, signSessionVoucher, transactionIndexKey, verifyDeliveryReceipt, verifySessionStatement,
  type Facilitator, type FacilitatorRequest, type MlDsaKeypair, type PaymentPayload, type PaymentRequired, type SessionVoucherFields, type SessionView, type SignatureStatus, type SignedDeliveryReceipt, type SignedSessionOpen, type SignedSessionStatement,
} from "@pq402xyz/sdk";
import { resetRateLimiters, sessionCallRateLimiter } from "../src/lib/rate-limit";
import { SESSION_ENDPOINTS } from "../src/lib/session-rules";
import { CREATE_SCRIPT, HOLDER_SCRIPT, PAYMENT_PREFIX, SWAP_SCRIPT } from "../src/lib/session-store";

const seed = (n: number) => new Uint8Array(32).fill(n);
/** Stands in for the network only. Every signature and check below is real. */
const EPOCH = { absoluteSlot: 9, blockHeight: 8, epoch: 1, slotIndex: 1, slotsInEpoch: 10 };
class StubChain extends EdgenetRpc {
  sent: string[] = [];
  landed = new Map<string, SignatureStatus>();
  /** Runs instead of accepting a transaction. */
  onSend: ((land: () => void) => void) | null = null;
  height = 1000;
  valid = true;
  /** The blockhash has expired, but no finalized block says so yet. */
  notFinal = false;
  /** Seconds that the server behind the finalized block, and slots that the one behind the lookups, are late. */
  late = { seconds: 0, slots: 0 };
  balance = 1_000_000_000n;
  down = false;
  epochError = false;
  /** How long the epoch takes to arrive, on the mocked clock. */
  epochMs = 0;
  epoch: object = EPOCH;
  override async getLatestBlockhash() { this.check(); return { blockhash: base58Encode(crypto.getRandomValues(new Uint8Array(32))), lastValidBlockHeight: this.height + 150 }; }
  override async getBalance() { this.check(); return this.balance; }
  override async getSignatureStatus(id: string) { this.check(); return this.landed.get(id) ?? null; }
  land(id: string, err: unknown = null) { this.landed.set(id, { slot: 1, confirmations: 1, err, confirmationStatus: "confirmed" }); }
  override async sendTransaction(wire: Uint8Array) {
    this.check();
    const id = computeTransactionId(wire);
    this.sent.push(id);
    if (this.onSend) this.onSend(() => this.land(id)); else this.land(id);
    return id;
  }
  override async confirm(id: string) {
    const status = this.landed.get(id);
    if (!status) throw new RpcError("https://rpc.example/?key=secret timed out");
    return status;
  }
  override async call<T>(method: string, params: unknown[] = []): Promise<T> {
    this.check();
    if (method === "isBlockhashValid") return { context: { slot: 500 }, value: this.valid || (this.notFinal && (params[1] as { commitment: string }).commitment === "finalized") } as T;
    if (method === "getBlockTime") { expect(params).toEqual([500]); return (Math.floor(Date.now() / 1000) - this.late.seconds) as T; }
    if (method === "getSignatureStatuses") return { context: { slot: 500 - this.late.slots }, value: await Promise.all((params[0] as string[]).map((id) => this.getSignatureStatus(id))) } as T;
    if (method === "getBlockHeight") return this.height as T;
    if (method === "getMinimumBalanceForRentExemption") return 890_880 as T;
    if (this.epochError) throw new Error("https://rpc.example/?key=secret");
    if (this.epochMs) vi.setSystemTime(Date.now() + this.epochMs);
    return this.epoch as T;
  }
  private check() { if (this.down) throw new Error("https://rpc.example/?key=secret"); }
}

let chain: StubChain, facilitator: Facilitator, payments: MemoryPaymentStore;
vi.mock("@/lib/facilitator", () => ({ getFacilitator: () => facilitator, paymentStore: () => payments }));
vi.mock("../src/lib/facilitator", () => ({ getFacilitator: () => facilitator, paymentStore: () => payments }));
const routes = {
  open: (await import("../src/app/api/v1/sessions/open/route")).POST,
  call: (await import("../src/app/api/v1/sessions/call/route")).POST,
  close: (await import("../src/app/api/v1/sessions/close/route")).POST,
};
type Path = keyof typeof routes;
const post = (path: Path, body: unknown, headers: HeadersInit = {}) =>
  routes[path](new Request(`http://localhost/api/v1/sessions/${path}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
type Body = {
  ok: boolean; error?: string; message?: string; charged?: unknown; repeated?: boolean; serverMs: number; session: SessionView; receipt: SignedDeliveryReceipt; statement: SignedSessionStatement; result: Record<string, unknown>; refund?: { transaction: string };
};
const read = async (response: Response | Promise<Response>) => { const answer = await response; return { status: answer.status, ...((await answer.json()) as Body) }; };

const signer44 = deriveMlDsa44Keypair(seed(11));
const holder = agentFromKeypair(signer44);
const receiptKey = deriveMlDsa65Keypair(seed(12));
const facilitatorAddress = base58Encode(holder.address);
/** `payTo` differs on purpose: deposits have to go to the key that signs refunds. */
const newFacilitator = (store: MemoryPaymentStore) => createFacilitator({
  keys: { ephemeral: false, mldsa44: { ...holder, keypair: signer44 }, mldsa65: receiptKey }, rpc: chain, store, autoAirdrop: false, payTo: base58Encode(agentFromKeypair(deriveMlDsa44Keypair(seed(13))).address),
});
const wallet = agentFromKeypair(deriveMlDsa44Keypair(seed(21)));
const payer = base58Encode(wallet.address);
const key = deriveMlDsa65Keypair(seed(22)), stranger = deriveMlDsa65Keypair(seed(23));
const network = "solana-edgenet-pq" as const;
const inOneHour = () => new Date(Date.now() + 1_800_000).toISOString();
const CAP = "1000000", SLOT = SESSION_ENDPOINTS["edgenet/slot"].lamports;

async function deposit(cap = CAP, moves = cap): Promise<PaymentPayload> {
  const required = (await (await post("open", { cap })).json()) as PaymentRequired;
  const accepted = required.accepts[0]!;
  return { ...(await createPaymentPayload({ required, requirements: { ...accepted, amount: moves }, keys: { agent: wallet } })), accepted };
}
const idOf = (payment: PaymentPayload) => computeTransactionId(base64ToBytes((payment.payload as { transaction: string }).transaction));
const signOpen = (payment: PaymentPayload, change: Partial<SignedSessionOpen["fields"]> = {}, by: MlDsaKeypair = key) =>
  signSessionOpen({ network, facilitator: facilitatorAddress, depositTransaction: idOf(payment), cap: CAP, expiresAt: inOneHour(), ...change }, by);
async function opened(cap = CAP): Promise<SessionView> {
  const paymentPayload = await deposit(cap);
  const body = await read(post("open", { open: signOpen(paymentPayload, { cap }), paymentPayload }));
  expect(body.status, body.error).toBe(200);
  return body.session;
}
const voucher = (session: SessionView, nonce: number, amount: number, change: Partial<SessionVoucherFields> = {}, by = key) => signSessionVoucher({
  network, sessionId: session.id, facilitator: facilitatorAddress, nonce, amount: String(amount), endpoint: "edgenet/slot", requestHash: sessionRequestHash(change.endpoint ?? "edgenet/slot"), ...change,
}, by);
const call = (signed: unknown, endpoint = "edgenet/slot", input?: object) => read(post("call", { endpoint, input, voucher: signed }));
const closing = (session: SessionView, by = key) => ({ close: signSessionClose({ network, sessionId: session.id, facilitator: facilitatorAddress }, by) });
const close = (session: SessionView) => read(post("close", closing(session)));
/** Lets the refund loop run without waiting. */
const fastTimers = () => vi.stubGlobal("setTimeout", ((run: () => void) => { queueMicrotask(run); return 0; }) as unknown as typeof setTimeout);

/** A Redis that knows only the commands and the two scripts used here. It checks how they are called, not the Lua itself. */
function stubRedis() {
  const data = new Map<string, string>(), ends = new Map<string, number>();
  const state = { data, fail: null as null | ((command: string[]) => boolean), late: null as null | ((command: string[]) => boolean) };
  const run = ([name, ...args]: string[]): unknown => {
    for (const [one, end] of ends) if (end <= Date.now()) { data.delete(one); ends.delete(one); }
    if (name === "GET") return data.get(args[0]!) ?? null;
    if (name === "MGET") return args.map((one) => data.get(one) ?? null);
    if (name === "TTL") return !data.has(args[0]!) ? -2 : ends.has(args[0]!) ? Math.ceil((ends.get(args[0]!)! - Date.now()) / 1000) : -1;
    if (name === "DEL") return Number(data.delete(args[0]!));
    if (name === "SET") { expect(args.slice(2, 4)).toEqual(["NX", "EX"]); if (data.has(args[0]!)) return null; data.set(args[0]!, args[1]!); ends.set(args[0]!, Date.now() + Number(args[4]) * 1000); return "OK"; }
    if (name === "EVAL" && args[0] === CREATE_SCRIPT) {
      const [, count, a, b, terms, text, ttl] = args as [string, string, string, string, string, string, string];
      expect([count, Number(ttl) > 86_400_000 * 7]).toEqual(["2", true]);
      if (data.has(b)) return 0;
      data.set(a, terms); data.set(b, text); return 1;
    }
    if (name === "EVAL" && args[0] === HOLDER_SCRIPT) {
      const [, count, one, before, after, ttl] = args as [string, string, string, string, string, string];
      expect([count, args.length]).toEqual(["1", 6]);
      if ((data.get(one) ?? "") !== before) return 0;
      data.set(one, after); ends.set(one, Date.now() + Number(ttl) * 1000); return 1;
    }
    if (name === "EVAL" && args[0] === SWAP_SCRIPT) {
      const [, count, one, before, after] = args as [string, string, string, string, string];
      expect([count, args.length]).toEqual(["1", 5]);
      if (data.get(one) !== before) return 0;
      data.set(one, after); return 1;
    }
    throw new Error(`Unexpected command ${name}`);
  };
  vi.stubEnv("KV_REST_API_URL", "https://redis.example"); vi.stubEnv("KV_REST_API_TOKEN", "t");
  vi.stubGlobal("fetch", vi.fn(async (_: string, init: RequestInit) => {
    const command = JSON.parse(String(init.body)) as string[];
    if (command[0] === "LPUSH" || command[0] === "LTRIM") return Response.json({ result: 1 });
    if (state.fail?.(command)) throw new Error("offline");
    const result = run(command);
    if (state.late?.(command)) throw new Error("timed out after it was applied");
    return Response.json({ result });
  }));
  return state;
}

beforeEach(() => {
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers();
  for (const name of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "VERCEL"]) vi.stubEnv(name, "");
  resetRateLimiters();
  chain = new StubChain();
  payments = new MemoryPaymentStore();
  facilitator = newFacilitator(payments);
});

describe("POST /api/v1/sessions/open", () => {
  it("asks for the cap as a deposit to the address that signs refunds", async () => {
    const response = await post("open", { cap: "2000000" });
    const required = (await response.json()) as PaymentRequired;
    expect([response.status, required.accepts[0]!.amount, required.accepts[0]!.payTo]).toEqual([402, "2000000", facilitatorAddress]);
    expect(required.accepts[0]!.extra!.session).toMatchObject({ minCap: "1000000", maxCap: "10000000", endpoints: { "edgenet/slot": "10000" } });
    expect(response.headers.get("payment-required")!.length).toBeLessThan(15_000);
    expect(((await (await post("open", "")).json()) as PaymentRequired).accepts[0]!.amount).toBe(CAP);
  });

  it("settles the deposit once and takes the payer from the chain", async () => {
    const paymentPayload = await deposit();
    const request = { open: signOpen(paymentPayload), paymentPayload };
    const body = await read(post("open", request));
    expect(body.session).toMatchObject({ status: "open", payer, cap: CAP, spent: "0", remaining: CAP, nonce: 0, depositTransaction: idOf(paymentPayload) });
    expect(verifyDeliveryReceipt(body.receipt, receiptKey.publicKey).valid).toBe(true);
    expect(body.receipt.fields).toMatchObject({ transaction: idOf(paymentPayload), payer, payTo: facilitatorAddress, amount: CAP });
    const again = await read(post("open", request));
    expect([again.status, again.repeated, again.session.id, again.receipt.hash]).toEqual([200, true, body.session.id, body.receipt.hash]);
    expect(chain.sent).toEqual([idOf(paymentPayload)]);
  });

  it("refuses a deposit that isn't the signed one, before co-signing", async () => {
    const paymentPayload = await deposit();
    const send = async (change: Parameters<typeof signOpen>[1], payment = paymentPayload) => { const { status, error, charged } = await read(post("open", { open: signOpen(payment, change), paymentPayload: payment })); return [status, error, charged]; };
    expect(await send({ depositTransaction: "00".repeat(32) })).toEqual([403, "deposit_mismatch", false]);
    expect(await send({ cap: "2000000" })).toEqual([402, "invalid_deposit", false]);
    expect(await send({}, await deposit(CAP, "3000000"))).toEqual([403, "deposit_mismatch", false]);
    expect(await send({ cap: "999999" })).toEqual([400, "invalid_cap", false]);
    expect(await send({ facilitator: payer })).toEqual([403, "facilitator_mismatch", false]);
    expect(await send({ expiresAt: new Date(Date.now() + 30_000).toISOString() })).toEqual([400, "invalid_expiry", false]);
    expect(await send({ expiresAt: new Date(Date.now() + 7_200_000).toISOString() })).toEqual([400, "invalid_expiry", false]);
    const good = signOpen(paymentPayload);
    expect((await read(post("open", { open: { ...good, fields: { ...good.fields, expiresAt: inOneHour(), cap: "1000001" } }, paymentPayload }))).error).toBe("invalid_signature");
    chain.valid = false;
    expect(await send({})).toEqual([409, "deposit_expired", false]);
    expect(chain.sent).toEqual([]);
  });

  it("doesn't let another key claim a deposit, whether it bought a session or something else", async () => {
    const paymentPayload = await deposit();
    expect((await read(post("open", { open: signOpen(paymentPayload), paymentPayload }))).status).toBe(200);
    const theft = { open: signOpen(paymentPayload, {}, stranger), paymentPayload };
    for (let i = 0; i < 2; i += 1) expect(await read(post("open", theft))).toMatchObject({ status: 409, error: "deposit_already_used" });

    // Paid on another route, and public on the chain since.
    const bought = await deposit();
    const direct: FacilitatorRequest = { x402Version: 2, paymentPayload: bought, paymentRequirements: bought.accepted };
    const seller = createFacilitator({ keys: facilitator.keys, rpc: chain, store: payments, autoAirdrop: false, payTo: facilitatorAddress });
    expect((await seller.settle(direct)).success).toBe(true);
    for (let i = 0; i < 2; i += 1) expect(await read(post("open", { open: signOpen(bought, {}, stranger), paymentPayload: bought }))).toMatchObject({ status: 409, error: "deposit_already_used" });

    // And the reverse: a session's deposit buys nothing else.
    expect(await seller.settle({ x402Version: 2, paymentPayload, paymentRequirements: paymentPayload.accepted })).toMatchObject({ success: false, errorReason: "transaction_replayed" });
  });

  it("doesn't give a purchase and a session for one payment sent to both at once", async () => {
    const paymentPayload = await deposit();
    const seller = createFacilitator({ keys: facilitator.keys, rpc: chain, store: payments, autoAirdrop: false, payTo: facilitatorAddress });
    const request = { open: signOpen(paymentPayload), paymentPayload };
    const [bought, session] = await Promise.all([seller.settle({ x402Version: 2, paymentPayload, paymentRequirements: paymentPayload.accepted }), read(post("open", request))]);
    const later = await read(post("open", request));
    expect(Number(bought.success) + Number(session.status === 200 || later.status === 200)).toBe(1);
    expect(new Set(chain.sent).size).toBe(1);
  });

  it("opens one session when the same request arrives several times at once", async () => {
    const paymentPayload = await deposit();
    const request = { open: signOpen(paymentPayload), paymentPayload };
    await Promise.all([1, 2, 3].map(() => read(post("open", request))));
    const body = await read(post("open", request));
    expect(body.status).toBe(200);
    expect(new Set(chain.sent).size).toBe(1);
  });

  it("finishes a session whose deposit settled but wasn't stored, without paying twice", async () => {
    const store = stubRedis();
    const paymentPayload = await deposit();
    const request = { open: signOpen(paymentPayload), paymentPayload };
    store.fail = (command) => command[1] === CREATE_SCRIPT;
    expect(await read(post("open", request))).toMatchObject({ status: 503, error: "session_store_unavailable", charged: "unknown" });
    expect(store.data.get(PAYMENT_PREFIX + idOf(paymentPayload))).toMatch(/^session:/);
    store.fail = null;
    // The deposit is public now, and still only this key can use it.
    expect(await read(post("open", { open: signOpen(paymentPayload, {}, stranger), paymentPayload }))).toMatchObject({ status: 409, error: "deposit_already_used" });
    chain.valid = false;
    vi.setSystemTime(Date.now() + 3 * 3_600_000);
    const body = await read(post("open", request));
    expect([body.status, body.session.payer]).toEqual([200, payer]);
    expect(chain.sent).toEqual([idOf(paymentPayload)]);
    // Too late for calls, but not for the refund.
    expect((await call(voucher(body.session, 1, SLOT))).error).toBe("session_expired");
    expect((await close(body.session)).statement.fields.refunded).toBe(CAP);
  });

  it("reports an unconfirmed deposit as unknown, and finishes it on the next request", async () => {
    const paymentPayload = await deposit();
    const request = { open: signOpen(paymentPayload), paymentPayload };
    chain.onSend = () => undefined;
    const lost = await post("open", request);
    const text = await lost.text();
    expect([lost.status, JSON.parse(text)]).toMatchObject([503, { error: "deposit_unconfirmed", charged: "unknown", transaction: idOf(paymentPayload) }]);
    expect(text).not.toContain("secret");
    chain.land(idOf(paymentPayload));
    expect((await read(post("open", request))).status).toBe(200);
    expect(chain.sent).toHaveLength(1);
  });

  it("refuses a deposit that the wallet can't pay before it is reserved, and takes it once the wallet can", async () => {
    const paymentPayload = await deposit();
    const request = { open: signOpen(paymentPayload), paymentPayload };
    // Too little, and enough but leaving less than an account may hold.
    for (const balance of [BigInt(CAP) - 1n, BigInt(CAP) + 1n, BigInt(CAP) + 890_879n]) {
      chain.balance = balance;
      expect(await read(post("open", request))).toMatchObject({ status: 402, error: "deposit_not_settled", charged: false, transaction: idOf(paymentPayload) });
    }
    expect(chain.sent).toEqual([]);
    chain.balance = BigInt(CAP);
    expect((await read(post("open", request))).status).toBe(200);
    chain.balance = BigInt(CAP) + 890_880n;
    await opened();
  });

  it("settles nothing without a store or without Edgenet", async () => {
    const paymentPayload = await deposit();
    const request = { open: signOpen(paymentPayload), paymentPayload };
    vi.stubEnv("VERCEL", "1");
    expect(await read(post("open", request))).toMatchObject({ status: 503, error: "session_store_unavailable" });
    vi.stubEnv("VERCEL", "");
    chain.down = true;
    const body = await read(post("open", request));
    expect(body).toMatchObject({ status: 503, error: "edgenet_unavailable" });
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(chain.sent).toEqual([]);
  });

  it("ignores a payment in a header, which has no signed open request", async () => {
    const header = encodeHeaderJson(await deposit());
    expect((await post("open", {}, { "PAYMENT-SIGNATURE": header, "X-PAYMENT": header })).status).toBe(402);
    expect(chain.sent).toEqual([]);
  });
});

describe.each(["memory", "redis"] as const)("a deposit that several requests settle, with the %s store", (kind) => {
  let store: ReturnType<typeof stubRedis> | null;
  beforeEach(() => { store = kind === "redis" ? stubRedis() : null; });
  const holderOf = async (id: string) => (store ? (store.data.get(PAYMENT_PREFIX + id) ?? null) : payments.claimHolder(id));
  const until = (ready: () => boolean) => vi.waitFor(() => expect(ready()).toBe(true), { timeout: 5000, interval: 2 });
  /** Holds back the first call of `method` that comes when `when` is true. `free` lets it go on, and `fail` makes it fail. */
  function hold(method: "getSignatureStatus" | "getBalance" | "sendTransaction", when: () => boolean | Promise<boolean> = () => true) {
    const target = chain as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>, real = target[method]!.bind(chain);
    const gate = { held: false, free: () => {}, fail: () => {} };
    target[method] = async (...args) => {
      if (!gate.held && (await when()) && !gate.held) {
        gate.held = true;
        await new Promise<void>((resolve, reject) => { gate.free = resolve; gate.fail = () => reject(new Error("RPC 503")); });
      }
      return real(...args);
    };
    return gate;
  }
  /** Sent transactions land only when the test says so. */
  function slowChain() {
    chain.onSend = () => undefined;
    chain.confirm = async (id) => { await until(() => chain.landed.has(id)); return chain.landed.get(id)!; };
  }

  it("keeps it for the session when the request that reserved it fails and an identical one has sent it", async () => {
    const paymentPayload = await deposit(), id = idOf(paymentPayload);
    const mine = { open: signOpen(paymentPayload), paymentPayload };
    const theirs = { open: signOpen(paymentPayload, {}, stranger), paymentPayload };
    slowChain();
    const gate = hold("getSignatureStatus", async () => (await holderOf(id)) !== null);
    const first = read(post("open", mine));
    await until(() => gate.held);
    const second = read(post("open", mine));
    await until(() => chain.sent.length === 1);
    gate.fail();
    expect(await first).toMatchObject({ status: 503, error: "deposit_unconfirmed", charged: "unknown", transaction: id });
    expect(await holderOf(id)).not.toBeNull();
    expect(await read(post("open", theirs))).toMatchObject({ status: 409, error: "deposit_already_used", charged: false });
    chain.land(id);
    const session = await second;
    expect([session.status, chain.sent]).toEqual([200, [id]]);
    expect(await read(post("open", mine))).toMatchObject({ status: 200, repeated: true, session: { id: session.session.id } });
    expect(await read(post("open", theirs))).toMatchObject({ status: 409, error: "deposit_already_used" });
  });

  it("never says that nothing was paid when an identical request sent the deposit after this one looked", async () => {
    const cases: [string, "getSignatureStatus" | "getBalance", () => void][] = [
      ["landed", "getSignatureStatus", () => undefined],
      ["expired", "getSignatureStatus", () => { chain.landed.clear(); chain.valid = false; }],
      ["spent", "getBalance", () => { chain.balance = 0n; }],
    ];
    for (const [name, method, after] of cases) {
      const paymentPayload = await deposit(), id = idOf(paymentPayload);
      const mine = { open: signOpen(paymentPayload), paymentPayload };
      const gate = hold(method);
      const slow = read(post("open", mine));
      await until(() => gate.held);
      // The other request pays, and loses the session before it is stored.
      if (store) store.fail = (command) => command[1] === CREATE_SCRIPT; else vi.setSystemTime(Date.now());
      const other = await read(post("open", mine));
      expect([name, other.status]).toEqual([name, store ? 503 : 200]);
      if (store) store.fail = null;
      expect(await holderOf(id)).not.toBeNull();
      after();
      gate.free();
      expect([name, await slow]).toMatchObject([name, { status: 503, error: "deposit_unconfirmed", charged: "unknown" }]);
      chain.valid = true; chain.balance = 1_000_000_000n;
      vi.useRealTimers();
    }
  });

  it("stops a slow request from settling the deposit after a repeat was told that nothing was paid", async () => {
    const cases: [string, () => void, object][] = [
      ["expiry", () => { vi.setSystemTime(Date.now() + 6000); }, { status: 400, error: "invalid_expiry" }],
      ["blockhash", () => { chain.valid = false; }, { status: 409, error: "deposit_expired" }],
      ["funds", () => { chain.balance = 0n; }, { status: 402, error: "deposit_not_settled" }],
    ];
    // The second round starts from what the first refusal left.
    for (const [name, before, refusal] of cases) for (const round of [1, 2]) {
      chain.sent = []; resetRateLimiters();
      const paymentPayload = await deposit();
      const request = { open: signOpen(paymentPayload, { expiresAt: new Date(Date.now() + 65_000).toISOString() }), paymentPayload };
      if (round === 2) {
        chain.balance = 0n;
        expect((await read(post("open", request))).status).toBe(402);
        chain.balance = 1_000_000_000n;
      }
      const gate = hold("getBalance"), balance = chain.balance;
      const slow = read(post("open", request));
      await until(() => gate.held);
      before();
      expect([name, await read(post("open", request))]).toMatchObject([name, { ...refusal, charged: false }]);
      chain.valid = true; chain.balance = balance;
      gate.free();
      expect([name, await slow]).toMatchObject([name, { status: 503, error: "deposit_unconfirmed" }]);
      expect([name, chain.sent]).toEqual([name, []]);
      // A request that begins later can still settle it, unless the session would be too short by now.
      expect([name, (await read(post("open", request))).status]).toEqual([name, name === "expiry" ? 400 : 200]);
      vi.useRealTimers();
    }
  });

  it("stops one that was held up before it looked who has the deposit", async () => {
    const paymentPayload = await deposit(), request = { open: signOpen(paymentPayload), paymentPayload };
    let free = () => {}, held = false;
    const wait = new Promise<void>((resolve) => { free = resolve; });
    // The first thing it reads after it began.
    if (store) {
      const real = globalThis.fetch;
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { if (!held) { held = true; await wait; } return real(url, init); });
    } else {
      const real = payments.claimHolder.bind(payments);
      payments.claimHolder = async (id) => { if (!held) { held = true; await wait; } return real(id); };
    }
    const slow = read(post("open", request));
    await until(() => held);
    vi.setSystemTime(Date.now() + 5);
    chain.balance = 0n;
    expect(await read(post("open", request))).toMatchObject({ status: 402, error: "deposit_not_settled", charged: false });
    chain.balance = 1_000_000_000n;
    // As late as a request can be.
    vi.setSystemTime(Date.now() + 90_000);
    free();
    expect(await slow).toMatchObject({ status: 503, error: "deposit_unconfirmed" });
    expect(chain.sent).toEqual([]);
    expect((await read(post("open", request))).status).toBe(200);
  });

  it("gives the deposit to one of two sessions that ask for it at once, and tells the other", async () => {
    const paymentPayload = await deposit(), id = idOf(paymentPayload);
    const gate = hold("getBalance");
    const slow = read(post("open", { open: signOpen(paymentPayload, {}, stranger), paymentPayload }));
    await until(() => gate.held);
    expect((await read(post("open", { open: signOpen(paymentPayload), paymentPayload }))).status).toBe(200);
    gate.free();
    expect(await slow).toMatchObject({ status: 409, error: "deposit_already_used", charged: false });
    expect(chain.sent).toEqual([id]);
  });

  it("stores no session if the claim is another's by the time the deposit has settled", async () => {
    const paymentPayload = await deposit(), id = idOf(paymentPayload);
    const request = { open: signOpen(paymentPayload), paymentPayload };
    const confirm = chain.confirm.bind(chain);
    // What a server of an earlier version can do: give the claim back, so that another request takes it.
    chain.confirm = async (one) => {
      if (store) store.data.set(PAYMENT_PREFIX + id, "session:other"); else { await payments.release(id); await payments.claim(id, 60, "session:other"); }
      return confirm(one);
    };
    expect(await read(post("open", request))).toMatchObject({ status: 503, error: "deposit_unconfirmed", charged: "unknown" });
    // Given back, and taken by nobody.
    const next = await deposit();
    chain.confirm = async (one) => { if (store) store.data.delete(PAYMENT_PREFIX + one); else await payments.release(one); return confirm(one); };
    expect((await read(post("open", { open: signOpen(next), paymentPayload: next }))).status).toBe(200);
    expect(await holderOf(idOf(next))).toMatch(/^session:/);
  });

  it("doesn't say that a deposit on the chain cost nothing when no claim says who used it", async () => {
    const paymentPayload = await deposit();
    chain.land(idOf(paymentPayload));
    expect(await read(post("open", { open: signOpen(paymentPayload), paymentPayload }))).toMatchObject({ status: 409, error: "deposit_already_used", charged: "unknown" });
  });

  it("lets the session try again after its deposit failed before it was sent", async () => {
    const paymentPayload = await deposit(), id = idOf(paymentPayload);
    const request = { open: signOpen(paymentPayload), paymentPayload };
    chain.onSend = () => { chain.sent.pop(); throw new RpcError("Transaction simulation failed", -32002); };
    expect(await read(post("open", request))).toMatchObject({ status: 503, error: "deposit_unconfirmed", charged: "unknown" });
    // A new deposit doesn't have to wait for the old one.
    chain.onSend = null;
    await opened();
    expect((await read(post("open", request))).status).toBe(200);
    expect(chain.sent.filter((one) => one === id)).toHaveLength(1);
  });

  it("says that nothing was paid once a reserved deposit can't land any more, and not before", async () => {
    const paymentPayload = await deposit(), id = idOf(paymentPayload);
    const request = { open: signOpen(paymentPayload), paymentPayload };
    const unknown = { status: 503, error: "deposit_unconfirmed", charged: "unknown" };
    chain.onSend = () => { throw new RpcError("Transaction simulation failed", -32002); };
    expect(await read(post("open", request))).toMatchObject(unknown);
    // Too early: a server that lags would also call a new blockhash invalid.
    chain.valid = false;
    expect(await read(post("open", request))).toMatchObject(unknown);
    vi.setSystemTime(Date.now() + 125_000);
    chain.notFinal = true;
    expect(await read(post("open", request))).toMatchObject(unknown);
    chain.notFinal = false;
    // An answer that doesn't come is worth a line in the log, without the address of the RPC server.
    const log = vi.spyOn(console, "warn").mockImplementation(() => undefined), rpc = chain.call.bind(chain);
    for (const [method, problem, text] of [["getBlockTime", new RpcError("https://rpc.example/?key=secret", -32004), "getBlockTime failed (-32004)"], ["getSignatureStatuses", new Error("https://rpc.example/?key=secret"), "getSignatureStatuses failed."], ["getBlockTime", null, "getBlockTime failed."]] as const) {
      chain.call = async <T,>(name: string, params?: unknown[]) => { if (name !== method) return rpc<T>(name, params); if (problem) throw problem; return null as T; };
      expect(await read(post("open", request))).toMatchObject(unknown);
      expect(log.mock.lastCall).toEqual([expect.stringContaining(text)]);
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
    chain.call = rpc;
    log.mockClear();
    // Servers that lag: one that may not know the blockhash yet, and one that may not know the transaction yet.
    chain.late = { seconds: 100, slots: 0 };
    expect(await read(post("open", request))).toMatchObject(unknown);
    chain.late = { seconds: 0, slots: 1 };
    expect(await read(post("open", request))).toMatchObject(unknown);
    chain.late = { seconds: 0, slots: 0 };
    // It landed just before the end, and the first lookup was too early to see it.
    const lookup = chain.getSignatureStatus.bind(chain);
    let looks = 0;
    chain.getSignatureStatus = async (one) => { if ((looks += 1) === 3) chain.land(id); return lookup(one); };
    expect(await read(post("open", request))).toMatchObject(unknown);
    chain.getSignatureStatus = lookup;
    chain.landed.clear();
    expect(await read(post("open", request))).toMatchObject({ status: 409, error: "deposit_expired", charged: false });
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    // Also for another session: the deposit stays with the first one.
    expect(await read(post("open", { open: signOpen(paymentPayload, {}, stranger), paymentPayload }))).toMatchObject({ status: 409, error: "deposit_already_used" });
    chain.valid = true; chain.onSend = null;
    vi.useRealTimers();
    await opened();
  });

  it("finishes a session whose request stopped after it reserved the deposit", async () => {
    const paymentPayload = await deposit(), id = idOf(paymentPayload);
    const request = { open: signOpen(paymentPayload), paymentPayload };
    const gate = hold("getSignatureStatus", async () => (await holderOf(id)) !== null);
    void post("open", request);
    await until(() => gate.held);
    expect((await read(post("open", request))).status).toBe(200);
    expect(chain.sent).toEqual([id]);
  });
});

describe("POST /api/v1/sessions/call", () => {
  it("answers and charges, call after call", async () => {
    const session = await opened();
    const first = await call(voucher(session, 1, SLOT));
    expect(first).toMatchObject({ status: 200, repeated: false, charged: "10000", result: { slot: 9, epoch: 1 }, session: { spent: "10000", remaining: "990000", nonce: 1, calls: 1 } });
    expect(first.serverMs).toBeGreaterThan(0);
    expect(Date.parse(String(first.result.readAt))).toBeLessThanOrEqual(Date.now());
    const size = { signers: 2, otherAccounts: 1, instructions: 1, accountRefs: 2, dataBytes: 12 };
    expect(await call(voucher(session, 2, 20_000, { endpoint: "txv2/size", requestHash: sessionRequestHash("txv2/size", size) }), "txv2/size", size))
      .toMatchObject({ status: 200, result: { bytes: 7632, fits: true, maxBytes: 8192, feeLamports: "10000" } });
    const address = { publicKey: bytesToBase64(wallet.publicKey) };
    expect(await call(voucher(session, 3, 40_000, { endpoint: "mldsa44/address", requestHash: sessionRequestHash("mldsa44/address", address) }), "mldsa44/address", address))
      .toMatchObject({ status: 200, charged: "20000", result: { address: payer, bump: wallet.bump }, session: { spent: "40000", calls: 3 } });
    expect(chain.sent).toHaveLength(1);
  });

  it("refuses everything that isn't the next voucher, and changes nothing", async () => {
    const session = await opened();
    await call(voucher(session, 1, 10_000));
    await call(voucher(session, 2, 20_000));
    const refuse = async (signed: unknown, status: number, error: string, endpoint?: string, input?: object) =>
      expect(await call(signed, endpoint, input), error).toMatchObject({ status, error, charged: false });
    await refuse(voucher(session, 1, 10_000), 409, "voucher_replayed");
    await refuse(voucher(session, 2, 30_000), 409, "nonce_not_increasing");
    await refuse(voucher(session, 3, 20_000), 409, "amount_not_increasing");
    await refuse(voucher(session, 3, 30_001), 409, "amount_mismatch");
    await refuse(voucher(session, 3, 40_000), 409, "amount_mismatch");
    await refuse(voucher(session, 3, 1_000_001), 403, "cap_exceeded");
    await refuse(voucher(session, 3, 30_000, {}, stranger), 403, "invalid_signature");
    const good = voucher(session, 3, 30_000);
    await refuse({ ...good, fields: { ...good.fields, amount: "30001" } }, 403, "invalid_signature");
    await refuse(voucher(session, 3, 30_000, { endpoint: "txv2/size" }), 403, "endpoint_mismatch");
    await refuse(voucher(session, 3, 30_000, { requestHash: "00".repeat(32) }), 403, "request_mismatch");
    await refuse(voucher(session, 3, 30_000, { facilitator: payer }), 403, "facilitator_mismatch");
    await refuse(voucher({ ...session, id: "00".repeat(32) }, 3, 30_000), 404, "session_not_found");
    await refuse({ ...good, signature: "AAAA" }, 400, "invalid_voucher");
    await refuse(good, 400, "invalid_input", "edgenet/slot", { slot: 1 });
    await refuse(good, 400, "unknown_endpoint", "toString");
    expect(await call(good)).toMatchObject({ status: 200, session: { spent: "30000", calls: 3 } });
  });

  it("doesn't take one session's voucher in another", async () => {
    const [a, b] = [await opened(), await opened()];
    const signed = voucher(a, 1, SLOT);
    expect((await call({ ...signed, fields: { ...signed.fields, sessionId: b.id } })).error).toBe("invalid_signature");
  });

  it("gives the same answer to an identical retry, and charges once", async () => {
    const session = await opened();
    const signed = voucher(session, 1, SLOT);
    const first = await call(signed), again = await call(signed);
    expect(again).toMatchObject({ status: 200, repeated: true, result: first.result, session: { spent: "10000", calls: 1 } });
  });

  it("never spends more than the cap when calls arrive together", async () => {
    const session = await opened();
    const together = await Promise.all(Array.from({ length: 12 }, (_, i) => call(voucher(session, i + 1, SLOT))));
    expect(together.filter(({ status }) => status === 200)).toHaveLength(1);
    // Every nonce at once, each building on the one before: whatever order they win in, the total stays exact.
    const rest = await Promise.all(Array.from({ length: 110 }, (_, i) => call(voucher(session, i + 13, (i + 2) * SLOT))));
    const accepted = rest.filter(({ status }) => status === 200).length;
    const last = await close(session);
    expect(BigInt(last.statement.fields.spent)).toBe(BigInt((accepted + 1) * SLOT));
    expect(Number(last.statement.fields.spent)).toBeLessThanOrEqual(Number(CAP));
    expect(last.statement.fields.calls).toBe(accepted + 1);
  });

  it("can be spent to exactly the cap, and then no further", async () => {
    const session = await opened();
    for (let i = 1; i <= 100; i += 1) expect((await call(voucher(session, i, i * SLOT))).status).toBe(200);
    expect(await call(voucher(session, 101, 101 * SLOT))).toMatchObject({ status: 403, error: "cap_exceeded", session: { remaining: "0" } });
    const end = await close(session);
    expect(end.statement.fields).toMatchObject({ calls: 100, spent: CAP, refunded: "0", refundTransaction: null });
    expect(chain.sent).toHaveLength(1);
  });

  it("charges nothing for a failed lookup", async () => {
    const session = await opened();
    chain.epochError = true;
    const signed = voucher(session, 1, SLOT);
    const failed = await call(signed);
    expect(failed).toMatchObject({ status: 503, error: "resource_unavailable", charged: false });
    expect(JSON.stringify(failed)).not.toContain("secret");
    chain.epochError = false;
    expect(await call(signed)).toMatchObject({ status: 200, repeated: false, session: { spent: "10000" } });
  });

  it.each([["absoluteSlot", -1], ["absoluteSlot", "9"], ["blockHeight", 1.5], ["epoch", null], ["slotIndex", 2 ** 53], ["slotsInEpoch", undefined]])("sells no reading whose %s is %s", async (field, value) => {
    const session = await opened(), signed = voucher(session, 1, SLOT);
    chain.epoch = { ...EPOCH, [field]: value };
    expect(await call(signed)).toMatchObject({ status: 503, error: "resource_unavailable", charged: false });
    chain.epoch = EPOCH;
    expect(await call(signed)).toMatchObject({ status: 200, repeated: false, session: { spent: "10000" } });
  });

  it("dates a reading from when it was asked for, and sells none that arrives too old", async () => {
    const session = await opened(), signed = voucher(session, 1, SLOT), asked = Date.now();
    vi.setSystemTime(asked);
    chain.epochMs = 6_001;
    expect(await call(signed)).toMatchObject({ status: 503, error: "resource_unavailable", charged: false });
    chain.epochMs = 3_000;
    const second = Date.now();
    const slow = await call(signed);
    expect(slow).toMatchObject({ status: 200, repeated: false, result: { readAt: new Date(second).toISOString(), ageMs: 3_000 } });
    expect(second).toBe(asked + 6_001);
  });

  it("stops at the expiry", async () => {
    const session = await opened();
    vi.setSystemTime(Date.parse(session.expiresAt));
    expect(await call(voucher(session, 1, SLOT))).toMatchObject({ status: 410, error: "session_expired" });
    expect((await close(session)).statement.fields.refunded).toBe(CAP);
  });

  it("limits how often one visitor calls, above what a demo needs", async () => {
    expect(sessionCallRateLimiter.limit).toBeGreaterThanOrEqual(120);
    for (let i = 0; i < sessionCallRateLimiter.limit; i += 1) sessionCallRateLimiter.check("unknown");
    expect(await call({})).toMatchObject({ status: 429, error: "rate_limited", charged: false });
  });
});

describe("POST /api/v1/sessions/close", () => {
  it("refunds the rest to the payer and signs the account, once", async () => {
    const wires: Uint8Array[] = [];
    const session = await opened();
    await call(voucher(session, 1, SLOT));
    const send = chain.sendTransaction.bind(chain);
    chain.sendTransaction = async (wire) => { wires.push(wire); return send(wire); };
    const body = await close(session);
    expect(body.status, body.error).toBe(200);
    expect(verifySessionStatement(body.statement, receiptKey.publicKey)).toEqual({ valid: true });
    expect(body.statement.fields).toMatchObject({ sessionId: session.id, payer, calls: 1, spent: "10000", refunded: "990000", depositTransaction: session.depositTransaction, refundTransaction: chain.sent[1] });
    const refund = parseTransactionV2(wires[0]!), transfer = findSystemTransfer(refund)!;
    expect([base58Encode(refund.addresses[transfer.fromIndex]!), base58Encode(refund.addresses[transfer.toIndex]!), transfer.lamports]).toEqual([facilitatorAddress, payer, 990_000n]);
    expect(bytesToUtf8(refund.instructions[1]!.data)).toBe(`pq402-session-refund:${session.id}`);

    const again = await close(session);
    expect(again.statement).toEqual(body.statement);
    expect(chain.sent).toHaveLength(2);
    expect(await call(voucher(session, 2, 20_000))).toMatchObject({ status: 410, error: "session_closed" });
    expect(await call(voucher(session, 1, 10_000))).toMatchObject({ status: 410, error: "session_closed" });
  });

  it("doesn't accept a refund as a payment", async () => {
    const wires: Uint8Array[] = [];
    const session = await opened();
    const send = chain.sendTransaction.bind(chain);
    chain.sendTransaction = async (wire) => { wires.push(wire); return send(wire); };
    await close(session);
    for (const from of [facilitatorAddress, payer]) for (const payTo of [payer, facilitatorAddress]) {
      const terms = { scheme: "exact", network, amount: "1", asset: "SOL", payTo, maxTimeoutSeconds: 60 };
      const request: FacilitatorRequest = { x402Version: 2, paymentRequirements: terms, paymentPayload: { x402Version: 2, accepted: terms, payload: { mode: network, transaction: bytesToBase64(wires[0]!), payer: from, feePayer: facilitatorAddress } } };
      expect(await facilitator.verify(request)).toMatchObject({ isValid: false, invalidReason: "expected_dual_mldsa44_signers" });
      expect((await facilitator.settle(request)).success).toBe(false);
    }
  });

  it("only the session's key can close it", async () => {
    const session = await opened();
    expect(await read(post("close", closing(session, stranger)))).toMatchObject({ status: 403, error: "invalid_signature" });
    expect((await call(voucher(session, 1, SLOT))).status).toBe(200);
  });

  it("sends the identical refund again when the first attempt had no clear outcome", async () => {
    fastTimers();
    const session = await opened();
    let land = () => undefined as void;
    chain.onSend = (now) => { land = now; throw new Error("https://rpc.example/?key=secret"); };
    const first = await close(session);
    expect(first).toMatchObject({ status: 503, error: "refund_pending", charged: "unknown", session: { status: "closing" } });
    expect(JSON.stringify(first)).not.toContain("secret");
    expect((await call(voucher(session, 1, SLOT))).error).toBe("session_closed");
    // Not there yet, and its blockhash could still be good: the same transaction goes out again.
    chain.onSend = (now) => { land = now; };
    expect((await close(session)).error).toBe("refund_pending");
    land();
    const done = await close(session);
    expect(done.statement.fields.refundTransaction).toBe(first.refund!.transaction);
    expect(new Set(chain.sent.slice(1))).toEqual(new Set([first.refund!.transaction]));
  });

  it("signs a new refund only when the old one certainly can't land", async () => {
    fastTimers();
    const session = await opened();
    chain.onSend = () => undefined;
    const first = (await close(session)).refund!.transaction;
    // Past the last valid block, but inside the margin for servers that lag.
    chain.height += 200;
    expect((await close(session)).refund!.transaction).toBe(first);
    chain.height += 200;
    chain.onSend = null;
    const wires = chain.sent.length;
    const lostThenPaid = chain.sendTransaction.bind(chain);
    chain.sendTransaction = async (wire) => { if (computeTransactionId(wire) === first) throw new RpcError("Blockhash not found", -32002); return lostThenPaid(wire); };
    const done = await close(session);
    expect(done.status, done.error).toBe(200);
    expect(done.statement.fields.refundTransaction).not.toBe(first);
    expect(chain.sent.length).toBe(wires + 1);
  });

  it("finds a refund that landed after all, however late it looks", async () => {
    fastTimers();
    const session = await opened();
    chain.onSend = () => undefined;
    const first = (await close(session)).refund!.transaction;
    chain.height += 10_000;
    chain.landed.set(transactionIndexKey(first), { slot: 1, confirmations: null, err: null, confirmationStatus: "finalized" });
    const sent = chain.sent.length;
    expect((await close(session)).statement.fields.refundTransaction).toBe(first);
    expect(chain.sent).toHaveLength(sent);
  });

  it("pays one refund when several closes and a call arrive together", async () => {
    const session = await opened();
    const [paid, ...closes] = await Promise.all([call(voucher(session, 1, SLOT)), close(session), close(session), close(session)]);
    const spent = paid.status === 200 ? SLOT : 0;
    const statements = [...closes, await close(session)].filter(({ status }) => status === 200).map(({ statement }) => statement.fields);
    expect(new Set(statements.map(({ refundTransaction }) => refundTransaction)).size).toBe(1);
    expect(statements[0]).toMatchObject({ spent: String(spent), refunded: String(Number(CAP) - spent) });
    expect(new Set(chain.sent.slice(1)).size).toBe(1);
  });

  it("gives two sessions with equal refunds two transactions", async () => {
    const [a, b] = [await opened(), await opened()];
    const same = base58Encode(seed(7));
    chain.getLatestBlockhash = async () => ({ blockhash: same, lastValidBlockHeight: 1150 });
    const [one, two] = [await close(a), await close(b)];
    expect(one.statement.fields.refundTransaction).not.toBe(two.statement.fields.refundTransaction);
  });

  it("waits when the payer's account couldn't hold the refund", async () => {
    const session = await opened();
    for (let i = 1; i <= 50; i += 1) await call(voucher(session, i, i * SLOT));
    chain.balance = 0n;
    expect(await close(session)).toMatchObject({ status: 409, error: "refund_blocked", missingLamports: "390880" });
    chain.balance = 390_880n;
    expect((await close(session)).statement.fields.refunded).toBe("500000");
  });

  it("keeps its promises on a shared store, also when the store fails halfway", async () => {
    fastTimers();
    const store = stubRedis();
    const session = await opened();
    expect((await call(voucher(session, 1, SLOT))).status).toBe(200);
    // Applied, but the answer was lost: the identical voucher gets its answer and isn't charged again.
    const second = voucher(session, 2, 20_000);
    store.late = (command) => command[1] === SWAP_SCRIPT;
    expect(await call(second)).toMatchObject({ status: 503, error: "session_store_unavailable", charged: "unknown" });
    store.late = null;
    expect(await call(second)).toMatchObject({ status: 200, repeated: true, session: { spent: "20000", calls: 2 } });
    for (const fail of [() => true, (command: string[]) => command[0] === "EVAL"]) {
      store.fail = fail;
      expect(await call(voucher(session, 3, 30_000))).toMatchObject({ status: 503, error: "session_store_unavailable" });
      expect(await close(session)).toMatchObject({ status: 503, error: "session_store_unavailable" });
    }
    expect(chain.sent).toHaveLength(1);
    // The signed refund couldn't be stored, so it must not be sent.
    store.fail = (command) => command[1] === SWAP_SCRIPT && command[5]!.includes('"wire"');
    expect((await close(session)).error).toBe("session_store_unavailable");
    expect(chain.sent).toHaveLength(1);
    // Paid, but recording it failed: the next close finds it on the chain.
    store.fail = (command) => command[1] === SWAP_SCRIPT && command[5]!.includes('"status":"closed"');
    expect((await close(session)).error).toBe("session_store_unavailable");
    store.fail = null;
    const done = await close(session);
    expect(done.statement.fields).toMatchObject({ calls: 2, spent: "20000", refunded: "980000", refundTransaction: chain.sent[1] });
    expect(chain.sent).toHaveLength(2);
  });
});

describe("the SDK's client against these routes", () => {
  const through = (async (url: string, init: RequestInit) => routes[new URL(url).pathname.split("/").pop() as Path](new Request(url, { ...init, signal: null }))) as unknown as typeof fetch;
  it("opens, calls and closes", async () => {
    const client = createSessionClient({ wallet, api: "http://localhost/api/v1", receiptKey: bytesToBase64(receiptKey.publicKey), fetch: through, retryDelayMs: 0 });
    expect((await client.open({ cap: CAP })).depositBytes).toBe(7632);
    const [one] = await Promise.all([client.call("edgenet/slot"), client.call("mldsa44/address", { publicKey: bytesToBase64(wallet.publicKey) })]);
    expect(one!.result.slot).toBe(9);
    expect(await client.close()).toMatchObject({ refunded: "970000", refundTransaction: chain.sent[1] });
  });
});

describe("requests", () => {
  it("are checked before anything else happens", async () => {
    const cases: [Path, unknown, number, string][] = [
      ["open", "{", 400, "invalid_json"], ["open", [], 400, "invalid_json"], ["open", { cap: 1 }, 400, "invalid_cap"], ["open", { cap: "999999" }, 400, "invalid_cap"], ["open", { cap: "10000001" }, 400, "invalid_cap"],
      ["open", { payer: "x" }, 400, "invalid_request"], ["open", { open: {} }, 400, "invalid_payment"], ["open", { paymentPayload: { accepted: {}, payload: { transaction: "" } } }, 400, "invalid_open"], ["open", "x".repeat(65_537), 413, "body_too_large"],
      ["call", {}, 400, "unknown_endpoint"], ["call", { endpoint: "edgenet/slot" }, 400, "invalid_voucher"], ["call", { endpoint: "edgenet/slot", input: [] }, 400, "invalid_input"],
      ["call", { endpoint: "edgenet/slot", voucher: { fields: { sessionId: "x" }, signature: "" } }, 400, "invalid_voucher"], ["close", {}, 400, "invalid_close"], ["close", "x".repeat(16_385), 413, "body_too_large"],
      ["close", { refundTo: "x" }, 400, "invalid_request"],
    ];
    for (const [path, body, status, error] of cases) expect(await read(post(path, body)), `${path} ${error}`).toMatchObject({ ok: false, status, error, charged: false });
  });
});
