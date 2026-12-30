import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair, base58Encode, createPaymentPayload, deriveMlDsa44Keypair, type SettlementStore,
  bytesToBase64, deriveMlDsa65Keypair, MainnetRpc, prepareBridgePayment, recoverReceipt, verifyDeliveryReceipt,
  type FacilitatorRequest, type PaymentRequired, type RecoverResult, type SettleResult,
} from "@pq402xyz/sdk";
import { fakeEdgenet, fill, readVectors } from "../../../tests/support";
import { authorizationKey, buyer, FakeChain, shop } from "./pay-helpers";

const edgenetPayment = readVectors<{ valid: { name: string; request: FacilitatorRequest }[] }>("facilitator.json").valid.find((v) => v.name === "exact-price")!.request;
const ORIGIN = "https://pq402.com/api/v1";
const SHOP = "https://shop.example/private-report?for=alice";
const WEEK = 7 * 86_400;
const receiptKey = deriveMlDsa65Keypair(fill(3)).publicKey;

/** The site's store in memory. It keeps each lifetime, and compares and swaps like the script. */
let data: Map<string, string>, ttl: Map<string, number>, feed: string[];
let down: (command: string[]) => boolean;
let edgenet: ReturnType<typeof fakeEdgenet>, mainnet: FakeChain;
const redis = ([name, ...args]: string[]): unknown => {
  const put = (key: string, value: string, seconds: string) => { data.set(key, value); ttl.set(key, Number(seconds)); };
  if (name === "GET") return data.get(args[0]!) ?? null;
  if (name === "MGET") return args.map((key) => data.get(key) ?? null);
  if (name === "DEL") return Number(data.delete(args[0]!));
  if (name === "SET") return data.has(args[0]!) ? null : (put(args[0]!, args[1]!, args[4]!), "OK");
  if (name === "LPUSH") return feed.unshift(args[1]!);
  if (name === "LTRIM") return "OK";
  if (name !== "EVAL") throw new Error(`Unexpected ${name}`);
  // A script that only reads.
  if (args.length === 3) return data.get(args[2]!) ?? null;
  const [, , key, from, to, seconds] = args as [string, string, string, string, string, string];
  if ((data.get(key) ?? "") !== from) return 0;
  if (to) put(key, to, seconds); else data.delete(key);
  return 1;
};

type Route = { POST: (r: Request) => Promise<Response>; OPTIONS: (r: Request) => Response };
const call = async (path: "settle" | "settle/recover", body: string, ip = "203.0.113.1") => {
  const route = (path === "settle" ? await import("@/app/api/v1/settle/route") : await import("@/app/api/v1/settle/recover/route")) as Route;
  return route.POST(new Request(`${ORIGIN}/${path}`, { method: "POST", body, headers: { "x-forwarded-for": ip } }));
};
const settle = async (request: unknown) => (await (await call("settle", JSON.stringify(request))).json()) as SettleResult;
const recover = async (request: unknown) => {
  const response = await call("settle/recover", JSON.stringify(request));
  return { status: response.status, headers: response.headers, body: (await response.json()) as RecoverResult };
};

