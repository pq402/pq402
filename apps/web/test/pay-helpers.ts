import { expect, vi } from "vitest";
import {
  agentFromKeypair, base58Decode, base58Encode, base64ToBytes, bytesToBase64, computeTransactionId, createFacilitator, createPaymentPayload, deriveMlDsa44Keypair, deriveMlDsa65Keypair, EdgenetRpc, MainnetRpc,
  mainnetWalletFromSecretKey, MemoryPaymentStore, NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, prepareBridgePayment, signFulfillmentClaim, transactionIndexKey, USDC_MINT, usdcAccount,
  type BridgePaymentOptions, type CheckoutOrder, type Facilitator, type PaymentPayload, type PaymentRequired, type PublicCheckout, type SignedDeliveryReceipt,
} from "@pq402xyz/sdk";
import { forgetRecipients } from "../src/lib/pay-chain";
import { forgetBlockhash } from "../src/lib/pay-checkout";
import { COMMIT_SCRIPT, COUNT_SCRIPT, resetPayMemory } from "../src/lib/pay-store";
import { resetRateLimiters } from "../src/lib/rate-limit";
import { shared } from "./pay-world";

const seed = (n: number) => new Uint8Array(32).fill(n);
const SECRET_URL = "https://rpc.example/?key=secret";
const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

