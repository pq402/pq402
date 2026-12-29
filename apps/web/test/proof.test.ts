import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import * as sdk from "@pq402xyz/sdk";
import { describe, expect, it } from "vitest";
import { changeOneByte, checkPayment } from "@/components/proof/check-payment.mjs";
import { outcome } from "@/components/proof/ProofCheck";
import { COMMAND, facts, FILE, record, SCRIPT, signatures, type ProofRecord } from "@/content/proof";
import { checkSigned } from "@/lib/quantum-proof";

const web = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(web, file), "utf8");
const failed = (changed: ProofRecord) => checkPayment(changed, sdk).filter(({ ok }) => !ok).map(({ id }) => id);
const edited = (edit: (copy: ProofRecord) => void) => { const copy = structuredClone(record); edit(copy); return copy; };
/** Changes JSON that is kept as text, such as an answer's body. */
const inBody = (part: { body: string }, edit: (value: any) => void) => { const value = JSON.parse(part.body); edit(value); part.body = JSON.stringify(value); }; // eslint-disable-line @typescript-eslint/no-explicit-any
const flipBase64 = (text: string, at: number) => { const bytes = sdk.base64ToBytes(text); bytes[at]! ^= 1; return sdk.bytesToBase64(bytes); };
const ALL = ["buyer", "fee-payer", "signers", "id", "terms", "receipt", "receipt-payment", "saved"];

