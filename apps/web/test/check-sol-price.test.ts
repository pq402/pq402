import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parsePrice, PRICE_KEEP_MS, PRICE_RETRY_MS, PRICE_URL, resetSolPrice, solPrice } from "@/lib/sol-price";

const body = (amount: unknown, over = {}) => JSON.stringify({ data: { amount, base: "SOL", currency: "USD", ...over } });
const stub = (reply: () => Promise<Response>) => { const mock = vi.fn(reply); vi.stubGlobal("fetch", mock); return mock; };

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T08:00:00.000Z") }); resetSolPrice(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("accepts only a plain, plausible SOL price in dollars", () => {
  expect(parsePrice(body("60.16"))).toBe(60.16);
  for (const bad of ["", "null", "[]", "{}", "<html>", body(60.16), body("0"), body("0.5"), body("999999"), body("-60"), body("6e1"), body("NaN"), body(""), body("60.16", { base: "ETH" }), body("60.16", { currency: "EUR" }), body("60.16") + " ".repeat(1_000)])
    expect(parsePrice(bad), bad.slice(0, 60)).toBeNull();
});

it("asks one fixed address, once a minute, however many pages want it", async () => {
  const mock = stub(async () => new Response(body("60.16")));
  const all = await Promise.all([solPrice(), solPrice(), solPrice()]);
  expect(all).toEqual(Array(3).fill({ usd: 60.16, at: "2026-12-26T08:00:00.000Z" }));
  vi.setSystemTime(Date.now() + PRICE_KEEP_MS - 1);
  await solPrice();
  expect(mock.mock.calls).toEqual([[PRICE_URL, expect.objectContaining({ redirect: "error", signal: expect.any(AbortSignal) })]]);
  vi.setSystemTime(Date.now() + 1);
  await solPrice();
  expect(mock).toHaveBeenCalledTimes(2);
});

it("gives null, never an error or an old price, when the source fails, and asks again soon", async () => {
  stub(async () => new Response(body("60.16")));
  await solPrice();
  vi.setSystemTime(Date.now() + PRICE_KEEP_MS);
  for (const reply of [async () => { throw new Error("down"); }, async () => new Response("busy", { status: 503 }), async () => new Response("{}")]) {
    const mock = stub(reply);
    expect(await solPrice()).toBeNull();
    expect(await solPrice()).toBeNull();
    expect(mock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + PRICE_RETRY_MS);
  }
});
