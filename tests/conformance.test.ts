import { ed25519 } from "@noble/curves/ed25519.js";
import { describe, expect, it } from "vitest";
import {
  attachSignature,
  bridgeAuthorizationBytes,
  buildBridgeTransaction,
  base58Encode,
  base64ToBytes,
  buildDualSignedPaymentMessage,
  bytesToBase64,
  bytesToHex,
  canonicalJson,
  computeTransactionId,
  concatBytes,
  customerCommitment,
  deliveryReceiptBytes,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  digestBridgeTransaction,
  hashTransactionMessage,
  hexToBytes,
  orderDigest,
  parseTransactionV2,
  blake3Hash,
  serializeTransactionV2,
  signBridgeAuthorization,
  signDeliveryReceipt,
  sha256Hash,
  signerFromKeypair,
  splitAmounts,
  transactionIndexKey,
  unsignedTypedSignatures,
  verifyDeliveryReceipt,
  verifyReceipt,
  verifyTypedSignature,
  type BridgeAuthorizationFields,
  type CheckoutOrder,
  type DeliveryReceiptFields,
  type FacilitatorRequest,
  type SplitPayment,
  type SplitShare,
  type VerifyReceiptOptions,
} from "@pq402xyz/sdk";
import { checkTransaction, fill, readVectors, sdkAccepts, vectorFacilitator, type WireError } from "./support.js";

interface Account {
  address: string;
  addressHex: string;
  bump: number;
}
interface ValidTransaction {
  name: string;
  feePayerSeed: string;
  payerSeed: string;
  feePayer: Account;
  payer: Account;
  payToHex: string;
  lamports: string;
  recentBlockhashHex: string;
  messageHex: string;
  wireHex: string;
  wireBytes: number;
  transactionId: string;
  indexKey: string;
}
interface InvalidTransaction {
  name: string;
  from?: string;
  patch?: Array<{ offset: number; hex: string }>;
  truncateTo?: number;
  append?: { hex: string; repeat: number };
  wireHex?: string;
  error: WireError;
}

/** Deleting cases, or a loop that skips them, must show up here. */
it("holds the expected number of cases", () => {
  const count = (name: string) =>
    Object.fromEntries(Object.entries(readVectors<Record<string, unknown>>(name)).flatMap(([key, value]) => (Array.isArray(value) ? [[key, value.length]] : [])));
  expect(count("transaction-v2.json")).toEqual({ valid: 3, invalid: 34 });
  expect(count("transaction-id.json")).toEqual({ valid: 3 });
  expect(count("receipt.json")).toEqual({ valid: 5, invalid: 20, requirements: 8 });
  expect(count("facilitator.json")).toEqual({ valid: 4, invalid: 26, replay: 2 });
  expect(count("checkout.json")).toEqual({ splits: 3, orders: 2, commitments: 2, edgenetTransactions: 2, mainnetTransactions: 4, receipts: 2 });
  expect(count("bridge-transaction.json")).toEqual({ valid: 4, invalid: 7 });
});