type Landed = { err: unknown; level: "processed" | "confirmed" | "finalized"; wire: Uint8Array; blockTime: number };
/** Stands in for a network at the level of its RPC server. Every signature, message and check around it is real. */
export class FakeChain {
  height = 1_000;
  blockhashes = new Map<string, number>();
  landed = new Map<string, Landed>();
  sent: string[] = [];
  missingAccounts = new Set<string>();
  /** Runs before a transaction is accepted. */
  onSend: ((id: string, land: (more?: Partial<Landed>) => void) => void) | null = null;
  down: ((method: string) => boolean) | null = null;
  /** How far the server that answers status requests is behind. */
  lag = 0;
  /** How old the newest finalized block is, in milliseconds. */
  behind = 0;
  /** What a simulated transaction fails with. */
  simulated: unknown = null;
  simulations = 0;
  constructor(readonly mainnet: boolean) {}
  newBlockhash(): string { const hash = base58Encode(crypto.getRandomValues(new Uint8Array(32))); this.blockhashes.set(hash, this.height + 150); return hash; }
  land(wire: Uint8Array, more: Partial<Landed> = {}): string {
    const id = this.idOf(wire);
    this.landed.set(id, { err: null, level: this.mainnet ? "finalized" : "confirmed", wire, blockTime: Math.floor(Date.now() / 1000), ...more });
    return id;
  }
  idOf(wire: Uint8Array): string { return this.mainnet ? base58Encode(wire.subarray(1, 65)) : computeTransactionId(wire); }
  fetch: typeof fetch = async (_, init) => {
    const { method, params } = JSON.parse(String(init!.body)) as { method: string; params: unknown[] };
    if (this.down?.(method)) throw new Error(`${SECRET_URL} did not answer`);
    try { return Response.json({ jsonrpc: "2.0", id: 1, result: this.answer(method, params) }); } catch (error) {
      return Response.json({ jsonrpc: "2.0", id: 1, error: { code: (error as { code?: number }).code ?? -32603, message: `${(error as Error).message} at ${SECRET_URL}` } });
    }
  };
  private answer(method: string, [first, second]: unknown[]): unknown {
    const context = { slot: this.height + 5_000 - this.lag };
    switch (method) {
      case "getGenesisHash": return GENESIS;
      case "getHealth": return "ok";
      case "getLatestBlockhash": return { context, value: { blockhash: this.newBlockhash(), lastValidBlockHeight: this.height + 150 } };
      case "isBlockhashValid": return { context, value: (this.blockhashes.get(String(first)) ?? 0) >= this.height };
      case "getBlockHeight": return this.height;
      case "getEpochInfo": return { absoluteSlot: this.height + 5_000, blockHeight: this.height };
      case "getAccountInfo": {
        expect([first, second]).toEqual(["SysvarC1ock11111111111111111111111111111111", { encoding: "base64", commitment: "finalized" }]);
        const clock = new DataView(new ArrayBuffer(40));
        clock.setBigUint64(0, BigInt(this.height + 5_000), true); clock.setBigInt64(32, BigInt(Math.floor((Date.now() - this.behind) / 1000)), true);
        return { context, value: { data: [bytesToBase64(new Uint8Array(clock.buffer)), "base64"] } };
      }
      case "getMinimumBalanceForRentExemption": return 890_880;
      case "getBalance": return { context, value: 10_000_000_000 };
      case "getMultipleAccounts":
        return {
          context,
          value: (first as string[]).map((address) => {
            if (this.missingAccounts.has(address)) return null;
            const owner = [...wallets].find((wallet) => usdcAccount(wallet) === address);
            return owner ? { lamports: 1, owner: TOKEN_PROGRAM, data: { parsed: { type: "account", info: { mint: USDC_MINT, owner, state: "initialized" } } } } : { lamports: 1, owner: "11111111111111111111111111111111", data: ["", "base64"] };
          }),
        };
      case "getSignatureStatuses":
        return {
          context,
          value: (first as string[]).map((id) => {
            const found = this.landed.get(id) ?? [...this.landed].find(([key]) => !this.mainnet && transactionIndexKey(key) === id)?.[1];
            return found ? { slot: 1, confirmations: 1, err: found.err, confirmationStatus: found.level } : null;
          }),
        };
      case "sendTransaction": {
        const wire = base64ToBytes(String(first));
        const id = this.idOf(wire);
        this.sent.push(id);
        if (this.onSend) this.onSend(id, (more) => { this.land(wire, more); }); else this.land(wire);
        return id;
      }
      case "simulateTransaction": this.simulations += 1; return { context, value: { err: this.simulated, logs: [] } };
      case "getSignaturesForAddress":
        return [...this.landed].filter(([, { wire }]) => Buffer.from(wire).includes(Buffer.from(base58Decode(String(first))))).map(([signature, { err, level, blockTime }]) => ({ signature, err, confirmationStatus: level, blockTime }));
      case "getTransaction": {
        const found = this.landed.get(String(first));
        if (!found) return null;
        if ((second as { encoding: string }).encoding === "base64") return { transaction: [bytesToBase64(found.wire), "base64"], meta: { err: found.err }, blockTime: found.blockTime };
        return this.asJson(String(first), found);
      }
      default: throw new Error(`Unexpected method ${method}`);
    }
  }
  /** What a real server says about a legacy SOL transfer with one signer. */
  private asJson(signature: string, { wire, err, blockTime }: Landed) {
    let offset = 65;
    const take = (n: number) => wire.subarray(offset, (offset += n));
    const [signers] = take(3);
    const accountKeys = Array.from({ length: take(1)[0]! }, () => base58Encode(take(32)));
    take(32);
    const instructions = Array.from({ length: take(1)[0]! }, () => ({ programIdIndex: take(1)[0]!, accounts: [...take(take(1)[0]!)], data: base58Encode(take(take(1)[0]!)) }));
    const postBalances = accountKeys.map(() => 0);
    for (const { accounts, data } of instructions) {
      const bytes = base58Decode(data);
      if (bytes.length === 12 && bytes[0] === 2) postBalances[accounts[1]!]! += Number(new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(4, true));
    }
    return { blockTime, transaction: { signatures: [signature], message: { accountKeys, header: { numRequiredSignatures: signers! }, instructions } }, meta: { err, preBalances: accountKeys.map(() => 0), postBalances } };
  }
}
export function refuseSend(message: string): never { throw Object.assign(new Error(message), { code: -32002 }); }

