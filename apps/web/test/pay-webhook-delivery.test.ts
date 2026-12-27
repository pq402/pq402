import { beforeEach, describe, expect, it, vi } from "vitest";
import { bearer, call, newLink, payWith, resetWorld, signEdgenet } from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
/** What Next.js runs once the answer is sent. */
const afterAnswer = vi.hoisted(() => [] as Array<() => Promise<void>>);
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (work: () => Promise<void>) => { afterAnswer.push(work); } }));
/** DNS that never answers, as slow as an endpoint can be. Everything else about the request is real. */
const lookup = vi.hoisted(() => vi.fn(() => new Promise<never>(() => undefined)));
vi.mock("node:dns/promises", async (original) => ({ ...(await original<object>()), lookup }));

describe("a webhook endpoint that hangs", () => {
  beforeEach(() => { resetWorld(); afterAnswer.length = 0; lookup.mockClear(); });
  it("never holds up the buyer, and is given up after 5 seconds", { timeout: 20_000 }, async () => {
    const { id, token } = await newLink({ webhookUrl: "https://shop.example.com/hook" });
    const paid = await payWith(id, await signEdgenet(id));
    // The buyer has the receipt before anything is sent to the seller's server.
    expect(paid).toMatchObject({ status: 200, receipt: { fields: { transaction: expect.any(String) as string } } });
    expect(lookup).not.toHaveBeenCalled();
    const webhook = async () => ((await call("GET", "/pay/dashboard", undefined, bearer(token))) as unknown as { payments: Array<{ webhook: Record<string, unknown> }> }).payments[0]!.webhook;
    expect(await webhook()).toMatchObject({ status: "pending", attempts: 0 });

    const started = performance.now();
    await Promise.all(afterAnswer.map((work) => work()));
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(performance.now() - started).toBeLessThan(8_000);
    expect(await webhook()).toMatchObject({ status: "failed", attempts: 1, httpStatus: null, problem: "timeout" });
  });
});
