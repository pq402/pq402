import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  blake3Hash,
  bytesToHex,
  deriveMlDsa44Keypair,
  findTypedSignerAddress,
  generateMlDsa44Keypair,
  generateMlDsa65Keypair,
  hashTransactionMessage,
  hexToBytes,
  ML_DSA44_PUBLIC_KEY_LEN,
  ML_DSA44_SECRET_KEY_LEN,
  ML_DSA44_SIGNATURE_LEN,
  ML_DSA65_SIGNATURE_LEN,
  parseTransactionV2,
  signMlDsa44,
  signMlDsa65,
  transactionIdHex,
  typedSignerAddressAtBump,
  verifyMlDsa44,
  verifyMlDsa65,
} from "../src/index.js";
import { base58Encode } from "../src/base58.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

describe("hexToBytes", () => {
  it("names the type of what isn't a string, and never the value", () => {
    const read = (value: unknown) => () => hexToBytes(value as string);
    expect(read(undefined)).toThrow(/^Invalid hex string: undefined$/);
    expect(read(12_345)).toThrow(/^Invalid hex string: number$/);
    expect(read(["5e".repeat(32)])).toThrow(/^Invalid hex string: object$/);
    expect(read("not hex: 5e5e")).toThrow(/^Invalid hex string$/);
    expect(hexToBytes("0x05ff")).toEqual(new Uint8Array([5, 255]));
  });
});

describe("ML-DSA primitives", () => {
  it("signs and verifies ML-DSA-44 with a context string", () => {
    const keys = generateMlDsa44Keypair();
    expect(keys.publicKey.length).toBe(ML_DSA44_PUBLIC_KEY_LEN);
    expect(keys.secretKey.length).toBe(ML_DSA44_SECRET_KEY_LEN);
    const message = new TextEncoder().encode("pq402-mldsa44");
    const context = new Uint8Array(32).fill(7);
    const signature = signMlDsa44(message, keys.secretKey, { context, deterministic: true });
    expect(signature.length).toBe(ML_DSA44_SIGNATURE_LEN);
    expect(verifyMlDsa44(signature, message, keys.publicKey, { context })).toBe(true);
    expect(verifyMlDsa44(signature, message, keys.publicKey, { context: new Uint8Array(32) })).toBe(false);
  });

  it("signs and verifies ML-DSA-65", () => {
    const keys = generateMlDsa65Keypair();
    const message = new TextEncoder().encode("pq402-mldsa65");
    const signature = signMlDsa65(message, keys.secretKey, { deterministic: true });
    expect(signature.length).toBe(ML_DSA65_SIGNATURE_LEN);
    expect(verifyMlDsa65(signature, message, keys.publicKey)).toBe(true);
    expect(verifyMlDsa65(signature, new TextEncoder().encode("other"), keys.publicKey)).toBe(false);
  });

  it("derives a stable SIMD-0759 ML-DSA-44 wallet from a 32-byte seed", () => {
    const seed = new Uint8Array(32).fill(9);
    const a = deriveMlDsa44Keypair(seed);
    const b = deriveMlDsa44Keypair(seed);
    expect(bytesToHex(a.publicKey)).toBe(bytesToHex(b.publicKey));
    expect(bytesToHex(a.xi)).not.toBe(bytesToHex(seed));
    const address = findTypedSignerAddress(a.publicKey);
    expect(address.address.length).toBe(32);
    expect(address.bump).toBeGreaterThanOrEqual(0);
  });
});

describe("BLAKE3 transaction ids and live Edgenet fixtures", () => {
  it("matches the confirmed Edgenet v2 transaction id", () => {
    const message = new Uint8Array(readFileSync(join(fixtures, "edgenet-v2-message.bin")));
    const txid = transactionIdHex(message);
    expect(txid).toBe("941da7845a160243b8036109a0ce925b4ead1c72cda742a789a0fee32b60373c");
    expect(bytesToHex(hashTransactionMessage(message))).toBe(txid);
    expect(blake3Hash(message).length).toBe(32);
  });

  it("derives the live typed-signer address from the inline ML-DSA-44 public key", () => {
    const wire = new Uint8Array(readFileSync(join(fixtures, "edgenet-v2-tx.bin")));
    const parsed = parseTransactionV2(wire);
    const typed = parsed.signatures[0]!;
    expect(typed.scheme).toBe(0x01);
    expect(typed.bump).toBe(255);
    expect(typed.publicKey?.length).toBe(1312);
    const derived = typedSignerAddressAtBump(typed.publicKey!, typed.bump!);
    expect(base58Encode(derived)).toBe("A61tYkwbRSLFH3q9J54zSJ8CTCRMLttbwAJGcmjEhfP4");
    expect(base58Encode(parsed.addresses[0]!)).toBe("A61tYkwbRSLFH3q9J54zSJ8CTCRMLttbwAJGcmjEhfP4");
  });
});
