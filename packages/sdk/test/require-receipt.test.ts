import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair,
  createFacilitator,
  createPq402Client,
  createReceiptProof,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  findTypedSignerAddress,
  HEADER_PQ402_RECEIPT,
  HEADER_PQ402_RECEIPT_PROOF,
  HOSTED_RECEIPT_KEY,
  mainnetWalletFromSecretKey,
  MemoryPaymentStore,
  NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE,
  RECEIPT_PROOF_CONTEXT,
  receiptKeyFingerprint,
  receiptProofBytes,
  signBridgeAuthorization,
  signDeliveryReceipt,
  signMlDsa44,
  splitAmounts,
  type DeliveryReceiptFields,
  type ReceiptProofInput,
} from "../src/index.js";
import { paywall as expressPaywall, requireReceipt as expressRequireReceipt } from "../src/middleware/express.js";
import { requireReceipt as honoRequireReceipt } from "../src/middleware/hono.js";
import { requireReceipt as nextRequireReceipt } from "../src/middleware/next.js";
import { createReceiptGate, targetOf, type RequireReceiptOptions } from "../src/receipts/gate.js";
import { HOSTED_RECEIPT_PUBLIC_KEY } from "../src/receipts/hosted-key.js";
import { FakeRpc } from "./fake-rpc.js";

