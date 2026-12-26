import { mkdirSync, writeFileSync } from "node:fs";
import { base58Encode, isOnCurve } from "@pq402xyz/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sharePost, cardLines, shortAddress, verdictTitles } from "@/content/check";
import { lookupExposure } from "@/lib/check-lookup";
import type { Exposure, Verdict } from "@/lib/exposure";
import { cardRateLimiter, resetRateLimiters } from "@/lib/rate-limit";
import { addressFromPath, cardFacts, LOOKUP_MS, lookupForCard, reportCard, sharedReportMetadata } from "@/lib/report-card";
import Image from "@/app/check/[address]/opengraph-image";

vi.mock("@/lib/check-lookup", () => ({ lookupExposure: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }) }));

const lookup = vi.mocked(lookupExposure);
const wallet = "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";
const LAMPORTS = 123_456_789_012;
const never = () => new Promise<never>(() => {});
type History = NonNullable<NonNullable<Exposure["chain"]>["history"]>;
const history = (over: Partial<History> = {}): History => ({ transactions: 1000, capped: true, signed: true, read: 5, ...over });
const report = (verdict: Verdict, h: History | null = history()): Exposure =>
  ({ address: wallet, verdict, checkedAt: "2026-12-26T08:00:00.000Z", chain: { lamports: LAMPORTS, kind: "wallet", history: h } });
const verdicts = Object.keys(verdictTitles) as Verdict[];
const bad = ["hello", "%", "%E0%A4%A", "%2525", "", wallet.slice(0, 20), `${wallet}%2F..`, "1".repeat(200), "<script>"];

