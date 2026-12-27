import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { expressPaywall } from "../src/index.js";
import { paywall, pq402Middleware } from "../src/middleware/express.js";
import { requestUrl } from "../src/middleware/request-url.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the example has Express, the SDK has no dependency on it
const express = createRequire(new URL("../../../examples/express-paywall/package.json", import.meta.url))("express") as any;
const origin = "https://shop.test";
const payTo = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const never = async () => { throw new Error("nothing may be asked"); };
const servers: Array<{ close(): void }> = [];
afterEach(() => { for (const server of servers.splice(0)) server.close(); });

it("takes only a host and a port, and a path", () => {
  for (const host of ["shop.test", "shop.test:8443", "my_app", "127.0.0.1:3000", "[::1]:3000"]) expect(requestUrl("https", host, "/a?b=1")).toBe(`https://${host}/a?b=1`);
  expect(requestUrl(undefined, undefined, "/")).toBe("http://localhost/");
  for (const host of ["", "shop.test/premium#", "shop.test/premium?x=", "shop.test\\premium", "user@shop.test", "a b", "shop.test:99999999", "a,b"]) {
    expect(() => requestUrl("https", host, "/a"), host).toThrow("invalid address");
  }
  for (const target of ["", "*", "https://shop.test/premium", "@evil.test/"]) expect(() => requestUrl("https", "shop.test", target), target).toThrow("invalid address");
});

it.each<[string, () => unknown]>([
  ["paywall", () => paywall({ origin, payTo, priceLamports: 1_000_000, facilitatorUrl: "https://pay.test", fetch: never })],
  ["pq402Middleware", () => pq402Middleware({ origin, recipient: payTo, price: "0.001", asset: "SOL", facilitatorUrl: "https://pay.test", fetch: never })],
  ["expressPaywall", () => expressPaywall(() => ({ paid: true }), { origin, payTo, priceLamports: 1_000_000, facilitatorUrl: "https://pay.test", fetch: never })],
])("%s refuses a Host header that holds another path, before it asks for a price", async (_name, make) => {
  const app = express();
  app.set("env", "test");
  app.use("/cheap", make());
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const sent = httpRequest({ host: "127.0.0.1", port, path: "/cheap", headers: { host: "shop.test/premium#" } }).end();
  const [answer] = await once(sent, "response");
  answer.resume();
  expect(answer.statusCode).toBe(400);
});
