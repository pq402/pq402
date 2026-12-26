import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base64ToBytes, bytesToBase64, deriveMlDsa65Keypair, orderDigest, receiptKeyFingerprint, signDeliveryReceipt, type CheckoutOrder, type CheckoutReceipt, type DeliveryReceiptFields, type MerchantPayment } from "@pq402xyz/sdk";
import { csvCell } from "@/lib/check-export";
import { exportFileName, paymentsCsv, paymentsJson, type ExportRow } from "@/lib/pay-export";
import { money, plainAmount, transactionLink } from "@/lib/pay-money";
import { checkCheckoutReceipt } from "@/lib/pay-receipt-check";
import { parseReceiptInput } from "@/lib/receipt-link";
import { verifyInput } from "@/lib/verify-proof";

const key = deriveMlDsa65Keypair(new Uint8Array(32).fill(9));
const issuerKey = bytesToBase64(key.publicKey);
const A = "4".repeat(44), B = "5".repeat(44);

const order: CheckoutOrder = {
  v: 1, checkoutId: "pl_abcdefghijkmnopq", mode: "invoice", merchantName: "Example Studio", title: "March work", invoiceNumber: "2026-14",
  lineItems: [{ description: "Design", quantity: 3, unitAmount: "1000" }, { description: "Hosting", quantity: 1, unitAmount: "500" }],
  subtotal: "3500", discount: "500", total: "3000", network: "solana-edgenet-pq", asset: "SOL", payTo: A,
  splits: [{ payTo: A, bps: 9000, amount: "2700" }, { payTo: B, bps: 1000, amount: "300" }], customerCommitment: null, creditSessionId: null,
};
function make(changed: Partial<CheckoutOrder> = {}, fields: Partial<DeliveryReceiptFields> = {}): CheckoutReceipt {
  const paid = { ...structuredClone(order), ...changed };
  const receipt = signDeliveryReceipt({
    mode: "solana-edgenet-pq", network: paid.network, transaction: "ab".repeat(32), payer: B, payTo: paid.payTo, amount: paid.total, asset: paid.asset,
    resource: `https://pq402.com/api/v1/pay/${paid.checkoutId}`, settledAt: "2026-12-26T12:00:00.000Z", order: orderDigest(paid), ...(paid.splits && { splits: structuredClone(paid.splits) }), ...fields,
  }, key);
  return { id: receipt.hash, order: paid, receipt };
}
const failed = (data: CheckoutReceipt, options = {}) => checkCheckoutReceipt(data, { issuerKey, ...options }).checks.filter((c) => c.state !== "pass").map((c) => c.id);
const flip = (text: string) => { const bytes = base64ToBytes(text); bytes[100]! ^= 1; return bytesToBase64(bytes); };

