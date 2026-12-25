import {
  attachSignature,
  buildDualSignedPaymentMessage,
  computeTransactionId,
  deriveMlDsa44Keypair,
  serializeTransactionV2,
  signerFromKeypair,
  transactionIndexKey,
  unsignedTypedSignatures,
} from "../src/index.js";

const fill = (n: number) => new Uint8Array(32).fill(n);

/** The published vector: fixed seeds, deterministic signatures, facilitator as recipient. */
export function buildVector() {
  const feePayer = signerFromKeypair(deriveMlDsa44Keypair(fill(1)));
  const payer = signerFromKeypair(deriveMlDsa44Keypair(fill(2)));
  const { message } = buildDualSignedPaymentMessage({
    feePayer: feePayer.address,
    payer: payer.address,
    payTo: feePayer.address,
    lamports: 1000n,
    recentBlockhash: fill(5),
  });
  const unsigned = serializeTransactionV2(message, unsignedTypedSignatures([feePayer, payer]));
  const half = attachSignature(unsigned, 1, payer, { deterministic: true });
  const wire = attachSignature(half, 0, feePayer, { deterministic: true });
  const transactionId = computeTransactionId(wire);
  return { feePayer, payer, message, wire, transactionId, indexKey: transactionIndexKey(transactionId) };
}
