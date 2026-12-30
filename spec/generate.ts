/**
 * Writes spec/vectors/*.json. Everything is deterministic: fixed seeds, fixed
 * blockhashes, and ML-DSA signing without randomness.
 *
 *   pnpm vectors           write the files
 *   pnpm vectors --check   fail if the files differ from what the code produces
 *
 * Does the same for spec/x402-jws, which has a script of its own.
 */
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import {
  attachSignature,
  blake3Hash,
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
  encodeMlDsaTypedSignature,
  hexToBytes,
  mainnetWalletFromSecretKey,
  NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE,
  orderDigest,
  parseTransactionV2,
  serializeMessageV2,
  serializeTransactionV2,
  signBridgeAuthorization,
  signDeliveryReceipt,
  signerFromKeypair,
  signMlDsa44,
  signMlDsa65,
  signTransactionV2Message,
  splitAmounts,
  transactionIndexKey,
  unsignedTypedSignatures,
  utf8ToBytes,
  type BridgeAuthorizationFields,
  type CheckoutOrder,
  type DeliveryReceiptFields,
  type FacilitatorRequest,
  type TxV2Signer,
  type VerifyReceiptOptions,
} from "@pq402xyz/sdk";
import { run as writeX402Vectors } from "./x402-jws/generate.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const wallet = (n: number) => signerFromKeypair(deriveMlDsa44Keypair(fill(n)));
const U64_MAX = 2n ** 64n - 1n;

/** A valid payment. `payTo` is the facilitator, or a separate address. */
function payment(name: string, options: { payTo?: Uint8Array; lamports: bigint; blockhash: number }) {
  const feePayer = wallet(1);
  const payer = wallet(2);
  const payTo = options.payTo ?? feePayer.address;
  const recentBlockhash = fill(options.blockhash);
  const { message } = buildDualSignedPaymentMessage({
    feePayer: feePayer.address,
    payer: payer.address,
    payTo,
    lamports: options.lamports,
    recentBlockhash,
  });
  let wire = serializeTransactionV2(message, unsignedTypedSignatures([feePayer, payer]));
  wire = attachSignature(wire, 1, payer, { deterministic: true });
  wire = attachSignature(wire, 0, feePayer, { deterministic: true });
  const id = computeTransactionId(wire);
  return {
    name,
    feePayerSeed: bytesToHex(fill(1)),
    payerSeed: bytesToHex(fill(2)),
    feePayer: { address: base58Encode(feePayer.address), addressHex: bytesToHex(feePayer.address), bump: feePayer.bump },
    payer: { address: base58Encode(payer.address), addressHex: bytesToHex(payer.address), bump: payer.bump },
    payToHex: bytesToHex(payTo),
    lamports: options.lamports.toString(),
    recentBlockhashHex: bytesToHex(recentBlockhash),
    messageHex: bytesToHex(message),
    wireHex: bytesToHex(wire),
    wireBytes: wire.length,
    transactionId: id,
    indexKey: transactionIndexKey(id),
  };
}

const valid = [
  payment("facilitator-is-recipient", { lamports: 1_000n, blockhash: 5 }),
  payment("separate-recipient", { payTo: fill(9), lamports: 1_000_000n, blockhash: 6 }),
  payment("largest-amount", { payTo: fill(9), lamports: U64_MAX, blockhash: 7 }),
];

const base = valid[0]!;
const messageLen = base.messageHex.length / 2;
const TYPED = 3734;
/** Offset of a typed signature: scheme, bump, key, signature. */
const slot = (i: number) => messageLen + i * TYPED;
const byteAt = (offset: number) => parseInt(base.wireHex.slice(offset * 2, offset * 2 + 2), 16);
const flip = (offset: number) => ({ offset, hex: (byteAt(offset) ^ 1).toString(16).padStart(2, "0") });

/** Ed25519 signers and no config values, for messages that the SDK won't build. */
function rawTransaction(counts: { signers: number; addresses: number; instructions: number }): string {
  return bytesToHex(
    concatBytes(
      Uint8Array.of(0x82, counts.signers, 0, 0, 0, 0, 0, 0),
      fill(5),
      Uint8Array.of(counts.instructions, counts.addresses),
      ...Array.from({ length: counts.addresses }, (_, i) => fill(i + 1)),
      // Program 0, no accounts, no data.
      new Uint8Array(4 * counts.instructions),
      ...Array.from({ length: counts.signers }, () => new Uint8Array(65)),
    ),
  );
}

const oneSignerMessage = serializeMessageV2({
  numRequiredSignatures: 1,
  numReadonlySignedAccounts: 0,
  numReadonlyUnsignedAccounts: 1,
  lifetimeSpecifier: fill(5),
  addresses: [wallet(1).address, fill(9), new Uint8Array(32)],
  instructions: [{ programIndex: 2, accountIndexes: [0, 1], data: systemData(2, 1_000n) }],
});

const thief = wallet(4);
const thiefSlot = encodeMlDsaTypedSignature(
  thief.bump,
  thief.publicKey,
  signMlDsa44(hexToBytes(base.messageHex), thief.secretKey!, { context: wallet(2).address, deterministic: true }),
);

/**
 * Transactions that must be refused. Each is a change to a valid one: apply
 * `patch`, then `truncateTo`, then `append`. `wireHex` replaces all of that.
 * `error` names the first rule broken, in the order listed in spec/README.md.
 */
