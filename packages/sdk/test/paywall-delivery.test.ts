import { once } from "node:events";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair, bridgeFetch, createFacilitator, createPq402Client, decodeHeaderJson, deriveMlDsa44Keypair, deriveMlDsa65Keypair, expressPaywall,
  createReceiptProof, HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_RESPONSE, HEADER_PQ402_RECEIPT, HEADER_PQ402_TRANSACTION, mainnetWalletFromSecretKey, MemoryPaymentStore,
  nextPaywall, NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, verifyDeliveryReceipt, withPq402Paywall, type Facilitator, type PaymentRequired, type PaywallOptions, type SignedDeliveryReceipt,
} from "../src/index.js";
import { paywall } from "../src/middleware/express.js";
import { requireReceipt, withPaywall, withPQ402 } from "../src/middleware/next.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the example has Express, the SDK has no dependency on it
const express = createRequire(new URL("../../../examples/express-paywall/package.json", import.meta.url))("express") as any;
const fill = (n: number) => new Uint8Array(32).fill(n);
const keypair = deriveMlDsa44Keypair(fill(1));
const receiptKey = deriveMlDsa65Keypair(fill(2));
const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(21)));
const buyer = mainnetWalletFromSecretKey(fill(21));
const seller = mainnetWalletFromSecretKey(fill(22)).address;
const authorizationKey = deriveMlDsa65Keypair(fill(24));
const API = "https://facilitator.test/api/v1";
const LIMIT = 2_048;

let rpc: FakeRpc;
let chain: FakeMainnet;
let facilitator: Facilitator;
const ran = vi.fn();
const servers: Array<{ close(): void; closeAllConnections(): void }> = [];

