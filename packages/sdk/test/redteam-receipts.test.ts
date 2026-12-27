import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair, base58Encode, blake3Hash, bridgeAuthorizationBytes, buildBridgeTransaction, bytesToBase64, bytesToHex, canonicalJson, createFacilitator, createPaymentPayload, createReceiptProof,
  deliveryReceiptBytes, deriveMlDsa44Keypair, deriveMlDsa65Keypair, encodeHeaderJson, findTypedSignerAddress, HEADER_PQ402_RECEIPT, HEADER_PQ402_RECEIPT_PROOF,
  mainnetWalletFromSecretKey, MemoryPaymentStore, NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, orderDigest, RECEIPT_PROOF_CONTEXT,
  receiptProofBytes, signBridgeAuthorization, signDeliveryReceipt, signMlDsa44, splitAmounts, utf8ToBytes, verifyReceipt,
  type CheckoutOrder, type DeliveryReceiptFields, type FacilitatorRequest, type PaymentRequirements, type SignedDeliveryReceipt,
} from "../src/index.js";
import { requireReceipt as expressGate } from "../src/middleware/express.js";
import { requireReceipt as honoGate } from "../src/middleware/hono.js";
import { requireReceipt as nextGate } from "../src/middleware/next.js";
import { createReceiptGate, targetOf, type RequireReceiptOptions } from "../src/receipts/gate.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";

/** Attacks on access by receipt. A test named FINDING shows a problem as it is now, so it has to be turned round when that is fixed. */