/** The real frameworks, as the examples install them. */
const example = (name: string) => createRequire(new URL(`../../../examples/${name}/package.json`, import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const express = example("express-paywall")("express") as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { Hono } = (await import(pathToFileURL(example("hono-paywall").resolve("hono")).href)) as any;

const fill = (n: number) => new Uint8Array(32).fill(n);
const facilitatorKey = deriveMlDsa65Keypair(fill(2));
const wallet = deriveMlDsa44Keypair(fill(5));
const stranger = deriveMlDsa44Keypair(fill(6));
const addressOf = (keypair: { publicKey: Uint8Array }) => findTypedSignerAddress(keypair.publicKey).addressBase58;
const [seller, partner] = [31, 32].map((n) => mainnetWalletFromSecretKey(fill(n)).address) as [string, string];
const ORIGIN = "https://shop.test";
const URL_A = `${ORIGIN}/report?id=1`;

const fields: DeliveryReceiptFields = {
  mode: NETWORK_EDGENET_PQ, network: NETWORK_EDGENET_PQ, transaction: "ab".repeat(32), payer: addressOf(wallet), payTo: seller, amount: "1000", asset: "SOL",
  resource: URL_A, settledAt: new Date().toISOString(),
};
const receiptFor = (change: Partial<DeliveryReceiptFields> = {}, signer = facilitatorKey) => signDeliveryReceipt({ ...fields, ...change }, signer);
const receipt = receiptFor();
const options: RequireReceiptOptions = { origin: ORIGIN, payTo: seller, network: NETWORK_EDGENET_PQ, asset: "SOL", minAmount: 1000, trustedKeys: facilitatorKey.publicKey };
const prove = (change: Partial<ReceiptProofInput> = {}) => createReceiptProof({ receipt, key: wallet, url: URL_A, ...change });

const authorizationKey = deriveMlDsa65Keypair(fill(24));
const authorization = signBridgeAuthorization(
  { payTo: seller, amount: "1000", asset: "USDC", resource: URL_A, nonce: "n".repeat(32), expiresAt: new Date(Date.now() + 600_000).toISOString(), order: "ab".repeat(32), qavviCapsuleReview: "cd".repeat(32) },
  authorizationKey,
);
const bridgeReceipt = receiptFor({
  mode: NETWORK_MAINNET_BRIDGE, network: NETWORK_MAINNET_BRIDGE, asset: "USDC", payer: partner, transaction: "5".repeat(88), authorizationHash: authorization.hash, order: "ab".repeat(32), qavviCapsuleReview: "cd".repeat(32),
});
const bridgeOptions: RequireReceiptOptions = { ...options, network: NETWORK_MAINNET_BRIDGE, asset: "USDC" };
const proveBridge = (change: Partial<ReceiptProofInput> = {}) => createReceiptProof({ receipt: bridgeReceipt, key: authorizationKey, authorization, url: URL_A, ...change });

type Headers_ = Record<string, string>;
/** One gate, asked directly. "open", or the code and reason it refuses with. */
function gateOf(change: Partial<RequireReceiptOptions> = {}, base = options) {
  const gate = createReceiptGate({ ...base, ...change });
  return async (headers: Headers_, url = URL_A, method = "GET") => {
    const request = new Request(url, { method, headers });
    const result = await gate({ method, target: targetOf(request), header: (name) => request.headers.get(name) });
    if ("access" in result) return result.access.payerProven ? "open" : "open to a bearer";
    const { error, reason } = (await result.answer.json()) as { error: string; reason?: string };
    return [result.answer.status, error, ...(reason ? [reason] : [])].join(" ");
  };
}
const split = (value: string) => value.split(".") as [string, string, string];

afterEach(() => vi.useRealTimers());

describe("requireReceipt", () => {
  it("opens for the payer, on Edgenet and on Mainnet Bridge, with no network call", async () => {
    const blocked = vi.fn(() => {
      throw new Error("requireReceipt used the network");
    });
    vi.stubGlobal("fetch", blocked);
    try {
      expect(await gateOf()(prove())).toBe("open");
      expect(await gateOf({}, bridgeOptions)(proveBridge())).toBe("open");
      expect(blocked).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("doesn't open for a copy of someone else's receipt, in any form", async () => {
    const ask = gateOf();
    const { [HEADER_PQ402_RECEIPT]: short } = prove();
    // What anyone can copy from a public receipt page.
    expect(await ask({ [HEADER_PQ402_RECEIPT]: short! })).toBe("401 proof_required");
    expect(await ask({ [HEADER_PQ402_RECEIPT]: encodeHeaderJson(receipt) })).toBe("401 proof_required");
    expect(await ask({})).toBe("401 receipt_required");
    // A thief who signs with a key of their own.
    const theirs = receiptFor({ payer: addressOf(stranger) });
    const forged = prove({ receipt: theirs, key: stranger });
    expect(await ask({ ...forged, [HEADER_PQ402_RECEIPT]: short! })).toBe("403 not_the_payer");
    // The payer's public key is in the public transaction. It doesn't help without the secret one.
    const [json, signature] = split(forged[HEADER_PQ402_RECEIPT_PROOF]!);
    const publicKey = split(prove()[HEADER_PQ402_RECEIPT_PROOF]!)[2];
    expect(await ask({ [HEADER_PQ402_RECEIPT]: short!, [HEADER_PQ402_RECEIPT_PROOF]: `${json}.${signature}.${publicKey}` })).toBe("401 invalid_proof");
    expect(() => prove({ key: stranger })).toThrow("isn't the payer");
  });

  it("doesn't open on Mainnet Bridge for someone who has the receipt and even the signed authorization", async () => {
    const ask = gateOf({}, bridgeOptions);
    const thief = deriveMlDsa65Keypair(fill(25));
    const own = signBridgeAuthorization({ ...authorization.fields }, thief);
    const ownReceipt = receiptFor({ ...bridgeReceipt.fields, authorizationHash: own.hash });
    const forged = createReceiptProof({ receipt: ownReceipt, key: thief, authorization: own, url: URL_A });
    const copied = proveBridge()[HEADER_PQ402_RECEIPT]!;
    expect(await ask({ ...forged, [HEADER_PQ402_RECEIPT]: copied })).toBe("403 not_the_payer");
    // The seller has seen the whole authorization, signature included. That signature isn't a proof.
    const [json] = split(proveBridge()[HEADER_PQ402_RECEIPT_PROOF]!);
    const url64 = (text: string) => text.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(await ask({ [HEADER_PQ402_RECEIPT]: copied, [HEADER_PQ402_RECEIPT_PROOF]: [json, url64(authorization.signature), url64(authorization.publicKey)].join(".") })).toBe("401 invalid_proof");
    // An Edgenet wallet's proof doesn't pass for a Bridge receipt, or the other way round.
    expect(await ask({ ...prove(), [HEADER_PQ402_RECEIPT]: copied })).toBe("403 not_the_payer");
    expect(await gateOf()({ ...proveBridge(), [HEADER_PQ402_RECEIPT]: prove()[HEADER_PQ402_RECEIPT]! })).toBe("403 not_the_payer");
    expect(() => proveBridge({ authorization: undefined })).toThrow("needs its authorization");
    expect(() => proveBridge({ authorization: own })).toThrow("needs its authorization");
  });

  it("says so when a receipt names no key that could prove who paid", async () => {
    const unnamed = receiptFor({ ...bridgeReceipt.fields, authorizationHash: undefined });
    const swapped = { ...proveBridge(), [HEADER_PQ402_RECEIPT]: encodeHeaderJson(unnamed) };
    expect(await gateOf({}, bridgeOptions)(swapped)).toBe("403 payer_not_provable");
    const elsewhere = receiptFor({ network: "elsewhere" });
    expect(await gateOf({ network: "elsewhere" })({ ...prove(), [HEADER_PQ402_RECEIPT]: encodeHeaderJson(elsewhere) })).toBe("403 payer_not_provable");
  });

  it("takes a proof for one method, URL and receipt", async () => {
    const ask = gateOf({ resource: null });
    expect(await ask(prove(), `${ORIGIN}/report?id=2`)).toBe("401 invalid_proof");
    expect(await ask(prove(), `${ORIGIN}/other`)).toBe("401 invalid_proof");
    expect(await ask(prove(), URL_A, "DELETE")).toBe("401 invalid_proof");
    expect(await ask(prove({ method: "delete" }), URL_A, "DELETE")).toBe("open");
    // Made for another site, which passes it on here with its own Host header.
    expect(await ask(prove({ url: "https://evil.test/report?id=1" }), "https://evil.test/report?id=1")).toBe("401 invalid_proof");
    const second = receiptFor({ transaction: "cd".repeat(32) });
    expect(await ask({ ...prove(), [HEADER_PQ402_RECEIPT]: prove({ receipt: second })[HEADER_PQ402_RECEIPT]! })).toBe("401 invalid_proof");
  });

  it("takes each proof once, also when two arrive together, and through a shared store", async () => {
    const ask = gateOf();
    const headers = prove();
    expect((await Promise.all([ask(headers), ask(headers), ask(headers)])).sort()).toEqual(["401 proof_replayed", "401 proof_replayed", "open"]);
    expect(await ask(prove())).toBe("open");
    const nonceStore = new MemoryPaymentStore();
    const both = prove();
    expect(await gateOf({ nonceStore })(both)).toBe("open");
    expect(await gateOf({ nonceStore })(both)).toBe("401 proof_replayed");
  });

  it("lets nobody in when the store fails or answers oddly", async () => {
    for (const claim of [async () => Promise.reject(new Error("redis://secret")), () => { throw new Error("down"); }]) {
      expect(await gateOf({ nonceStore: { claim } })(prove())).toBe("503 nonce_store_unavailable");
    }
    expect(await gateOf({ nonceStore: { claim: async () => "OK" as never } })(prove())).toBe("401 proof_replayed");
  });

  it("a refused proof doesn't use up the nonce", async () => {
    const claim = vi.fn(async () => true);
    const ask = gateOf({ nonceStore: { claim } });
    const headers = prove();
    await ask(headers, URL_A, "PUT");
    await ask({ [HEADER_PQ402_RECEIPT]: headers[HEADER_PQ402_RECEIPT]! });
    expect(claim).not.toHaveBeenCalled();
    expect(await ask(headers)).toBe("open");
    expect(claim).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^receipt-proof:${receipt.hash}:[\\w-]{22}$`)), 91);
  });

  it("refuses a stale proof and one from the future, and remembers a nonce for as long as it could be used", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    const ask = gateOf();
    const headers = prove();
    vi.setSystemTime(start + 61_000);
    expect(await ask(headers)).toBe("401 proof_expired");
    vi.setSystemTime(start - 31_000);
    expect(await ask(headers)).toBe("401 proof_expired");
    // First used while the caller's clock is ahead, so that it stays fresh for the longest possible time.
    vi.setSystemTime(start - 30_000);
    expect(await ask(headers)).toBe("open");
    for (const later of [0, 59_000, 60_000]) {
      vi.setSystemTime(start + later);
      expect(await ask(headers)).toBe("401 proof_replayed");
    }
    vi.setSystemTime(start + 60_001);
    expect(await ask(headers)).toBe("401 proof_expired");
    vi.setSystemTime(start + 6_000);
    expect(await gateOf({ proofMaxAgeSeconds: 5 })(headers)).toBe("401 proof_expired");
  });

  it("refuses signatures by the right key that weren't made as a proof", async () => {
    const [json, , publicKey] = split(prove()[HEADER_PQ402_RECEIPT_PROOF]!);
    const { issuedAt, nonce } = JSON.parse(Buffer.from(json, "base64url").toString()) as { issuedAt: string; nonce: string };
    const message = receiptProofBytes({ method: "GET", url: URL_A, receipt: receipt.hash, issuedAt, nonce });
    const ask = (signature: Uint8Array) =>
      gateOf()({ ...prove(), [HEADER_PQ402_RECEIPT_PROOF]: `${json}.${Buffer.from(signature).toString("base64url")}.${publicKey}` });
    expect(await ask(signMlDsa44(message, wallet.secretKey, { context: RECEIPT_PROOF_CONTEXT }))).toBe("open");
    // The context of a transaction signature is the address, and a message without one has none.
    expect(await ask(signMlDsa44(message, wallet.secretKey, { context: agentFromKeypair(wallet).address }))).toBe("401 invalid_proof");
    expect(await ask(signMlDsa44(message, wallet.secretKey))).toBe("401 invalid_proof");
    const domainless = message.slice(message.indexOf(0) + 1);
    expect(await ask(signMlDsa44(domainless, wallet.secretKey, { context: RECEIPT_PROOF_CONTEXT }))).toBe("401 invalid_proof");
  });

  it.each<[string, Partial<DeliveryReceiptFields>, Partial<RequireReceiptOptions>, string]>([
    ["paid to another seller", { payTo: partner }, {}, "pay_to_mismatch"],
    ["paid in test SOL, for a route that takes real money", {}, { network: NETWORK_MAINNET_BRIDGE }, "network_mismatch"],
    ["in another asset", { asset: "lamports" }, {}, "asset_mismatch"],
    ["for less", { amount: "999" }, {}, "insufficient_amount"],
    ["for another URL", { resource: `${ORIGIN}/cheap` }, {}, "resource_mismatch"],
    ["that is too old", { settledAt: "2026-01-01T00:00:00.000Z" }, { maxAgeSeconds: 3600 }, "receipt_too_old"],
    ["for another order", {}, { order: "ab".repeat(32) }, "order_mismatch"],
    ["where the seller got one percent", { splits: splitAmounts("1000", [{ payTo: seller, bps: 100 }, { payTo: partner, bps: 9_900 }]) }, {}, "insufficient_amount"],
  ])("refuses the payer's own receipt %s", async (_, change, wanted, reason) => {
    expect(await gateOf(wanted)(prove({ receipt: receiptFor(change) }))).toBe(`403 receipt_not_accepted ${reason}`);
  });

  it("refuses a receipt that the payer signed for themselves, or changed", async () => {
    expect(await gateOf()(prove({ receipt: receiptFor({}, deriveMlDsa65Keypair(fill(9))) }))).toBe("403 receipt_not_accepted facilitator_key_mismatch");
    // Without trustedKeys, only pq402.com's key counts.
    const hosted = { ...options };
    delete hosted.trustedKeys;
    expect(await gateOf({}, hosted)(prove())).toBe("403 receipt_not_accepted facilitator_key_mismatch");
    const changed = { ...receipt, fields: { ...receipt.fields, amount: "5000" } };
    expect(await gateOf({ minAmount: 5000 })(prove({ receipt: changed }))).toBe("403 receipt_not_accepted invalid_receipt_signature");
  });

  it("accepts a receipt for another URL only if it is told to", async () => {
    const bought = receiptFor({ resource: `${ORIGIN}/buy` });
    expect(await gateOf({ resource: [`${ORIGIN}/buy`, `${ORIGIN}/old`] })(prove({ receipt: bought }))).toBe("open");
    expect(await gateOf({ resource: null })(prove({ receipt: bought }))).toBe("open");
  });

  it("opens to a bearer only with allowBearer, and still checks the receipt", async () => {
    const ask = gateOf({ allowBearer: true });
    expect(await ask({ [HEADER_PQ402_RECEIPT]: encodeHeaderJson(receipt) })).toBe("open to a bearer");
    expect(await ask({ [HEADER_PQ402_RECEIPT]: prove()[HEADER_PQ402_RECEIPT]! })).toBe("open to a bearer");
    expect(await ask({ [HEADER_PQ402_RECEIPT]: encodeHeaderJson(receiptFor({ amount: "1" })) })).toBe("403 receipt_not_accepted insufficient_amount");
    expect(() => gateOf({ allowBearer: "false" as never })).toThrow("allowBearer");
  });

  it("refuses malformed and oversized headers", async () => {
    const ask = gateOf();
    const good = prove();
    const [json, signature, key] = split(good[HEADER_PQ402_RECEIPT]!);
    for (const bad of ["x", ".", "..", `${json}.${signature}.${key}.`, `${json}.${signature}.${key}.${key}`, `${json}=.${signature}.${key}`, `${json}.${signature}.${key}, ${json}.${signature}.${key}`, `e30.${signature}.${key}`, `W10.${signature}.${key}`, "a".repeat(16_001)]) {
      expect(await ask({ ...good, [HEADER_PQ402_RECEIPT]: bad }), bad.slice(0, 20)).toBe("401 invalid_receipt");
    }
    const [proof, proofSignature, proofKey] = split(good[HEADER_PQ402_RECEIPT_PROOF]!);
    const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const issuedAt = new Date().toISOString();
    const nonce = "A".repeat(22);
    for (const bad of ["x", "a".repeat(16_001), `${proof}.${proofSignature}`, ...[{}, { issuedAt, nonce: "short" }, { issuedAt: Date.now(), nonce }, { issuedAt: "2099", nonce }, { issuedAt, nonce: 5 }].map((value) => `${b64(value)}.${proofSignature}.${proofKey}`)]) {
      expect(await ask({ ...good, [HEADER_PQ402_RECEIPT_PROOF]: bad }), bad.slice(0, 20)).toBe("401 invalid_proof");
    }
    // The last character of a signature holds bits that decoding would drop.
    const last = proofSignature.at(-1)!;
    const other = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const twin = other[other.indexOf(last) ^ 1]!;
    expect(await ask({ ...good, [HEADER_PQ402_RECEIPT_PROOF]: `${proof}.${proofSignature.slice(0, -1)}${twin}.${proofKey}` })).toBe("401 invalid_proof");
    const nested = `${Buffer.from(`{"a":${"[".repeat(5_000)}${"]".repeat(5_000)}}`).toString("base64url")}`;
    expect(await ask({ ...good, [HEADER_PQ402_RECEIPT]: `${nested}.AAAA.AAAA` })).toBe("401 invalid_receipt");
    const pollute = `${Buffer.from(`{"__proto__":{"issuedAt":"${issuedAt}","nonce":"${nonce}"}}`).toString("base64url")}`;
    expect(await ask({ ...good, [HEADER_PQ402_RECEIPT_PROOF]: `${pollute}.${proofSignature}.${proofKey}` })).toBe("401 invalid_proof");
  });

  it("throws at once when a setting is missing", () => {
    for (const name of ["origin", "payTo", "network", "asset", "minAmount"] as const) {
      expect(() => gateOf({ [name]: undefined })).toThrow(name);
      expect(() => gateOf({ [name]: "" })).toThrow(name);
    }
    for (const change of [{ resource: undefined }, { trustedKeys: undefined }, { maxAgeSeconds: undefined }, { trustedKeys: [] }, { minAmount: "1.5" }, { origin: "shop.test" }, { origin: "ftp://shop.test" }, { proofMaxAgeSeconds: 301 }, { proofMaxAgeSeconds: Number.NaN }, { alowBearer: true }]) {
      expect(() => gateOf(change as object), JSON.stringify(change)).toThrow();
    }
  });

  it("makes proofs only for https or localhost, and not from a public key", () => {
    expect(() => prove({ url: "http://shop.test/report" })).toThrow("https");
    expect(prove({ url: "http://localhost:3000/report" })).toHaveProperty(HEADER_PQ402_RECEIPT_PROOF);
    expect(() => prove({ key: { publicKey: wallet.publicKey } })).toThrow("able to sign");
  });

  it("fits in the headers that Node.js and common proxies accept", async () => {
    for (const headers of [prove(), proveBridge()]) {
      for (const value of Object.values(headers)) expect(value.length).toBeLessThan(8_100);
      expect(JSON.stringify(headers)).toMatch(/^[\x20-\x7e]+$/);
    }
    const ask = createReceiptGate(bridgeOptions);
    const server = createServer((req, res) => {
      void ask({ method: req.method!, target: req.url!, header: (name) => req.headers[name.toLowerCase()] as string }).then((result) => res.end("access" in result ? "open" : "closed"));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/report?id=1`, { headers: proveBridge() });
      expect([answer.status, await answer.text()]).toEqual([200, "open"]);
    } finally {
      server.close();
    }
  });
});

const ran = vi.fn();
const servers: Array<{ close(): void }> = [];
beforeEach(() => ran.mockReset());
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

type Send = (path: string, init?: { method?: string; headers?: Headers_; body?: string }) => Promise<Response>;
const frameworks: Record<string, () => Promise<Send>> = {
  async next() {
    const route = nextRequireReceipt(options, async (request, { receiptAccess, params }) => {
      ran(receiptAccess, await params);
      return Response.json({ body: await request.text() });
    });
    return (path, init) => route(new Request(`${ORIGIN}${path}`, init), { params: Promise.resolve({ id: "1" }) });
  },
  async hono() {
    const app = new Hono();
    app.use("/report", honoRequireReceipt(options));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.all("/report", async (c: any) => (ran(c.get("receiptAccess")), c.json({ body: await c.req.text() })));
    return async (path, init) => app.fetch(new Request(`${ORIGIN}${path}`, init));
  },
  async express() {
    const app = express();
    app.use("/report", expressRequireReceipt(options), express.text());
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.all("/report", (req: any, res: any) => (ran(res.locals.receiptAccess), res.json({ body: typeof req.body === "string" ? req.body : "" })));
    const server = app.listen(0, "127.0.0.1");
    servers.push(server);
    await once(server, "listening");
    return (path, init) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, init);
  },
};

describe.each(Object.keys(frameworks))("requireReceipt for %s", (name) => {
  const path = "/report?id=1";
  let send: Send;
  beforeEach(async () => {
    send = await frameworks[name]!();
  });

  it("lets the payer through once, and hands over the receipt", async () => {
    const headers = prove();
    const response = await send(path, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(ran.mock.calls[0]![0]).toEqual({ receipt, payerProven: true });
    if (name === "next") expect(ran.mock.calls[0]![1]).toEqual({ id: "1" });
    const again = await send(path, { headers });
    expect(again.status).toBe(401);
    expect(await again.json()).toMatchObject({ error: "proof_replayed" });
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it("answers a stranger with a typed 401 or 403, and never runs the handler", async () => {
    const none = await send(path);
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toBe("PQ402-Receipt");
    expect(none.headers.get("cache-control")).toBe("no-store");
    expect(await none.json()).toEqual({ error: "receipt_required", message: expect.any(String) });
    const copied = await send(path, { headers: { [HEADER_PQ402_RECEIPT]: encodeHeaderJson(receipt) } });
    expect([copied.status, await copied.json()]).toEqual([401, { error: "proof_required", message: expect.any(String) }]);
    const other = await send(path, { headers: prove({ receipt: receiptFor({ payTo: partner }) }) });
    expect([other.status, await other.json()]).toEqual([403, { error: "receipt_not_accepted", reason: "pay_to_mismatch", message: expect.any(String) }]);
    expect(other.headers.get("www-authenticate")).toBeNull();
    expect((await send(path, { method: "HEAD" })).status).toBe(401);
    expect((await send(path, { method: "OPTIONS" })).status).toBe(204);
    expect(ran).not.toHaveBeenCalled();
  });

  it("leaves the body to the handler", async () => {
    const response = await send(path, { method: "POST", headers: { ...prove({ method: "POST" }), "content-type": "text/plain" }, body: "hello" });
    expect(await response.json()).toEqual({ body: "hello" });
  });
});

it("Express: refuses a path that its router would read differently from the proof", async () => {
  const app = express();
  app.use("/premium", expressRequireReceipt({ ...options, minAmount: 1000 }), (_req: unknown, res: { end(text: string): void }) => (ran(), res.end("premium")));
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const cheap = receiptFor({ resource: `${ORIGIN}/cheap` });
  const raw = (target: string, headers: Headers_) =>
    new Promise<string>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1", () => {
        socket.write(`GET ${target} HTTP/1.1\r\nHost: shop.test\r\nConnection: close\r\n${Object.entries(headers).map(([key, value]) => `${key}: ${value}\r\n`).join("")}\r\n`);
      });
      let text = "";
      socket.on("data", (chunk) => (text += String(chunk)));
      socket.on("end", () => resolve(text));
      socket.on("error", reject);
    });
  for (const target of ["/premium/../cheap", "/premium/%2e%2e/cheap", "/premium\\..\\..\\cheap", `${ORIGIN}/premium`]) {
    expect(await raw(target, prove({ receipt: cheap, url: `${ORIGIN}/cheap` })), target).toMatch(/^HTTP\/1\.1 (400|404)/);
  }
  expect(await raw("/premium", { ...prove(), [HEADER_PQ402_RECEIPT_PROOF]: "x\r\nX-PQ402-RECEIPT-PROOF: y" })).toMatch(/^HTTP\/1\.1 401/);
  expect(ran).not.toHaveBeenCalled();
});

it("a real payment to the paywall, then access with its receipt", async () => {
  const keypair = deriveMlDsa44Keypair(fill(11));
  const facilitator = createFacilitator({ keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: facilitatorKey, ephemeral: false }, rpc: new FakeRpc(), autoAirdrop: false });
  const app = express();
  const server = createServer(app);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const agent = agentFromKeypair(wallet);
  app.all("/buy", expressPaywall({ priceLamports: 1_000, facilitator, payTo: seller, origin }), (_req: unknown, res: { json(value: unknown): void }) => res.json({ bought: true }));
  app.get("/download", expressRequireReceipt({ ...options, origin, resource: `${origin}/buy` }), (_req: unknown, res: { end(text: string): void }) => res.end("the file"));

  const blockhash = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
  vi.spyOn(FakeRpc.prototype, "getLatestBlockhash").mockResolvedValue({ blockhash, lastValidBlockHeight: 1 });
  const paid = await createPq402Client({ keys: { agent } }).fetch(`${origin}/buy`);
  vi.restoreAllMocks();
  expect(paid.status).toBe(200);
  const bought = decodeHeaderJson<typeof receipt>(paid.headers.get(HEADER_PQ402_RECEIPT)!);
  const url = `${origin}/download`;
  const file = await fetch(url, { headers: createReceiptProof({ receipt: bought, key: agent, url }) });
  expect([file.status, await file.text()]).toEqual([200, "the file"]);
  expect((await fetch(url, { headers: { [HEADER_PQ402_RECEIPT]: paid.headers.get(HEADER_PQ402_RECEIPT)! } })).status).toBe(401);
});

