import { afterEach, expect, it, vi } from "vitest";
import { payAndRun } from "../src/lib/paid-client";
import { solanaSnapshot } from "../src/lib/paid-endpoints";

afterEach(() => vi.unstubAllGlobals());

it("funds no wallet for a payment flow or transfer method that the SDK doesn't know", async () => {
  const asked: string[] = [];
  let extra = {};
  vi.stubGlobal("fetch", async (path: string) => {
    asked.push(path);
    if (path !== solanaSnapshot.path) return Response.json({ message: "No faucet here" }, { status: 503 });
    return Response.json({ accepts: [{ scheme: "exact", network: "solana-edgenet-pq", amount: solanaSnapshot.lamports, asset: "SOL", payTo: "p", extra: { recentBlockhash: "b", ...extra } }] }, { status: 402 });
  });
  const run = () => payAndRun(solanaSnapshot, {}, false, () => {});
  for (extra of [{ paymentFlow: "escrow" }, { assetTransferMethod: "permit2" }]) await expect(run()).rejects.toThrow("payment flow");
  expect(asked).toEqual([solanaSnapshot.path, solanaSnapshot.path]);
  // With terms that it knows, the wallet comes next.
  extra = { paymentFlow: "upfront" };
  await expect(run()).rejects.toThrow("No faucet here");
  expect(asked.at(-1)).toBe("/api/v1/demo/faucet");
});
