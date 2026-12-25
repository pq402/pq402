import { describe, expect, it } from "vitest";
import {
  attachSignature,
  buildDualSignedPaymentMessage,
  computeTransactionId,
  deriveMlDsa44Keypair,
  estimateDualSignedPaymentSize,
  findSystemTransfer,
  MAX_TX_V2_BYTES,
  ML_DSA44_TYPED_SIGNATURE_LEN,
  parseTransactionV2,
  serializeTransactionV2,
  signerFromKeypair,
  TX_VERSION_V2,
  unsignedTypedSignatures,
  verifyTypedSignature,
} from "../src/index.js";
import { base58Encode } from "../src/base58.js";

function wallet(fill: number) {
  return signerFromKeypair(deriveMlDsa44Keypair(new Uint8Array(32).fill(fill)));
}

describe("TransactionV2 0x82 layout", () => {
  it("builds a dual ML-DSA-44 payment under the 8192-byte cap", () => {
    const feePayer = wallet(1);
    const agent = wallet(2);
    const payTo = wallet(3);
    const blockhash = new Uint8Array(32).fill(4);
    const built = buildDualSignedPaymentMessage({
      feePayer: feePayer.address,
      payer: agent.address,
      payTo: payTo.address,
      lamports: 1000n,
      recentBlockhash: blockhash,
    });

    expect(built.message[0]).toBe(TX_VERSION_V2);
    expect(built.message[1]).toBe(2);
    expect(built.addresses).toHaveLength(4);

    const unsigned = serializeTransactionV2(
      built.message,
      unsignedTypedSignatures([feePayer, agent]),
    );
    const agentSigned = attachSignature(unsigned, 1, agent, { deterministic: true });
    const fullySigned = attachSignature(agentSigned, 0, feePayer, { deterministic: true });
    const parsed = parseTransactionV2(fullySigned);

    expect(fullySigned.length).toBe(built.message.length + 2 * ML_DSA44_TYPED_SIGNATURE_LEN);
    expect(fullySigned.length).toBeLessThanOrEqual(MAX_TX_V2_BYTES);
    expect(fullySigned.length).toBeGreaterThan(4096);
    expect(parsed.signatures).toHaveLength(2);
    expect(parsed.signatures.every((sig) => sig.scheme === 0x01)).toBe(true);
    expect(verifyTypedSignature(parsed, 0)).toBe(true);
    expect(verifyTypedSignature(parsed, 1)).toBe(true);

    const transfer = findSystemTransfer(parsed);
    expect(transfer?.lamports).toBe(1000n);
    expect(base58Encode(parsed.addresses[transfer!.fromIndex]!)).toBe(base58Encode(agent.address));
    expect(base58Encode(parsed.addresses[transfer!.toIndex]!)).toBe(base58Encode(payTo.address));
    expect(computeTransactionId(fullySigned)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects packets over the TxV2 size cap", () => {
    const message = new Uint8Array(100);
    message[0] = TX_VERSION_V2;
    const huge = new Uint8Array(MAX_TX_V2_BYTES);
    expect(() => serializeTransactionV2(message, [huge])).toThrow(/8192/);
  });

  it("estimates dual-signer size with two 3734-byte signatures", () => {
    const size = estimateDualSignedPaymentSize(true);
    expect(size).toBeGreaterThan(2 * ML_DSA44_TYPED_SIGNATURE_LEN);
    expect(size).toBeLessThanOrEqual(MAX_TX_V2_BYTES);
    expect(2 * ML_DSA44_TYPED_SIGNATURE_LEN).toBe(7468);
  });
});