describe("the hosted facilitator's key", () => {
  const hosted = (JSON.parse(readFileSync(new URL("./fixtures/hosted-checkout-receipt.json", import.meta.url), "utf8")) as { receipt: typeof receipt }).receipt;
  const { payTo, network, asset, amount } = hosted.fields;
  const base: RequireReceiptOptions = { origin: ORIGIN, payTo, network, asset, minAmount: amount, resource: null };
  const encode = (value: string) => value.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const short = [Buffer.from(JSON.stringify(hosted.fields)).toString("base64url"), encode(hosted.signature)].join(".");

  it("is the published one", () => {
    expect(receiptKeyFingerprint(HOSTED_RECEIPT_PUBLIC_KEY)).toBe(HOSTED_RECEIPT_KEY);
    expect(hosted.publicKey).toBe(HOSTED_RECEIPT_PUBLIC_KEY);
  });

  it("may be left out of the header, and is then trusted only where it is trusted", async () => {
    const ask = async (change: Partial<RequireReceiptOptions>, header = short) => {
      const result = await createReceiptGate({ ...base, ...change })({ method: "GET", target: "/x", header: (name) => (name === HEADER_PQ402_RECEIPT ? header : null) });
      return "access" in result ? "open" : ((await result.answer.json()) as { reason?: string; error: string }).reason ?? "refused";
    };
    expect(await ask({ allowBearer: true })).toBe("open");
    expect(await ask({})).toBe("refused");
    expect(await ask({ allowBearer: true, trustedKeys: facilitatorKey.publicKey })).toBe("facilitator_key_mismatch");
    // A receipt by any other key fails without that key.
    const own = [Buffer.from(JSON.stringify(receipt.fields)).toString("base64url"), encode(receipt.signature)].join(".");
    expect(await ask({ allowBearer: true, trustedKeys: facilitatorKey.publicKey }, own)).toBe("invalid_receipt_signature");
  });
});
