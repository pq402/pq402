import { describe, expect, it } from "vitest";
import type { Chain, Exposure } from "@/lib/exposure";
import { gradeOf, RUBRIC } from "@/lib/risk-grade";

const SOL = 1_000_000_000;
const report = (lamports: number, over: Partial<Exposure> = {}): Exposure => ({
  address: "x", verdict: "exposed", checkedAt: "2026-12-26T00:00:00.000Z", chain: { lamports, kind: "wallet", history: null }, ...over,
});

describe("quantum risk grade", () => {
  it.each([
    [0, "B"], [SOL / 100 - 1, "B"], [SOL / 100, "C"], [SOL - 1, "C"], [SOL, "D"], [10 * SOL - 1, "D"],
    [10 * SOL, "E"], [100 * SOL - 1, "E"], [100 * SOL, "F"], [5_000_000 * SOL, "F"],
  ])("grades an exposed key holding %d lamports %s", (lamports, grade) => expect(gradeOf(report(lamports))).toBe(grade));

  it("gives A only to an address Mainnet has never seen", () => {
    expect(gradeOf({ verdict: "unused", chain: null })).toBe("A");
    expect(gradeOf(report(0))).not.toBe("A");
  });

  it("doesn't reward a wallet for never having signed", () => {
    const history = (signed: boolean): Chain["history"] => ({ transactions: 3, capped: false, signed, read: 3, oldestAt: null, newestAt: null });
    const graded = (signed: boolean) => gradeOf(report(SOL, { chain: { lamports: SOL, kind: "wallet", history: history(signed) } }));
    expect(graded(false)).toBe(graded(true));
  });

  it("grades nothing it can't be sure of", () => {
    for (const verdict of ["no_key", "not_wallet", "unconfirmed"] as const) expect(gradeOf(report(SOL, { verdict }))).toBeNull();
    expect(gradeOf({ verdict: "exposed", chain: null })).toBeNull();
  });

  it("never calls a grade safe", () => {
    expect(RUBRIC.map((r) => r.grade).join("")).toBe("ABCDEF");
    expect(JSON.stringify(RUBRIC)).not.toMatch(/safe|protected/i);
  });
});