const invalidTransactions = [
  { name: "empty", from: base.name, truncateTo: 0, error: "malformed" },
  { name: "wrong-version-byte", from: base.name, patch: [{ offset: 0, hex: "81" }], error: "malformed" },
  { name: "message-cut-short", from: base.name, truncateTo: 100, error: "malformed" },
  { name: "last-byte-missing", from: base.name, truncateTo: base.wireBytes - 1, error: "malformed" },
  { name: "trailing-byte", from: base.name, append: { hex: "00", repeat: 1 }, error: "malformed" },
  { name: "unknown-scheme", from: base.name, patch: [{ offset: slot(1), hex: "02" }], error: "malformed" },
  { name: "one-byte-over-the-cap", from: base.name, append: { hex: "00", repeat: 8193 - base.wireBytes }, error: "too_large" },
  {
    name: "ed25519-payer",
    // Scheme 0 is followed by 64 bytes of signature.
    wireHex: `${base.messageHex}${base.wireHex.slice(slot(0) * 2, slot(1) * 2)}00${"07".repeat(64)}`,
    error: "ed25519_signer",
  },
  { name: "amount-changed-after-signing", from: base.name, patch: [flip(156)], error: "invalid_signature" },
  { name: "recipient-index-changed", from: base.name, patch: [flip(151)], error: "invalid_signature" },
  { name: "payer-signature-bit-flipped", from: base.name, patch: [flip(slot(1) + 1314)], error: "invalid_signature" },
  { name: "facilitator-signature-bit-flipped", from: base.name, patch: [flip(slot(0) + 1314)], error: "invalid_signature" },
  { name: "payer-key-changed", from: base.name, patch: [flip(slot(1) + 2)], error: "address_mismatch" },
  { name: "payer-bump-changed", from: base.name, patch: [flip(slot(1) + 1)], error: "address_mismatch" },
  { name: "padded-to-exactly-the-cap", from: base.name, append: { hex: "00", repeat: 8192 - base.wireBytes }, error: "malformed" },
  {
    name: "over-the-cap-and-wrong-version",
    from: base.name,
    patch: [{ offset: 0, hex: "81" }],
    append: { hex: "00", repeat: 8193 - base.wireBytes },
    error: "too_large",
  },
  { name: "claims-one-signer-but-has-two", from: base.name, patch: [{ offset: 1, hex: "01" }], error: "malformed" },
  { name: "claims-three-signers-but-has-two", from: base.name, patch: [{ offset: 1, hex: "03" }], error: "malformed" },
  { name: "instruction-data-runs-past-the-end", from: base.name, patch: [{ offset: 148, hex: "ffff" }], error: "malformed" },
  {
    name: "facilitator-has-not-signed",
    from: base.name,
    patch: [{ offset: slot(0) + 1314, hex: "00".repeat(2420) }],
    error: "invalid_signature",
  },
  {
    // A thief's own key and signature, made for the payer's address. Only the address check catches it.
    name: "another-key-signs-for-the-payer",
    from: base.name,
    patch: [{ offset: slot(1), hex: bytesToHex(thiefSlot) }],
    error: "address_mismatch",
  },
  {
    name: "one-signer",
    wireHex: bytesToHex(signTransactionV2Message(oneSignerMessage, [wallet(1)], { deterministic: true })),
    error: "malformed",
  },
  // The limits in SIMD-0385, one each. Every mask here has two bits set, so the layout doesn't move.
  { name: "read-only-fee-payer", from: base.name, patch: [{ offset: 2, hex: "02" }], error: "malformed" },
  { name: "too-few-addresses-for-the-header", from: base.name, patch: [{ offset: 3, hex: "02" }], error: "malformed" },
  { name: "unknown-config-bit", from: base.name, patch: [{ offset: 4, hex: "24000000" }], error: "malformed" },
  { name: "half-a-priority-fee", from: base.name, patch: [{ offset: 4, hex: "09000000" }], error: "malformed" },
  {
    name: "heap-size-not-a-multiple-of-1024",
    from: base.name,
    patch: [
      { offset: 4, hex: "14000000" },
      { offset: 142, hex: "01800000" },
    ],
    error: "malformed",
  },
  { name: "address-listed-twice", from: base.name, patch: [{ offset: 106, hex: base.feePayer.addressHex }], error: "malformed" },
  { name: "program-index-out-of-range", from: base.name, patch: [{ offset: 146, hex: "03" }], error: "malformed" },
  { name: "fee-payer-as-program", from: base.name, patch: [{ offset: 146, hex: "00" }], error: "malformed" },
  { name: "account-index-out-of-range", from: base.name, patch: [{ offset: 151, hex: "03" }], error: "malformed" },
  { name: "thirteen-signers", wireHex: rawTransaction({ signers: 13, addresses: 13, instructions: 1 }), error: "malformed" },
  { name: "sixty-five-addresses", wireHex: rawTransaction({ signers: 2, addresses: 65, instructions: 1 }), error: "malformed" },
  { name: "sixty-five-instructions", wireHex: rawTransaction({ signers: 2, addresses: 2, instructions: 65 }), error: "malformed" },
];

// ---------------------------------------------------------------- transaction-id.json

/** A second valid signature over the same message, from other randomness. */
function signAgain(wire: Uint8Array, index: number, signer: TxV2Signer): Uint8Array {
  const { message, signatures } = parseTransactionV2(wire);
  const signature = ml_dsa44.sign(message, signer.secretKey!, { context: signer.address, extraEntropy: fill(7) });
  const slots = signatures.map((s) => encodeMlDsaTypedSignature(s.bump!, s.publicKey!, s.signature));
  slots[index] = encodeMlDsaTypedSignature(signer.bump, signer.publicKey, signature);
  return serializeTransactionV2(message, slots);
}

