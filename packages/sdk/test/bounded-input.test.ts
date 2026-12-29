import { describe, expect, it } from "vitest";
import { createPq402Tool } from "../src/agents/index.js";
import { isAddress } from "../src/cli/check.js";
import {
  agentFromKeypair,
  base58Decode,
  base58Encode,
  base64ToBytes,
  bytesToBase64,
  callJson,
  createFacilitator,
  createPaymentPayload,
  createPq402Client,
  createSessionClient,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  getCheckout,
  nextPaywall,
  sessionIdOf,
  sessionRequestHash,
  signBridgeAuthorization,
  signSessionVoucher,
  verifyDeliveryReceipt,
  verifySessionVoucher,
  type FacilitatorRequest,
  type PaymentRequired,
} from "../src/index.js";
import { FakeRpc } from "./fake-rpc.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const keypair = deriveMlDsa44Keypair(fill(1));
const signer = agentFromKeypair(keypair);
const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(3)));
const key = deriveMlDsa65Keypair(fill(2));
const makeFacilitator = (rpc = new FakeRpc()) =>
  createFacilitator({ keys: { mldsa44: { ...signer, keypair }, mldsa65: key, ephemeral: false }, rpc, autoAirdrop: false });
const network = "solana-edgenet-pq";
const url = "https://shop.test/";
const nested = (depth: number) => JSON.parse(`${"[".repeat(depth)}${"]".repeat(depth)}`) as unknown;

function termsWith(change: object = {}, extra: object = {}): PaymentRequired {
  return {
    x402Version: 2,
    resource: { url },
    accepts: [{
      scheme: "exact", network, amount: "1000", asset: "SOL", payTo: base58Encode(fill(7)), maxTimeoutSeconds: 60,
      extra: { feePayer: base58Encode(signer.address), feePayerPublicKey: bytesToBase64(signer.publicKey), feePayerBump: signer.bump, recentBlockhash: base58Encode(fill(5)), ...extra },
      ...change,
    }],
  };
}

async function signedRequest(): Promise<FacilitatorRequest> {
  const required = termsWith();
  const requirements = required.accepts[0]!;
  return { x402Version: 2, paymentRequirements: requirements, paymentPayload: await createPaymentPayload({ required, requirements, keys: { agent } }) };
}

describe("base58 of any length", () => {
  it("decodes whatever fits in the longest transaction, and nothing longer", () => {
    for (const bytes of [new Uint8Array(8192).fill(255), new Uint8Array(8192), new Uint8Array(4096).fill(9)]) {
      expect(base58Decode(base58Encode(bytes))).toEqual(bytes);
    }
    expect(() => base58Decode("z".repeat(131_072))).toThrow("too long");
  });

  // The last character isn't base58. The message shows that the length was checked before anything was decoded.
  const long = `${"z".repeat(5_000)}0`;

  it("is refused by its length where 32 bytes are expected", async () => {
    await expect(makeFacilitator().faucet(long)).rejects.toThrow("must decode to 32 bytes");
    for (const terms of [termsWith({ payTo: long }), termsWith({}, { feePayer: long }), termsWith({}, { recentBlockhash: long })]) {
      const shop = createPq402Client({ keys: { agent }, fetch: async () => Response.json(terms, { status: 402 }) });
      await expect(shop.fetch(url)).rejects.toThrow("must decode to 32 bytes");
    }
  });

  it("is refused by createPaymentPayload for a payTo of 60,000 characters", async () => {
    const required = termsWith({ payTo: `${"z".repeat(59_999)}0` });
    await expect(createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent } })).rejects.toThrow("Address must decode to 32 bytes");
  });

  it("still takes every address and blockhash", () => {
    for (const bytes of [fill(0), fill(255), fill(1)]) expect(isAddress(base58Encode(bytes))).toBe(true);
    expect(isAddress("z".repeat(131_072))).toBe(false);
  });
});

describe("JSON that has an object where text belongs", () => {
  const object = { length: 10_000_000 } as unknown as string;

  it("isn't decoded as base64", () => {
    expect(() => base64ToBytes(object)).toThrow(TypeError);
    expect(() => base64ToBytes([1, 2] as unknown as string)).toThrow(TypeError);
    expect(verifyDeliveryReceipt({ fields: {}, signature: object, publicKey: object, hash: "" } as never)).toEqual({ valid: false, reason: "invalid_receipt" });
  });

  it("is refused by verify, settle and recoverReceipt, in both modes", async () => {
    const facilitator = makeFacilitator();
    const request = await signedRequest();
    expect(await facilitator.verify(request)).toMatchObject({ isValid: true });
    const edgenet = { ...request, paymentPayload: { ...request.paymentPayload, payload: { ...request.paymentPayload.payload, transaction: object } } } as FacilitatorRequest;
    expect(await facilitator.verify(edgenet)).toMatchObject({ isValid: false, invalidReason: "invalid_payload" });
    expect(await facilitator.settle(edgenet)).toMatchObject({ success: false, errorReason: "invalid_payload" });
    expect(await facilitator.recoverReceipt(edgenet)).toMatchObject({ recovered: false, errorReason: "invalid_payload" });

    const authorization = signBridgeAuthorization({ payTo: "x", amount: "1", asset: "SOL", resource: url, nonce: "n", expiresAt: "2099-01-01T00:00:00Z" }, key);
    const mainnet = { network: "solana-mainnet-bridge", amount: "1", payTo: "x", asset: "SOL", scheme: "exact" };
    const bridge = { x402Version: 2, paymentRequirements: mainnet, paymentPayload: { x402Version: 2, accepted: mainnet, payload: { mode: mainnet.network, transaction: "x", authorization: { ...authorization, signature: object } } } };
    expect((await facilitator.verify(bridge as unknown as FacilitatorRequest)).isValid).toBe(false);
  });

  it("is refused by a paywall", async () => {
    const paywall = nextPaywall(() => Response.json({ ok: true }), { priceLamports: 1000, facilitator: makeFacilitator() });
    const { accepts } = (await (await paywall(new Request(url))).json()) as PaymentRequired;
    const header = btoa(JSON.stringify({ x402Version: 2, accepted: accepts[0], payload: { mode: network, transaction: object } }));
    const answer = await paywall(new Request(url, { headers: { "PAYMENT-SIGNATURE": header } }));
    expect(answer.status).toBe(402);
    expect(await answer.json()).toMatchObject({ error: "invalid_payload" });
  });

  it("gets an answer from settle and recoverReceipt when the network can't be read", async () => {
    const facilitator = makeFacilitator();
    const request = { paymentRequirements: { network: { toString: 1 } } } as unknown as FacilitatorRequest;
    expect(await facilitator.settle(request)).toMatchObject({ success: false, network: "" });
    expect(await facilitator.recoverReceipt(request)).toMatchObject({ recovered: false, network: "" });
  });
});

