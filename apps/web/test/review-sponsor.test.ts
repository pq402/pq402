import { afterEach, expect, it, vi } from "vitest";
import { getFacilitator, reviewSponsor } from "@/lib/facilitator";

const mint = "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("is off without settings, and needs both", () => {
  expect(reviewSponsor({})).toBeUndefined();
  expect(reviewSponsor({ PQ402_QAVVI_SPONSOR_MINT: " ", PQ402_QAVVI_SPONSOR_MIN_BALANCE: "" })).toBeUndefined();
  expect(reviewSponsor({ PQ402_QAVVI_SPONSOR_MINT: mint, PQ402_QAVVI_SPONSOR_MIN_BALANCE: "100" })).toEqual({ mint, minBalance: 100n });
  for (const env of [{ PQ402_QAVVI_SPONSOR_MINT: mint }, { PQ402_QAVVI_SPONSOR_MIN_BALANCE: "100" }]) expect(() => reviewSponsor(env)).toThrow("only work together");
  for (const amount of ["0", "1.5", "1e9", "-1"]) expect(() => reviewSponsor({ PQ402_QAVVI_SPONSOR_MINT: mint, PQ402_QAVVI_SPONSOR_MIN_BALANCE: amount })).toThrow("whole number");
});

it("a mistake in them turns the hook off, and never the facilitator", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubEnv("PQ402_QAVVI_SPONSOR_MINT", "nonsense");
  vi.stubEnv("PQ402_QAVVI_SPONSOR_MIN_BALANCE", "100");
  const facilitator = getFacilitator();
  expect(facilitator.getSupported()).toBeTruthy();
  expect(await facilitator.sponsorsReview(mint)).toBe(false);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("review sponsor hook is off"));
});