describe("the saved payment", () => {
  it("passes every check", () => {
    expect(checkPayment(record, sdk).map(({ id }) => id)).toEqual(ALL);
    expect(failed(record)).toEqual([]);
  });
  it("fails when the page changes one byte, which is one lamport of the amount", () => {
    const changed = changeOneByte(record, sdk);
    expect(failed(changed)).toEqual(["buyer", "fee-payer", "id", "terms", "receipt-payment", "saved"]);
    const before = sdk.base64ToBytes(record.transaction.wire), after = sdk.base64ToBytes(changed.transaction.wire);
    expect(after.filter((byte, i) => byte !== before[i])).toHaveLength(1);
    expect(sdk.findSystemTransfer(sdk.parseTransactionV2(after))!.lamports).toBe(1_000_001n);
  });
  it("fails for any changed byte of the transaction", () => {
    const { length } = sdk.base64ToBytes(record.transaction.wire);
    for (let at = 0; at < length; at += 97) expect(failed(edited((copy) => { copy.transaction.wire = flipBase64(copy.transaction.wire, at); })), `byte ${at}`).not.toEqual([]);
  });
  it.each<[string, (copy: ProofRecord) => void, string[]]>([
    ["the transaction ID", (c) => { c.transaction.id = "0".repeat(64); }, ["id"]],
    ["the slot", (c) => { c.transaction.slot += 1; }, ["saved"]],
    ["the block time", (c) => { c.transaction.blockTime += 1; }, ["saved"]],
    ["the network", (c) => { c.network.genesisHash = "1".repeat(32); }, ["saved"]],
    ["a listed signature", (c) => { c.signatures[0]!.signature = flipBase64(c.signatures[0]!.signature, 9); }, ["buyer"]],
    ["a listed public key", (c) => { c.signatures[1]!.publicKey = c.signatures[0]!.publicKey; }, ["fee-payer"]],
    ["the listed receipt signature", (c) => { c.signatures[2]!.signature = flipBase64(c.signatures[2]!.signature, 9); }, ["receipt"]],
    ["the price", (c) => inBody(c.terms, (b) => { b.accepts[0].amount = "2000000"; }), ["terms", "receipt-payment"]],
    ["the recipient", (c) => inBody(c.terms, (b) => { b.accepts[0].payTo = facts.buyer; }), ["terms", "receipt-payment"]],
    ["the URL", (c) => inBody(c.terms, (b) => { b.resource.url = "https://pq402.com/other"; }), ["receipt-payment"]],
    ["the receipt's amount", (c) => inBody(c.answer, (b) => { b.receipt.fields.amount = "2000000"; }), ["receipt", "receipt-payment"]],
    ["the receipt's time", (c) => inBody(c.answer, (b) => { b.receipt.fields.settledAt = "2026-12-01T00:00:00.000Z"; }), ["receipt", "receipt-payment"]],
    ["the network's status answer", (c) => inBody(c.rpc[0]!, (b) => { b.result.value[0].confirmationStatus = "processed"; }), ["saved"]],
    ["everything, to nothing", (c) => { for (const key of Object.keys(c)) delete (c as Record<string, unknown>)[key]; }, ALL],
  ])("notices a change to %s", (_, edit, ids) => expect(failed(edited(edit))).toEqual(ids));
  it("doesn't accept a receipt that somebody else signed", () => {
    const keys = sdk.generateMlDsa65Keypair();
    const forged = edited((copy) => {
      inBody(copy.answer, (body) => { body.receipt = sdk.signDeliveryReceipt(body.receipt.fields, keys); });
      const { receipt } = JSON.parse(copy.answer.body);
      Object.assign(copy.signatures[2]!, { publicKey: receipt.publicKey, signature: receipt.signature });
    });
    expect(failed(forged)).toEqual(["receipt", "receipt-payment"]);
  });
  it("holds no secret key and no personal details", () => {
    const text = read(`public${FILE}`);
    expect(text).not.toMatch(/secret|seed|private|@|\/Users\//i);
    // Every long value is a public key, a signature, or a transaction or answer that is known to hold only those.
    expect(Object.keys(record.signatures[0]!)).toEqual(["role", "scheme", "address", "publicKey", "signature"]);
  });
});

describe("the page", () => {
  it("checks each signature by itself, and none survives a changed byte", async () => {
    expect(signatures.map(({ signed }) => signed.scheme)).toEqual(["ML-DSA-44", "ML-DSA-44", "ML-DSA-65"]);
    for (const { signed } of signatures) {
      expect((await checkSigned(signed)).valid).toBe(true);
      expect((await checkSigned(signed, true)).valid).toBe(false);
    }
  });
  it("shows what the file says", () => {
    expect(facts).toMatchObject({ day: "28 December 2026", time: "09:11:48 UTC", amount: "0.001", fee: "0.00001", slot: "2,148,457", resource: { name: "Solana snapshot" } });
  });
  it("words each result as it is", () => {
    const checks = checkPayment(record, sdk);
    expect(outcome({ flip: false, checks })).toBe("All 8 checks passed in this browser.");
    expect(outcome({ flip: true, checks: checkPayment(changeOneByte(record, sdk), sdk) })).toMatch(/^6 of 8 checks failed\. One byte was changed/);
    expect(outcome({ flip: false, checks: checkPayment(changeOneByte(record, sdk), sdk) })).toContain("doesn’t prove the payment");
    expect(outcome({ flip: true, checks })).toContain("Don’t rely on this page");
  });
  it("says what offline checks can't prove, and what settles where", () => {
    const page = read("src/app/proof/page.tsx");
    expect(page).toContain("That the network finalized the payment.");
    expect(page).toContain("Test SOL has no value.");
    // True before and after the network ends, so it can't name a date.
    expect(page).toContain("When it ends, this transaction can no longer be looked up there.");
    expect(page).not.toMatch(/January|2027/);
    expect(page).toContain("Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.");
    expect(page).not.toMatch(/edgenet|testnet|—/i);
  });
});

describe("the download", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [resolve(web, `public${SCRIPT}`), ...args], { encoding: "utf8" });
  it("runs the same checks as the page", () => {
    expect(read(`public${SCRIPT}`)).toContain(read("src/components/proof/check-payment.mjs"));
    const good = run(), bad = run("--change-one-byte");
    expect([good.status, good.stdout]).toEqual([0, expect.stringContaining(`Every check passed for ${facts.transaction}`)]);
    expect([bad.status, bad.stdout.match(/NOT VALID/g)?.length]).toEqual([1, 6]);
  });
  it("installs the SDK version that this repository releases", () => {
    const { version } = JSON.parse(read("../../packages/sdk/package.json")) as { version: string };
    expect(COMMAND).toContain(`@pq402xyz/sdk@${version}\n`);
  });
});
