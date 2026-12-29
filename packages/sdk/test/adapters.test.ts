import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair,
  createFacilitator,
  createPaymentPayload,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  HEADER_PAYMENT_REQUIRED,
  HEADER_PAYMENT_RESPONSE,
  HEADER_PAYMENT_SIGNATURE,
  HEADER_PQ402_RECEIPT,
  HEADER_PQ402_TRANSACTION,
  verifyDeliveryReceipt,
  type Facilitator,
  type PaymentRequired,
  type PaywallOptions,
  type SignedDeliveryReceipt,
} from "../src/index.js";
import { paywall as expressPaywall } from "../src/middleware/express.js";
import { paywall as honoPaywall } from "../src/middleware/hono.js";
import { withPaywall } from "../src/middleware/next.js";
import { FakeRpc } from "./fake-rpc.js";

/** The real frameworks, as the examples install them. They aren't dependencies of the SDK. */
const example = (name: string) => createRequire(new URL(`../../../examples/${name}/package.json`, import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const express = example("express-paywall")("express") as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { Hono } = (await import(pathToFileURL(example("hono-paywall").resolve("hono")).href)) as any;

const keypair = deriveMlDsa44Keypair(new Uint8Array(32).fill(11));
const receiptKey = deriveMlDsa65Keypair(new Uint8Array(32).fill(12));
const agent = agentFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(21)));
let rpc: FakeRpc;
let facilitator: Facilitator;
let options: PaywallOptions;
let blockhash = 0;

beforeEach(() => {
  rpc = new FakeRpc();
  // A new blockhash each time, or two payments of the same amount would be the same transaction.
  vi.spyOn(rpc, "getLatestBlockhash").mockImplementation(async () => {
    const { base58Encode } = await import("../src/index.js");
    return { blockhash: base58Encode(new Uint8Array(32).fill((blockhash += 1))), lastValidBlockHeight: 1 };
  });
  facilitator = createFacilitator({
    keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: receiptKey, ephemeral: false },
    rpc,
    autoAirdrop: false,
  });
  options = { priceLamports: 1_000, facilitator };
});
afterEach(() => vi.restoreAllMocks());

type Send = (path: string, init?: RequestInit) => Promise<Response>;
async function proof(answer: Response): Promise<RequestInit> {
  expect(answer.status).toBe(402);
  const required = decodeHeaderJson<PaymentRequired>(answer.headers.get(HEADER_PAYMENT_REQUIRED)!);
  const paymentPayload = await createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent } });
  return {
    method: "POST",
    headers: { [HEADER_PAYMENT_SIGNATURE]: "body", "content-type": "application/json" },
    body: JSON.stringify({ paymentPayload }),
  };
}
const pay = async (send: Send, path = "/report") => send(path, await proof(await send(path)));

function expectReceipt(response: Response): SignedDeliveryReceipt {
  const receipt = decodeHeaderJson<SignedDeliveryReceipt>(response.headers.get(HEADER_PQ402_RECEIPT)!);
  expect(verifyDeliveryReceipt(receipt, receiptKey.publicKey).valid).toBe(true);
  expect(receipt.fields.transaction).toBe(response.headers.get(HEADER_PQ402_TRANSACTION));
  expect(decodeHeaderJson(response.headers.get(HEADER_PAYMENT_RESPONSE)!)).toMatchObject({ success: true, receiptHash: receipt.hash });
  return receipt;
}

type Kind = "ok" | "throws" | "stream";
/** Each framework with the same three routes. `ran` counts how often the paid handler was reached. */
/** A Mainnet buyer may have paid already, so it can't say that nothing was charged. */
const UNREADABLE = {
  error: "payment_body_unreadable",
  message: "Something read the request body before the paywall could. No payment was read. If you already paid, contact the seller.",
};

