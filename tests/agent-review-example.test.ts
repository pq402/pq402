import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createPq402Tool } from "@pq402xyz/sdk/agents";
import { samplePayment } from "../examples/qavvi-capsule-bridge/check.js";

const folder = resolve(import.meta.dirname, "../examples/qavvi-capsule-bridge");
const OFFLINE = `--import=data:text/javascript,${encodeURIComponent('globalThis.fetch = async () => { throw new TypeError("offline"); };')}`;
const run = (...args: string[]) =>
  spawnSync(process.execPath, [OFFLINE, "--import=tsx", "agent.ts", ...args], { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH } });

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
});