beforeEach(() => {
  vi.resetModules();
  delete (globalThis as { __pq402Facilitator?: unknown }).__pq402Facilitator;
  data = new Map(); ttl = new Map(); feed = []; down = () => false;
  edgenet = fakeEdgenet(); mainnet = new FakeChain(true);
  const seed = (n: number) => bytesToBase64(fill(n));
  const env = { KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "t", PQ402_MAINNET_RPC_URL: "https://mainnet.example", PQ402_EDGENET_RPC_URL: "", PQ402_PAY_TO: "", PQ402_MLDSA44_SEED: seed(1), PQ402_MLDSA65_SEED: seed(3), PQ402_AUTO_AIRDROP: "false" };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const { host } = new URL(input);
    if (host === "mainnet.example") return mainnet.fetch(input, init);
    if (host !== "store.example") return edgenet.fetch(input, init);
    const command = JSON.parse(String(init.body)) as string[];
    if (down(command)) throw new Error("store down at https://store.example/?token=secret");
    return Response.json({ result: redis(command) });
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

/** A landed Mainnet transfer to a shop that settles here. */
async function mainnetPayment(): Promise<{ payment: Awaited<ReturnType<typeof prepareBridgePayment>>; request: FacilitatorRequest }> {
  const accepts = [{ scheme: "exact", network: "solana-mainnet-bridge", amount: "1000000", asset: "SOL", payTo: shop, maxTimeoutSeconds: 60, extra: { receiptPublicKey: bytesToBase64(receiptKey) } }];
  const required = { x402Version: 2, resource: { url: SHOP }, accepts } as unknown as PaymentRequired;
  const status = (async () => Response.json({ receiptPublicKey: bytesToBase64(receiptKey), modes: ["solana-mainnet-bridge"], replayProtection: { ready: true } })) as typeof fetch;
  const payment = await prepareBridgePayment(SHOP, Response.json(required, { status: 402, headers: { "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(required)).toString("base64") } }), {
    wallet: buyer, authorizationKey, maxLamports: 1_000_000n, fetch: status, rpc: new MainnetRpc({ url: "https://mainnet.example", fetch: mainnet.fetch, pollMs: 1 }),
  });
  mainnet.land(payment.signedTransaction);
  return { payment, request: { x402Version: 2, paymentPayload: payment.payload, paymentRequirements: payment.terms } };
}

describe("POST /api/v1/settle/recover", () => {
  it("returns the original receipt, and never settles, delivers or shows a payment again", async () => {
    const { payment, request } = await mainnetPayment();
    for (const item of [edgenetPayment, request]) {
      const settled = await settle(item);
      expect(settled.success).toBe(true);
      const { status, headers, body } = await recover(item);
      expect([status, headers.get("Cache-Control"), headers.get("Access-Control-Allow-Origin")]).toEqual([200, "no-store", "*"]);
      expect(body).toEqual({ recovered: true, reissued: false, receipt: settled.receipt, transaction: settled.transaction, network: settled.network });
      expect(verifyDeliveryReceipt(settled.receipt!, receiptKey).valid).toBe(true);
      expect((await settle(item)).errorReason).toBe("transaction_replayed");
    }
    expect(edgenet.sent).toHaveLength(1);
    expect(feed).toHaveLength(2);
    // The helper of the SDK speaks the same language as this route.
    const viaSdk = await recoverReceipt(payment, { fetch: (async (_url, init) => call("settle/recover", String(init!.body))) as typeof fetch });
    expect(viaSdk).toMatchObject({ reissued: false, reason: null, receipt: { fields: { resource: SHOP } } });
  });

  it("keeps a Mainnet record as long as the claim, for seven days, and an Edgenet one for a day", async () => {
    const { request } = await mainnetPayment();
    await settle(edgenetPayment);
    await settle(request);
    expect(ttl.size).toBe(4);
    for (const [key, seconds] of ttl) expect([key, seconds]).toEqual([key, key.includes("mainnet:") ? WEEK : 86_400]);
    const stored = [...data].join("\n");
    for (const secret of ["shop.example", "alice", shop]) expect(stored).not.toContain(secret);
  });

  it("needs more than the public signature, and doesn't tell what it was for", async () => {
    const { request } = await mainnetPayment();
    const { transaction } = await settle(request);
    const stripped = structuredClone(request);
    stripped.paymentPayload.payload = { mode: "solana-mainnet-bridge", transaction } as never;
    for (const body of [{ transaction }, { transaction, network: "solana-mainnet-bridge" }, stripped]) {
      const answer = await recover(body);
      expect(answer.status).toBe(400);
      const text = JSON.stringify(answer.body);
      for (const secret of [SHOP, shop, "1000000", buyer.address]) expect(text).not.toContain(secret);
    }
    const other = structuredClone(request);
    other.paymentPayload.resource = { url: "https://shop.example/" };
    expect((await recover(other)).body.recovered).toBe(false);
  });

  it("tells a missing record, an unknown result and store trouble apart", async () => {
    expect(await recover(edgenetPayment)).toMatchObject({ status: 404, body: { recovered: false, errorReason: "receipt_not_found" } });
    await settle(edgenetPayment);
    down = () => true;
    const broken = await recover(edgenetPayment);
    expect(broken).toMatchObject({ status: 503, body: { errorReason: "payment_store_unavailable" } });
    expect(broken.headers.get("Retry-After")).toBe("5");
    expect(JSON.stringify(broken.body)).not.toContain("secret");
    down = () => false;
    // As if this server had stopped between the claim and the record, while Mainnet can't be read.
    const { payment, request } = await mainnetPayment();
    data.set(`pq402:payment:mainnet:${payment.transaction}`, "1");
    mainnet.down = () => true;
    const unknown = await recover(request);
    expect(unknown).toMatchObject({ status: 503, body: { recovered: false, errorReason: "settlement_unknown" } });
    expect(JSON.stringify(unknown.body)).not.toContain("secret");
    mainnet.down = null;
    expect(await recover(request)).toMatchObject({ status: 200, body: { recovered: true, reissued: true } });
    expect(mainnet.sent).toEqual([]);
  });

  it("says that asking again doesn't help after the receipt key has changed", async () => {
    await settle(edgenetPayment);
    vi.resetModules();
    delete (globalThis as { __pq402Facilitator?: unknown }).__pq402Facilitator;
    vi.stubEnv("PQ402_MLDSA65_SEED", bytesToBase64(fill(9)));
    const answer = await recover(edgenetPayment);
    expect(answer).toMatchObject({ status: 410, body: { recovered: false, errorReason: "receipt_unreadable" } });
    expect(answer.headers.get("Retry-After")).toBeNull();
  });

  it("bounds the body, and refuses what isn't a payment", async () => {
    expect((await call("settle/recover", JSON.stringify({ x: "x".repeat(70_000) }))).status).toBe(413);
    const answers: Array<[string, string]> = [["{", "invalid_json"], ["null", "invalid_payload"], ["[]", "invalid_payload"], ["{}", "invalid_payload"], ['"x"', "invalid_payload"]];
    for (const [body, errorReason] of answers) {
      const response = await call("settle/recover", body);
      expect([body, response.status, await response.json()]).toEqual([body, 400, expect.objectContaining({ recovered: false, errorReason, transaction: "", network: "" })]);
    }
  });

  it("decodes only text, here, in /settle and in /verify", async () => {
    const { request } = await mainnetPayment();
    const verify = ((await import("@/app/api/v1/verify/route")) as unknown as Route).POST;
    const from = vi.spyOn(Buffer, "from");
    for (const [original, change] of [
      [edgenetPayment, (payload: { transaction: unknown }) => { payload.transaction = { length: 8 }; }],
      [request, (payload: { authorization: { signature: unknown } }) => { payload.authorization.signature = { length: 8 }; }],
    ] as const) {
      const changed = structuredClone(original);
      (change as (payload: unknown) => void)(changed.paymentPayload.payload);
      const body = JSON.stringify(changed);
      expect((await call("settle/recover", body)).status).toBe(400);
      expect((await call("settle", body)).status).toBe(400);
      expect((await verify(new Request(`${ORIGIN}/verify`, { method: "POST", body }))).status).toBe(400);
    }
    const decoded = (from.mock.calls as unknown[][]).filter(([value, encoding]) => encoding === "base64" && typeof value !== "string");
    from.mockRestore();
    expect(decoded).toEqual([]);
  });

  it("is rate limited like /settle, without using up its budget", async () => {
    for (let i = 0; i < 30; i += 1) expect((await call("settle/recover", "{}")).status).toBe(400);
    const limited = await call("settle/recover", "{}");
    expect([limited.status, Number(limited.headers.get("Retry-After")) > 0]).toEqual([429, true]);
    expect(await limited.json()).toMatchObject({ recovered: false, errorReason: "rate_limited" });
    expect((await call("settle/recover", "{}", "203.0.113.2")).status).toBe(400);
    expect((await settle(edgenetPayment)).success).toBe(true);
  });

  it("has a limit for all Mainnet requests, which junk can't use up", async () => {
    const { request } = await mainnetPayment();
    await settle(request);
    const forged = structuredClone(request);
    (forged.paymentPayload.payload as { authorization: { fields: { nonce: string } } }).authorization.fields.nonce = "ab".repeat(16);
    const junk = [{ paymentRequirements: { network: "solana-mainnet-bridge" } }, forged].map((item) => JSON.stringify(item));
    const from = async (count: number, body: (i: number) => string, net: string) => {
      const statuses: number[] = [];
      for (let i = 0; i < count; i += 1) statuses.push((await call("settle/recover", body(i), `${net}.${i % 5}`)).status);
      return statuses;
    };
    const reads = data.size;
    expect(new Set(await from(130, (i) => junk[i % 2]!, "198.51.100"))).toEqual(new Set([400]));
    expect(data.size).toBe(reads);
    // Every visitor's own limit still comes first, whatever they send.
    expect((await from(25, () => junk[1]!, "198.51.100")).filter((status) => status === 429)).toHaveLength(5);

    const good = await from(70, () => JSON.stringify(request), "192.0.2");
    expect([good.indexOf(429), good.lastIndexOf(200)]).toEqual([60, 59]);
    const limited = await recover(request);
    expect([limited.status, limited.body, Number(limited.headers.get("Retry-After")) > 0]).toEqual([429, expect.objectContaining({ recovered: false, errorReason: "rate_limited" }), true]);
    expect((await recover(edgenetPayment)).status).toBe(404);
    const next = await mainnetPayment();
    expect((await settle(next.request)).success).toBe(true);
  });

  it("signs nothing for terms that were given up, when a session deposit then used the transaction", async () => {
    const wallet = agentFromKeypair(deriveMlDsa44Keypair(fill(1)));
    const payTo = base58Encode(wallet.address);
    const requirements = {
      scheme: "exact", network: "solana-edgenet-pq", amount: "1000000", asset: "SOL", payTo, maxTimeoutSeconds: 60,
      extra: { feePayer: payTo, feePayerPublicKey: bytesToBase64(wallet.publicKey), feePayerBump: wallet.bump, recentBlockhash: base58Encode(fill(5)) },
    };
    const required = { x402Version: 2, resource: { url: "https://shop.test/never-bought" }, accepts: [requirements] } as unknown as PaymentRequired;
    for (const [kind, seed] of [["redis", 41], ["memory", 42]] as const) {
      vi.resetModules();
      delete (globalThis as { __pq402Facilitator?: unknown }).__pq402Facilitator;
      if (kind === "memory") vi.stubEnv("KV_REST_API_URL", "");
      const paymentPayload = await createPaymentPayload({ required, requirements, keys: { agent: agentFromKeypair(deriveMlDsa44Keypair(fill(seed))) } });
      const request: FacilitatorRequest = { x402Version: 2, paymentPayload, paymentRequirements: requirements };
      const network = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: string, init: RequestInit) =>
        String(init.body).includes('"sendTransaction"') ? Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32002, message: "insufficient lamports" } }) : network(input, init));
      // The record can't be deleted, and the claim can be released.
      down = (command) => command[0] === "EVAL" && command[5] === "";
      const { paymentStore } = await import("@/lib/facilitator");
      const store = paymentStore() as SettlementStore;
      const replace = store.replaceRecord.bind(store);
      store.replaceRecord = async (id, from, to, ttlSeconds) => { if (to === null) throw new Error("offline"); return replace(id, from, to, ttlSeconds); };
      expect((await settle(request)).errorReason).toBe("settlement_failed");
      vi.stubGlobal("fetch", network);
      down = () => false;
      const { settleDeposit } = await import("@/lib/session-deposit");
      const { result } = await settleDeposit({ ...paymentPayload, resource: { url: `${ORIGIN}/sessions/open` } }, "1000000", "s1", { who: "none", text: null, refusedAt: null });
      expect([kind, result.success]).toEqual([kind, true]);
      // The record of the first terms is still there, so it's the claim that stops it.
      expect([kind, await store.readRecord(result.transaction)]).toEqual([kind, expect.stringContaining('"terms"')]);
      expect([kind, await recover(request)]).toMatchObject([kind, { status: 404, body: { recovered: false, errorReason: "receipt_not_found" } }]);
    }
  });
});
