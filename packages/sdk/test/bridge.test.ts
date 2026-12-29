import { describe, expect, it } from "vitest";
import {
  blake3Hash,
  bridgeAuthorizationBytes,
  bytesToBase64,
  bytesToHex,
  generateMlDsa65Keypair,
  signBridgeAuthorization,
  signDeliveryReceipt,
  signMlDsa65,
  verifyBridgeAuthorization,
  verifyDeliveryReceipt,
  type BridgeAuthorizationFields,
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

  describe("expiresAt", () => {
    const payer = generateMlDsa65Keypair();
    const fields = { payTo: "p", amount: "1", asset: "SOL", resource: "https://shop.test/", nonce: "n" };
    const at = Date.parse("2026-12-26T14:00:00Z");
    /** As another client could sign it. */
    const signed = (expiresAt: unknown) => {
      const auth = signBridgeAuthorization({ ...fields, expiresAt: "2099-01-01T00:00:00Z" }, payer);
      const changed = { ...auth.fields, expiresAt } as BridgeAuthorizationFields;
      const message = bridgeAuthorizationBytes(changed);
      return { ...auth, fields: changed, hash: bytesToHex(blake3Hash(message)), signature: bytesToBase64(signMlDsa65(message, payer.secretKey, { context: new TextEncoder().encode("pq402-mainnet-bridge") })) };
    };

    it.each([
      "2026-12-26T14:00:01.000Z", "2026-12-26T14:01Z", "2026-12-26T14:00:00.123456789Z", "2026-12-26T15:00:01.5+01:00",
      "2026-12-26T06:00:01-08:00", "2026-12-26T06:00:01-0800", "2026-12-26 14:00:01+00:00", "2026-12-26t14:00:01z", "2028-02-29T00:00:00Z",
    ])("takes %s", (expiresAt) => {
      expect(verifyBridgeAuthorization(signBridgeAuthorization({ ...fields, expiresAt }, payer), { at })).toEqual({ valid: true });
      expect(verifyBridgeAuthorization(signed(expiresAt), { at: Date.parse(expiresAt) }).reason).toBe("authorization_expired");
    });

    // Without a zone, each server would read its own time. Date.parse takes the first six, and moves two of them to March.
    it.each(["2099-12-26T12:00:00", "2099-12-26T12:00:00.000", "2099-12-26", "2099-02-30T00:00:00.000Z", "2099-02-29T00:00:00+00:00", "Dec 26 2099", "soon", "", null, 4_102_444_800_000, ["2099-12-26T12:00:00Z"]])(
      "neither signs nor accepts %j before a transfer",
      (expiresAt) => {
        expect(() => signBridgeAuthorization({ ...fields, expiresAt: expiresAt as string }, payer)).toThrow("expiresAt must be");
        expect(verifyBridgeAuthorization(signed(expiresAt))).toEqual({ valid: false, reason: "authorization_expired" });
        // With `at`, the transfer may have been sent already, so any date that can be read counts.
        const read = Date.parse(expiresAt as string);
        for (const moment of [0, at]) expect(verifyBridgeAuthorization(signed(expiresAt), { at: moment }).valid).toBe(read > moment);
      },
    );
  });

  it.each([{ amount: 1000 }, { amount: ["1000"] }, { resource: undefined }, { resource: null }, { resource: 7 }])("doesn't sign %j", (odd) => {
    const fields = { payTo: "p", amount: "1000", asset: "SOL", resource: "https://shop.test/", nonce: "n", expiresAt: "2099-01-01T00:00:00Z", ...odd } as unknown as Parameters<typeof signBridgeAuthorization>[0];
    expect(() => signBridgeAuthorization(fields, generateMlDsa65Keypair())).toThrow("amount and resource must be strings");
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
