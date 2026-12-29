import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  base58Encode,
  base64ToBytes,
  bytesToBase64,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  findTypedSignerAddress,
  HEADER_WEBHOOK_SIGNATURE,
  HOSTED_RECEIPT_KEY,
  mainnetWalletFromSecretKey,
  NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE,
  orderDigest,
  receiptKeyFingerprint,
  signDeliveryReceipt,
  signSessionStatement,
  signSettlementWebhook,
  splitAmounts,
  verifyReceipt,
  type CheckoutOrder,
  type CheckoutReceipt,
  type DeliveryReceiptFields,
  type SignedDeliveryReceipt,
  type VerifyReceiptOptions,
} from "../src/index.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const key = deriveMlDsa65Keypair(fill(2));
const trustedKeys = key.publicKey;
const [seller, partner] = [31, 32].map((n) => mainnetWalletFromSecretKey(fill(n)).address) as [string, string];
const payer = findTypedSignerAddress(deriveMlDsa44Keypair(fill(5)).publicKey).addressBase58;
const fields: DeliveryReceiptFields = {
  mode: NETWORK_EDGENET_PQ, network: NETWORK_EDGENET_PQ, transaction: "ab".repeat(32), payer, payTo: seller, amount: "1000", asset: "SOL",
  resource: "https://shop.test/report", settledAt: "2026-12-26T00:00:00.000Z",
};
const sign = (change: Partial<DeliveryReceiptFields> = {}, signer = key) => signDeliveryReceipt({ ...fields, ...change }, signer, { deterministic: true });
const at = Date.parse(fields.settledAt) + 60_000;
const check = (input: unknown, options: VerifyReceiptOptions = {}) => verifyReceipt(input, { trustedKeys, at, ...options });
const reason = (input: unknown, options?: VerifyReceiptOptions) => {
  const result = check(input, options);
  return result.valid ? "valid" : result.reason;
};
const hosted = readFileSync(new URL("../../mcp/test/hosted-receipt.txt", import.meta.url), "utf8").trim();