describe("deep nesting", () => {
  it("in the resource or scheme is refused before the payment is claimed", async () => {
    const rpc = new FakeRpc();
    const facilitator = makeFacilitator(rpc);
    const request = await signedRequest();
    const deep = nested(5_000) as string;
    const resource = { ...request, paymentPayload: { ...request.paymentPayload, resource: { url: deep } } };
    const scheme = { ...request, paymentRequirements: { ...request.paymentRequirements, scheme: deep as "exact" } };
    for (const bad of [resource, scheme]) expect(await facilitator.settle(bad)).toMatchObject({ success: false, errorReason: "invalid_payload" });
    expect(rpc.sent).toHaveLength(0);
    expect(await facilitator.settle(request)).toMatchObject({ success: true });
  });

  it("in a session's input is a request that nobody signed", () => {
    const open = { network: network as "solana-edgenet-pq", facilitator: base58Encode(signer.address), sessionPublicKey: bytesToBase64(key.publicKey), depositTransaction: "ab".repeat(32), cap: "1000", expiresAt: "2099-01-01T00:00:00.000Z" };
    const fields = { network: open.network, sessionId: sessionIdOf(open), facilitator: open.facilitator, nonce: 1, amount: "1", endpoint: "a/b", requestHash: sessionRequestHash("a/b", {}) };
    const expected = { publicKey: open.sessionPublicKey, network: open.network, sessionId: fields.sessionId, facilitator: open.facilitator, endpoint: "a/b" };
    const voucher = signSessionVoucher(fields, key);
    expect(verifySessionVoucher(voucher, { ...expected, input: {} })).toEqual({ valid: true });
    expect(verifySessionVoucher(voucher, { ...expected, input: nested(50_000) })).toEqual({ valid: false, reason: "request_mismatch" });
  });

  it("in a server's terms is refused before anything is signed", async () => {
    let signed = 0;
    const shop = (levels: number) =>
      createPq402Client({
        keys: { agent },
        beforeEdgenetSign: () => void (signed += 1),
        fetch: async (_url, init) => (new Headers(init?.headers).has("PAYMENT-SIGNATURE") ? Response.json({ ok: true }) : Response.json(termsWith({}, { other: nested(levels) }), { status: 402 })),
      });
    await expect(shop(1_000).fetch(url)).rejects.toThrow("no payment terms");
    expect(signed).toBe(0);
    await shop(20).fetch(url);
    expect(signed).toBe(1);
  });
});

describe("an answer that isn't a paid result", () => {
  /** 16 MB, in pieces. Counts what is read of it. */
  function large(status: number) {
    const seen = { bytes: 0 };
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (seen.bytes >= 16_000_000) return controller.close();
        seen.bytes += 64_000;
        controller.enqueue(new Uint8Array(64_000).fill(32));
      },
    });
    return { seen, fetch: async () => new Response(body, { status }) };
  }
  const api = "http://localhost/api/v1";

  it.each([
    ["callJson", 200, (fetch: typeof globalThis.fetch) => callJson(fetch, api)],
    ["getCheckout", 200, (fetch: typeof globalThis.fetch) => getCheckout("cs_1111111111111111", { api, fetch })],
    ["a session", 400, (fetch: typeof globalThis.fetch) => createSessionClient({ wallet: agent, api, fetch }).open({ cap: 1_000_000 })],
  ])("isn't read past 4 MiB by %s", async (_name, status, read) => {
    const { seen, fetch } = large(status);
    await expect(read(fetch)).rejects.toThrow();
    expect(seen.bytes).toBeGreaterThan(4_000_000);
    expect(seen.bytes).toBeLessThan(5_000_000);
  });

  it("is read in full up to that, also when characters are split between pieces", async () => {
    const value = { text: "é€😀".repeat(200_000) };
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += 1001) controller.enqueue(bytes.subarray(at, at + 1001));
        controller.close();
      },
    });
    expect((await callJson(async () => new Response(body), api)).body).toEqual(value);
  });
});

it("the agent tool keeps an answer that comes in very many pieces", async () => {
  const pieces = 200_000;
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(Uint8Array.of(97));
      if ((sent += 1) === pieces) controller.close();
    },
  });
  const tool = createPq402Tool({ signer: agent, allowedOrigins: ["https://shop.test"], maxPerCall: 0n, budget: 0n, maxResponseBytes: pieces, fetch: async () => new Response(body) });
  const { error, body: text, bodyTruncated } = await tool.execute({ url, method: "GET" });
  expect(error).toBeNull();
  expect([text?.length, bodyTruncated]).toEqual([pieces, false]);
});
