import { describe, expect, it } from "vitest";
import { exactSol, formatAge, formatDay, formatSol, notGraded, reasons, usdEstimate, withHistory } from "@/content/check";
import type { Chain, Exposure, Verdict } from "@/lib/exposure";
import { gradeOf, RUBRIC } from "@/lib/risk-grade";

const checkedAt = "2026-12-26T08:00:00.000Z";
const history: NonNullable<Chain["history"]> = { transactions: 3, capped: false, signed: true, read: 3, oldestAt: "2026-09-01T08:00:00.000Z", newestAt: "2026-12-24T08:00:00.000Z" };
const result = (verdict: Verdict, lamports: number | null, over: Partial<Chain> = {}): Exposure =>
  ({ address: "x", verdict, checkedAt, chain: lamports === null ? null : { lamports, kind: "wallet", history, ...over } });
const words = (r: Exposure) => reasons(r).map((row) => row.join(": ")).join("\n");

describe("the balance", () => {
  it("is cut, never rounded up to a grade's limit, and dust is never 0", () => {
    const cases: [number, string][] = [[0, "0"], [1, "<0.0001"], [99_999, "<0.0001"], [100_000, "0.0001"], [9_999_999, "0.0099"], [999_999_999, "0.9999"], [99_999_999_999, "99.9999"], [1234_567_890_123, "1,234.56"], [Number("612345678123456789"), "612,345,678.12"]];
    for (const [lamports, text] of cases) expect(formatSol(lamports)).toBe(text);
  });
  it("is exact in the breakdown", () => {
    expect([0, 1, 999_999_999, 1e9, 1234_500_000_000].map(exactSol)).toEqual(["0", "0.000000001", "0.999999999", "1", "1,234.5"]);
  });
});

describe("the breakdown", () => {
  it("names the rule that the grade matched, on both sides of every limit", () => {
    for (const step of RUBRIC) {
      if (step.from === null) continue;
      const r = result("exposed", step.from);
      expect(gradeOf(r)).toBe(step.grade);
      expect(words(r)).toContain(`Grade ${step.grade}. ${step.rule}.`);
      if (step.from) expect(words(result("exposed", step.from - 1))).not.toContain(`Grade ${step.grade}.`);
    }
    expect(words(result("unused", 0, { kind: "none" }))).toContain("Grade A.");
  });
  it("gives a reason instead of a letter", () => {
    const cases: [Exposure, RegExp][] = [[result("no_key", 5), /Only a program/], [result("not_wallet", 5, { kind: "token mint" }), /a token mint/], [result("exposed", null), /balance couldn’t be read/], [result("unconfirmed", null), /couldn’t be read\. Check again/]];
    for (const [r, reason] of cases) {
      expect(notGraded(r)).toMatch(reason);
      expect(words(r)).toMatch(/Not graded\./);
      expect(words(r)).not.toMatch(/Grade [A-F]/);
    }
    expect(notGraded(result("exposed", 5))).toBeNull();
  });
  it("never calls a wallet safe", () => {
    for (const r of [result("unused", 0), result("exposed", 5), result("no_key", 5)]) expect(words(r)).not.toMatch(/safe|secure|protected/i);
  });
});

describe("the history arriving after the quick answer", () => {
  const quick = result("exposed", 10e9, { history: null });
  it("adds the history and keeps the balance and grade already shown", () => {
    const merged = withHistory(quick, result("exposed", 9e9));
    expect(merged.chain).toEqual({ lamports: 10e9, kind: "wallet", history });
    expect(gradeOf(merged)).toBe(gradeOf(quick));
  });
  it("can't replace a result with a weaker or contradicting one", () => {
    for (const full of [result("unconfirmed", null), result("exposed", null), result("unused", 0, { kind: "none" })]) expect(withHistory(quick, full)).toBe(quick);
  });
  it("is used as it is when nothing was shown first", () => {
    const full = result("unused", 0, { kind: "none" });
    expect(withHistory(null, full)).toBe(full);
    expect(withHistory(result("no_key", null), full)).toBe(full);
  });
});

it("estimates dollars only from a recent price, and names the source", () => {
  const price = { usd: 60.16, at: "2026-12-26T07:59:30.000Z" };
  expect(usdEstimate(12.5e9, price, checkedAt)).toEqual({ value: "About $752.00", source: "Estimate at $60.16 per SOL, Coinbase spot price, 07:59 UTC" });
  expect(usdEstimate(1000e9, price, checkedAt)?.value).toBe("About $60,160");
  expect(usdEstimate(1, price, checkedAt)?.value).toBe("Less than $0.01");
  expect(usdEstimate(0, price, checkedAt)).toBeNull();
  expect(usdEstimate(5e9, null, checkedAt)).toBeNull();
  expect(usdEstimate(5e9, { ...price, at: "2026-12-26T07:49:00.000Z" }, checkedAt)).toBeNull();
});

it("writes days and ages in UTC, from the time of the check", () => {
  expect(formatDay("2026-09-01T23:59:00.000Z")).toBe("1 Sep 2026");
  const ages = { "2026-12-26T07:30:00.000Z": "Under an hour ago", "2026-12-26T06:59:00.000Z": "1 hour ago", "2026-12-24T07:00:00.000Z": "2 days ago", "2026-09-01T08:00:00.000Z": "3 months ago", "2021-12-26T00:00:00.000Z": "5 years ago" };
  for (const [iso, age] of Object.entries(ages)) expect(formatAge(iso, checkedAt)).toBe(age);
});
