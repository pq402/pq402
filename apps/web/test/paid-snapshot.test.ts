import { beforeEach, expect, it, vi } from "vitest";
import { NO_EDGENET, resetSnapshot, snapshot } from "../src/lib/paid-snapshot";

/** Mainnet answers. What the test network does is up to each test. */
let edgenet: () => Promise<unknown>;
const mainnet: Record<string, unknown> = {
  getEpochInfo: { absoluteSlot: 1000, blockHeight: 900, epoch: 2, slotIndex: 108, slotsInEpoch: 432 }, getRecentPrioritizationFees: [{ slot: 1, prioritizationFee: 0 }],
};
const healthy: Record<string, unknown> = { getHealth: "ok", getSlot: 7, getVersion: { "solana-core": "5.0.0", "feature-set": 1 } };

beforeEach(() => {
  resetSnapshot();
  vi.useRealTimers();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { method } = JSON.parse(String(init.body)) as { method: string };
    if (method in healthy) await edgenet();
    return Response.json({ jsonrpc: "2.0", id: 1, result: { ...mainnet, ...healthy }[method] });
  });
});
const down = async () => { throw new Error("offline"); };

it("reads both networks when both answer", async () => {
  edgenet = async () => undefined;
  const both = await snapshot({ edgenetOptional: true });
  expect(both).toMatchObject({ mainnet: { slot: 1000 }, edgenet: { slot: 7 } });
  expect(both).not.toHaveProperty("note");
});
it("gives the Mainnet data without the test network only to a buyer who can do without it, and says so", async () => {
  edgenet = down;
  expect(await snapshot({ edgenetOptional: true })).toMatchObject({ mainnet: { slot: 1000 }, edgenet: null, note: NO_EDGENET });
  await expect(snapshot()).rejects.toMatchObject({ code: "edgenet_unavailable" });
});
it("sells no slot of the test network that isn't a whole number", async () => {
  edgenet = async () => undefined;
  healthy.getSlot = -7;
  try {
    expect(await snapshot({ edgenetOptional: true })).toMatchObject({ mainnet: { slot: 1000 }, edgenet: null });
    await expect(snapshot()).rejects.toMatchObject({ code: "edgenet_unavailable" });
  } finally { healthy.getSlot = 7; }
});
it("dates a reading from when it was asked for", async () => {
  vi.useFakeTimers();
  const asked = new Date().toISOString();
  edgenet = () => new Promise((resolve) => { setTimeout(resolve, 3_000); });
  const reading = snapshot();
  await vi.advanceTimersByTimeAsync(3_000);
  expect((await reading).readAt).toBe(asked);
});
it("doesn't wait long for a test network that hangs", async () => {
  vi.useFakeTimers();
  edgenet = () => new Promise(() => undefined);
  const reading = snapshot({ edgenetOptional: true });
  await vi.advanceTimersByTimeAsync(4_000);
  expect(await reading).toMatchObject({ mainnet: { slot: 1000 }, edgenet: null });
});