const signer44 = deriveMlDsa44Keypair(seed(11));
export const receiptKey = deriveMlDsa65Keypair(seed(12));
export const facilitatorAddress = base58Encode(agentFromKeypair(signer44).address);
const mainnetWallet = (n: number) => mainnetWalletFromSecretKey(seed(n));
export const buyer = mainnetWallet(31), otherBuyer = mainnetWallet(32);
export const [shop, partner, third] = [mainnetWallet(41).address, mainnetWallet(42).address, mainnetWallet(43).address] as [string, string, string];
const wallets = new Set([buyer.address, otherBuyer.address, shop, partner, third]);
export const agent = agentFromKeypair(deriveMlDsa44Keypair(seed(21))), otherAgent = agentFromKeypair(deriveMlDsa44Keypair(seed(22)));
export const authorizationKey = deriveMlDsa65Keypair(seed(23));

export const world = shared as { edgenet: FakeChain; mainnet: FakeChain; facilitator: Facilitator; payments: MemoryPaymentStore };

const EMPTY_ENV = ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "VERCEL", "PQ402_VAULT_KEY", "PQ402_VAULT_KEY_PREVIOUS", "PQ402_AGENT_PAY_TO"];
export function resetWorld(): void {
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  for (const name of EMPTY_ENV) vi.stubEnv(name, "");
  resetRateLimiters(); resetPayMemory(); forgetRecipients(); forgetBlockhash();
  // Nothing in these tests may reach a real network.
  vi.stubGlobal("fetch", async (url: unknown) => { throw new Error(`Unexpected request to ${String(url)}`); });
  world.edgenet = new FakeChain(false);
  world.mainnet = new FakeChain(true);
  world.payments = new MemoryPaymentStore();
  world.facilitator = createFacilitator({
    keys: { ephemeral: false, mldsa44: { ...agentFromKeypair(signer44), keypair: signer44 }, mldsa65: receiptKey }, store: world.payments, autoAirdrop: false,
    rpc: new EdgenetRpc({ url: SECRET_URL, fetch: world.edgenet.fetch }), mainnetRpc: new MainnetRpc({ url: SECRET_URL, fetch: world.mainnet.fetch, pollMs: 1 }),
  });
}

/** Waiting takes no time, but the clock that deadlines are read from moves on. */
export function fastTimers(): void {
  const realNow = Date.now.bind(Date);
  let skipped = 0;
  vi.spyOn(Date, "now").mockImplementation(() => realNow() + skipped);
  vi.stubGlobal("setTimeout", ((run: () => void, ms = 0) => { skipped += ms; setImmediate(run); return 0; }) as unknown as typeof setTimeout);
}

// ---------------------------------------------------------------------------------------------------------------------
// The store

/**
 * Runs the text of a script itself, turned into JavaScript. It covers the small part of Lua that the scripts use, so a wrong
 * index or comparison in them fails here. It doesn't replace a run on a real server.
 */
export function runLua(script: string, keys: string[], argv: string[], call: (...command: string[]) => unknown): unknown {
  const js = script
    .replaceAll("~=", "!==").replace(/([^=!])==([^=])/g, "$1===$2").replace(/\bor\b/g, "||").replace(/\band\b/g, "&&").replaceAll("#KEYS", "(KEYS.length - 1)").replaceAll("tonumber", "Number").replaceAll("redis.call", "call")
    .replace(/local counts = \{\}/, "let counts = [];").replace(/local (\w+), (\w+) = (.+), (.+)$/gm, "let [$1, $2] = [$3, $4];").replace(/local (\w+) = (.+)$/gm, "let $1 = $2;")
    .replace(/for (\w+), (\w+) in ipairs\(KEYS\) do/g, "for (let $1 = 1, $2 = KEYS[1]; $1 < KEYS.length; $1++, $2 = KEYS[$1]) {").replace(/for (\w+) = (.+?), (.+?) do/g, "for (let $1 = $2; $1 <= $3; $1++) {")
    .replace(/elseif (.+?) then/g, "} else if ($1) {").replace(/if ([^{}\n]+?) then/g, "if ($1) {").replace(/\belse(?! if)/g, "} else {").replace(/(return \w+) end/g, "$1 }").replace(/\bend\b/g, "}");
  return new Function("KEYS", "ARGV", "call", js)([null, ...keys], [null, ...argv], call);
}