const signedAgain = signAgain(signAgain(hexToBytes(base.wireHex), 0, wallet(1)), 1, wallet(2));
const oneLamportMore = payment("one-lamport-more", { lamports: 1_001n, blockhash: 5 });
const edgenet = bytesToHex(readFileSync(new URL("../packages/sdk/test/fixtures/edgenet-v2-tx.bin", import.meta.url)));
const edgenetId = computeTransactionId(hexToBytes(edgenet));

const transactionIds = [
  {
    name: "same-message-signed-twice",
    messageHex: base.messageHex,
    transactionId: base.transactionId,
    indexKey: base.indexKey,
    wireHex: [base.wireHex, bytesToHex(signedAgain)],
  },
  {
    name: oneLamportMore.name,
    messageHex: oneLamportMore.messageHex,
    transactionId: oneLamportMore.transactionId,
    indexKey: oneLamportMore.indexKey,
    wireHex: [oneLamportMore.wireHex],
  },
  {
    name: "confirmed-on-edgenet",
    messageHex: bytesToHex(parseTransactionV2(hexToBytes(edgenet)).message),
    transactionId: edgenetId,
    indexKey: transactionIndexKey(edgenetId),
    wireHex: [edgenet],
  },
];

// ---------------------------------------------------------------- facilitator.json

const facilitator = wallet(1);
const payer = wallet(2);
const seller = fill(9);
const blockhash = fill(5);
const PRICE = "1000";

/** System Program instruction data: a kind and one u64. Kind 2 is Transfer, 8 is Allocate. */
function systemData(kind: number, value: bigint): Uint8Array {
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, kind, true);
  view.setBigUint64(4, value, true);
  return data;
}

const paymentMessage = (lamports: bigint, options: { payTo?: Uint8Array; feePayer?: Uint8Array; payer?: Uint8Array } = {}) =>
  buildDualSignedPaymentMessage({
    feePayer: options.feePayer ?? facilitator.address,
    payer: options.payer ?? payer.address,
    payTo: options.payTo ?? seller,
    lamports,
    recentBlockhash: blockhash,
  }).message;

/** Accounts: 0 facilitator, 1 payer, 2 seller, 3 System Program. */
const customMessage = (instructions: Array<{ from: number; to: number; data: Uint8Array }>, computeUnitLimit?: number) =>
  serializeMessageV2({
    numRequiredSignatures: 2,
    numReadonlySignedAccounts: 0,
    numReadonlyUnsignedAccounts: 1,
    lifetimeSpecifier: blockhash,
    addresses: [facilitator.address, payer.address, seller, new Uint8Array(32)],
    instructions: instructions.map(({ from, to, data }) => ({ programIndex: 3, accountIndexes: [from, to], data })),
    computeUnitLimit,
  });

/** What a payer sends: slot 1 signed, slot 0 waiting for the facilitator. */
const signedByPayer = (message: Uint8Array, feeSigner = facilitator) =>
  attachSignature(serializeTransactionV2(message, unsignedTypedSignatures([feeSigner, payer])), 1, payer, { deterministic: true });

type Terms = FacilitatorRequest["paymentRequirements"];
function request(wire: Uint8Array, terms: Partial<Terms> = {}, claims: { payer?: string; feePayer?: string } = {}): FacilitatorRequest {
  const paymentRequirements: Terms = {
    scheme: "exact",
    network: NETWORK_EDGENET_PQ,
    amount: PRICE,
    asset: "SOL",
    payTo: base58Encode(seller),
    maxTimeoutSeconds: 60,
    ...terms,
  };
  return {
    x402Version: 2,
    paymentPayload: {
      x402Version: 2,
      resource: { url: "https://shop.example/report" },
      accepted: paymentRequirements,
      payload: {
        mode: NETWORK_EDGENET_PQ,
        transaction: bytesToBase64(wire),
        payer: claims.payer ?? base58Encode(payer.address),
        feePayer: claims.feePayer ?? base58Encode(facilitator.address),
      },
    },
    paymentRequirements,
  };
}

function accepted(name: string, wire: Uint8Array, terms?: Partial<Terms>) {
  return {
    name,
    request: request(wire, terms),
    payer: base58Encode(payer.address),
    transactionId: computeTransactionId(wire),
    feeLamports: "10000",
  };
}

const exact = signedByPayer(paymentMessage(1_000n));
const exactRequest = request(exact);
const validPayments = [
  accepted("exact-price", exact),
  accepted("pays-more-than-the-price", signedByPayer(paymentMessage(1_001n))),
  accepted("facilitator-is-recipient", signedByPayer(paymentMessage(1_000n, { payTo: facilitator.address })), {
    payTo: base58Encode(facilitator.address),
  }),
  accepted("largest-amount", signedByPayer(paymentMessage(U64_MAX)), { amount: U64_MAX.toString() }),
];

// A correct Ed25519 signature: what someone holding a broken Ed25519 key could produce.
const ed25519Key = createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), fill(13)]),
  format: "der",
  type: "pkcs8",
});
const ed25519Address = new Uint8Array(createPublicKey(ed25519Key).export({ format: "der", type: "spki" }).subarray(-32));
const ed25519Message = paymentMessage(1_000n, { payer: ed25519Address });
const ed25519Wire = serializeTransactionV2(ed25519Message, [
  ...unsignedTypedSignatures([facilitator]),
  concatBytes(Uint8Array.of(0), sign(null, ed25519Message, ed25519Key)),
]);

const stranger = wallet(4);
const amountRaised = exact.slice();
amountRaised[parseTransactionV2(exact).message.length - 8]! ^= 1;