describe("transaction-v2.json", () => {
  const { valid, invalid } = readVectors<{ valid: ValidTransaction[]; invalid: InvalidTransaction[] }>("transaction-v2.json");

  it.each(valid)("rebuilds $name from its inputs", (v) => {
    const feePayer = signerFromKeypair(deriveMlDsa44Keypair(hexToBytes(v.feePayerSeed)));
    const payer = signerFromKeypair(deriveMlDsa44Keypair(hexToBytes(v.payerSeed)));
    for (const [signer, account] of [[feePayer, v.feePayer], [payer, v.payer]] as const) {
      expect({ address: base58Encode(signer.address), addressHex: bytesToHex(signer.address), bump: signer.bump }).toEqual(account);
    }
    const { message } = buildDualSignedPaymentMessage({
      feePayer: feePayer.address,
      payer: payer.address,
      payTo: hexToBytes(v.payToHex),
      lamports: BigInt(v.lamports),
      recentBlockhash: hexToBytes(v.recentBlockhashHex),
    });
    expect(bytesToHex(message)).toBe(v.messageHex);
    let wire = serializeTransactionV2(message, unsignedTypedSignatures([feePayer, payer]));
    wire = attachSignature(wire, 1, payer, { deterministic: true });
    wire = attachSignature(wire, 0, feePayer, { deterministic: true });
    expect(bytesToHex(wire)).toBe(v.wireHex);
    expect(wire).toHaveLength(v.wireBytes);
    expect(computeTransactionId(wire)).toBe(v.transactionId);
    expect(transactionIndexKey(v.transactionId)).toBe(v.indexKey);
    expect(checkTransaction(wire)).toBeNull();
    expect(sdkAccepts(wire)).toBe(true);
  });

  it.each(invalid)("refuses $name: $error", (v) => {
    const wire = buildInvalid(v);
    expect(checkTransaction(wire)).toBe(v.error);
    // A valid transaction, just not a payment. See the test below.
    if (v.name !== "one-signer") expect(sdkAccepts(wire)).toBe(false);
    if (v.error === "too_large") expect(() => parseTransactionV2(wire)).toThrow("the TxV2 cap is 8192");
  });

  /** So a case can't pass because its patch broke something else. */
  it.each([
    ["claims-one-signer-but-has-two", "Trailing bytes after typed signatures"],
    ["claims-three-signers-but-has-two", "Too few addresses for the header"],
    ["read-only-fee-payer", "Fee payer cannot be readonly"],
    ["too-few-addresses-for-the-header", "Too few addresses for the header"],
    ["unknown-config-bit", "Unknown config bit"],
    ["half-a-priority-fee", "Half a priority fee"],
    ["heap-size-not-a-multiple-of-1024", "Bad heap size"],
    ["address-listed-twice", "An address appears twice"],
    ["program-index-out-of-range", "An account index is out of range"],
    ["account-index-out-of-range", "An account index is out of range"],
    ["thirteen-signers", "Too many signers"],
    ["sixty-five-addresses", "Too many addresses"],
    ["sixty-five-instructions", "Too many instructions"],
  ])("%s is refused by its own rule", (name, message) => {
    expect(() => parseTransactionV2(buildInvalid(invalid.find((v) => v.name === name)!))).toThrow(message);
  });

  it("one-signer is well formed and correctly signed, so only the two-signer rule refuses it", () => {
    const tx = parseTransactionV2(buildInvalid(invalid.find((v) => v.name === "one-signer")!));
    expect(tx.signatures).toHaveLength(1);
    expect(verifyTypedSignature(tx, 0)).toBe(true);
  });

  function buildInvalid(v: InvalidTransaction): Uint8Array {
    if (v.wireHex !== undefined) return hexToBytes(v.wireHex);
    let wire = hexToBytes(valid.find((entry) => entry.name === v.from)!.wireHex);
    for (const { offset, hex } of v.patch ?? []) wire.set(hexToBytes(hex), offset);
    if (v.truncateTo !== undefined) wire = wire.slice(0, v.truncateTo);
    if (v.append) wire = concatBytes(wire, hexToBytes(v.append.hex.repeat(v.append.repeat)));
    return wire;
  }
});

describe("transaction-id.json", () => {
  const { prefixHex, valid } = readVectors<{
    prefixHex: string;
    valid: Array<{ name: string; messageHex: string; transactionId: string; indexKey: string; wireHex: string[] }>;
  }>("transaction-id.json");

  it.each(valid)("derives the ID of $name, whatever the signatures are", (v) => {
    const message = hexToBytes(v.messageHex);
    expect(bytesToHex(blake3Hash(concatBytes(hexToBytes(prefixHex), message)))).toBe(v.transactionId);
    expect(bytesToHex(hashTransactionMessage(message))).toBe(v.transactionId);
    expect(transactionIndexKey(v.transactionId)).toBe(v.indexKey);
    expect(new Set(v.wireHex).size).toBe(v.wireHex.length);
    for (const hex of v.wireHex) {
      const tx = parseTransactionV2(hexToBytes(hex));
      expect(bytesToHex(tx.message)).toBe(v.messageHex);
      expect(tx.signatures.every((_, i) => verifyTypedSignature(tx, i))).toBe(true);
      expect(computeTransactionId(tx.wire)).toBe(v.transactionId);
    }
  });

  it("covers a second signature, a changed message and the live transaction", () => {
    expect(valid[0]!.wireHex).toHaveLength(2);
    expect(new Set(valid.map((v) => v.transactionId)).size).toBe(valid.length);
    // Recorded in docs/edgenet-live-results.md.
    expect(valid[2]!.transactionId).toBe("941da7845a160243b8036109a0ce925b4ead1c72cda742a789a0fee32b60373c");
  });
});