const ran = vi.fn();
const streamOf = () =>
  new ReadableStream({
    async start(controller) {
      for (const part of ["one ", "two ", "three"]) {
        controller.enqueue(new TextEncoder().encode(part));
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      controller.close();
    },
  });

const servers: Array<{ close(): void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  ran.mockReset();
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function listen(app: any): Promise<Send> {
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return (path, init) => fetch(`http://127.0.0.1:${port}${path}`, { redirect: "manual", ...init });
}

const frameworks: Record<string, () => Promise<Send>> = {
  async next() {
    const route = (kind: Kind) =>
      withPaywall(options, (_request, { payment, params }) => {
        ran(payment, params);
        if (kind === "throws") throw new Error("handler broke");
        return kind === "stream" ? new Response(streamOf()) : Response.json({ transaction: payment.receipt!.fields.transaction });
      });
    const routes = { "/report": route("ok"), "/throws": route("throws"), "/stream": route("stream") };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    return (path, init) => routes[path as "/report"](new Request(`https://shop.test${path}`, init), { params: Promise.resolve({}) });
  },
  async hono() {
    const app = new Hono();
    app.use("*", honoPaywall(options));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.all("/report", (c: any) => {
      ran(c.get("payment"));
      return c.json({ transaction: c.get("payment").receipt.fields.transaction });
    });
    app.all("/throws", () => {
      ran();
      throw new Error("handler broke");
    });
    app.all("/stream", () => (ran(), new Response(streamOf())));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    return async (path, init) => app.fetch(new Request(`https://shop.test${path}`, init));
  },
  async express() {
    const app = express();
    app.set("env", "test");
    app.use(expressPaywall(options));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.all("/report", (_req: any, res: any) => {
      ran(res.locals.payment);
      res.json({ transaction: res.locals.payment.receipt.fields.transaction });
    });
    app.all("/throws", async () => {
      ran();
      throw new Error("handler broke");
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.all("/stream", async (_req: any, res: any) => {
      ran();
      for (const part of ["one ", "two ", "three"]) {
        res.write(part);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      res.end();
    });
    return listen(app);
  },
};

describe.each(Object.keys(frameworks))("the %s paywall", (name) => {
  let send: Send;
  beforeEach(async () => {
    send = await frameworks[name]!();
  });

  it("asks for payment, then hands the settlement and receipt to the handler", async () => {
    const unpaid = await send("/report");
    expect(unpaid.status).toBe(402);
    expect(unpaid.headers.get("cache-control")).toBe("no-store");
    expect(ran).not.toHaveBeenCalled();
    const paid = await send("/report", await proof(unpaid));
    expect(paid.status).toBe(200);
    const receipt = expectReceipt(paid);
    expect(await paid.json()).toEqual({ transaction: receipt.fields.transaction });
    expect(ran.mock.calls[0]![0]).toMatchObject({ receipt, settle: { success: true }, requirements: { amount: "1000" } });
    expect(paid.headers.get("cache-control")).toBe("private, no-store");
  });

  it("refuses the same payment twice, and settles it once", async () => {
    const init = await proof(await send("/report"));
    expect((await send("/report", init)).status).toBe(200);
    const again = await send("/report", init);
    expect(again.status).toBe(402);
    expect(again.headers.get(HEADER_PQ402_RECEIPT)).toBeNull();
    expect(ran).toHaveBeenCalledTimes(1);
    expect(rpc.sent).toHaveLength(1);
  });

  it("keeps the receipt on an error after payment, without a stack trace", async () => {
    const response = await pay(send, "/throws");
    expect(response.status).toBe(500);
    expectReceipt(response);
    expect(ran).toHaveBeenCalledTimes(1);
    if (name !== "express") expect(await response.text()).not.toContain("handler broke");
  });

  it("keeps the receipt on a streamed answer", async () => {
    const response = await pay(send, "/stream");
    expectReceipt(response);
    expect(await response.text()).toBe("one two three");
  });

  it("never charges for HEAD or OPTIONS, nor lets them reach the handler", async () => {
    const { headers, body } = await proof(await send("/report"));
    const inHeader = { [HEADER_PAYMENT_SIGNATURE]: encodeHeaderJson(JSON.parse(String(body)).paymentPayload) };
    // Node.js refuses a header this long before Express sees it.
    for (const given of name === "express" ? [headers] : [headers, inHeader]) {
      const head = await send("/report", { method: "HEAD", headers: given as Record<string, string> });
      expect(head.status).toBe(402);
      expect(head.headers.get(HEADER_PAYMENT_REQUIRED)).toBeTruthy();
      expect((await send("/report", { method: "OPTIONS", headers: given as Record<string, string> })).status).toBe(204);
    }
    expect(ran).not.toHaveBeenCalled();
    expect(rpc.sent).toHaveLength(0);
    // The same header does pay with GET.
    if (name !== "express") expectReceipt(await send("/report", { headers: inHeader }));
  });

  it("answers a failure before the handler with a code, and hides its message", async () => {
    vi.spyOn(facilitator, "settle").mockRejectedValue(new Error("https://rpc.internal/?key=secret"));
    const response = await pay(send);
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ error: "facilitator_unreachable" });
    expect(text).not.toContain("secret");
    expect(ran).not.toHaveBeenCalled();
  });
});

describe("Next.js details", () => {
  const context = { params: Promise.resolve({ id: "7" }) };
  it("passes params on, and checks the options only on the first request", async () => {
    const broken = withPaywall({ priceLamports: 0 }, () => new Response("x"));
    await expect(broken(new Request("https://shop.test/a"), context)).rejects.toThrow("priceLamports");
    const seen = vi.fn();
    const route = withPaywall(options, async (_request, { params }) => (seen((await params).id), new Response("x")));
    await pay((path, init) => route(new Request(`https://shop.test${path}`, init), context));
    expect(seen).toHaveBeenCalledWith("7");
  });

  it("turns redirect() and notFound() into responses with the receipt, using the real Next.js", async () => {
    const { redirect, notFound } = example("nextjs-402-route")("next/navigation") as { redirect(url: string): never; notFound(): never };
    const run = (handler: () => never) => pay((path, init) => withPaywall(options, handler)(new Request(`https://shop.test${path}`, init), context));
    const moved = await run(() => redirect("/download?a=1;b=2"));
    expect([303, 307]).toContain(moved.status);
    expect(moved.headers.get("location")).toBe("/download?a=1;b=2");
    expectReceipt(moved);
    const missing = await run(() => notFound());
    expect(missing.status).toBe(404);
    expectReceipt(missing);
  });

  it("keeps the handler's own headers and cookies", async () => {
    const route = withPaywall(options, () => {
      const headers = new Headers({ "cache-control": "max-age=5" });
      headers.append("set-cookie", "a=1");
      headers.append("set-cookie", "b=2");
      return new Response(null, { status: 204, headers });
    });
    const response = await pay((path, init) => route(new Request(`https://shop.test${path}`, init), context));
    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("max-age=5");
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
  });
});

describe("Hono details", () => {
  it("still finds the payment if earlier middleware read the body", async () => {
    const app = new Hono();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.use(async (c: any, next: () => Promise<void>) => {
      if (c.req.method === "POST") await c.req.json();
      await next();
    });
    app.use(honoPaywall(options));
    app.all("/report", () => new Response("paid"));
    const response = await pay(async (path, init) => app.fetch(new Request(`https://shop.test${path}`, init)));
    expect(await response.text()).toBe("paid");
    expectReceipt(response);
  });

  it("says so, and charges nothing, if the body was read behind Hono's back", async () => {
    const app = new Hono();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.use(async (c: any, next: () => Promise<void>) => {
      if (c.req.method === "POST") await c.req.raw.text();
      await next();
    });
    app.use(honoPaywall(options));
    app.all("/report", () => new Response("paid"));
    const response = await pay(async (path, init) => app.fetch(new Request(`https://shop.test${path}`, init)));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(UNREADABLE);
    expect(rpc.sent).toHaveLength(0);
  });

  it("adds the receipt to a response with fixed headers, and names the full path of a mounted app", async () => {
    const shop = new Hono();
    shop.use(honoPaywall({ ...options, origin: "https://public.example" }));
    // The headers of a fetched response can't be changed.
    shop.all("/report", () => fetch("data:text/plain,hello"));
    const app = new Hono();
    app.route("/shop", shop);
    const response = await pay(async (path, init) => app.fetch(new Request(`http://10.0.0.1${path}`, init)), "/shop/report");
    expect(await response.text()).toBe("hello");
    expect(expectReceipt(response).fields.resource).toBe("https://public.example/shop/report");
  });
});

describe("Express details", () => {
  it.each([
    ["express.json()", () => express.json()],
    ["express.raw()", () => express.raw({ type: "*/*" })],
    ["express.text()", () => express.text({ type: "*/*" })],
  ])("finds a payment that %s has already read", async (_name, parser) => {
    const app = express();
    app.use(parser());
    app.use(expressPaywall(options));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.all("/report", (_req: any, res: any) => res.send("paid"));
    const response = await pay(await listen(app));
    expect(await response.text()).toBe("paid");
    expectReceipt(response);
  });

  it("leaves the body to a parser that comes after it", async () => {
    const app = express();
    app.use(expressPaywall(options), express.json());
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.all("/report", (req: any, res: any) => res.json(Object.keys(req.body)));
    expect(await (await pay(await listen(app))).json()).toEqual(["paymentPayload"]);
  });

  it("names the full path of a mounted router, at the public origin", async () => {
    const router = express.Router();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    router.all("/report", expressPaywall({ ...options, origin: "https://public.example" }), (_req: any, res: any) => res.send("paid"));
    const app = express();
    app.use("/shop", router);
    expect(expectReceipt(await pay(await listen(app), "/shop/report?a=1")).fields.resource).toBe("https://public.example/shop/report?a=1");
  });

  it("refuses a body that is too long, or was thrown away, without charging", async () => {
    const app = express();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.use("/drained", (req: any, _res: any, next: () => void) => (req.resume(), req.on("end", next)));
    app.use(expressPaywall(options));
    const send = await listen(app);
    const init = await proof(await send("/report"));
    const long = await send("/report", { ...init, body: JSON.stringify({ pad: "x".repeat(200_000) }) });
    expect([long.status, await long.json()]).toEqual([413, { error: "payment_too_large", message: "The request body is too long to be a payment. No payment was read. If you already paid, contact the seller." }]);
    const drained = await send("/drained/report", init);
    expect([drained.status, await drained.json()]).toEqual([500, UNREADABLE]);
    expect(rpc.sent).toHaveLength(0);
  });

  it("answers a malformed Host with 400", async () => {
    const { request } = await import("node:http");
    const app = express();
    app.use(expressPaywall(options));
    const server = app.listen(0, "127.0.0.1");
    servers.push(server);
    await once(server, "listening");
    const asked = request({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", path: "/report", headers: { host: "a b" } }).end();
    const [response] = await once(asked, "response");
    expect(response.statusCode).toBe(400);
    response.resume();
  });
});