/** Set CARD_DIR to keep the pictures and look at them. */
async function draw(address: string, name?: string) {
  const response = await Image({ params: Promise.resolve({ address }) });
  const png = Buffer.from(await response.arrayBuffer());
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("x-robots-tag")).toBe("noindex");
  expect([png.toString("latin1", 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual(["PNG", 1200, 630]);
  const dir = process.env.CARD_DIR;
  if (dir && name) { mkdirSync(dir, { recursive: true }); writeFileSync(`${dir}/${name}.png`, png); }
  return response.headers.get("cache-control");
}

beforeEach(() => { resetRateLimiters(); lookup.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

it("reads an address from the path, and treats anything else as invalid", () => {
  expect(addressFromPath(wallet)).toBe(wallet);
  expect(addressFromPath(`%20${wallet}%0A`)).toBe(wallet);
  for (const value of bad) expect(addressFromPath(value), value).toBeNull();
});

it("both image tags point at this address's card, and the page states no result", () => {
  const meta = sharedReportMetadata(wallet), images = [{ url: `/check/${wallet}/opengraph-image`, width: 1200, height: 630, type: "image/png" }];
  expect(meta).toMatchObject({
    robots: { index: false }, alternates: { canonical: "/check" },
    openGraph: { url: `/check/${wallet}`, images }, twitter: { card: "summary_large_image", images },
  });
  expect(`${String(meta.title)} ${meta.description}`).not.toMatch(/is exposed|Public key exposed/i);
  for (const value of bad) {
    const invalid = sharedReportMetadata(value);
    expect(invalid.robots).toEqual({ index: false });
    expect(JSON.stringify(invalid)).toContain("/og/check.png");
  }
  expect(lookup).not.toHaveBeenCalled();
});

describe("the card", () => {
  it("shows the verdict, a short address and no balance", () => {
    for (const verdict of verdicts) {
      const card = JSON.stringify(reportCard(wallet, report(verdict)));
      for (const words of [verdictTitles[verdict], ...cardLines[verdict], shortAddress(wallet), "pq402.com/check", "1,000+ transactions", "2026-12-26 08:00 UTC"]) expect(card).toContain(words);
      expect(card).not.toContain(wallet);
      expect(card).not.toMatch(/123[.,]?45|balance|\bSOL\b/i);
    }
  });
  it("counts transactions exactly, and only mentions signing when it is known", () => {
    const facts = (over: Partial<History>, verdict: Verdict = "exposed") => cardFacts(report(verdict, history({ capped: false, ...over })));
    expect(facts({ transactions: 1000, capped: true })).toEqual(["1,000+ transactions", "Has signed"]);
    expect(facts({ transactions: 1, signed: false })).toEqual(["1 transaction", "No signature found"]);
    expect(facts({ transactions: 40, signed: null })).toEqual(["40 transactions"]);
    expect(facts({ transactions: 0, signed: false })).toEqual(["No transactions found"]);
    expect(facts({ transactions: 12, signed: false }, "no_key")).toEqual(["12 transactions"]);
    expect(cardFacts(report("exposed", null))).toEqual([]);
  });
  it("is drawn for every confirmed verdict and kept for five minutes", async () => {
    for (const verdict of verdicts.filter((v) => v !== "unconfirmed")) {
      const h = verdict === "unused" ? history({ transactions: 0, capped: false, signed: false, read: 0 }) : history();
      lookup.mockResolvedValue(report(verdict, h));
      expect(await draw(wallet, verdict)).toBe("public, max-age=300, s-maxage=300");
    }
    lookup.mockResolvedValue(report("exposed", history({ transactions: 3, capped: false, signed: false })));
    await draw(wallet, "exposed-unsigned");
    lookup.mockResolvedValue(report("exposed", null));
    await draw(wallet, "exposed-quick");
  });
});

describe("a card without a result", () => {
  it("is never cached, whether the lookup threw, was refused or was unconfirmed", async () => {
    lookup.mockRejectedValue(new Error("down"));
    expect(await draw(wallet, "unconfirmed")).toBe("no-store");
    lookup.mockResolvedValue({ retryAfterSeconds: 9 });
    expect(await draw(wallet)).toBe("no-store");
    lookup.mockResolvedValue(report("unconfirmed"));
    expect(await draw(wallet)).toBe("no-store");
    expect(JSON.stringify(reportCard(wallet, null))).toContain("Not confirmed");
  });
  it("skips Mainnet for a visitor over the limit, and for a bad address", async () => {
    while (cardRateLimiter.check("203.0.113.7").allowed);
    expect(await draw(wallet)).toBe("no-store");
    for (const value of ["hello", "%E0%A4%A"]) expect(await draw(value, "invalid")).toBe("no-store");
    expect(lookup).not.toHaveBeenCalled();
  });
  it("arrives in time when Mainnet never answers", async () => {
    lookup.mockImplementation(never);
    const started = Date.now();
    expect(await draw(wallet)).toBe("no-store");
    expect(Date.now() - started).toBeGreaterThanOrEqual(LOOKUP_MS - 50);
  });
});

describe("the lookup", () => {
  it("keeps the quick answer when the history is slow or fails, and leaves no timer behind", async () => {
    vi.useFakeTimers();
    const quick = report("exposed", null);
    lookup.mockImplementation((_, full) => (full ? never() : Promise.resolve(quick)));
    const slow = lookupForCard(wallet);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await slow).toBe(quick);
    lookup.mockImplementation(async (_, full) => { if (full) throw new Error("429"); return quick; });
    expect(await lookupForCard(wallet)).toBe(quick);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("prefers the full answer, and waits for it when the quick one settles nothing", async () => {
    const full = report("exposed"), unused = report("unused");
    lookup.mockImplementation(async (_, h) => (h ? full : report("exposed", null)));
    expect(await lookupForCard(wallet)).toBe(full);
    lookup.mockImplementation(async (_, h) => (h ? unused : report("unconfirmed", null)));
    expect(await lookupForCard(wallet)).toBe(unused);
  });
  it("gives up at the deadline", async () => {
    vi.useFakeTimers();
    lookup.mockImplementation(never);
    const result = lookupForCard(wallet);
    await vi.advanceTimersByTimeAsync(LOOKUP_MS);
    expect(await result).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

it("the post's text leaves the address out for every verdict", () => {
  const offCurve = (() => { for (let i = 0; ; i++) { const b = new Uint8Array(32).fill(7); b[0] = i; if (!isOnCurve(b)) return base58Encode(b); } })();
  for (const address of [wallet, offCurve]) for (const verdict of verdicts) {
    const params = new URL(sharePost(address, verdict)).searchParams;
    expect(params.get("url")).toContain(address);
    for (const part of [address, address.slice(0, 4), address.slice(-4)]) expect(params.get("text")).not.toContain(part);
  }
});
