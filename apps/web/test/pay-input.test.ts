import { orderDigest, splitAmounts, isCheckoutOrder } from "@pq402xyz/sdk";
import { describe, expect, it } from "vitest";
import { checkoutTerms, customerDetails, smallestShares } from "../src/lib/pay-input";
import { buildOrder, discountOf } from "../src/lib/pay-order";
import type { CheckoutRecord } from "../src/lib/pay-records";
import { PayRefusal } from "../src/lib/pay-refusal";
import { MAINNET, partner, PRODUCT, shop, third } from "./pay-helpers";

const code = (run: () => unknown) => { try { run(); return null; } catch (error) { expect(error).toBeInstanceOf(PayRefusal); return (error as PayRefusal).code; } };
const link = (change: object) => code(() => checkoutTerms({ ...PRODUCT, ...change }, "link"));
const session = (change: object) => code(() => checkoutTerms({ ...PRODUCT, ...change }, "session"));
const item = { description: "Widget", quantity: 1, unitAmount: "100" };
const split = (...bps: number[]) => bps.map((share, i) => ({ payTo: [shop, partner, third][i]!, bps: share }));

describe("checkoutTerms", () => {
  it("accepts a plain product and fills in what is absent", () => {
    expect(checkoutTerms(PRODUCT, "link")).toMatchObject({ subtotal: "2000000", splits: null, description: null, promoCodes: [], customerFields: {}, webhookUrl: null, requireQavviCapsule: false, creditLifetimeSeconds: null });
  });
  it.each<[object, string]>([
    [{ mode: "gift" }, "invalid_mode"], [{ mode: undefined }, "invalid_mode"], [{ network: "local-sim" }, "invalid_network"], [{ network: "solana" }, "invalid_network"], [{ asset: "EURC" }, "invalid_asset"], [{ asset: "USDC" }, "invalid_asset"],
    [{ price: "1" }, "unknown_field"], [{ successUrl: "https://example.com" }, "unknown_field"], [{ orderId: "1" }, "unknown_field"], [{ constructor: 1 }, "unknown_field"],
    [{ merchantName: "" }, "invalid_merchantName"], [{ merchantName: "   " }, "invalid_merchantName"], [{ merchantName: "x".repeat(61) }, "invalid_merchantName"], [{ merchantName: 5 }, "invalid_merchantName"], [{ title: "x".repeat(81) }, "invalid_title"], [{ description: "x".repeat(281) }, "invalid_description"],
    [{ title: "a\nb" }, "invalid_title"], [{ title: "a\u0000b" }, "invalid_title"], [{ title: "a\u202Eb" }, "invalid_title"], [{ title: "a\u2066b" }, "invalid_title"], [{ title: "a\u200Bb" }, "invalid_title"], [{ title: "a\uD800b" }, "invalid_title"], [{ title: "a\u{E0041}b" }, "invalid_title"],
    [{ payTo: "abc" }, "invalid_payTo"], [{ payTo: "1".repeat(32) }, "invalid_payTo"], [{ payTo: `${shop}1` }, "invalid_payTo"], [{ payTo: 1 }, "invalid_payTo"], [{ payTo: "0".repeat(44) }, "invalid_payTo"],
    [{ lineItems: [] }, "invalid_lineItems"], [{ lineItems: "x" }, "invalid_lineItems"], [{ lineItems: [null] }, "invalid_lineItems"], [{ lineItems: Array(21).fill(item) }, "invalid_lineItems"], [{ lineItems: [{ ...item, extra: 1 }] }, "unknown_field"],
    [{ lineItems: [{ ...item, quantity: 0 }] }, "invalid_quantity"], [{ lineItems: [{ ...item, quantity: 1.5 }] }, "invalid_quantity"], [{ lineItems: [{ ...item, quantity: "1" }] }, "invalid_quantity"], [{ lineItems: [{ ...item, quantity: -1 }] }, "invalid_quantity"], [{ lineItems: [{ ...item, quantity: 1e9 }] }, "invalid_quantity"],
    [{ lineItems: [{ ...item, unitAmount: 100 }] }, "invalid_unitAmount"], [{ lineItems: [{ ...item, unitAmount: "-1" }] }, "invalid_unitAmount"], [{ lineItems: [{ ...item, unitAmount: "01" }] }, "invalid_unitAmount"], [{ lineItems: [{ ...item, unitAmount: "1.5" }] }, "invalid_unitAmount"], [{ lineItems: [{ ...item, unitAmount: "1e5" }] }, "invalid_unitAmount"],
    [{ lineItems: [{ ...item, unitAmount: "0" }] }, "invalid_lineItems"], [{ lineItems: [{ ...item, quantity: 1_000_000, unitAmount: "1000000000000000" }] }, "invalid_lineItems"], [{ lineItems: [{ ...item, description: "x".repeat(101) }] }, "invalid_description"],
    [{ splits: split(10_000) }, "invalid_splits"], [{ splits: split(5_000, 4_999) }, "invalid_splits"], [{ splits: split(5_000, 5_001) }, "invalid_splits"], [{ splits: [...split(5_000, 3_000, 1_000), { payTo: shop, bps: 1_000 }] }, "invalid_splits"], [{ splits: split(10_000, 0) }, "invalid_splits"],
    [{ splits: [{ payTo: shop, bps: 5_000 }, { payTo: shop, bps: 5_000 }] }, "invalid_splits"], [{ splits: [{ payTo: partner, bps: 5_000 }, { payTo: shop, bps: 5_000 }] }, "invalid_splits"], [{ splits: split(9_999.5, 0.5) }, "invalid_splits"], [{ splits: {} }, "invalid_splits"],
    [{ splits: split(9_999, 1), lineItems: [item] }, "share_too_small"],
    [{ invoiceNumber: "1" }, "invalid_invoiceNumber"], [{ mode: "invoice" }, "invalid_invoiceNumber"], [{ mode: "invoice", invoiceNumber: "x".repeat(41) }, "invalid_invoiceNumber"],
    [{ promoCodes: [{ code: "A", percentBps: 1 }] }, "invalid_promoCodes"], [{ promoCodes: [{ code: "A B C", percentBps: 1 }] }, "invalid_promoCodes"], [{ promoCodes: [{ code: "ABC" }] }, "invalid_promoCodes"], [{ promoCodes: [{ code: "ABC", percentBps: 1, amountOff: "1" }] }, "invalid_promoCodes"],
    [{ promoCodes: [{ code: "ABC", percentBps: 10_000 }] }, "invalid_percentBps"], [{ promoCodes: [{ code: "ABC", percentBps: 0 }] }, "invalid_percentBps"], [{ promoCodes: [{ code: "ABC", amountOff: "2000000" }] }, "invalid_amountOff"], [{ promoCodes: [{ code: "ABC", amountOff: "0" }] }, "invalid_amountOff"],
    [{ promoCodes: [{ code: "abc", percentBps: 1 }, { code: "ABC", percentBps: 2 }] }, "invalid_promoCodes"], [{ promoCodes: Array.from({ length: 21 }, (_, i) => ({ code: `CODE${i}`, percentBps: 1 })) }, "invalid_promoCodes"],
    [{ customerFields: { phone: "optional" } }, "unknown_field"], [{ customerFields: { email: true } }, "invalid_customerFields"], [{ customerFields: [] }, "invalid_customerFields"],
    [{ webhookUrl: "http://example.com" }, "invalid_webhookUrl"], [{ webhookUrl: "https://127.0.0.1" }, "invalid_webhookUrl"], [{ redirectUrl: "javascript:alert(1)" }, "invalid_redirectUrl"], [{ redirectUrl: "https://localhost" }, "invalid_redirectUrl"],
    [{ requireQavviCapsule: true }, "invalid_requireQavviCapsule"], [{ requireQavviCapsule: "yes" }, "invalid_requireQavviCapsule"], [{ creditLifetimeSeconds: 3_600 }, "invalid_creditLifetimeSeconds"],
    [{ mode: "agent-credits", splits: split(5_000, 5_000) }, "invalid_splits"], [{ mode: "agent-credits", promoCodes: [{ code: "ABC", percentBps: 1 }] }, "invalid_promoCodes"], [{ mode: "agent-credits", creditLifetimeSeconds: 60 }, "invalid_creditLifetimeSeconds"],
    [{ ...MAINNET, mode: "agent-credits" }, "invalid_network"], [{ ...MAINNET, payTo: "HbGcjGVCMQyURiMmZ9u8JvLCPnZfjPtFxTxGi8Wf4uPM".replace("H", "1") }, "invalid_payTo"],
  ])("refuses %j", (change, expected) => expect(link(change)).toBe(expected));
  it("takes the fields of a session only for a session", () => {
    expect(session({ successUrl: "https://example.com/ok", cancelUrl: "https://example.com/no" })).toBeNull();
    expect(session({ successUrl: "https://10.0.0.1/" })).toBe("invalid_successUrl");
    expect(session({ cancelUrl: "https://a.local/" })).toBe("invalid_cancelUrl");
    expect(session({ redirectUrl: "https://example.com" })).toBe("unknown_field");
  });
  it("keeps emoji and other scripts", () => { for (const title of ["☕️ コーヒー", "👩‍💻 दर्शन", "Ünïcödé عربى"]) expect(link({ title }), title).toBeNull(); });
  it("accepts Mainnet with a review and USDC", () => expect(link({ ...MAINNET, asset: "USDC", requireQavviCapsule: true })).toBeNull());
  it("checks the smallest share after the largest discount", () => {
    const terms = checkoutTerms({ ...PRODUCT, lineItems: [{ ...item, unitAmount: "10000" }], splits: split(9_990, 10), promoCodes: [{ code: "HALF", percentBps: 5_000 }, { code: "SOME", amountOff: "1000" }] }, "link");
    expect(smallestShares(terms)).toEqual([{ payTo: shop, amount: 4_995n }, { payTo: partner, amount: 5n }]);
    expect(link({ lineItems: [{ ...item, unitAmount: "10000" }], splits: split(9_990, 10), promoCodes: [{ code: "MOST", amountOff: "9001" }] })).toBe("share_too_small");
  });
});