const bridgeTerms: Terms = { ...exactRequest.paymentRequirements, network: NETWORK_MAINNET_BRIDGE };
const bridgeAuthorization = signBridgeAuthorization(
  {
    payTo: bridgeTerms.payTo,
    amount: PRICE,
    asset: "SOL",
    resource: "https://shop.example/report",
    nonce: bytesToBase64(new Uint8Array(16).fill(6)),
    expiresAt: "2099-01-01T00:00:00.000Z",
  },
  deriveMlDsa65Keypair(fill(11)),
  { deterministic: true },
);

/** Signed, but with a time that isn't one moment for everybody. */
function authorizationUntil(expiresAt: string) {
  const { publicKey, secretKey } = deriveMlDsa65Keypair(fill(11));
  const fields = { ...bridgeAuthorization.fields, expiresAt };
  const message = bridgeAuthorizationBytes(fields);
  const signature = bytesToBase64(signMlDsa65(message, secretKey, { context: utf8ToBytes("pq402-mainnet-bridge"), deterministic: true }));
  return { fields, signature, publicKey: bytesToBase64(publicKey), hash: bytesToHex(blake3Hash(message)) };
}
const bridgeRequest = (authorization: typeof bridgeAuthorization): FacilitatorRequest => ({
  x402Version: 2,
  paymentPayload: { x402Version: 2, accepted: bridgeTerms, payload: { mode: NETWORK_MAINNET_BRIDGE, authorization } },
  paymentRequirements: bridgeTerms,
});

const invalidPayments = [
  { name: "price-one-over-u64", request: request(signedByPayer(paymentMessage(U64_MAX)), { amount: (U64_MAX + 1n).toString() }), reason: "insufficient_amount" },
  // Equal to 1,000 for anyone who keeps only the low 64 bits of the price.
  { name: "price-wraps-around-u64", request: request(exact, { amount: (U64_MAX + 1_001n).toString() }), reason: "insufficient_amount" },
  { name: "price-has-21-digits", request: request(exact, { amount: "1".padEnd(21, "0") }), reason: "invalid_payload" },
  { name: "price-is-not-whole", request: request(exact, { amount: "999.5" }), reason: "invalid_payload" },
  // The payment itself is right, but no receipt with a number in it verifies.
  { name: "price-is-a-json-number", request: request(exact, { amount: 1_000 as unknown as string }), reason: "invalid_payload" },
  {
    name: "resource-url-is-a-number",
    request: { ...exactRequest, paymentPayload: { ...exactRequest.paymentPayload, resource: { url: 7 as unknown as string } } },
    reason: "invalid_payload",
  },
  { name: "one-lamport-below-the-price", request: request(signedByPayer(paymentMessage(999n))), reason: "insufficient_amount" },
  {
    name: "payer-lowers-the-price-in-accepted",
    request: { ...exactRequest, paymentPayload: { ...exactRequest.paymentPayload, accepted: { ...exactRequest.paymentRequirements, amount: "1" } } },
    reason: "invalid_payload",
  },
  { name: "unsupported-asset", request: request(exact, { asset: "USDC" }), reason: "unsupported_asset" },
  { name: "unsupported-network", request: request(exact, { network: "solana-mainnet" }), reason: "unsupported_network" },
  { name: "one-byte-over-the-cap", request: request(concatBytes(exact, new Uint8Array(8193 - exact.length))), reason: "transaction_too_large" },
  { name: "trailing-byte", request: request(concatBytes(exact, new Uint8Array(1))), reason: "invalid_payload" },
  {
    name: "one-signer",
    request: request(serializeTransactionV2(oneSignerMessage, unsignedTypedSignatures([facilitator]))),
    reason: "expected_dual_mldsa44_signers",
  },
  {
    name: "ed25519-payer-with-a-valid-signature",
    request: request(ed25519Wire, {}, { payer: base58Encode(ed25519Address) }),
    reason: "ed25519_signer_not_allowed",
  },
  {
    name: "another-fee-payer",
    request: request(signedByPayer(paymentMessage(1_000n, { feePayer: stranger.address }), stranger), {}, { feePayer: base58Encode(stranger.address) }),
    reason: "fee_payer_mismatch",
  },
  { name: "another-key-in-the-fee-payer-slot", request: request(signedByPayer(paymentMessage(1_000n), stranger)), reason: "fee_payer_key_mismatch" },
  { name: "amount-changed-after-signing", request: request(amountRaised), reason: "invalid_agent_signature" },
  { name: "claims-another-payer", request: request(exact, {}, { payer: base58Encode(stranger.address) }), reason: "payer_mismatch" },
  { name: "no-transfer", request: request(signedByPayer(customMessage([{ from: 1, to: 2, data: systemData(8, 1_000n) }]))), reason: "missing_sol_transfer" },
  {
    name: "money-comes-from-the-facilitator",
    request: request(signedByPayer(customMessage([{ from: 0, to: 2, data: systemData(2, 1_000n) }]))),
    reason: "transfer_source_mismatch",
  },
  { name: "wrong-recipient", request: request(signedByPayer(paymentMessage(1_000n, { payTo: fill(10) }))), reason: "transfer_recipient_mismatch" },
  {
    name: "extra-instruction-drains-the-facilitator",
    request: request(
      signedByPayer(
        customMessage([
          { from: 1, to: 2, data: systemData(2, 1_000n) },
          { from: 0, to: 1, data: systemData(2, 900_000_000n) },
        ]),
      ),
    ),
    reason: "unexpected_transaction_contents",
  },
  {
    name: "raised-compute-limit",
    request: request(signedByPayer(customMessage([{ from: 1, to: 2, data: systemData(2, 1_000n) }], 1_400_000))),
    reason: "unexpected_transaction_contents",
  },
  {
    name: "bridge-authorization-is-not-a-payment",
    request: bridgeRequest(bridgeAuthorization),
    reason: "bridge_transfer_unconfirmed",
  },
  { name: "bridge-authorization-without-a-time-zone", request: bridgeRequest(authorizationUntil("2099-01-01T00:00:00.000")), reason: "authorization_expired" },
  { name: "bridge-authorization-until-february-30", request: bridgeRequest(authorizationUntil("2099-02-30T00:00:00.000Z")), reason: "authorization_expired" },
];

