import { afterEach, expect, it, vi } from "vitest";
import { base58Encode, createPaywall, EdgenetRpc, type PaymentRequired } from "../src/index.js";

afterEach(() => vi.unstubAllGlobals());

it("calls the global fetch the way browsers require", async () => {
  // Browsers reject fetch when `this` is any object other than the window.
  vi.stubGlobal("fetch", function (this: unknown) {
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
    return Promise.resolve(Response.json({ jsonrpc: "2.0", id: 1, result: "ok" }));
  });
  await expect(new EdgenetRpc().getHealth()).resolves.toBe("ok");
});

const hash = base58Encode(new Uint8Array(32).fill(9));
const answering = (value: unknown) => new EdgenetRpc({ url: "https://rpc.example", fetch: async () => Response.json({ jsonrpc: "2.0", id: 1, result: { value } }) });

it.each([
  undefined, null, {}, { blockhash: "", lastValidBlockHeight: 1 }, { blockhash: "0OIl", lastValidBlockHeight: 1 }, { blockhash: [hash], lastValidBlockHeight: 1 },
  { blockhash: base58Encode(new Uint8Array(31).fill(9)), lastValidBlockHeight: 1 }, { blockhash: "1".repeat(100_000), lastValidBlockHeight: 1 },
  { blockhash: hash }, { blockhash: hash, lastValidBlockHeight: -1 }, { blockhash: hash, lastValidBlockHeight: 1.5 }, { blockhash: hash, lastValidBlockHeight: "1" },
])("refuses an answer that isn't a blockhash, and a paywall offers none: %j", async (value) => {
  await expect(answering(value).getLatestBlockhash()).rejects.toThrow();
  const paywall = createPaywall({ priceLamports: 1, payTo: hash, rpc: answering(value), facilitatorUrl: "https://facilitator.example", fetch: async () => new Response(null, { status: 503 }) });
  const asked = await paywall(new Request("https://seller.example/"), () => new Response("paid"));
  expect(asked.status).toBe(402);
  expect(((await asked.json()) as PaymentRequired).accepts[0]!.extra).not.toHaveProperty("recentBlockhash");
});

it("gives a real blockhash as it is", async () => {
  await expect(answering({ blockhash: hash, lastValidBlockHeight: 0 }).getLatestBlockhash()).resolves.toEqual({ blockhash: hash, lastValidBlockHeight: 0 });
});

it("doesn't decode a very long blockhash", async () => {
  // Decoding this takes many seconds.
  const start = performance.now();
  await expect(answering({ blockhash: "z".repeat(200_000), lastValidBlockHeight: 1 }).getLatestBlockhash()).rejects.toThrow("invalid blockhash");
  expect(performance.now() - start).toBeLessThan(1_000);
});
