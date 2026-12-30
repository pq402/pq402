import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPq402Tool, type AgentPayment } from "@pq402xyz/sdk/agents";
import { samplePayment } from "../examples/qavvi-capsule-bridge/check.js";
import { savePayment, warnIfSent } from "../examples/qavvi-capsule-bridge/save.js";

const folder = resolve(import.meta.dirname, "../examples/qavvi-capsule-bridge");
const OFFLINE = `--import=data:text/javascript,${encodeURIComponent('globalThis.fetch = async () => { throw new TypeError("offline"); };')}`;
const run = (...args: string[]) =>
  spawnSync(process.execPath, [OFFLINE, "--import=tsx", "agent.ts", ...args], { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH } });

afterEach(() => vi.restoreAllMocks());

describe("examples/qavvi-capsule-bridge, npm run agent", () => {
  it("--check fails without a real review, and stops before the wallet", () => {
    const { status, stdout, stderr } = run("--check");
    expect(stderr).toBe("The review didn't pass: review_failed. Nothing was signed or sent\n");
    expect([status, stdout]).toEqual([1, ""]);
  });

  it("has no default URL", () => {
    const { status, stderr } = run();
    expect(stderr).toContain("Usage: npm run agent -- <url>");
    expect(status).toBe(1);
  });

  it("the sample's wallet never signs, even after a review that passed", async () => {
    const { url, fetch, mainnet, walletAsked } = samplePayment();
    let reviews = 0;
    const tool = createPq402Tool({
      allowedOrigins: [new URL(url).origin], maxPerCall: 0n, budget: 0n, fetch,
      mainnet: { ...mainnet, review: ({ challenge }) => ((reviews += 1), { evidence: { challenge } }) },
    });
    expect(await tool.execute({ url, method: "GET" })).toMatchObject({ ok: false, error: { code: "payment_not_made" }, payment: null });
    expect([reviews, walletAsked()]).toEqual([1, true]);
    await expect(fetch!(url, { method: "POST", body: "{}" })).rejects.toThrow("must never get a payment");
  });

  it("hears the abort of createPq402Fetch after memory was cleaned up", () => {
    // Optimized code drops what it no longer needs, so a missing reference shows on every run.
    const flags = ["--expose-gc", "--always-turbofan", "--import=tsx"];
    const { stdout, stderr } = spawnSync(process.execPath, [...flags, resolve(import.meta.dirname, "abort-after-gc.ts")], { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH } });
    expect([stdout, stderr]).toEqual(["review_failed AbortError\nreview_failed AbortError\n", ""]);
  });

  it("tells you not to pay again for every payment that was sent, whatever the answer", () => {
    const error = vi.spyOn(console, "error").mockReturnValue();
    for (const paid of ["unknown", "yes"] as const) warnIfSent({ transaction: "abc", paid });
    expect(error.mock.calls).toEqual([
      ["Don't pay again. It may have been paid: look up the transaction abc first."],
      ["Don't pay again. It was paid with the transaction abc."],
    ]);
    warnIfSent(null);
    expect(error).toHaveBeenCalledTimes(2);
  });

  it("saves a payment with its receipt, and prints it if that fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "pq402-"));
    const before = process.cwd();
    const [log, error] = [vi.spyOn(console, "log").mockReturnValue(), vi.spyOn(console, "error").mockReturnValue()];
    const payment = { transaction: "abc", paid: "unknown", receipt: { fields: { amount: "1" } } } as unknown as AgentPayment;
    process.chdir(dir);
    savePayment(payment);
    savePayment({ ...payment, transaction: "no-folder/abc" });
    // It doesn't overwrite a file, and doesn't follow a link.
    writeFileSync("mine.txt", "mine");
    symlinkSync("mine.txt", "payment-link.json");
    for (const transaction of ["abc", "link"]) savePayment({ ...payment, transaction, paid: "yes" });
    process.chdir(before);
    expect(readFileSync(join(dir, "mine.txt"), "utf8")).toBe("mine");
    const file = join(dir, "payment-abc.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(payment);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(log).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledTimes(3);
    for (const [text] of error.mock.calls) expect(text).toContain('"amount": "1"');
  });
});
