import { beforeAll, describe, expect, it, vi } from "vitest";
import * as sdk from "@pq402xyz/sdk";
import type { Signed } from "../src/lib/agent-chat-rules";
import { issueBudget, isOwnerSignatureValid } from "../src/lib/agent-policy";
import { newAgent } from "../src/lib/live-payment";
import { authorizationSigned, checkSigned, paymentSigned, receiptSigned } from "../src/lib/quantum-proof";

/** Real keys and signatures. A payment and a receipt from the whole flow are checked in agent-chat-client.test.ts. */
const { agent } = newAgent(sdk), feePayer = newAgent(sdk).agent, key = sdk.generateMlDsa65Keypair();
const steps = {} as Record<Signed["step"] | "authorization", Signed>;
beforeAll(() => {
  const { certificate, signed } = issueBudget(agent, { maxPerRequest: 5_000_000, sessionCap: 10_000_000, lifetimeMs: 60_000, scope: ["mainnet/snapshot"] });
  expect(isOwnerSignatureValid(certificate)).toBe(true);
  expect(signed).toMatchObject({ signature: certificate.signature, publicKey: certificate.fields.ownerPublicKey });
  const { message } = sdk.buildDualSignedPaymentMessage({
    feePayer: feePayer.address, payer: agent.address, payTo: newAgent(sdk).agent.address, lamports: 1n, recentBlockhash: sdk.base58Encode(sdk.randomBytes(32)),
  });
  const wire = sdk.attachSignature(sdk.serializeTransactionV2(message, sdk.unsignedTypedSignatures([feePayer, agent])), 1, agent);
  const fields = { mode: "edgenet", network: sdk.NETWORK_EDGENET_PQ, transaction: "t", payer: "p", payTo: "q", amount: "1", asset: "SOL", resource: "/é", settledAt: new Date().toISOString() };
  Object.assign(steps, { budget: signed, payment: paymentSigned(sdk, wire, agent.publicKey, 1), receipt: receiptSigned(sdk, sdk.signDeliveryReceipt(fields, key)) });
  const authorization = sdk.signBridgeAuthorization({ payTo: "q", amount: "20000", asset: "USDC", resource: "/é", nonce: "n", expiresAt: new Date(Date.now() + 60_000).toISOString() }, key);
  expect(sdk.verifyBridgeAuthorization(authorization).valid).toBe(true);
  steps.authorization = authorizationSigned(sdk, authorization, 1);
});

describe("checkSigned", () => {
  it("accepts each real signature, refuses it after one flipped byte, and changes nothing", async () => {
    for (const signed of Object.values(steps)) {
      const before = structuredClone(signed);
      const whole = await checkSigned(signed);
      expect(whole, signed.step).toEqual({ valid: true, ms: expect.any(Number) });
      expect(whole.ms).toBeGreaterThan(0);
      expect((await checkSigned(signed, true)).valid, signed.step).toBe(false);
      expect((await checkSigned(signed)).valid, signed.step).toBe(true);
      expect(signed).toEqual(before);
    }
    expect(Object.values(steps).map(({ scheme }) => scheme)).toEqual(["ML-DSA-65", "ML-DSA-44", "ML-DSA-65", "ML-DSA-65"]);
  });
  it("doesn't accept one step's signature as another's", async () => {
    expect((await checkSigned({ ...steps.budget, step: "receipt" })).valid).toBe(false);
    expect((await checkSigned({ ...steps.receipt, step: "budget" })).valid).toBe(false);
    expect((await checkSigned({ ...steps.authorization, step: "receipt" })).valid).toBe(false);
    expect((await checkSigned({ ...steps.receipt, step: "payment" })).valid).toBe(false);
    expect((await checkSigned({ ...steps.authorization, scheme: "ML-DSA-44" })).valid).toBe(false);
    expect((await checkSigned({ ...steps.payment, scheme: "ML-DSA-65" })).valid).toBe(false);
  });
  it("calls nothing valid when the data can't be read or the check throws", async () => {
    for (const change of [{ publicKey: "%%" }, { signature: "" }, { message: undefined }, { step: "other" }, { publicKey: null }]) {
      expect((await checkSigned({ ...steps.payment, ...change } as Signed)).valid, JSON.stringify(change)).toBe(false);
    }
  });
  it("times the verification and not the loading", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValueOnce(100).mockReturnValueOnce(107);
    expect(await checkSigned(steps.receipt)).toEqual({ valid: true, ms: 7 });
    expect(clock).toHaveBeenCalledTimes(2);
    clock.mockRestore();
  });
});