const example = (name: string) => createRequire(new URL(`../../../examples/${name}/package.json`, import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const express = example("express-paywall")("express") as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { Hono } = (await import(pathToFileURL(example("hono-paywall").resolve("hono")).href)) as any;

const fill = (n: number) => new Uint8Array(32).fill(n);
const addressOf = (key: { publicKey: Uint8Array }) => findTypedSignerAddress(key.publicKey).addressBase58;
const signer = deriveMlDsa65Keypair(fill(2));
const feeKey = deriveMlDsa44Keypair(fill(1));
const buyer = deriveMlDsa44Keypair(fill(5));
const attacker = deriveMlDsa44Keypair(fill(6));
const [seller, accomplice] = [31, 32].map((n) => mainnetWalletFromSecretKey(fill(n)).address) as [string, string];
const ORIGIN = "https://shop.test";
const URL_A = `${ORIGIN}/report`;
const fields: DeliveryReceiptFields = {
  mode: NETWORK_EDGENET_PQ, network: NETWORK_EDGENET_PQ, transaction: "ab".repeat(32), payer: addressOf(buyer), payTo: seller, amount: "1000", asset: "SOL", resource: URL_A, settledAt: new Date().toISOString(),
};
const sign = (change: Partial<DeliveryReceiptFields> = {}, key = signer) => signDeliveryReceipt({ ...fields, ...change }, key);
const receipt = sign();
const options: RequireReceiptOptions = { origin: ORIGIN, payTo: seller, network: NETWORK_EDGENET_PQ, asset: "SOL", minAmount: 1000, trustedKeys: signer.publicKey };
const prove = (url = URL_A, over: Partial<Parameters<typeof createReceiptProof>[0]> = {}) => createReceiptProof({ receipt, key: buyer, url, ...over });
const trustedKeys = signer.publicKey;

async function ask(gate: ReturnType<typeof createReceiptGate>, headers: Record<string, string>, target = "/report", method = "GET") {
  const map = new Headers(headers);
  const result = await gate({ method, target, header: (name) => map.get(name) });
  if ("access" in result) return "open";
  const { error, reason } = (await result.answer.json()) as { error: string; reason?: string };
  return reason ? `${error} ${reason}` : error;
}

const order: CheckoutOrder = {
  v: 1, checkoutId: "cs_victim", mode: "product", merchantName: "Example Shop", title: "Expensive report", invoiceNumber: null,
  lineItems: [{ description: "Expensive report", quantity: 1, unitAmount: "5000000" }], subtotal: "5000000", discount: "0", total: "5000000",
  network: NETWORK_EDGENET_PQ, asset: "SOL", payTo: seller, splits: null, customerCommitment: null, creditSessionId: null,
};

/** Anyone can call /settle with terms of their own. The hosted route passes the body on as it is. */
async function settleOwnTerms(change: { payTo: string; amount: string; resource: string; order?: string }): Promise<SignedDeliveryReceipt> {
  const feePayer = agentFromKeypair(feeKey);
  const facilitator = createFacilitator({ keys: { mldsa44: { ...feePayer, keypair: feeKey }, mldsa65: signer, ephemeral: false }, rpc: new FakeRpc(), autoAirdrop: false });
  const terms: PaymentRequirements = {
    scheme: "exact", network: NETWORK_EDGENET_PQ, amount: change.amount, asset: "SOL", payTo: change.payTo, maxTimeoutSeconds: 60,
    extra: {
      feePayer: base58Encode(feePayer.address), feePayerPublicKey: bytesToBase64(feePayer.publicKey), feePayerBump: feePayer.bump, recentBlockhash: base58Encode(fill(5)),
    },
  } as PaymentRequirements;
  const resource = { url: change.resource, description: "", mimeType: "" };
  const paymentPayload = await createPaymentPayload({ keys: { agent: agentFromKeypair(attacker) }, requirements: terms, required: { x402Version: 2, resource, accepts: [terms] } as never });
  // Named only now, because an honest client compares it with the order.
  if (change.order) terms.extra!.orderDigest = change.order;
  const settled = await facilitator.settle({ x402Version: 2, paymentPayload, paymentRequirements: terms } as FacilitatorRequest);
  expect(settled.errorReason).toBeUndefined();
  return settled.receipt!;
}

describe("orders and URLs that the payer made up", () => {
  it("one lamport to the attacker's own wallet, with a real signature, doesn't pass for the order", async () => {
    const got = await settleOwnTerms({ payTo: accomplice, amount: "1", resource: URL_A, order: orderDigest(order) });
    expect(verifyReceipt(got, { trustedKeys, order })).toMatchObject({ reason: "payment_mismatch" });
    expect(() => verifyReceipt(got, { trustedKeys, order: orderDigest(order) })).toThrow("payTo");
    expect(verifyReceipt(got, { trustedKeys, order: orderDigest(order), payTo: seller, minAmount: order.total })).toMatchObject({ reason: "pay_to_mismatch" });
    // Next to the receipt, the same order is refused.
    expect(verifyReceipt({ receipt: got, order }, { trustedKeys })).toMatchObject({ valid: false, reason: "payment_mismatch" });
  });

  it("an order document with someone else's checkout ID needs the seller and a price as well", async () => {
    const own = { ...order, payTo: accomplice, lineItems: [{ description: "Expensive report", quantity: 1, unitAmount: "1" }], subtotal: "1", total: "1" };
    const got = await settleOwnTerms({ payTo: accomplice, amount: "1", resource: URL_A, order: orderDigest(own) });
    expect(() => verifyReceipt({ receipt: got, order: own }, { trustedKeys, checkoutId: "cs_victim" })).toThrow("payTo");
    expect(() => verifyReceipt({ receipt: got, order: own }, { trustedKeys, checkoutId: "cs_victim", payTo: seller })).toThrow("minAmount");
    expect(verifyReceipt({ receipt: got, order: own }, { trustedKeys, checkoutId: "cs_victim", payTo: seller, minAmount: 1 })).toMatchObject({ reason: "pay_to_mismatch" });
  });

  it("on Mainnet Bridge too, the payer names any URL of the seller, so the price decides", async () => {
    const chain = new FakeMainnet();
    const wallet = mainnetWalletFromSecretKey(fill(21));
    chain.sol.set(wallet.address, 10_000_000_000n);
    chain.sol.set(seller, 10_000_000_000n);
    const rpc = chain.rpc();
    const feePayer = agentFromKeypair(feeKey);
    const facilitator = createFacilitator({ keys: { mldsa44: { ...feePayer, keypair: feeKey }, mldsa65: signer, ephemeral: false }, rpc: new FakeRpc(), mainnetRpc: rpc, store: new MemoryPaymentStore(), autoAirdrop: false } as never);
    const premium = `${ORIGIN}/premium`;
    const authorizationKey = deriveMlDsa65Keypair(fill(24));
    const authorization = signBridgeAuthorization({ payTo: seller, amount: "1", asset: "SOL", resource: premium, nonce: "n".repeat(32), expiresAt: new Date(Date.now() + 600_000).toISOString() }, authorizationKey);
    const wire = (await wallet.signTransaction(buildBridgeTransaction({ payer: wallet.address, payTo: seller, asset: "SOL", amount: 1n, authorizationHash: authorization.hash, recentBlockhash: base58Encode(fill(8)) }))) as Uint8Array;
    const transaction = await rpc.sendTransaction(wire, false);
    const terms = { scheme: "exact", network: NETWORK_MAINNET_BRIDGE, amount: "1", asset: "SOL", payTo: seller, maxTimeoutSeconds: 60 };
    const settled = await facilitator.settle({
      x402Version: 2, paymentRequirements: terms, paymentPayload: { x402Version: 2, resource: { url: premium }, accepted: terms, payload: { mode: NETWORK_MAINNET_BRIDGE, authorization, transaction } },
    } as never);
    expect(settled.errorReason).toBeUndefined();
    expect(verifyReceipt(settled.receipt, { trustedKeys, network: NETWORK_MAINNET_BRIDGE, payTo: seller, resource: premium }).valid).toBe(true);
    // The gate asks for a price, so there it holds.
    const gate = createReceiptGate({ ...options, network: NETWORK_MAINNET_BRIDGE });
    const headers = createReceiptProof({ receipt: settled.receipt!, key: authorizationKey, authorization, url: premium });
    expect(await ask(gate, headers, "/premium")).toBe("receipt_not_accepted insufficient_amount");
  });
});

describe("settings that switch something off", () => {
  it("a missing shared nonce store is an error",  () => {
    const store = undefined as unknown as MemoryPaymentStore; // Such as `redis?.store`
    expect(() => createReceiptGate({ ...options, nonceStore: store })).toThrow("nonceStore");
  });

  it("a price of zero, such as Number(\"\"), is an error",  () => {
    for (const minAmount of [Number(""), 0n, "0", "000"]) expect(() => createReceiptGate({ ...options, minAmount })).toThrow("minAmount");
  });

  it("holds: null and undefined never open", async () => {
    for (const name of ["payTo", "network", "asset", "minAmount", "origin", "trustedKeys", "maxAgeSeconds", "order"] as const) {
      expect(() => createReceiptGate({ ...options, [name]: undefined }), name).toThrow();
    }
    for (const name of ["payTo", "network", "asset"] as const) expect(await ask(createReceiptGate({ ...options, [name]: null as never }), prove())).toMatch(/^receipt_not_accepted/);
    for (const name of ["minAmount", "maxAgeSeconds", "order"] as const) expect(() => createReceiptGate({ ...options, [name]: null as never }), name).toThrow();
    expect(await ask(createReceiptGate({ ...options, trustedKeys: null as never }), prove())).toBe("receipt_not_accepted facilitator_key_mismatch");
    expect(await ask(createReceiptGate({ ...options, nonceStore: null as never }), prove())).toBe("nonce_store_unavailable");
    expect(await ask(createReceiptGate({ ...options, resource: [] }), prove())).toBe("receipt_not_accepted resource_mismatch");
  });

  it.each([NaN, 0.5, 1e21, -1, "1e3", "0x10", " 1", "+1", "١", true, {}])("holds: minAmount %s throws", (minAmount) => {
    expect(() => createReceiptGate({ ...options, minAmount: minAmount as never })).toThrow();
  });
});

describe("the gate holds", () => {
  it("amounts are compared as numbers, not as text", async () => {
    const gate = createReceiptGate(options);
    for (const amount of ["999", "9", "0999", "00000000000000000001"]) expect(await ask(gate, prove(URL_A, { receipt: sign({ amount }) })), amount).toBe("receipt_not_accepted insufficient_amount");
    expect(await ask(gate, prove(URL_A, { receipt: sign({ amount: "10000" }) }))).toBe("open");
  });

  it("no split shape gives the seller more than its share", async () => {
    const gate = createReceiptGate(options);
    const tricks = [[], null, {}, [null], [{ payTo: seller }], [{ payTo: seller, amount: 5000 }], [{ payTo: seller, amount: "-5000" }], [{ payTo: seller, amount: "1" }, { payTo: accomplice, amount: "4999" }], "x"];
    for (const splits of tricks) expect(await ask(gate, prove(URL_A, { receipt: sign({ amount: "5000", splits: splits as never }) })), JSON.stringify(splits)).toMatch(/^receipt_not_accepted/);
    expect(splitAmounts(5000n, [{ payTo: seller, bps: 5000 }, { payTo: accomplice, bps: 5000 }])).toHaveLength(2);
  });

  it("a proof fits one method, path, query, spelling and host", async () => {
    const gate = createReceiptGate({ ...options, resource: null });
    const headers = prove(`${ORIGIN}/a?x=1&y=2`);
    for (const target of ["/a", "/a?x=1", "/a?y=2&x=1", "/a?x=1&y=2&", "/a/?x=1&y=2", "/A?x=1&y=2", "/%61?x=1&y=2", "/a?x=%31&y=2", "/a;?x=1&y=2", "//shop.test/a?x=1&y=2"]) expect(await ask(gate, headers, target), target).toBe("invalid_proof");
    for (const target of ["/b/../a?x=1&y=2", "/./a?x=1&y=2", "/b/%2e%2e/a?x=1&y=2", "/b\\..\\a", "https://shop.test/a?x=1&y=2", "a", "", "*", "@evil.test/", ":80/a", "/a b", "/\ta", "/a\n"]) expect(await ask(gate, headers, target), target).toBe("invalid_request");
    for (const method of ["HEAD", "POST", "get", "GET ", "QUERY"]) expect(await ask(gate, headers, "/a?x=1&y=2", method), method).toBe("invalid_proof");
    expect(await ask(createReceiptGate({ ...options, origin: "https://other.test", resource: null }), headers, "/a?x=1&y=2")).toBe("invalid_proof");
    expect(await ask(gate, headers, "/a?x=1&y=2")).toBe("open");
  });

  it("a nonce lives longer than any proof that uses it, at both edges of the clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    for (const [maxAge, ahead] of [[60, 0], [60, 30_000], [5, 30_000], [300, 30_000]] as const) {
      vi.setSystemTime(start + ahead);
      const headers = prove();
      vi.setSystemTime(start);
      const gate = createReceiptGate({ ...options, proofMaxAgeSeconds: maxAge });
      expect(await ask(gate, headers)).toBe("open");
      for (const later of [0, 1, maxAge * 1000 - 1, maxAge * 1000, maxAge * 1000 + ahead - 1, maxAge * 1000 + ahead, maxAge * 1000 + ahead + 1, 1_000_000]) {
        vi.setSystemTime(start + later);
        expect(await ask(gate, headers), `${maxAge} ${ahead} ${later}`).toMatch(/proof_replayed|proof_expired/);
      }
      vi.setSystemTime(start);
    }
    // One millisecond too far ahead.
    vi.setSystemTime(start + 30_001);
    const early = prove();
    vi.setSystemTime(start);
    expect(await ask(createReceiptGate(options), early)).toBe("proof_expired");
  });

  it("fifty copies at once give one entry, also over two instances with a shared store", async () => {
    const nonceStore = new MemoryPaymentStore();
    const gates = [1, 2].map(() => createReceiptGate({ ...options, nonceStore }));
    const headers = prove();
    const answers = await Promise.all(Array.from({ length: 50 }, (_, i) => ask(gates[i % 2]!, headers)));
    expect(answers.filter((answer) => answer === "open")).toHaveLength(1);
  });

  it("other spellings of one proof don't get a second nonce", async () => {
    const gate = createReceiptGate(options);
    const headers = prove();
    expect(await ask(gate, headers)).toBe("open");
    // The long and the short form of the receipt share one hash.
    expect(await ask(gate, { ...headers, [HEADER_PQ402_RECEIPT]: encodeHeaderJson(receipt) })).toBe("proof_replayed");
    const [json, signature, key] = headers[HEADER_PQ402_RECEIPT_PROOF]!.split(".") as [string, string, string];
    const proof = JSON.parse(Buffer.from(json, "base64url").toString()) as { nonce: string; issuedAt: string };
    const again = (text: string) => ({ ...headers, [HEADER_PQ402_RECEIPT_PROOF]: `${Buffer.from(text).toString("base64url")}.${signature}.${key}` });
    // Extra names, other order, a name twice, escapes: read as the same nonce, so used up.
    for (const text of [
      `{"nonce":"${proof.nonce}","issuedAt":"${proof.issuedAt}"}`, `{"x":1,"issuedAt":"${proof.issuedAt}","nonce":"${proof.nonce}"}`, `{"nonce":"${"A".repeat(22)}","issuedAt":"${proof.issuedAt}","nonce":"${proof.nonce}"}`,
      `{"__proto__":{"nonce":"${"A".repeat(22)}"},"issuedAt":"${proof.issuedAt}","nonce":"${proof.nonce}"}`,
    ]) expect(await ask(gate, again(text)), text).toBe("proof_replayed");
    // The last character holds four spare bits.
    expect(await ask(gate, again(JSON.stringify({ ...proof, nonce: `${proof.nonce.slice(0, -1)}${proof.nonce.endsWith("B") ? "C" : "B"}` })))).toBe("invalid_proof");
    expect(await ask(gate, again(`{"__proto__":{"nonce":"${proof.nonce}","issuedAt":"${proof.issuedAt}"}}`))).toBe("invalid_proof");
  });

  it("Bridge: nothing but the exact authorization, with its own key, proves the payer", async () => {
    const key = deriveMlDsa65Keypair(fill(24));
    const thief = deriveMlDsa65Keypair(fill(25));
    const authorization = signBridgeAuthorization({ payTo: seller, amount: "1000", asset: "SOL", resource: URL_A, nonce: "n".repeat(32), expiresAt: new Date(Date.now() + 600_000).toISOString() }, key);
    const bridge = sign({ mode: NETWORK_MAINNET_BRIDGE, network: NETWORK_MAINNET_BRIDGE, authorizationHash: authorization.hash, payer: accomplice });
    const gate = createReceiptGate({ ...options, network: NETWORK_MAINNET_BRIDGE });
    const headers = createReceiptProof({ receipt: bridge, key, authorization, url: URL_A });
    const [, signature] = headers[HEADER_PQ402_RECEIPT_PROOF]!.split(".") as [string, string, string];
    const proof = JSON.parse(Buffer.from(headers[HEADER_PQ402_RECEIPT_PROOF]!.split(".")[0]!, "base64url").toString()) as { authorization: object };
    const with65 = (json: unknown) => ({ ...headers, [HEADER_PQ402_RECEIPT_PROOF]: [Buffer.from(JSON.stringify(json)).toString("base64url"), signature, Buffer.from(thief.publicKey).toString("base64url")].join(".") });
    // The buyer's key inside the JSON doesn't win over the one that signed.
    expect(await ask(gate, with65({ ...proof, authorization: authorization.fields }))).toBe("not_the_payer");
    expect(await ask(gate, with65({ ...proof, authorization: null }))).toBe("not_the_payer");
    expect(await ask(gate, with65({ ...proof, authorization: [] }))).toBe("not_the_payer");
    expect(bytesToHex(blake3Hash(bridgeAuthorizationBytes(authorization.fields)))).toBe(authorization.hash);
    expect(await ask(gate, headers)).toBe("open");
    // A Bridge receipt that names the attacker's Edgenet address as payer isn't read as an Edgenet one, or the other way round.
    const mixed = sign({ network: NETWORK_MAINNET_BRIDGE, payer: addressOf(buyer) });
    expect(await ask(gate, { ...prove(), [HEADER_PQ402_RECEIPT]: encodeHeaderJson(mixed) })).toBe("payer_not_provable");
  });

  it("huge, deep and odd headers get a typed answer, not an exception", async () => {
    const gate = createReceiptGate(options);
    const good = prove();
    const b64 = (text: string) => Buffer.from(text).toString("base64url");
    const deep = "[".repeat(5_000) + "]".repeat(5_000);
    for (const value of [b64(`{"a":${deep}}`) + ".AA.AA", "a.b.c", "...", "é.é.é", "{", "x".repeat(16_001), b64("null") + ".AA.AA", "AA.AA.AA.AA"]) {
      expect(await ask(gate, { [HEADER_PQ402_RECEIPT]: Buffer.from(value).toString("latin1"), [HEADER_PQ402_RECEIPT_PROOF]: good[HEADER_PQ402_RECEIPT_PROOF]! })).toBe("invalid_receipt");
      expect(await ask(gate, { ...good, [HEADER_PQ402_RECEIPT_PROOF]: Buffer.from(value).toString("latin1") })).toBe("invalid_proof");
    }
  });

  it("measures what an unpaid request with a public receipt costs", async () => {
    const gate = createReceiptGate(options);
    const headers = { ...createReceiptProof({ receipt: sign({ payer: addressOf(attacker) }), key: attacker, url: URL_A }), [HEADER_PQ402_RECEIPT]: encodeHeaderJson(receipt) };
    const own = { ...headers, [HEADER_PQ402_RECEIPT]: encodeHeaderJson(sign({}, deriveMlDsa65Keypair(fill(77)))) };
    expect([await ask(gate, headers), await ask(gate, own)]).toEqual(["not_the_payer", "receipt_not_accepted facilitator_key_mismatch"]);
    for (const [name, sent] of [["public receipt", headers], ["self-signed receipt", own]] as const) {
      const start = performance.now();
      for (let i = 0; i < 100; i += 1) await ask(gate, sent);
      console.log(`${name}: ${((performance.now() - start) / 100).toFixed(2)} ms each`);
    }
    const start = performance.now();
    for (let i = 0; i < 50; i += 1) expect(await ask(gate, prove())).toBe("open");
    console.log(`valid request, with making the proof: ${((performance.now() - start) / 50).toFixed(2)} ms each`);
  });
});