describe("receipt.json", () => {
  interface ReceiptCase {
    name: string;
    fields: DeliveryReceiptFields;
    canonicalJson: string;
    signedBytesHex: string;
    signatureHex: string;
    publicKeyHex: string;
    hash: string;
  }
  type InvalidReceipt = Partial<ReceiptCase> & { name: string; from: string; pinnedPublicKeyHex?: string; reason: string };
  const file = readVectors<{
    keySeedHex: string;
    domainHex: string;
    valid: ReceiptCase[];
    invalid: InvalidReceipt[];
    requirements: Array<{ name: string; from: string; options: VerifyReceiptOptions; reason: string | null }>;
  }>("receipt.json");
  const toBase64 = (hex: string) => bytesToBase64(hexToBytes(hex));
  const verify = (r: ReceiptCase, pinned: string) =>
    verifyDeliveryReceipt(
      { fields: r.fields, signature: toBase64(r.signatureHex), publicKey: toBase64(r.publicKeyHex), hash: r.hash },
      hexToBytes(pinned),
    );

  it.each(file.valid)("signs $name", (v) => {
    const key = deriveMlDsa65Keypair(hexToBytes(file.keySeedHex));
    expect(bytesToHex(key.publicKey)).toBe(v.publicKeyHex);
    expect(canonicalJson(v.fields)).toBe(v.canonicalJson);
    expect(bytesToHex(deliveryReceiptBytes(v.fields))).toBe(v.signedBytesHex);
    expect(v.signedBytesHex).toBe(file.domainHex + bytesToHex(new TextEncoder().encode(v.canonicalJson)));
    expect(signDeliveryReceipt(v.fields, key, { deterministic: true })).toEqual({
      fields: v.fields,
      signature: toBase64(v.signatureHex),
      publicKey: toBase64(v.publicKeyHex),
      hash: v.hash,
    });
    expect(verify(v, v.publicKeyHex)).toEqual({ valid: true });
  });

  it.each(file.invalid)("refuses $name: $reason", (v) => {
    const from = file.valid.find((entry) => entry.name === v.from)!;
    if (v.fields) expect(bytesToHex(deliveryReceiptBytes(v.fields))).toBe(v.signedBytesHex);
    expect(verify({ ...from, ...v }, v.pinnedPublicKeyHex ?? from.publicKeyHex)).toEqual({ valid: false, reason: v.reason });
  });

  it.each(file.requirements)("a genuine receipt, $name: $reason", (v) => {
    const r = file.valid.find((entry) => entry.name === v.from)!;
    const receipt = { fields: r.fields, signature: toBase64(r.signatureHex), publicKey: toBase64(r.publicKeyHex), hash: r.hash };
    expect(verifyReceipt(receipt, { ...v.options, trustedKeys: toBase64(r.publicKeyHex) })).toMatchObject({
      valid: v.reason === null,
      ...(v.reason !== null && { reason: v.reason }),
      signatureValid: true,
      signerTrusted: true,
    });
  });

  it("the receipt signed by another key is genuine in itself, so only pinning catches it", () => {
    const v = file.invalid.find((entry) => entry.name === "signed-by-another-key")!;
    expect(verify({ ...file.valid[0]!, ...v }, v.publicKeyHex!)).toEqual({ valid: true });
  });
});