const replays = [
  { name: "same-bytes-twice", first: "exact-price", request: exactRequest, reason: "transaction_replayed" },
  { name: "signed-again", first: "exact-price", request: request(signAgain(exact, 1, payer)), reason: "transaction_replayed" },
];

// ---------------------------------------------------------------- receipt.json

const receiptKey = deriveMlDsa65Keypair(fill(3));
const otherReceiptKey = deriveMlDsa65Keypair(fill(4));
const base64ToHex = (value: string) => bytesToHex(base64ToBytes(value));

function receipt(name: string, fields: DeliveryReceiptFields) {
  const signed = signDeliveryReceipt(fields, receiptKey, { deterministic: true });
  return {
    name,
    fields,
    canonicalJson: canonicalJson(fields),
    signedBytesHex: bytesToHex(deliveryReceiptBytes(fields)),
    signatureHex: base64ToHex(signed.signature),
    publicKeyHex: base64ToHex(signed.publicKey),
    hash: signed.hash,
  };
}

const receiptFields: DeliveryReceiptFields = {
  mode: NETWORK_EDGENET_PQ,
  network: NETWORK_EDGENET_PQ,
  transaction: validPayments[0]!.transactionId,
  payer: base58Encode(payer.address),
  payTo: base58Encode(seller),
  amount: PRICE,
  asset: "SOL",
  resource: "https://shop.example/report",
  settledAt: "2026-12-23T21:40:00.000Z",
};
const reversed = Object.fromEntries(Object.entries(receiptFields).reverse()) as unknown as DeliveryReceiptFields;

const validReceipts = [
  receipt("plain", receiptFields),
  receipt("keys-in-reverse-order", reversed),
  receipt("no-resource", { ...receiptFields, resource: "" }),
  receipt("text-that-is-easy-to-escape-wrongly", {
    ...receiptFields,
    resource: "https://shop.example/caf\u00e9/\u5831\u544a/\u{1f9fe}?a=1&b=<2>#\"\\\n\u0001\u007f\u2028",
  }),
  receipt("composed-accent", { ...receiptFields, resource: "https://shop.example/caf\u00e9" }),
];

/** A changed receipt. Anything not given stays as in the valid entry `from`. */
function badReceipt(name: string, from: string, reason: string, change: { fields?: object; signature?: Uint8Array; publicKey?: Uint8Array; hash?: string; pinned?: Uint8Array }) {
  const fields = change.fields && { ...validReceipts.find((entry) => entry.name === from)!.fields, ...change.fields };
  return {
    name,
    from,
    ...(fields && { fields, signedBytesHex: bytesToHex(deliveryReceiptBytes(fields)) }),
    ...(change.signature && { signatureHex: bytesToHex(change.signature) }),
    ...(change.publicKey && { publicKeyHex: bytesToHex(change.publicKey) }),
    ...(change.hash && { hash: change.hash }),
    ...(change.pinned && { pinnedPublicKeyHex: bytesToHex(change.pinned) }),
    reason,
  };
}

const plain = validReceipts[0]!;
const otherUrl = { resource: "https://shop.example/expensive-report" };
const signedByOther = signDeliveryReceipt(receiptFields, otherReceiptKey, { deterministic: true });
const RECEIPT_DOMAIN = utf8ToBytes("pq402-delivery-receipt-v1\0");
const RECEIPT_CONTEXT = utf8ToBytes("pq402-archival-receipt");
const signReceiptBytes = (bytes: Uint8Array) => signMlDsa65(bytes, receiptKey.secretKey, { context: RECEIPT_CONTEXT, deterministic: true });
const flippedHash = plain.hash.slice(0, -1) + (parseInt(plain.hash.slice(-1), 16) ^ 1).toString(16);