// Every test here runs with the network cut off.
const blocked = vi.fn(() => {
  throw new Error("verifyReceipt used the network");
});
beforeEach(() => {
  blocked.mockClear();
  for (const name of ["fetch", "XMLHttpRequest", "WebSocket"]) vi.stubGlobal(name, blocked);
});
afterEach(() => {
  expect(blocked).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("verifyReceipt", () => {
  it("accepts a real receipt of pq402.com by its pinned key, in each form", () => {
    const receipt = decodeHeaderJson<SignedDeliveryReceipt>(hosted);
    for (const input of [hosted, `\n${hosted}\n`, JSON.stringify(receipt), receipt, { ok: true, receipt }, JSON.stringify({ receipt }, null, 2)]) {
      expect(verifyReceipt(input)).toEqual({ valid: true, receipt, signatureValid: true, signerTrusted: true, signer: HOSTED_RECEIPT_KEY });
    }
  });

  it("accepts a real PQ402 Pay receipt, with every line of its order", () => {
    const record = JSON.parse(readFileSync(new URL("./fixtures/hosted-checkout-receipt.json", import.meta.url), "utf8")) as CheckoutReceipt;
    const { checkoutId, payTo } = record.order;
    const required = { checkoutId, payTo, order: record.order, minAmount: 1_000_000, network: NETWORK_EDGENET_PQ, asset: "SOL" };
    expect(verifyReceipt(record, required)).toMatchObject({ valid: true, order: record.order, signer: HOSTED_RECEIPT_KEY });
    const changed = structuredClone(record);
    changed.order.lineItems[0]!.description = "Everything";
    expect(verifyReceipt(changed)).toMatchObject({ valid: false, reason: "order_mismatch", signerTrusted: true });
  });

  it("accepts Edgenet, Bridge and checkout receipts", () => {
    expect(reason(sign())).toBe("valid");
    expect(reason(sign({ mode: NETWORK_MAINNET_BRIDGE, network: NETWORK_MAINNET_BRIDGE, authorizationHash: "cd".repeat(32), qavviCapsuleReview: "ef".repeat(32) }))).toBe("valid");
    // Whatever a later version adds is signed like the rest.
    expect(reason(sign({ laterField: "1" } as object))).toBe("valid");
  });

  it("trusts only the published key by default, or exactly the keys it is given", () => {
    const receipt = sign();
    const own = { signatureValid: true, signerTrusted: false, signer: receiptKeyFingerprint(key.publicKey) };
    expect(verifyReceipt(receipt)).toEqual({ valid: false, reason: "facilitator_key_mismatch", ...own });
    const other = deriveMlDsa65Keypair(fill(3)).publicKey;
    expect(reason(receipt, { trustedKeys: other })).toBe("facilitator_key_mismatch");
    for (const trusted of [bytesToBase64(key.publicKey), receiptKeyFingerprint(key.publicKey), [other, key.publicKey], [HOSTED_RECEIPT_KEY, own.signer]]) {
      expect(reason(receipt, { trustedKeys: trusted })).toBe("valid");
    }
    expect(reason(hosted)).toBe("facilitator_key_mismatch");
  });

  it.each(Object.keys(fields) as Array<keyof DeliveryReceiptFields>)("refuses a changed %s", (name) => {
    const receipt = sign();
    receipt.fields = { ...receipt.fields, [name]: name === "amount" ? "9000" : `${receipt.fields[name] as string}x` };
    expect(check(receipt)).toMatchObject({ valid: false, reason: "invalid_receipt_signature", signatureValid: false, signerTrusted: false });
  });

  it("refuses an added or missing field, another key, and another hash", () => {
    const receipt = sign();
    expect(reason({ ...receipt, fields: { ...receipt.fields, order: "00".repeat(32) } })).toBe("invalid_receipt_signature");
    expect(reason({ ...receipt, fields: { ...receipt.fields, payer: undefined } })).toBe("invalid_receipt");
    // The trusted key next to somebody else's signature.
    expect(reason({ ...sign({}, deriveMlDsa65Keypair(fill(3))), publicKey: receipt.publicKey })).toBe("invalid_receipt_signature");
    expect(check({ ...receipt, hash: "0".repeat(64) })).toMatchObject({ reason: "receipt_hash_mismatch", signatureValid: true, signerTrusted: false });
    expect(reason({ id: "an ID of another kind", order: "A-1", receipt })).toBe("valid");
  });

  it("refuses other messages that the same key signs", () => {
    const statement = signSessionStatement(
      { network: NETWORK_EDGENET_PQ, sessionId: "ab".repeat(32), facilitator: seller, payer, cap: "1", calls: 0, spent: "0", refunded: "1", depositTransaction: "ab".repeat(32), refundTransaction: null, finalVoucherHash: null, closedAt: fields.settledAt },
      key,
    );
    expect(reason({ ...statement, hash: "ab".repeat(32) })).toBe("invalid_receipt");
    // Its signature over a statement, next to the fields of a receipt.
    expect(reason({ ...sign(), signature: statement.signature })).toBe("invalid_receipt_signature");
    const webhook = signSettlementWebhook({ body: JSON.stringify(fields), secretKey: key.secretKey });
    const signature = webhook.headers[HEADER_WEBHOOK_SIGNATURE]!.slice("v1=".length);
    expect(reason({ ...sign(), signature })).toBe("invalid_receipt_signature");
  });

  it("refuses a name that comes twice, however it is written, and ignores what isn't signed", () => {
    const receipt = sign();
    const json = JSON.stringify(receipt);
    expect(reason(json.replace('"amount":"1000"', '"amount":"9000","amount":"1000"'))).toBe("invalid_receipt");
    expect(reason(json.replace('"amount":"1000"', '"\\u0061mount":"9000","amount":"1000"'))).toBe("invalid_receipt");
    expect(reason(json.replace('{"fields"', '{"hash":"","fields"'))).toBe("invalid_receipt");
    // The same name in different objects, and quotes and braces in text, are fine.
    expect(reason(`{"receipt":${json},"hash":"x","note":"\\"hash\\":{[","list":[{"a":1},{"a":2}]}`)).toBe("valid");
    // The base64 of a header is read with the same care.
    const base64 = (text: string) => bytesToBase64(new TextEncoder().encode(text));
    expect(reason(base64(json))).toBe("valid");
    expect(reason(base64(json.replace('"amount":"1000"', '"amount":"9000","amount":"1000"')))).toBe("invalid_receipt");
    const extra = check({ ...receipt, note: "paid in full" });
    expect(extra.valid && extra.receipt).toEqual(receipt);
  });

  it("isn't fooled by prototypes", () => {
    const receipt = sign();
    const json = JSON.stringify(receipt);
    expect(reason(json.replace('{"fields":{', '{"fields":{"__proto__":{"payTo":"x"},'))).toBe("invalid_receipt_signature");
    expect(reason(json.replace('{"fields"', '{"__proto__":{"receipt":1},"fields"'))).toBe("valid");
    // Inherited values aren't in the signed JSON, so they don't count.
    const rest: Partial<DeliveryReceiptFields> = { ...receipt.fields };
    delete rest.payTo;
    const inherited = Object.assign(Object.create({ payTo: partner }) as object, rest);
    const signedWithout = signDeliveryReceipt(rest as DeliveryReceiptFields, key);
    expect(reason({ ...signedWithout, fields: inherited })).toBe("invalid_receipt");
  });

  it("refuses base64 in any spelling but the standard one", () => {
    const receipt = sign();
    const { signature, publicKey } = receipt;
    const urlSafe = (text: string) => text.replace(/\+/g, "-").replace(/\//g, "_");
    expect(urlSafe(signature)).not.toBe(signature);
    for (const change of [
      { signature: urlSafe(signature) }, { signature: `${signature}\n` }, { signature: `${signature.slice(0, 80)} ${signature.slice(80)}` }, { signature: `${signature}====` },
      { publicKey: publicKey.replace(/=+$/, "") }, { publicKey: ` ${publicKey}` },
    ]) expect(reason({ ...receipt, ...change })).toBe("invalid_receipt");
    expect(base64ToBytes(urlSafe(signature))).toEqual(base64ToBytes(signature));
  });

  it("refuses junk and huge input without throwing", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const deep = `{"fields":${"[".repeat(40_000)}${"]".repeat(40_000)}}`;
    for (const input of [undefined, null, 1, true, 1n, "", "{", "[]", "null", "%%%", [], {}, { fields: {} }, { fields: null }, { receipt: null }, circular, () => 1, deep, encodeHeaderJson("x")]) {
      expect(reason(input)).toBe("invalid_receipt");
    }
    for (const change of [{ amount: "-1" }, { amount: "1e3" }, { amount: "" }, { amount: 1000 }]) expect(reason(sign(change as object))).toBe("invalid_receipt");
    const started = performance.now();
    for (const input of [" x".repeat(5_000_000), { ...sign(), note: "x".repeat(100_000) }, "\"\\".repeat(60_000)]) expect(reason(input)).toBe("receipt_too_large");
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it.each<[string, Partial<DeliveryReceiptFields>, VerifyReceiptOptions, string]>([
    ["network", {}, { network: NETWORK_MAINNET_BRIDGE }, "network_mismatch"],
    ["asset", {}, { asset: "USDC" }, "asset_mismatch"],
    ["recipient", {}, { payTo: partner }, "pay_to_mismatch"],
    ["minimum", {}, { minAmount: 1001n }, "insufficient_amount"],
    ["amount", {}, { amount: "999" }, "amount_mismatch"],
    ["resource", {}, { resource: "https://shop.test/report?x" }, "resource_mismatch"],
    ["one of no resources", {}, { resource: [] }, "resource_mismatch"],
    ["order", {}, { order: "ab".repeat(32), payTo: fields.payTo, minAmount: 1 }, "order_mismatch"],
    ["checkout without its order", {}, { checkoutId: "cs_1", payTo: fields.payTo, minAmount: 1 }, "order_required"],
    ["age", {}, { maxAgeSeconds: 59 }, "receipt_too_old"],
    ["a time that can't be read", { settledAt: "soon" }, { maxAgeSeconds: 59 }, "receipt_too_old"],
    ["a time in the future", { settledAt: "2026-12-27T00:00:00.000Z" }, { maxAgeSeconds: 59 }, "receipt_in_future"],
  ])("refuses another %s", (_, change, options, expected) => {
    expect(reason(sign(change), options)).toBe(expected);
  });

  it("accepts what matches", () => {
    expect(reason(sign(), {
      network: NETWORK_EDGENET_PQ, asset: "SOL", payTo: seller, minAmount: 1000, amount: 1000n, resource: ["https://other.test/", fields.resource], maxAgeSeconds: 60,
    })).toBe("valid");
  });

  it("counts only what the address got from a split payment", () => {
    const splits = splitAmounts("1000", [{ payTo: seller, bps: 100 }, { payTo: partner, bps: 9_900 }]);
    const receipt = sign({ splits });
    // The seller is `payTo` and the total is 1,000, but only 10 of it are theirs.
    expect(reason(receipt, { payTo: seller, minAmount: 1000 })).toBe("insufficient_amount");
    expect(reason(receipt, { payTo: seller, amount: 10 })).toBe("valid");
    expect(reason(receipt, { payTo: partner, minAmount: 990 })).toBe("valid");
    expect(reason(receipt, { payTo: payer })).toBe("pay_to_mismatch");
    expect(reason(receipt, { amount: 1000 })).toBe("valid");
    for (const broken of [null, "x", [null], [{ payTo: seller, amount: "-1" }], [{ payTo: seller }]]) {
      expect(reason(sign({ splits: broken as never }), { payTo: seller })).toBe("pay_to_mismatch");
    }
  });

  it("proves an order that comes with the receipt", () => {
    const order: CheckoutOrder = {
      v: 1, checkoutId: "cs_1111111111111111", mode: "product", merchantName: "Example Shop", title: "Report", invoiceNumber: null,
      lineItems: [{ description: "Report", quantity: 1, unitAmount: "1000" }], subtotal: "1000", discount: "0", total: "1000",
      network: NETWORK_EDGENET_PQ, asset: "SOL", payTo: seller, splits: null, customerCommitment: null, creditSessionId: null,
    };
    const receipt = sign({ order: orderDigest(order) });
    const paid = { payTo: order.payTo, minAmount: order.total };
    const record = { ok: true, id: receipt.hash, order, receipt };
    const result = check(JSON.stringify(record), { order, checkoutId: order.checkoutId, ...paid });
    expect(result).toMatchObject({ valid: true, order });
    expect(reason(receipt, { order: orderDigest(order), ...paid })).toBe("valid");
    expect(reason(record, { checkoutId: "cs_2", ...paid })).toBe("checkout_mismatch");
    expect(reason({ ...record, order: { ...order, title: "Everything" } })).toBe("order_mismatch");
    expect(reason({ ...record, order: { title: "Everything" } })).toBe("invalid_order");
    expect(reason({ ...record, receipt: sign() })).toBe("receipt_hash_mismatch");
    expect(reason({ order, receipt: sign() })).toBe("order_mismatch");
    expect(reason({ order, receipt: sign({ order: orderDigest(order), amount: "999" }) })).toBe("payment_mismatch");
  });

  it("throws on options that would check nothing", () => {
    const receipt = sign();
    for (const options of [
      { payTo: undefined }, { minamount: 1 }, { trustedKeys: [] }, { trustedKeys: "short" }, { trustedKeys: undefined }, { minAmount: "0.1" }, { amount: -1 },
      { maxAgeSeconds: 0 }, { maxAgeSeconds: Number.NaN }, { order: "x" },
    ]) expect(() => check(receipt, options as VerifyReceiptOptions), JSON.stringify(options)).toThrow();
  });

  it("names the payer as base58 of the ML-DSA-44 key", () => {
    expect(base58Encode(findTypedSignerAddress(deriveMlDsa44Keypair(fill(5)).publicKey).address)).toBe(payer);
  });
});