describe("facilitator.json", () => {
  const { valid, invalid, replay } = readVectors<{
    valid: Array<{ name: string; request: FacilitatorRequest; payer: string; transactionId: string; feeLamports: string }>;
    invalid: Array<{ name: string; request: FacilitatorRequest; reason: string }>;
    replay: Array<{ name: string; first: string; request: FacilitatorRequest; reason: string }>;
  }>("facilitator.json");

  it.each(valid)("verifies and settles $name", async (v) => {
    const { facilitator, chain } = vectorFacilitator();
    expect(await facilitator.verify(v.request)).toEqual({
      isValid: true,
      payer: v.payer,
      extra: { transactionId: v.transactionId, feeLamports: v.feeLamports },
    });
    const settled = await facilitator.settle(v.request);
    expect(settled).toMatchObject({ success: true, payer: v.payer, transaction: v.transactionId });
    expect(verifyDeliveryReceipt(settled.receipt!, facilitator.keys.mldsa65.publicKey)).toEqual({ valid: true });
    expect(chain.sent).toHaveLength(1);
    expect(checkTransaction(chain.sent[0]!)).toBeNull();
  });

  it.each(invalid)("refuses $name: $reason", async (v) => {
    const { facilitator, chain } = vectorFacilitator();
    expect(await facilitator.verify(v.request)).toMatchObject({ isValid: false, invalidReason: v.reason });
    expect(await facilitator.settle(v.request)).toMatchObject({ success: false, errorReason: v.reason });
    expect(chain.sent).toHaveLength(0);
  });

  it.each(replay)("refuses $name: $reason", async (v) => {
    const { facilitator, chain } = vectorFacilitator();
    const first = valid.find((entry) => entry.name === v.first)!;
    expect((await facilitator.settle(first.request)).success).toBe(true);
    expect(await facilitator.verify(v.request)).toMatchObject({ isValid: true });
    const refused = { success: false, errorReason: v.reason, transaction: first.transactionId };
    expect(await facilitator.settle(v.request)).toMatchObject(refused);
    // After a restart the record is gone, but the chain still knows the payment.
    expect(await vectorFacilitator(chain).facilitator.settle(v.request)).toMatchObject(refused);
    expect(chain.sent).toHaveLength(1);
  });

  it("settles one of several simultaneous requests for the same payment", async () => {
    const { facilitator, chain } = vectorFacilitator();
    const { request } = valid[0]!;
    const results = await Promise.all([request, request, ...replay.map((v) => v.request)].map((r) => facilitator.settle(r)));
    expect(results.map((r) => r.errorReason ?? "settled").sort()).toEqual(["settled", ...Array<string>(3).fill("transaction_replayed")]);
    expect(chain.sent).toHaveLength(1);
  });

  it("the Ed25519 case carries a signature that Ed25519 itself accepts", () => {
    const { request } = invalid.find((v) => v.name === "ed25519-payer-with-a-valid-signature")!;
    const tx = parseTransactionV2(base64ToBytes((request.paymentPayload.payload as { transaction: string }).transaction));
    expect(bytesToHex(tx.addresses[1]!)).toBe(bytesToHex(ed25519.getPublicKey(fill(13))));
    expect(ed25519.verify(tx.signatures[1]!.signature, tx.message, tx.addresses[1]!)).toBe(true);
  });
});

describe("bridge-transaction.json", () => {
  const { domainHex, authorizationKeySeedHex, valid, invalid } = readVectors<{
    domainHex: string;
    authorizationKeySeedHex: string;
    valid: Array<{
      name: string;
      authorization: { fields: BridgeAuthorizationFields; canonicalJson: string; signatureHex: string; hash: string };
      messageHex: string;
      slotOffset: number;
      transactionDigest: string;
      messageSha256: string;
      messageBlake3: string;
    }>;
    invalid: Array<{ name: string; messageHex: string }>;
  }>("bridge-transaction.json");
  const unsigned = (messageHex: string) => concatBytes(Uint8Array.of(1), new Uint8Array(64), hexToBytes(messageHex));

  it.each(valid)("digests $name", (v) => {
    const message = hexToBytes(v.messageHex);
    // By the text of the rule, without the SDK's own parser.
    const slot = message.subarray(v.slotOffset, v.slotOffset + 64);
    expect(new TextDecoder().decode(slot)).toBe(v.authorization.hash);
    const open = message.slice().fill(0x30, v.slotOffset, v.slotOffset + 64);
    expect(bytesToHex(sha256Hash(concatBytes(hexToBytes(domainHex), open)))).toBe(v.transactionDigest);
    expect(digestBridgeTransaction(unsigned(v.messageHex))).toEqual({
      transactionDigest: v.transactionDigest, authorizationHash: v.authorization.hash, messageSha256: bytesToHex(sha256Hash(message)), messageBlake3: v.messageBlake3,
    });
    expect(bytesToHex(sha256Hash(message))).toBe(v.messageSha256);
  });

  it.each(valid)("signs the authorization that names $name", ({ authorization: v, transactionDigest }) => {
    expect(v.fields.transactionDigest).toBe(transactionDigest);
    expect(canonicalJson(v.fields)).toBe(v.canonicalJson);
    const signed = signBridgeAuthorization(v.fields, deriveMlDsa65Keypair(hexToBytes(authorizationKeySeedHex)), { deterministic: true });
    expect(signed).toMatchObject({ fields: v.fields, hash: v.hash, signature: bytesToBase64(hexToBytes(v.signatureHex)) });
  });

  it.each(invalid)("finds no digest for $name", ({ messageHex }) => {
    expect(() => digestBridgeTransaction(unsigned(messageHex))).toThrow();
  });
});