const invalidReceipts = [
  badReceipt("resource-url-changed", plain.name, "invalid_receipt_signature", { fields: otherUrl }),
  badReceipt("resource-url-changed-and-rehashed", plain.name, "invalid_receipt_signature", {
    fields: otherUrl,
    hash: signDeliveryReceipt({ ...receiptFields, ...otherUrl }, otherReceiptKey).hash,
  }),
  badReceipt("amount-changed", plain.name, "invalid_receipt_signature", { fields: { amount: "1000000" } }),
  badReceipt("field-added", plain.name, "invalid_receipt_signature", { fields: { note: "paid in full" } }),
  badReceipt("accent-decomposed", "composed-accent", "invalid_receipt_signature", { fields: { resource: "https://shop.example/cafe\u0301" } }),
  badReceipt("signed-with-the-bridge-context", plain.name, "invalid_receipt_signature", {
    signature: signMlDsa65(hexToBytes(plain.signedBytesHex), receiptKey.secretKey, { context: utf8ToBytes("pq402-mainnet-bridge"), deterministic: true }),
  }),
  badReceipt("signature-cut-short", plain.name, "invalid_receipt_signature", { signature: hexToBytes(plain.signatureHex).slice(0, -1) }),
  badReceipt("signature-one-byte-too-long", plain.name, "invalid_receipt_signature", { signature: concatBytes(hexToBytes(plain.signatureHex), Uint8Array.of(0)) }),
  badReceipt("signature-empty", plain.name, "invalid_receipt_signature", { signature: new Uint8Array() }),
  badReceipt("signature-bit-flipped", plain.name, "invalid_receipt_signature", { signature: Uint8Array.of(hexToBytes(plain.signatureHex)[0]! ^ 1, ...hexToBytes(plain.signatureHex).slice(1)) }),
  badReceipt("signed-with-ml-dsa-44", plain.name, "invalid_receipt_signature", {
    signature: signMlDsa44(hexToBytes(plain.signedBytesHex), deriveMlDsa44Keypair(fill(3)).secretKey, { context: RECEIPT_CONTEXT, deterministic: true }),
  }),
  // The JWS receipts of x402 have an empty context. A signature made for one of them is no good here.
  badReceipt("signed-without-a-context", plain.name, "invalid_receipt_signature", {
    signature: signMlDsa65(hexToBytes(plain.signedBytesHex), receiptKey.secretKey, { deterministic: true }),
  }),
  // Right key and context, but the signer didn't sort the keys, or left out the domain.
  badReceipt("signed-with-keys-out-of-order", plain.name, "invalid_receipt_signature", {
    signature: signReceiptBytes(concatBytes(RECEIPT_DOMAIN, utf8ToBytes(JSON.stringify(receiptFields)))),
  }),
  badReceipt("signed-without-the-domain", plain.name, "invalid_receipt_signature", { signature: signReceiptBytes(utf8ToBytes(plain.canonicalJson)) }),
  badReceipt("transaction-changed", plain.name, "invalid_receipt_signature", { fields: { transaction: validPayments[1]!.transactionId } }),
  badReceipt("network-changed", plain.name, "invalid_receipt_signature", { fields: { network: NETWORK_MAINNET_BRIDGE } }),
  badReceipt("asset-changed", plain.name, "invalid_receipt_signature", { fields: { asset: "USDC" } }),
  // Genuine in itself, but made by someone who isn't the facilitator.
  badReceipt("signed-by-another-key", plain.name, "facilitator_key_mismatch", {
    signature: base64ToBytes(signedByOther.signature),
    publicKey: otherReceiptKey.publicKey,
    pinned: receiptKey.publicKey,
  }),
  badReceipt("wrong-pinned-key", plain.name, "facilitator_key_mismatch", { pinned: otherReceiptKey.publicKey }),
  badReceipt("wrong-hash", plain.name, "receipt_hash_mismatch", { hash: flippedHash }),
];

/** Genuine receipts, presented for something they aren't for. The signature can't show that: whoever takes the receipt has to say what it must be for. */
const settledAt = Date.parse(receiptFields.settledAt);
const requirement = (name: string, reason: string | null, options: VerifyReceiptOptions) => ({ name, from: plain.name, options, reason });
const paidHere = { payTo: receiptFields.payTo, minAmount: PRICE };
const requirements = [
  requirement("everything-matches", null, { ...paidHere, network: receiptFields.network, asset: "SOL", resource: receiptFields.resource, maxAgeSeconds: 3600, at: settledAt + 3_600_000 }),
  requirement("for-another-network", "network_mismatch", { ...paidHere, network: NETWORK_MAINNET_BRIDGE }),
  requirement("for-another-asset", "asset_mismatch", { ...paidHere, asset: "USDC" }),
  requirement("for-another-seller", "pay_to_mismatch", { ...paidHere, payTo: base58Encode(fill(10)) }),
  requirement("for-another-url", "resource_mismatch", { ...paidHere, resource: otherUrl.resource }),
  requirement("for-an-order", "order_mismatch", { ...paidHere, order: "ab".repeat(32) }),
  requirement("one-millisecond-too-old", "receipt_too_old", { ...paidHere, maxAgeSeconds: 3600, at: settledAt + 3_600_001 }),
  requirement("further-ahead-than-the-clock-skew", "receipt_in_future", { ...paidHere, maxAgeSeconds: 3600, at: settledAt - 60_001 }),
];

// ---------------------------------------------------------------- checkout.json

const TOTAL = "1000003";
const mainnetBuyer = mainnetWalletFromSecretKey(fill(21)).address;
const recipients = [31, 32, 33].map((n) => mainnetWalletFromSecretKey(fill(n)).address) as [string, string, string];
const shares = [8_334, 1_333, 333].map((bps, i) => ({ payTo: recipients[i]!, bps }));
const splits = splitAmounts(TOTAL, shares);
const evenly = [5_000, 5_000].map((bps, i) => ({ payTo: recipients[i]!, bps }));

const customer = { email: "buyer@example.com", reference: "caf\u00e9 7", orderId: "A-1001" };
const commitment = (name: string, details: typeof customer | { email: string }, salt: Uint8Array) => ({
  name,
  saltHex: bytesToHex(salt),
  details,
  canonicalJson: canonicalJson(details),
  commitment: customerCommitment(details, salt),
});
const commitments = [commitment("email-only", { email: "buyer@example.com" }, fill(7)), commitment("every-detail", customer, fill(9))];