const servers: Array<ReturnType<typeof createServer>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
async function listen(app: Parameters<typeof createServer>[1]) {
  const server = createServer({ maxHeaderSize: 65_536 }, app);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}
/** Sends the request line as it is given, which fetch would tidy up. */
async function raw(port: number, line: string, headers: Record<string, string>): Promise<string> {
  const socket = connect(port, "127.0.0.1");
  socket.write(`${line} HTTP/1.1\r\nHost: evil.test\r\nX-Forwarded-Host: evil.test\r\nX-Forwarded-Proto: http\r\nX-Original-URL: /report\r\nX-HTTP-Method-Override: GET\r\nConnection: close\r\n${Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join("")}\r\n`);
  let text = "";
  for await (const chunk of socket) text += String(chunk);
  return `${text.split(" ")[1]} ${/"error":"(\w+)"/.exec(text)?.[1] ?? text.split("\r\n\r\n")[1]?.trim()}`;
}

describe("in the frameworks", () => {
  it("Express: mounted routers, proxy headers and raw request lines", async () => {
    const app = express();
    const inner = express.Router();
    const gate = expressGate({ ...options, resource: URL_A });
    inner.get("/report", gate, (_req: unknown, res: { end(text: string): void }) => res.end("secret"));
    app.use("/a", inner);
    app.use("/b", inner);
    app.use(inner);
    const port = await listen(app);
    // The full path counts, not what the sub-router sees.
    expect(await raw(port, "GET /b/report", prove(`${ORIGIN}/a/report`))).toBe("401 invalid_proof");
    expect(await raw(port, "GET /a/report", prove(URL_A))).toBe("401 invalid_proof");
    expect(await raw(port, "GET /a/report", prove(`${ORIGIN}/a/report`))).toContain("200");
    expect(await raw(port, "GET /report", prove("https://evil.test/report"))).toBe("401 invalid_proof");
    expect(await raw(port, "GET /report/", prove())).toBe("401 invalid_proof");
    expect(await raw(port, "GET /REPORT", prove())).toBe("401 invalid_proof");
    expect(await raw(port, "HEAD /report", prove())).toMatch(/^401/);
    expect(await raw(port, "GET http://evil.test/report", prove())).toBe("400 invalid_request");
    expect(await raw(port, "GET /x/../report", prove())).not.toContain("secret");
    expect(await raw(port, "OPTIONS /report", {})).not.toContain("secret");
  });

  it("Express: a header sent twice is refused", async () => {
    const app = express();
    app.get("/report", expressGate(options), (_req: unknown, res: { end(text: string): void }) => res.end("secret"));
    const port = await listen(app);
    const good = prove();
    const other = prove(URL_A, { receipt: sign({ payer: addressOf(attacker) }), key: attacker });
    expect(await raw(port, "GET /report", { ...good, [HEADER_PQ402_RECEIPT.toLowerCase()]: other[HEADER_PQ402_RECEIPT]! })).toBe("401 invalid_receipt");
  });

  it("Hono: a percent-encoded path reaches the route, and the proof has to name it as it was sent", async () => {
    const app = new Hono();
    app.get("/report", honoGate({ ...options, resource: URL_A }), (c: { text(text: string): Response }) => c.text("secret"));
    const get = (url: string, headers: Record<string, string>) => app.fetch(new Request(url, { headers })) as Promise<Response>;
    expect((await get("https://evil.test/%72eport", prove())).status).toBe(401);
    expect((await get("https://evil.test/report", prove("https://evil.test/report"))).status).toBe(401);
    expect((await get("https://evil.test/report", prove())).status).toBe(200);
  });

  it("Hono: the full path counts in a nested app too", async () => {
    const inner = new Hono();
    inner.get("/report", honoGate({ ...options, resource: URL_A }), (c: { text(text: string): Response }) => c.text("secret"));
    const app = new Hono();
    app.route("/a", inner);
    app.route("/b", inner);
    const get = (path: string, headers: Record<string, string>) => app.fetch(new Request(`${ORIGIN}${path}`, { headers })) as Promise<Response>;
    expect((await get("/b/report", prove(`${ORIGIN}/a/report`))).status).toBe(401);
    expect((await get("/a/report", prove(URL_A))).status).toBe(401);
    expect((await get("/a/report", prove(`${ORIGIN}/a/report`))).status).toBe(200);
  });

  it("Next.js: the handler never runs without a proof, for any method", async () => {
    const handler = vi.fn(() => new Response("secret"));
    const route = nextGate(options, handler);
    for (const method of ["GET", "POST", "PUT", "DELETE", "HEAD", "OPTIONS"]) await route(new Request("http://localhost:3000/report", { method, headers: { [HEADER_PQ402_RECEIPT]: encodeHeaderJson(receipt) } }), { params: Promise.resolve({}) });
    expect(handler).not.toHaveBeenCalled();
    expect(targetOf(new Request("http://localhost:3000/report?x=1#y"))).toBe("/report?x=1");
    expect((await route(new Request("http://localhost:3000/report", { headers: prove() }), { params: Promise.resolve({}) })).status).toBe(200);
  });
});