export interface FakeRedis { data: Map<string, string>; ttl: Map<string, number | null>; sets: Map<string, Map<string, number>>; commands: string[][]; fail: ((command: string[]) => boolean) | null; late: ((command: string[]) => boolean) | null }
/** A Redis that knows only the commands that are used, in the forms that are used. */
export function stubRedis(): FakeRedis {
  const state: FakeRedis = { data: new Map(), ttl: new Map(), sets: new Map(), commands: [], fail: null, late: null };
  const { data, ttl, sets } = state;
  const range = (key: string, keep: (score: number) => boolean) => [...(sets.get(key) ?? [])].filter(([, score]) => keep(score));
  const flat = (entries: Array<[string, number]>, count: string) => entries.slice(0, Number(count)).flatMap(([member, score]) => [member, String(score)]);
  const run = ([name, ...args]: string[]): unknown => {
    const key = args[0]!;
    switch (name) {
      case "MGET": return args.map((one) => data.get(one) ?? null);
      case "INCRBY": { const next = Number(data.get(key) ?? 0) + Number(args[1]); data.set(key, String(next)); return next; }
      case "SET": expect([args[1], args[2], args[4]]).toEqual(["0", "EX", "NX"]); if (data.has(key)) return null; data.set(key, "0"); ttl.set(key, Number(args[3])); return "OK";
      case "EXPIRE": expect(args[2] ?? "XX").toBe("XX"); if (args[2] && ttl.get(key) === null) return 0; ttl.set(key, Number(args[1])); return 1;
      case "ZREMRANGEBYRANK": { expect(args[1]).toBe("0"); const set = sets.get(key); const drop = (set?.size ?? 0) + Number(args[2]) + 1; if (set && drop > 0) for (const [member] of [...set].sort((a, b) => a[1] - b[1]).slice(0, drop)) set.delete(member); return 0; }
      case "ZREVRANGEBYSCORE": {
        const [, max, min, with_, limit, from, count] = args;
        expect([min, with_, limit, from]).toEqual(["-inf", "WITHSCORES", "LIMIT", "0"]);
        const below = max === "+inf" ? Infinity : Number(/^\((\d+)$/.exec(max!)![1]);
        return flat(range(key, (score) => score < below).sort((a, b) => b[1] - a[1]), count!);
      }
      case "ZRANGEBYSCORE": { const [, min, max, with_, limit, from, count] = args; expect([min, with_, limit, from]).toEqual(["-inf", "WITHSCORES", "LIMIT", "0"]); return flat(range(key, (score) => score <= Number(max)).sort((a, b) => a[1] - b[1]), count!); }
      case "EVAL": {
        const [script, count, ...rest] = args as [string, string, ...string[]];
        expect([COMMIT_SCRIPT, COUNT_SCRIPT]).toContain(script);
        const answer = runLua(script, rest.slice(0, Number(count)), rest.slice(Number(count)), inner);
        return Array.isArray(answer) ? answer.slice(1) : answer;
      }
      case "LPUSH": case "LTRIM": return 1;
      default: throw new Error(`Unexpected command ${name}`);
    }
  };
  const inner = (name: string, key: string, ...args: string[]): unknown => {
    if (name === "GET") return data.get(key) ?? false;
    if (name === "DEL") { ttl.delete(key); return data.delete(key); }
    if (name === "ZCARD") return sets.get(key)?.size ?? 0;
    if (name === "ZADD") { expect(Number.isSafeInteger(Number(args[0]))).toBe(true); sets.set(key, (sets.get(key) ?? new Map<string, number>()).set(args[1]!, Number(args[0]))); return 1; }
    if (name === "ZREM") return sets.get(key)?.delete(args[0]!);
    if (name !== "SET") throw new Error(`Unexpected command ${name}`);
    const [value, option, seconds] = args;
    data.set(key, value!);
    if (option === "EX") { expect(Number(seconds)).toBeGreaterThan(0); ttl.set(key, Number(seconds)); } else if (option === undefined) ttl.set(key, null); else expect(option).toBe("KEEPTTL");
    return "OK";
  };
  vi.stubEnv("KV_REST_API_URL", "https://redis.example"); vi.stubEnv("KV_REST_API_TOKEN", "t");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://redis.example");
    const command = JSON.parse(String(init.body)) as string[];
    expect(command.every((part) => typeof part === "string")).toBe(true);
    state.commands.push(command);
    if (state.fail?.(command)) throw new Error("offline");
    const result = run(command);
    if (state.late?.(command)) throw new Error("timed out after it was applied");
    return Response.json({ result });
  }));
  return state;
}