describe("checkout.json", () => {
  type Named<T> = Array<T & { name: string }>;
  const file = readVectors<{
    orderDomainHex: string;
    customerDomainHex: string;
    splits: Named<{ total: string; shares: SplitShare[]; splits: SplitPayment[] }>;
    orders: Named<{ order: CheckoutOrder; canonicalJson: string; digest: string }>;
    commitments: Named<{ saltHex: string; details: { email?: string; reference?: string; orderId?: string }; canonicalJson: string; commitment: string }>;
    edgenetTransactions: Named<{
      recipients: Array<{ addressHex: string; lamports: string }>;
      recentBlockhashHex: string;
      messageHex: string;
      wireHex: string;
      transactionId: string;
    }>;
    mainnetTransactions: Named<{
      payer: string;
      payTo: string;
      asset: string;
      amount: string;
      authorizationHash: string;
      splits?: SplitPayment[];
      reference?: string;
      transactionHex: string;
    }>;
    authorization: { fields: BridgeAuthorizationFields; canonicalJson: string; signedBytesHex: string; signatureHex: string; hash: string };
    receipts: Named<{ fields: DeliveryReceiptFields; canonicalJson: string; signedBytesHex: string; signatureHex: string; publicKeyHex: string; hash: string }>;
  }>("checkout.json");
  const sha256 = (domainHex: string, ...parts: Uint8Array[]) => bytesToHex(sha256Hash(concatBytes(hexToBytes(domainHex), ...parts)));
  const text = (value: string) => new TextEncoder().encode(value);

  it.each(file.splits)("divides $name", (v) => {
    expect(splitAmounts(v.total, v.shares)).toEqual(v.splits);
    expect(v.splits.reduce((sum, item) => sum + BigInt(item.amount), 0n)).toBe(BigInt(v.total));
  });

  it.each(file.orders)("digests the order $name", (v) => {
    expect(canonicalJson(v.order)).toBe(v.canonicalJson);
    expect(sha256(file.orderDomainHex, text(v.canonicalJson))).toBe(v.digest);
    expect(orderDigest(v.order)).toBe(v.digest);
  });

  it.each(file.commitments)("commits to $name", (v) => {
    expect(canonicalJson(v.details)).toBe(v.canonicalJson);
    expect(sha256(file.customerDomainHex, hexToBytes(v.saltHex), text(v.canonicalJson))).toBe(v.commitment);
    expect(customerCommitment(v.details, v.saltHex)).toBe(v.commitment);
  });

  it.each(file.edgenetTransactions)("builds the Edgenet transaction for $name", (v) => {
    const wire = hexToBytes(v.wireHex);
    const { addresses } = parseTransactionV2(wire);
    const splits = v.recipients.map((item) => ({ payTo: hexToBytes(item.addressHex), lamports: BigInt(item.lamports) }));
    const { message } = buildDualSignedPaymentMessage({
      feePayer: addresses[0]!,
      payer: addresses[1]!,
      payTo: splits[0]!.payTo,
      lamports: splits.reduce((sum, item) => sum + item.lamports, 0n),
      splits,
      recentBlockhash: hexToBytes(v.recentBlockhashHex),
    });
    expect(bytesToHex(message)).toBe(v.messageHex);
    expect(checkTransaction(wire)).toBeNull();
    expect(computeTransactionId(wire)).toBe(v.transactionId);
  });

  it.each(file.mainnetTransactions)("builds the Mainnet transaction $name", ({ name: _, transactionHex, amount, ...v }) => {
    expect(bytesToHex(buildBridgeTransaction({ ...v, amount: BigInt(amount), recentBlockhash: base58Encode(fill(8)) }))).toBe(transactionHex);
  });

  it("signs an authorization with a split and an order", () => {
    const v = file.authorization;
    expect(canonicalJson(v.fields)).toBe(v.canonicalJson);
    expect(bytesToHex(bridgeAuthorizationBytes(v.fields))).toBe(v.signedBytesHex);
    const signed = signBridgeAuthorization(v.fields, deriveMlDsa65Keypair(fill(11)), { deterministic: true });
    expect(signed).toMatchObject({ fields: v.fields, hash: v.hash, signature: bytesToBase64(hexToBytes(v.signatureHex)) });
  });

  it.each(file.receipts)("signs a receipt with an $name", (v) => {
    expect(bytesToHex(deliveryReceiptBytes(v.fields))).toBe(v.signedBytesHex);
    const signed = signDeliveryReceipt(v.fields, deriveMlDsa65Keypair(fill(3)), { deterministic: true });
    expect(signed).toEqual({ fields: v.fields, signature: bytesToBase64(hexToBytes(v.signatureHex)), publicKey: bytesToBase64(hexToBytes(v.publicKeyHex)), hash: v.hash });
    expect(verifyDeliveryReceipt(signed, hexToBytes(v.publicKeyHex))).toEqual({ valid: true });
  });
});
