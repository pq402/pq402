import { describe, expect, it } from "vitest";
import {
  bytesToBase64,
  deriveMlDsa65Keypair,
  generateMerchantToken,
  isMerchantToken,
  mainnetWalletFromSecretKey,
  NETWORK_MAINNET_BRIDGE,
  orderDigest,
  signDeliveryReceipt,
  splitAmounts,
  verifyCheckoutReceipt,
  type CheckoutOrder,
  type DeliveryReceiptFields,
} from "../src/index.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const key = deriveMlDsa65Keypair(fill(2));
const [seller, partner] = [31, 32].map((n) => mainnetWalletFromSecretKey(fill(n)).address) as [string, string];
const splits = splitAmounts("1000", [{ payTo: seller, bps: 9_000 }, { payTo: partner, bps: 1_000 }]);
const order: CheckoutOrder = {
  v: 1, checkoutId: "cs_1111111111111111", mode: "product", merchantName: "Example Shop", title: "Report", invoiceNumber: null,
  lineItems: [{ description: "Report", quantity: 1, unitAmount: "1000" }], subtotal: "1000", discount: "0", total: "1000",
  network: NETWORK_MAINNET_BRIDGE, asset: "USDC", payTo: seller, splits, customerCommitment: null, creditSessionId: null,
};
const fields: DeliveryReceiptFields = {
  mode: NETWORK_MAINNET_BRIDGE, network: NETWORK_MAINNET_BRIDGE, transaction: "t", payer: "p", payTo: seller, amount: "1000", asset: "USDC",
  resource: "https://pq402.com/api/v1/pay/cs_1111111111111111", settledAt: "2026-12-26T00:00:00.000Z", splits, order: orderDigest(order),
};
const check = (change: Partial<DeliveryReceiptFields> = {}, document: unknown = order) =>
  verifyCheckoutReceipt({ order: document, receipt: signDeliveryReceipt({ ...fields, ...change }, key) }, key.publicKey);

describe("verifyCheckoutReceipt", () => {
  it("accepts a receipt for exactly this order, and one that was overpaid", () => {
    expect(check()).toEqual({ valid: true });
    expect(check({ amount: "1001" })).toEqual({ valid: true });
    const receipt = signDeliveryReceipt(fields, key);
    expect(verifyCheckoutReceipt({ order, receipt }, bytesToBase64(key.publicKey))).toEqual({ valid: true });
  });

  it.each([
    ["another order", {}, { ...order, title: "Other" }, "order_mismatch"],
    ["no order in the receipt", { order: undefined }, order, "order_mismatch"],
    ["a malformed order", {}, { ...order, total: "1" }, "invalid_order"],
    ["no order at all", {}, null, "invalid_order"],
    ["a lower amount", { amount: "999" }, order, "payment_mismatch"],
    ["an amount that isn't a number", { amount: "lots" }, order, "payment_mismatch"],
    ["another recipient", { payTo: partner }, order, "payment_mismatch"],
    ["no splits", { splits: undefined }, order, "payment_mismatch"],
    ["another asset", { asset: "SOL" }, order, "payment_mismatch"],
    ["another network", { network: "solana-edgenet-pq" }, order, "payment_mismatch"],
  ] as const)("refuses %s", (_, change, document, reason) => {
    expect(check(change as object, document)).toEqual({ valid: false, reason });
  });

  it("accepts only PQ402's own key unless another one is given", () => {
    const receipt = signDeliveryReceipt(fields, key);
    expect(verifyCheckoutReceipt({ order, receipt })).toEqual({ valid: false, reason: "facilitator_key_mismatch" });
    expect(verifyCheckoutReceipt({ order, receipt }, deriveMlDsa65Keypair(fill(3)).publicKey)).toEqual({ valid: false, reason: "facilitator_key_mismatch" });
    expect(() => verifyCheckoutReceipt({ order, receipt }, "short")).toThrow("publicKey");
  });

  it("refuses junk and edited receipts without throwing", () => {
    const receipt = signDeliveryReceipt(fields, key);
    for (const junk of [null, undefined, 5, "x", {}, { ...receipt, signature: 5 }]) {
      expect(verifyCheckoutReceipt({ order, receipt: junk }, key.publicKey).valid).toBe(false);
    }
    expect(verifyCheckoutReceipt({ order, receipt: { ...receipt, fields: { ...fields, amount: "2000" } } }, key.publicKey)).toMatchObject({ reason: "invalid_receipt_signature" });
  });
});

it("makes merchant tokens that are random and well formed", () => {
  const tokens = Array.from({ length: 50 }, generateMerchantToken);
  expect(new Set(tokens).size).toBe(50);
  expect(tokens.every(isMerchantToken)).toBe(true);
  for (const bad of ["pqm_", `${tokens[0]}=`, tokens[0]!.slice(4), null]) expect(isMerchantToken(bad)).toBe(false);
});