// ---------------------------------------------------------------------------------------------------------------------
// The API

const routes = {
  links: await import("../src/app/api/v1/pay/links/route"),
  link: await import("../src/app/api/v1/pay/links/[id]/route"),
  sessions: await import("../src/app/api/v1/checkout/sessions/route"),
  session: await import("../src/app/api/v1/checkout/sessions/[id]/route"),
  pay: await import("../src/app/api/v1/pay/[id]/route"),
  qr: await import("../src/app/api/v1/pay/[id]/qr/route"),
  phone: await import("../src/app/api/v1/pay/qr/[attemptId]/route"),
  qrStatus: await import("../src/app/api/v1/pay/qr/[attemptId]/status/route"),
  receipt: await import("../src/app/api/v1/pay/receipts/[receiptId]/route"),
  unlock: await import("../src/app/api/v1/pay/receipts/[receiptId]/fulfillment/route"),
  dashboard: await import("../src/app/api/v1/pay/dashboard/route"),
  test: await import("../src/app/api/v1/pay/webhooks/test/route"),
  retry: await import("../src/app/api/v1/pay/webhooks/retry/route"),
};
export const ORIGIN = "https://pq402.com";
const PATTERNS: Array<[RegExp, keyof typeof routes, string?]> = [
  [/^\/pay\/links$/, "links"], [/^\/pay\/links\/([^/]+)$/, "link", "id"], [/^\/checkout\/sessions$/, "sessions"], [/^\/checkout\/sessions\/([^/]+)$/, "session", "id"], [/^\/pay\/dashboard$/, "dashboard"],
  [/^\/pay\/webhooks\/test$/, "test"], [/^\/pay\/webhooks\/retry$/, "retry"], [/^\/pay\/receipts\/([^/]+)$/, "receipt", "receiptId"], [/^\/pay\/receipts\/([^/]+)\/fulfillment$/, "unlock", "receiptId"], [/^\/pay\/qr\/([^/]+)\/status$/, "qrStatus", "attemptId"], [/^\/pay\/qr\/([^/]+)$/, "phone", "attemptId"],
  [/^\/pay\/([^/]+)\/qr$/, "qr", "id"], [/^\/pay\/([^/]+)$/, "pay", "id"],
];
/** Sends a request to a route as Next.js would, through its real handler. */
export async function send(method: "GET" | "POST", path: string, body?: unknown, headers: HeadersInit = {}): Promise<Response> {
  const url = new URL(`${ORIGIN}/api/v1${path}`);
  const [pattern, name, param] = PATTERNS.find(([one]) => one.test(url.pathname.slice(7)))!;
  const request = new Request(url, { method, headers, ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }) });
  const params = Promise.resolve(param ? { [param]: decodeURIComponent(pattern.exec(url.pathname.slice(7))![1]!) } : {});
  const handler = (routes[name] as unknown as Record<string, (request: Request, context: object) => Promise<Response>>)[method]!;
  return handler(request, { params });
}
export type Answer = Record<string, unknown> & {
  status: number; ok?: boolean; error?: string; message?: string; charged?: unknown; id: string; merchantToken?: string; link: PublicCheckout; session: PublicCheckout; receipt: SignedDeliveryReceipt; repeated?: boolean; accepts: PaymentRequired["accepts"];
};
/** `status` is the HTTP status. */
export const call = async (...args: Parameters<typeof send>): Promise<Answer> => { const response = await send(...args); return { ...((await response.json()) as object), status: response.status } as Answer; };
export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export const PRODUCT = {
  mode: "product", merchantName: "Example Shop", title: "Two widgets", network: NETWORK_EDGENET_PQ, asset: "SOL", payTo: shop, lineItems: [{ description: "Widget", quantity: 2, unitAmount: "1000000" }],
};
export const MAINNET = { ...PRODUCT, network: NETWORK_MAINNET_BRIDGE };
export const newLink = async (change: object = {}, headers: HeadersInit = {}) => { const answer = await call("POST", "/pay/links", { ...PRODUCT, ...change }, headers); expect(answer.status, answer.message).toBe(201); return { id: answer.link.id, token: answer.merchantToken!, link: answer.link }; };
export const newSession = async (change: object = {}, headers: HeadersInit = {}) => { const answer = await call("POST", "/checkout/sessions", { ...PRODUCT, ...change }, headers); expect(answer.status, answer.message).toBe(201); return { id: answer.session.id, token: answer.merchantToken!, session: answer.session }; };