const plainOrder: CheckoutOrder = {
  v: 1,
  checkoutId: "pl_1111111111111111",
  mode: "product",
  merchantName: "Example Shop",
  title: "Quarterly report",
  invoiceNumber: null,
  lineItems: [{ description: "Quarterly report", quantity: 1, unitAmount: TOTAL }],
  subtotal: TOTAL,
  discount: "0",
  total: TOTAL,
  network: NETWORK_MAINNET_BRIDGE,
  asset: "SOL",
  payTo: recipients[0],
  splits: null,
  customerCommitment: null,
  creditSessionId: null,
};
const order = (name: string, document: CheckoutOrder) => ({ name, order: document, canonicalJson: canonicalJson(document), digest: orderDigest(document) });
const orders = [
  order("one-recipient", plainOrder),
  order("invoice-with-a-split-a-discount-and-a-customer", {
    ...plainOrder,
    checkoutId: "cs_2222222222222222",
    mode: "invoice",
    invoiceNumber: "INV-7",
    lineItems: [
      { description: "Consulting \u2013 \u5831\u544a \"A\"", quantity: 3, unitAmount: "300000" },
      { description: "Travel", quantity: 1, unitAmount: "100103" },
    ],
    subtotal: "1000103",
    discount: "100",
    asset: "USDC",
    splits,
    customerCommitment: commitments[1]!.commitment,
  }),
];
const splitOrder = orders[1]!;

const splitTransaction = (name: string, parts: Array<{ payTo: Uint8Array; lamports: bigint }>) => {
  const lamports = parts.reduce((sum, part) => sum + part.lamports, 0n);
  const { message } = buildDualSignedPaymentMessage({
    feePayer: facilitator.address,
    payer: payer.address,
    payTo: parts[0]!.payTo,
    lamports,
    splits: parts,
    recentBlockhash: blockhash,
  });
  const wire = attachSignature(signedByPayer(message), 0, facilitator, { deterministic: true });
  return {
    name,
    recipients: parts.map((part) => ({ addressHex: bytesToHex(part.payTo), lamports: String(part.lamports) })),
    recentBlockhashHex: bytesToHex(blockhash),
    messageHex: bytesToHex(message),
    wireHex: bytesToHex(wire),
    transactionId: computeTransactionId(wire),
  };
};

const authorizationFields: BridgeAuthorizationFields = {
  network: NETWORK_MAINNET_BRIDGE,
  payerPublicKey: bytesToBase64(deriveMlDsa65Keypair(fill(11)).publicKey),
  payTo: recipients[0],
  amount: TOTAL,
  asset: "USDC",
  resource: "https://pq402.com/api/v1/pay/cs_2222222222222222",
  nonce: bytesToBase64(new Uint8Array(16).fill(6)),
  expiresAt: "2099-01-01T00:00:00.000Z",
  splits,
  order: splitOrder.digest,
};
const splitAuthorization = signBridgeAuthorization(authorizationFields, deriveMlDsa65Keypair(fill(11)), { deterministic: true });

/** The unsigned legacy transaction. Its blockhash is 32 bytes of 8. */
const bridgeTransaction = (name: string, input: Partial<Parameters<typeof buildBridgeTransaction>[0]>) => {
  const complete = { payer: mainnetBuyer, payTo: recipients[0], asset: "SOL", amount: BigInt(TOTAL), authorizationHash: splitAuthorization.hash, ...input };
  const wire = buildBridgeTransaction({ ...complete, recentBlockhash: base58Encode(fill(8)) });
  return { name, ...complete, amount: TOTAL, transactionHex: bytesToHex(wire) };
};
const reference = base58Encode(fill(77));

// ------------------------------------------------------ bridge-transaction.json

/** Adds an instruction of the Memo program to an unsigned transaction whose instructions all have short data. */
function addMemo(wire: Uint8Array, text: string): Uint8Array {
  const keys = wire[68]!;
  const count = 69 + 32 * keys + 32;
  const memoProgram = wire.length - 73;
  const data = utf8ToBytes(text);
  return concatBytes(wire.subarray(0, count), Uint8Array.of(wire[count]! + 1), wire.subarray(count + 1), Uint8Array.of(wire[memoProgram]!, 0, data.length), data);
}

/** An authorization that names the digest of its own transaction, and that transaction. `note` is a memo that isn't PQ402's. */
function boundTransaction(name: string, input: { asset: string; splits?: typeof splits; order?: string; note?: string }) {
  const build = (authorizationHash: string) => {
    const wire = buildBridgeTransaction({
      payer: mainnetBuyer, payTo: recipients[0], amount: BigInt(TOTAL), asset: input.asset, splits: input.splits, authorizationHash, recentBlockhash: base58Encode(fill(8)),
    });
    return input.note === undefined ? wire : addMemo(wire, input.note);
  };
  const { transactionDigest } = digestBridgeTransaction(build("0".repeat(64)));
  const { fields, hash, signature } = signBridgeAuthorization(
    { ...authorizationFields, asset: input.asset, splits: input.splits, order: input.order, transactionDigest },
    deriveMlDsa65Keypair(fill(11)),
    { deterministic: true },
  );
  const wire = build(hash);
  const message = wire.subarray(65);
  const slotOffset = new TextDecoder("latin1").decode(message).indexOf(`pq402:${hash}`) + 6;
  const { messageSha256, messageBlake3 } = digestBridgeTransaction(wire);
  return {
    name,
    authorization: { fields, canonicalJson: canonicalJson(fields), signatureHex: base64ToHex(signature), hash },
    messageHex: bytesToHex(message),
    slotOffset,
    transactionDigest,
    messageSha256,
    messageBlake3,
  };
}
const boundTransactions = [
  boundTransaction("sol", { asset: "SOL" }),
  boundTransaction("usdc", { asset: "USDC" }),
  boundTransaction("usdc-with-a-split-and-an-order", { asset: "USDC", splits, order: splitOrder.digest }),
  boundTransaction("sol-with-a-memo-of-another-kind", { asset: "SOL", note: "PQ402: thank you" }),
];
const digestless = (name: string, wire: Uint8Array) => ({ name, messageHex: bytesToHex(wire.subarray(65)) });
const solMemo = buildBridgeTransaction({
  payer: mainnetBuyer, payTo: recipients[0], asset: "SOL", amount: BigInt(TOTAL), authorizationHash: "ab".repeat(32), recentBlockhash: base58Encode(fill(8)),
});
const changed = (offset: number, ...bytes: number[]) => {
  const wire = solMemo.slice();
  wire.set(bytes, offset);
  return wire;
};
const undigestible = [
  digestless("two-pq402-memos", addMemo(solMemo, `pq402:${"cd".repeat(32)}`)),
  digestless("the-same-memo-twice", addMemo(solMemo, `pq402:${"ab".repeat(32)}`)),
  digestless("a-second-memo-that-only-starts-like-one", addMemo(solMemo, "pq402:")),
  digestless("no-pq402-memo", changed(solMemo.length - 70, 0x50)),
  digestless("an-uppercase-hash", changed(solMemo.length - 1, 0x42)),
  digestless("version-0", concatBytes(solMemo.subarray(0, 65), Uint8Array.of(0x80), solMemo.subarray(65), Uint8Array.of(0))),
  digestless("one-byte-too-many", concatBytes(solMemo, Uint8Array.of(0))),
];