const recordOf = (change: object): CheckoutRecord => ({ v: 1, id: "pl_1111111111111111", kind: "link", account: "a", createdAt: "", expiresAt: null, paused: false, orderId: null, salt: null, live: null, paid: null, replacedBy: null, terms: checkoutTerms({ ...PRODUCT, ...change }, "link") });

describe("prices", () => {
  it.each<[bigint, number, bigint]>([[100n, 1_000, 10n], [99n, 1_000, 9n], [1n, 9_999, 0n], [3n, 3_333, 0n], [10_001n, 5_000, 5_000n], [999_999_999_999_999n, 9_999, 999_899_999_999_999n]])("%i less %i basis points is rounded down to %i off", (subtotal, percentBps, off) => {
    expect(discountOf(subtotal, { code: "X", percentBps })).toBe(off);
    expect(subtotal - off).toBeGreaterThanOrEqual(1n);
  });
  it("divides what is left after the discount, and the first recipient gets the rounding", () => {
    const record = recordOf({ lineItems: [{ ...item, unitAmount: "1001" }], splits: split(3_334, 3_333, 3_333), promoCodes: [{ code: "ONE", amountOff: "1" }] });
    const order = buildOrder(record, { promo: record.terms.promoCodes[0] });
    expect(order).toMatchObject({ subtotal: "1001", discount: "1", total: "1000" });
    expect(order.splits!.map(({ amount }) => amount)).toEqual(["334", "333", "333"]);
    expect(isCheckoutOrder(order)).toBe(true);
  });
  it("never loses or makes a unit in a split", () => {
    for (let i = 0; i < 300; i += 1) {
      const total = BigInt(10_000 + Math.floor(Math.random() * 1e9)), a = 1 + Math.floor(Math.random() * 9_997), b = 1 + Math.floor(Math.random() * (9_998 - a));
      const amounts = splitAmounts(total, split(a, b, 10_000 - a - b)).map(({ amount }) => BigInt(amount));
      expect(amounts.reduce((sum, amount) => sum + amount, 0n)).toBe(total);
      expect(amounts[0]! >= (total * BigInt(a)) / 10_000n).toBe(true);
    }
  });
  it("gives the same digest every time, and another one for any change", () => {
    const record = recordOf({ promoCodes: [{ code: "TEN", percentBps: 1_000 }] });
    const base = orderDigest(buildOrder(record));
    expect(orderDigest(buildOrder(structuredClone(record)))).toBe(base);
    expect(orderDigest(buildOrder(record, { promo: record.terms.promoCodes[0] }))).not.toBe(base);
    expect(orderDigest(buildOrder({ ...record, id: "pl_2222222222222222" }))).not.toBe(base);
    const customer = { details: { email: "a@example.com" }, salt: "0".repeat(64) };
    expect(orderDigest(buildOrder(record, { customer }))).not.toBe(orderDigest(buildOrder(record, { customer: { ...customer, salt: "1".repeat(64) } })));
  });
});

describe("customerDetails", () => {
  const rules = { email: "required", reference: "optional" } as const;
  it("takes what is asked for", () => {
    expect(customerDetails({ email: " a@example.com " }, rules)).toEqual({ email: "a@example.com" });
    expect(customerDetails(undefined, {})).toBeNull();
    expect(customerDetails({ email: "" }, { email: "optional" })).toBeNull();
  });
  it.each<[unknown, string]>([[undefined, "customer_required"], [{}, "customer_required"], [{ reference: "x" }, "customer_required"], [{ email: "a" }, "invalid_email"], [{ email: "a@b" }, "invalid_email"], [{ email: "a@b.c, d@e.f" }, "invalid_email"], [{ email: `${"a".repeat(250)}@b.co` }, "invalid_email"], [{ email: "a@b.co", phone: "1" }, "unknown_field"], [{ email: "a@b.co", reference: "x".repeat(101) }, "invalid_reference"], ["x", "invalid_customer"], [[], "invalid_customer"]])("refuses %j", (value, expected) => expect(code(() => customerDetails(value, rules))).toBe(expected));
  it("refuses what isn't asked for", () => expect(code(() => customerDetails({ reference: "x" }, { email: "optional" }))).toBe("invalid_customer"));
});