const blocked = vi.fn(() => { throw new Error("a receipt check used the network"); });
beforeEach(() => { vi.stubGlobal("fetch", blocked); });
afterEach(() => { expect(blocked).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

describe("the checks on a receipt page", () => {
  it("passes a genuine receipt, with and without splits", () => {
    for (const data of [make(), make({ splits: null })]) {
      const proof = checkCheckoutReceipt(data, { issuerKey, id: data.id });
      expect(proof).toMatchObject({ status: "genuine", fingerprint: receiptKeyFingerprint(issuerKey) });
      expect(proof.checks.map((c) => c.state)).toEqual(["pass", "pass", "pass", "pass", "pass"]);
    }
  });
  it.each([
    ["a line's text", (o: CheckoutOrder) => { o.lineItems[0]!.description = "Something else"; }],
    ["the seller", (o: CheckoutOrder) => { o.merchantName = "Another seller"; }],
    ["the title", (o: CheckoutOrder) => { o.title = "April work"; }],
    ["the invoice number", (o: CheckoutOrder) => { o.invoiceNumber = null; }],
    ["an extra field", (o: CheckoutOrder) => { (o as unknown as Record<string, unknown>).note = "paid twice"; }],
  ])("fails the order when %s is changed", (_, change) => {
    const data = make();
    change(data.order);
    expect(checkCheckoutReceipt(data, { issuerKey }).status).toBe("invalid");
    expect(failed(data)).toEqual(["order"]);
  });
  it.each([
    ["a price", (o: CheckoutOrder) => { o.lineItems[0]!.unitAmount = "1"; }],
    ["a quantity", (o: CheckoutOrder) => { o.lineItems[0]!.quantity = 4; }],
    ["the discount", (o: CheckoutOrder) => { o.discount = "0"; }],
    ["the total", (o: CheckoutOrder) => { o.total = "3500"; }],
    ["a removed line", (o: CheckoutOrder) => { o.lineItems.pop(); }],
    ["a split", (o: CheckoutOrder) => { o.splits![1]!.payTo = A; }],
    ["the recipient", (o: CheckoutOrder) => { o.payTo = B; }],
  ])("fails the order and the amounts when %s is changed", (_, change) => {
    const data = make();
    change(data.order);
    expect(failed(data)).toEqual(["order", "amounts"]);
  });
  it.each(["transaction", "payer", "payTo", "amount", "asset", "network", "settledAt", "order"] as const)("fails the signature when the signed %s is changed", (field) => {
    const data = make();
    data.receipt.fields[field] = `${data.receipt.fields[field]}1`;
    expect(failed(data)).toEqual(expect.arrayContaining(["signature", "hash", "signer"]));
    expect(checkCheckoutReceipt(data, { issuerKey }).status).toBe("invalid");
  });
  it("fails a changed signature, key, hash or ID", () => {
    const change = (receipt: Partial<CheckoutReceipt["receipt"]>) => { const data = make(); return { ...data, receipt: { ...data.receipt, ...receipt } }; };
    expect(failed(change({ signature: flip(make().receipt.signature) }))).toContain("signature");
    expect(failed(change({ publicKey: flip(issuerKey) }))).toContain("signature");
    expect(failed(change({ hash: "0".repeat(64) }))).toEqual(["hash", "signer"]);
    expect(failed({ ...make(), id: "0".repeat(64) })).toEqual(["hash"]);
    expect(failed(make(), { id: "0".repeat(64) })).toEqual(["hash"]);
  });
  it("fails a receipt that was signed without an order, or for another amount or split", () => {
    expect(failed(make({}, { order: undefined }))).toEqual(["order"]);
    expect(failed(make({}, { amount: "2999" }))).toEqual(["amounts"]);
    expect(failed(make({}, { splits: undefined }))).toEqual(["amounts"]);
  });
  it("names a local server's key without passing it, and refuses any other", () => {
    const local = checkCheckoutReceipt(make(), { localKey: issuerKey });
    expect(local.status).toBe("local");
    expect(local.checks.find((c) => c.id === "signer")!.state).toBe("note");
    expect(checkCheckoutReceipt(make()).status).toBe("foreign");
    expect(checkCheckoutReceipt(make(), { localKey: "junk" }).status).toBe("foreign");
    const tampered = make();
    tampered.order.title = "x";
    expect(checkCheckoutReceipt(tampered, { localKey: issuerKey }).status).toBe("invalid");
  });
  it("fails damaged data without throwing", () => {
    for (const data of [{ ...make(), order: null }, { ...make(), order: { ...order, lineItems: null } }, { ...make(), receipt: { fields: {}, signature: "", publicKey: "", hash: "" } }]) {
      expect(checkCheckoutReceipt(data as unknown as CheckoutReceipt, { issuerKey }).status).toBe("invalid");
    }
  });
  it("lets /verify check the same file, order included", async () => {
    const text = JSON.stringify(make());
    expect(parseReceiptInput(text).order).toEqual(order);
    expect(await verifyInput(text, { issuerKey })).toMatchObject({ ok: true, status: "genuine", checks: [{}, {}, {}, { label: "Order", state: "pass" }] });
    expect(await verifyInput(text.replace("Hosting", "Nothing"), { issuerKey })).toMatchObject({ ok: false, status: "invalid" });
  });
});

describe("accounting files", () => {
  const payment = (change: Partial<MerchantPayment> = {}): MerchantPayment => ({
    id: make().id, checkoutId: order.checkoutId, settledAt: "2026-12-26T12:00:00.000Z", amount: "3000", asset: "SOL", network: "solana-edgenet-pq", payer: B, transaction: "ab".repeat(32),
    orderId: "1001", customer: { email: "buyer@example.com", salt: "00" }, duplicate: false, webhook: null, ...change,
  });
  const info = { exportedAt: "2026-12-26T12:34:56.000Z", origin: "https://pq402.com" };
  const row = (change: Partial<MerchantPayment> = {}, changed: Partial<CheckoutOrder> = {}): ExportRow => ({ payment: payment(change), proof: { receipt: make(changed), status: "genuine" } });
  /** A plain RFC 4180 reader, so the test doesn't share the writer's idea of quoting. */
  function read(csv: string): string[][] {
    const rows: string[][] = [[]];
    let cell = "", quoted = false;
    for (let i = csv.charCodeAt(0) === 0xfeff ? 1 : 0; i < csv.length; i++) {
      const c = csv[i]!;
      if (quoted) { if (c !== '"') cell += c; else if (csv[i + 1] === '"') { cell += c; i++; } else quoted = false; }
      else if (c === '"') quoted = true;
      else if (c === "," || c === "\r") { rows.at(-1)!.push(cell); cell = ""; }
      else if (c === "\n") rows.push([]);
      else cell += c;
    }
    return rows.slice(0, -1);
  }
  const objects = (csv: string) => { const [head, ...rows] = read(csv); return rows.map((cells) => Object.fromEntries(head!.map((name, i) => [name, cells[i]!]))); };

  it("holds a proof in each row that can be checked from the file alone", () => {
    const [line] = objects(paymentsCsv([row()], info));
    expect(line).toMatchObject({ amount: "0.000003", amount_smallest_unit: "3000", discount: "0.0000005", duplicate: "no", order_id: "1001", proof_check: "valid, signed by PQ402", receipt_url: `https://pq402.com/receipt/${make().id}` });
    const receipt = { fields: JSON.parse(line!.proof_signed_fields!) as DeliveryReceiptFields, signature: line!.proof_signature!.replace(/^base64:/, ""), publicKey: line!.proof_public_key!.replace(/^base64:/, ""), hash: line!.receipt_id! };
    expect(checkCheckoutReceipt({ id: receipt.hash, order, receipt }, { issuerKey }).status).toBe("genuine");
  });
  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "\t=1", "\r=1", "\n=1", " =1", '=HYPERLINK("https://x.example","y")', "＝1"])("makes %j harmless in every cell a stranger can fill", (text) => {
    const csv = paymentsCsv([row({ orderId: text, customer: { email: text, reference: text, salt: "" } }, { title: text, invoiceNumber: text })], info);
    const [line] = objects(csv);
    for (const name of ["order_id", "customer_email", "customer_reference", "title", "invoice_number"]) expect(line![name], name).toBe(`'${text}`);
    for (const cell of Object.values(line!)) expect(cell).not.toMatch(/^[\s\uFEFF]*[=+\-@]/);
  });
  it("quotes commas, quotes and line breaks, so rows stay whole", () => {
    const orderId = 'a,"b"\r\nc;d';
    const lines = objects(paymentsCsv([row({ orderId }), row()], info));
    expect(lines).toHaveLength(2);
    expect(lines[0]!.order_id).toBe(orderId);
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });
  it("says when a receipt is missing or didn't pass, and marks a duplicate", () => {
    const [missing, bad] = objects(paymentsCsv([{ payment: payment({ duplicate: true }), proof: null }, { ...row(), proof: { receipt: make(), status: "invalid" } }], info));
    expect(missing).toMatchObject({ proof_check: "receipt not loaded", proof_signature: "", duplicate: "yes" });
    expect(bad!.proof_check).toBe("not valid");
    expect(JSON.parse(paymentsJson([{ payment: payment(), proof: null }], info)).payments[0]).toMatchObject({ proof: null, proofCheck: "receipt not loaded" });
  });
  it("gives each payment in the JSON file a receipt that /verify takes", async () => {
    const file = JSON.parse(paymentsJson([row()], info)) as { payments: { proof: CheckoutReceipt; amountDecimal: string }[] };
    expect(file.payments[0]!.amountDecimal).toBe("0.000003");
    expect(await verifyInput(JSON.stringify(file.payments[0]!.proof), { issuerKey })).toMatchObject({ ok: true });
  });
  it("names files by time and formats amounts exactly", () => {
    expect(exportFileName(info.exportedAt, "csv")).toBe("pq402-payments-2026-12-26T1234Z.csv");
    expect(plainAmount("9007199254740993000000001", "SOL")).toBe("9007199254740993.000000001");
    expect(money("1250500000", "USDC", "solana-mainnet-bridge")).toBe("1,250.50 USDC");
    expect(money("2100000", "SOL", "solana-edgenet-pq")).toBe("0.0021 Test SOL");
    expect(money("1000000000000", "SOL", "solana-mainnet-bridge")).toBe("1,000 SOL");
  });
  it("links only to well-formed transactions", () => {
    expect(transactionLink("ab".repeat(32), "solana-edgenet-pq")).toBe(`/inspector?tx=${"ab".repeat(32)}`);
    expect(transactionLink("5".repeat(88), "solana-mainnet-bridge")).toBe(`https://solscan.io/tx/${"5".repeat(88)}`);
    expect(transactionLink("../x?y", "solana-mainnet-bridge")).toBeNull();
    expect(transactionLink("5".repeat(88), "elsewhere")).toBeNull();
  });
});
