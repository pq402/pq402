import { MAX_TX_V2_BYTES, ML_DSA44_PUBLIC_KEY_LEN, ML_DSA44_SIGNATURE_LEN, ML_DSA44_TYPED_SIGNATURE_LEN, serializeMessageV2 } from "@pq402xyz/sdk";
import { describe, expect, it } from "vitest";
import { budget, envelopes, MESSAGE_BYTES, schemes } from "@/lib/budget";

describe("byte budget", () => {
  it("uses the SDK's own sizes", () => {
    expect(schemes.mldsa.perSigner).toBe(ML_DSA44_TYPED_SIGNATURE_LEN);
    expect(schemes.mldsa.perSigner).toBe(ML_DSA44_PUBLIC_KEY_LEN + ML_DSA44_SIGNATURE_LEN + 2);
    expect(schemes.ed25519.perSigner).toBe(64 + 1);
    expect(envelopes.v2.bytes).toBe(MAX_TX_V2_BYTES);
    // The headline says 57 times.
    expect(Math.round(schemes.mldsa.perSigner / schemes.ed25519.perSigner)).toBe(57);
  });
  it("fits one signer under 4,096 bytes, and needs 8,192 for two", () => {
    expect(budget("mldsa", "v1", 1)).toMatchObject({ total: 3898, left: 198, fits: true });
    expect(budget("mldsa", "v1", 2)).toMatchObject({ total: 7632, left: -3536, fits: false });
  });
  it("has the same message size with one signer or two", () => {
    const [agent, other, program] = [1, 2, 0].map((n) => new Uint8Array(32).fill(n)) as [Uint8Array, Uint8Array, Uint8Array];
    const size = (numRequiredSignatures: number) => serializeMessageV2({
      numRequiredSignatures, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1, lifetimeSpecifier: new Uint8Array(32),
      addresses: [agent, other, program], instructions: [{ programIndex: 2, accountIndexes: [0, 1], data: new Uint8Array(12) }],
    }).length;
    expect([size(1), size(2)]).toEqual([MESSAGE_BYTES, MESSAGE_BYTES]);
  });
  it("fits two ML-DSA-44 signers only in the 8,192-byte envelope", () => {
    expect(budget("mldsa", "v2")).toMatchObject({ signatures: 7468, total: 7632, left: 560, fits: true });
    expect(budget("mldsa", "v1").fits).toBe(false);
    expect(budget("mldsa", "legacy")).toMatchObject({ left: -6400, fits: false });
    expect(budget("ed25519", "legacy").fits).toBe(true);
  });
});
