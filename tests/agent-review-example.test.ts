import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPq402Tool, type AgentPayment } from "@pq402xyz/sdk/agents";
import { samplePayment } from "../examples/qavvi-capsule-bridge/check.js";
import { savePayment } from "../examples/qavvi-capsule-bridge/save.js";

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

  it("saves a payment with its receipt, and prints it if that fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "pq402-"));
    const before = process.cwd();
    const [log, error] = [vi.spyOn(console, "log").mockReturnValue(), vi.spyOn(console, "error").mockReturnValue()];
    const payment = { transaction: "abc", paid: "unknown", receipt: { fields: { amount: "1" } } } as unknown as AgentPayment;
    process.chdir(dir);
    savePayment(payment);
    savePayment({ ...payment, transaction: "no-folder/abc" });
    process.chdir(before);
    const file = join(dir, "payment-abc.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(payment);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(log).toHaveBeenCalledOnce();
    expect(error.mock.calls[0]![0]).toContain('"amount": "1"');
  });
});
