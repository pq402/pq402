import { describe, expect, it } from "vitest";
import {
  generateMlDsa65Keypair,
  signBridgeAuthorization,
  signDeliveryReceipt,
  verifyBridgeAuthorization,
  verifyDeliveryReceipt,
} from "../src/index.js";

describe("Mainnet Bridge Mode", () => {
  it("signs and verifies a canonical ML-DSA-65 payment authorization", () => {
    const payer = generateMlDsa65Keypair();
    const auth = signBridgeAuthorization(
      {
        payTo: "PayTo1111111111111111111111111111111111111",
        amount: "1000",
        asset: "SOL",
        resource: "https://pq402.com/api/v1/demo/protected",
        nonce: "nonce-1",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      payer,
      { deterministic: true },
    );
    expect(verifyBridgeAuthorization(auth).valid).toBe(true);

    const tampered = {
      ...auth,
      fields: { ...auth.fields, amount: "9999" },
    };
    expect(verifyBridgeAuthorization(tampered).valid).toBe(false);
  });

  it("signs and verifies an archival delivery receipt", () => {
    const facilitator = generateMlDsa65Keypair();
    const receipt = signDeliveryReceipt(
      {
        mode: "solana-mainnet-bridge",
        network: "solana-mainnet-bridge",
        transaction: "abc",
        payer: "payer",
        payTo: "payto",
        amount: "1000",
        asset: "SOL",
        resource: "/demo",
        settledAt: "2026-12-23T00:00:00.000Z",
      },
      facilitator,
      { deterministic: true },
    );
    expect(verifyDeliveryReceipt(receipt, facilitator.publicKey).valid).toBe(true);
    expect(verifyDeliveryReceipt({ ...receipt, hash: "00" }).valid).toBe(false);
  });
});