beforeEach(() => {
  rpc = new FakeRpc();
  chain = new FakeMainnet();
  chain.sol.set(buyer.address, 1_000_000_000n);
  facilitator = createFacilitator({
    keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: receiptKey, ephemeral: false },
    rpc, store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false,
  });
});
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  ran.mockReset();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function listen(app: any): Promise<string> {
  app.set("env", "test");
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const receiptOf = (response: Response) => decodeHeaderJson<SignedDeliveryReceipt>(response.headers.get(HEADER_PQ402_RECEIPT)!);

describe.each(["Edgenet", "Bridge Mode"])("a long URL in %s", (network) => {
  const bridge = network === "Bridge Mode";
  const options = (): PaywallOptions => ({ priceLamports: 1_000_000, payTo: seller, facilitator, ...(bridge && { networks: [NETWORK_MAINNET_BRIDGE] }) });
  const buy = async (url: string): Promise<Response> => {
    if (!bridge) return createPq402Client({ keys: { agent } }).fetch(url);
    const viaStatus: typeof fetch = async (input, init) => (String(input) === `${API}/status` ? Response.json(await facilitator.getStatus()) : fetch(input, init));
    return (await bridgeFetch(url, undefined, { wallet: buyer, authorizationKey, rpc: chain.rpc(), api: API, maxLamports: 1_000_000n, fetch: viaStatus })).response;
  };
  const settled = () => (bridge ? chain.landed.size : rpc.sent.length);
  const shop = async () => {
    const app = express();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.all("/report", paywall(options()), (_req: any, res: any) => (ran(), res.json({ report: "paid" })));
    return `${await listen(app)}/report?q=`;
  };

  // A URL may hold a backslash as it is, and JSON doubles it, so it counts twice.
  it.each([["a", 1], ["\\", 2]])("of exactly the limit, filled with %s, is bought and delivered", async (letter, size) => {
    const base = await shop();
    const room = LIMIT - base.length;
    const url = base + "a".repeat(room % size) + letter.repeat(Math.floor(room / size));
    const response = await buy(url);
    expect([response.status, await response.json()]).toEqual([200, { report: "paid" }]);
    const receipt = receiptOf(response);
    expect(receipt.fields.resource).toBe(url);
    expect(verifyDeliveryReceipt(receipt, receiptKey.publicKey).valid).toBe(true);
    // Node.js reads 16,384 bytes. The rest is for the seller's own headers.
    expect([...response.headers].reduce((sum, [name, value]) => sum + name.length + value.length + 4, 0)).toBeLessThan(14_000);
    expect(settled()).toBe(1);
  });

  it("above the limit is refused, before the facilitator is asked and with a payment too", async () => {
    const base = await shop();
    const asked = vi.spyOn(facilitator, "verify");
    const blockhash = vi.spyOn(rpc, "getLatestBlockhash");
    // Counted as sent: each cat is nine characters, and a backslash two.
    for (const query of ["a".repeat(LIMIT + 1 - base.length), "猫".repeat(500), "\\".repeat(LIMIT / 2)]) {
      const response = await buy(base + query);
      expect([response.status, response.headers.get("cache-control"), response.headers.get(HEADER_PAYMENT_REQUIRED)]).toEqual([414, "no-store", null]);
      expect(await response.json()).toEqual({ error: "url_too_long", message: "The URL is longer than 2048 characters. No payment was read. If you already paid for it, contact the seller." });
      const paid = await fetch(base + query, { method: "POST", headers: { "content-type": "application/json", "PAYMENT-SIGNATURE": "body" }, body: JSON.stringify({ paymentPayload: { payload: {}, accepted: {} } }) });
      expect(paid.status).toBe(414);
    }
    expect(asked).not.toHaveBeenCalled();
    expect(blockhash).not.toHaveBeenCalled();
    expect(chain.calls).toEqual([]);
    expect(ran).not.toHaveBeenCalled();
    expect(settled()).toBe(0);
  });

  it("is measured at the public origin, as the receipt names it", async () => {
    const paid = withPq402Paywall(() => new Response("paid"), { ...options(), origin: "https://a-much-longer-name.example" });
    const path = `/report?q=${"a".repeat(LIMIT - 40)}`;
    expect(`http://a.test${path}`.length).toBeLessThan(LIMIT);
    expect((await paid(new Request(`http://a.test${path}`))).status).toBe(414);
  });
});

describe("expressPaywall", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Handler = (req: any, res: any) => unknown;
  const failed = vi.fn();
  beforeEach(() => void failed.mockReset());
  async function buy(handler: Handler): Promise<Response> {
    const app = express();
    app.use(express.json());
    app.all("/report", expressPaywall(handler, { priceLamports: 1_000_000, facilitator }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.use((error: Error, _req: any, res: any, next: (error: Error) => void) => {
      failed(error);
      if (res.headersSent) next(error);
      else res.status(500).send("failed");
    });
    const response = await createPq402Client({ keys: { agent } }).fetch(`${await listen(app)}/report`);
    expect(rpc.sent).toHaveLength(1);
    // Whatever the handler does, the buyer can prove the payment.
    const receipt = receiptOf(response);
    expect(verifyDeliveryReceipt(receipt, receiptKey.publicKey).valid).toBe(true);
    expect(response.headers.get(HEADER_PQ402_TRANSACTION)).toBe(receipt.fields.transaction);
    expect(decodeHeaderJson(response.headers.get(HEADER_PAYMENT_RESPONSE)!)).toMatchObject({ success: true, receiptHash: receipt.hash });
    return response;
  }

  it("sends the bytes and every cookie of a Response", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0, 1]);
    const response = await buy(() => {
      const headers = new Headers({ "content-type": "image/png", [HEADER_PQ402_TRANSACTION]: "the handler's" });
      headers.append("set-cookie", "a=1; Path=/");
      headers.append("set-cookie", "b=2; Expires=Wed, 01 Jan 2031 00:00:00 GMT");
      return new Response(png, { status: 201, headers });
    });
    expect([response.status, response.headers.get("content-type")]).toEqual([201, "image/png"]);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
    expect(response.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Expires=Wed, 01 Jan 2031 00:00:00 GMT"]);
  });

  it("keeps a byte order mark, and the headers of text as they were", async () => {
    const response = await buy(() => new Response("\uFEFFid,name\n1,Zoë", { headers: { "content-type": "text/csv" } }));
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(Buffer.from(await response.arrayBuffer()).toString("hex")).toBe(Buffer.from("\uFEFFid,name\n1,Zoë").toString("hex"));
  });

  it.each<[string, Handler]>([
    ["calls res.json()", (_req, res) => void res.json({ report: "paid" })],
    ["returns res.json()", (_req, res) => res.json({ report: "paid" })],
    ["returns the value", () => ({ report: "paid" })],
  ])("delivers with a receipt and without an error if the handler %s", async (_name, handler) => {
    const response = await buy(handler);
    expect([response.status, response.headers.get("content-type"), await response.json()]).toEqual([200, "application/json; charset=utf-8", { report: "paid" }]);
    expect(failed).not.toHaveBeenCalled();
  });

  it("answers for a handler that returns nothing", async () => {
    const response = await buy(() => undefined);
    expect(await response.json()).toEqual({ ok: true, transaction: response.headers.get(HEADER_PQ402_TRANSACTION) });
  });

  it("keeps the receipt on the error page if the handler throws", async () => {
    const response = await buy(() => { throw new Error("broken"); });
    expect([response.status, await response.text()]).toEqual([500, "failed"]);
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

/** Next.js takes `basePath` out of `request.url`, so a route at /shop/report sees /report. */
describe("basePath", () => {
  const origin = "https://shop.example";
  const stripped = (handler: (request: Request, context: object) => Promise<Response>): typeof fetch => (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.href.startsWith(API)) return facilitator.getStatus().then((status) => Response.json(status));
    url.pathname = url.pathname.slice("/shop".length) || "/";
    return handler(new Request(url, { method: request.method, headers: request.headers, body: init?.body }), {});
  };

  it("names the URL that buyers call, so a Mainnet payment works, and so does its receipt", async () => {
    const options = { priceLamports: 1_000_000, payTo: seller, facilitator, networks: [NETWORK_MAINNET_BRIDGE as typeof NETWORK_MAINNET_BRIDGE], origin };
    const pay = (handler: ReturnType<typeof withPaywall<object>>) =>
      bridgeFetch(`${origin}/shop/report?id=1`, undefined, { wallet: buyer, authorizationKey, rpc: chain.rpc(), api: API, maxLamports: 1_000_000n, fetch: stripped(handler) });
    await expect(pay(withPaywall<object>(options, () => new Response("paid")))).rejects.toThrow("another URL");
    expect(chain.landed.size).toBe(0);
    const { response, payment } = await pay(withPaywall<object>({ ...options, basePath: "/shop" }, () => new Response("paid")));
    expect([response.status, await response.text()]).toEqual([200, "paid"]);
    const receipt = receiptOf(response);
    expect(receipt.fields.resource).toBe(`${origin}/shop/report?id=1`);

    const authorization = (payment!.payload.payload as { authorization: Parameters<typeof createReceiptProof>[0]["authorization"] }).authorization;
    const access = { origin, payTo: seller, network: NETWORK_MAINNET_BRIDGE, asset: "SOL", minAmount: 1_000_000, trustedKeys: receiptKey.publicKey };
    const open = (basePath?: string) => {
      const url = receipt.fields.resource!;
      return stripped(requireReceipt<object>({ ...access, ...(basePath && { basePath }) }, () => new Response("open")))(url, { headers: createReceiptProof({ receipt, key: authorizationKey, authorization, url }) });
    };
    expect((await open("/shop")).status).toBe(200);
    expect((await open()).status).toBe(403);
  });

  it.each([
    ["/report?q=1", "/shop/report?q=1"],
    ["/", "/shop"],
    ["/?q=1", "/shop?q=1"],
  ])("puts it in front of %s in every paywall, with an origin or without", async (path, wanted) => {
    const options = { priceLamports: 1_000_000, payTo: seller, facilitator, basePath: "/shop" };
    const status = async () => Response.json(await facilitator.getStatus());
    const short = { price: "0.001", asset: "SOL" as const, recipient: seller, basePath: "/shop", facilitatorUrl: API, receiptKey: Buffer.from(receiptKey.publicKey).toString("base64"), fetch: status };
    const content = () => new Response("paid");
    for (const [paid, host] of [
      [nextPaywall(content, options), "http://a.test"],
      [nextPaywall(content, { ...options, origin }), origin],
      [withPQ402<object>(short, content), "http://a.test"],
      [withPQ402<object>({ ...short, origin }, content), origin],
    ] as Array<[(request: Request, context: object) => Promise<Response>, string]>) {
      const terms = (await (await paid(new Request(`http://a.test${path}`), {})).json()) as PaymentRequired;
      expect(terms.resource!.url).toBe(host + wanted);
    }
  });

  it("has to be a plain path", () => {
    const make = (basePath: string) => () => nextPaywall(() => new Response("paid"), { priceLamports: 1, payTo: seller, facilitator, basePath });
    for (const bad of ["shop", "/", "/shop/", "/a/../b", "/a?b", "/a#b", "/a b", "https://shop.example/a", "@evil.example/a"]) expect(make(bad), bad).toThrow("basePath");
    for (const good of ["", "/shop", "/a/b-c"]) expect(make(good), good).not.toThrow();
  });
});

describe("a wrong payTo", () => {
  const facilitatorUrl = "https://pay.test";
  it.each(["YOUR_SOLANA_ADDRESS", "abc", "0x52908400098527886E0F7030069857D2E4169EE7", `${seller}1`])("is an error that names it: %s", async (payTo) => {
    const options = { priceLamports: 1_000, payTo, facilitatorUrl };
    expect(() => nextPaywall(() => new Response("paid"), options)).toThrow("payTo must be");
    expect(() => paywall(options)).toThrow("payTo must be");
    // Next.js checks on the first request, so that a build works without the settings.
    await expect(withPaywall<object>(options, () => new Response("paid"))(new Request("https://shop.test/"), {})).rejects.toThrow("payTo must be");
    expect(() => nextPaywall(() => new Response("paid"), { ...options, networks: ["local-sim"], facilitatorUrl: "http://localhost:4020/api/v1" })).toThrow("payTo must be");
    vi.stubEnv("PQ402_PAY_TO", payTo);
    try {
      expect(() => paywall({ priceLamports: 1_000, facilitatorUrl })).toThrow("payTo must be");
      // Not used, because this facilitator says who is paid.
      expect(() => paywall({ priceLamports: 1_000, facilitator })).not.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("isn't an empty one, or an ML-DSA-44 address on the test network", () => {
    for (const payTo of ["", facilitator.payTo]) expect(() => paywall({ priceLamports: 1_000, facilitator, payTo, networks: [NETWORK_EDGENET_PQ] })).not.toThrow();
  });
});