describe("verifyReceipt holds", () => {
  const reason = (input: unknown) => {
    const result = verifyReceipt(input, { trustedKeys });
    return result.valid ? "valid" : result.reason;
  };
  it("no JSON trick shows one thing and checks another", () => {
    const text = JSON.stringify(receipt);
    const inside = canonicalJson(receipt.fields);
    expect(reason(text.replace('"amount":"1000"', '"amount":"1000","amount":"1000"'))).toBe("invalid_receipt");
    expect(reason(text.replace('"amount":"1000"', '"\\u0061mount":"9","amount":"1000"'))).toBe("invalid_receipt");
    expect(reason(text.replace('"amount":"1000"', '"amount":1000'))).toBe("invalid_receipt");
    expect(reason(text.replace('"amount":"1000"', '"amount":"1000","__proto__":{"payer":"x"}'))).toBe("invalid_receipt_signature");
    expect(reason(text.replace('"amount":"1000"', '"amount":"1000","constructor":1'))).toBe("invalid_receipt_signature");
    expect(reason(`{"receipt":${text},"fields":{"amount":"9"}}`)).toBe("valid");
    const both = verifyReceipt(`{"receipt":${text},"fields":{"amount":"9"}}`, { trustedKeys });
    expect(both.valid && canonicalJson(both.receipt.fields)).toBe(inside);
    // Composed and decomposed letters are different text.
    const accent = sign({ resource: `${ORIGIN}/caf\u00e9` });
    expect(reason(JSON.stringify(accent).replace("\u00e9", "e\u0301"))).toBe("invalid_receipt_signature");
    expect(reason(JSON.stringify(accent).replace("\u00e9", "\\u00e9"))).toBe("valid");
  });

  it("an object can't answer the check and the reader differently", () => {
    let reads = 0;
    const shifty = { ...receipt, fields: { ...receipt.fields, get amount() { return (reads += 1) === 1 ? "1000" : "9999999"; } } };
    const result = verifyReceipt(shifty, { trustedKeys });
    expect(result.valid && result.receipt.fields.amount).toBe("1000");
    expect(reason({ toJSON: () => receipt })).toBe("valid");
    expect(reason(new Proxy({}, { get() { throw new Error("no"); } }))).toBe("invalid_receipt");
  });

  it("a proof by the payer isn't a receipt, and a receipt's signature isn't a proof", async () => {
    const issuedAt = new Date().toISOString();
    const nonce = "A".repeat(22);
    const message = receiptProofBytes({ method: "GET", url: URL_A, receipt: receipt.hash, issuedAt, nonce });
    const plain = signMlDsa44(message, buyer.secretKey!, {} as never);
    const part = (value: string | Uint8Array) => Buffer.from(typeof value === "string" ? utf8ToBytes(value) : value).toString("base64url");
    const headers = { ...prove(), [HEADER_PQ402_RECEIPT_PROOF]: [part(JSON.stringify({ issuedAt, nonce })), part(plain), part(buyer.publicKey)].join(".") };
    expect(await ask(createReceiptGate(options), headers)).toBe("invalid_proof");
    expect(RECEIPT_PROOF_CONTEXT.length).toBeGreaterThan(0);
    expect(new TextDecoder().decode(deliveryReceiptBytes(receipt.fields)).startsWith("pq402-delivery-receipt-v1\0")).toBe(true);
  });
});