const files: Record<string, unknown> = {
  "transaction-v2.json": { format: 1, valid, invalid: invalidTransactions },
  "transaction-id.json": { format: 1, prefixHex: bytesToHex(utf8ToBytes("solana-tx-message-v1")), valid: transactionIds },
  "receipt.json": {
    format: 1,
    keySeedHex: bytesToHex(fill(3)),
    domainHex: bytesToHex(RECEIPT_DOMAIN),
    contextHex: bytesToHex(RECEIPT_CONTEXT),
    valid: validReceipts,
    invalid: invalidReceipts,
    requirements,
  },
  "facilitator.json": {
    format: 1,
    facilitatorSeedHex: bytesToHex(fill(1)),
    receiptKeySeedHex: bytesToHex(fill(3)),
    payerSeedHex: bytesToHex(fill(2)),
    valid: validPayments,
    invalid: invalidPayments,
    replay: replays,
  },
  "bridge-transaction.json": {
    format: 1,
    domainHex: bytesToHex(utf8ToBytes("pq402-bridge-transaction-v1\0")),
    authorizationKeySeedHex: bytesToHex(fill(11)),
    valid: boundTransactions,
    invalid: undigestible,
  },
  "checkout.json": {
    format: 1,
    orderDomainHex: bytesToHex(utf8ToBytes("pq402-checkout-order-v1\0")),
    customerDomainHex: bytesToHex(utf8ToBytes("pq402-checkout-customer-v1\0")),
    splits: [
      { name: "three-recipients-with-a-remainder", total: TOTAL, shares, splits },
      { name: "two-equal-shares-of-an-odd-amount", total: "3", shares: evenly, splits: splitAmounts("3", evenly) },
      { name: "largest-amount", total: U64_MAX.toString(), shares, splits: splitAmounts(U64_MAX, shares) },
    ],
    orders,
    commitments,
    edgenetTransactions: [
      splitTransaction("two-recipients", [{ payTo: fill(9), lamports: 700n }, { payTo: fill(10), lamports: 300n }]),
      splitTransaction("three-recipients", [{ payTo: fill(9), lamports: 834n }, { payTo: fill(10), lamports: 133n }, { payTo: fill(12), lamports: 33n }]),
    ],
    mainnetTransactions: [
      bridgeTransaction("sol", {}),
      bridgeTransaction("sol-with-a-reference", { reference }),
      bridgeTransaction("sol-split", { splits }),
      bridgeTransaction("usdc-split-with-a-reference", { asset: "USDC", splits, reference }),
    ],
    authorization: {
      fields: splitAuthorization.fields,
      canonicalJson: canonicalJson(splitAuthorization.fields),
      signedBytesHex: bytesToHex(bridgeAuthorizationBytes(splitAuthorization.fields)),
      signatureHex: base64ToHex(splitAuthorization.signature),
      hash: splitAuthorization.hash,
    },
    receipts: [
      receipt("order", { ...receiptFields, order: orders[0]!.digest }),
      receipt("order-and-split", {
        ...receiptFields,
        mode: NETWORK_MAINNET_BRIDGE,
        network: NETWORK_MAINNET_BRIDGE,
        transaction: base58Encode(new Uint8Array(64).fill(3)),
        payer: mainnetBuyer,
        payTo: recipients[0],
        amount: TOTAL,
        asset: "USDC",
        resource: authorizationFields.resource,
        authorizationHash: splitAuthorization.hash,
        splits,
        order: splitOrder.digest,
      }),
    ],
  },
};

const check = process.argv.includes("--check");
let stale = 0;
for (const [name, content] of Object.entries(files)) {
  const path = new URL(`./vectors/${name}`, import.meta.url);
  const text = `${JSON.stringify(content, null, 2)}\n`;
  if (!check) writeFileSync(path, text);
  else if (readFileSync(path, "utf8") !== text) {
    stale += 1;
    console.error(`spec/vectors/${name} doesn't match the code. Run pnpm vectors.`);
  }
}
const problems = writeX402Vectors({ check, log: () => {} });
for (const problem of problems) console.error(`spec/x402-jws: ${problem}`);
if (stale || problems.length) process.exit(1);
console.log(check ? "vectors match" : `wrote ${Object.keys(files).join(", ")} and spec/x402-jws`);