export interface Signed { paymentPayload: PaymentPayload; orderDigest?: string; credit?: unknown; fulfillmentClaim?: string }
/** Asks for the terms and signs a payment for them, as a client does. */
export async function signEdgenet(id: string, extras: object = {}, by = agent): Promise<Signed> {
  const required = await call("POST", `/pay/${id}`, extras);
  expect(required.status, required.message).toBe(402);
  const terms = required.accepts[0]!;
  const paymentPayload = await createPaymentPayload({ required: required as unknown as PaymentRequired, requirements: terms, keys: { agent: by }, fulfillmentKey: (terms.extra!.order as CheckoutOrder | undefined)?.fulfillmentKey });
  const signed: Signed = { paymentPayload, ...(terms.extra!.orderDigest !== undefined && { orderDigest: terms.extra!.orderDigest as string }) };
  return (terms.extra!.order as CheckoutOrder | undefined)?.fulfillmentKey ? { ...signed, fulfillmentClaim: claimFor(signed, by) } : signed;
}
/** What the paying wallet signs for a checkout with instant access. */
export const claimFor = (signed: Signed, by = agent, orderDigest = signed.orderDigest!) => signFulfillmentClaim({ orderDigest, transaction: edgenetId(signed) }, by.secretKey!);
export async function signMainnet(id: string, extras: object = {}, options: Partial<BridgePaymentOptions> = {}): Promise<Signed & { wire: Uint8Array; transaction: string }> {
  const first = await send("POST", `/pay/${id}`, extras);
  expect(first.status).toBe(402);
  const statusFetch = (async () => Response.json({ receiptPublicKey: bytesToBase64(receiptKey.publicKey), modes: [NETWORK_MAINNET_BRIDGE], replayProtection: { ready: true } })) as typeof fetch;
  const payment = await prepareBridgePayment(`${ORIGIN}/api/v1/pay/${id}`, first, { wallet: buyer, authorizationKey, maxLamports: 10n ** 12n, maxUsdc: 10n ** 12n, fetch: statusFetch, ...options });
  return { paymentPayload: payment.payload, orderDigest: payment.terms.extra!.orderDigest as string, wire: payment.signedTransaction, transaction: payment.transaction };
}
export const payWith = (id: string, { paymentPayload, orderDigest, credit, fulfillmentClaim }: Signed) => call("POST", `/pay/${id}`, { paymentPayload, orderDigest, fulfillmentClaim, ...(credit !== undefined && { credit }) });
/** As a client that knows nothing of `submit: "server"` sends it, after it broadcast the transaction. */
export const byThemselves = ({ paymentPayload, orderDigest }: Signed): Signed => { const { signedTransaction: _drop, ...payload } = paymentPayload.payload as unknown as Record<string, unknown>; void _drop; return { orderDigest, paymentPayload: { ...paymentPayload, payload: payload as unknown as PaymentPayload["payload"] } }; };
export const edgenetId = ({ paymentPayload }: Signed) => computeTransactionId(base64ToBytes((paymentPayload.payload as { transaction: string }).transaction));
