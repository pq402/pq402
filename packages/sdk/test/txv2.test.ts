import { describe, expect, it } from "vitest";
import {
  attachSignature,
  buildBridgeTransaction,
  buildDualSignedPaymentMessage,
  computeTransactionId,
  deriveMlDsa44Keypair,
  encodeMlDsaTypedSignature,
  estimateDualSignedPaymentSize,
  findSystemTransfer,
  MAX_TX_V2_BYTES,
  ML_DSA44_TYPED_SIGNATURE_LEN,
  parseTransactionV2,
  serializeMessageV2,
  serializeTransactionV2,
  signerFromKeypair,
  TX_VERSION_V2,
  typedSignerAddressAtBump,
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

describe("a number that its field can't hold is refused, not cut short", () => {
  type Message = Parameters<typeof serializeMessageV2>[0];
  const instruction = { programIndex: 1, accountIndexes: [0], data: new Uint8Array(1) };
  const valid: Message = {
    numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1, lifetimeSpecifier: new Uint8Array(32),
    addresses: [1, 2].map((fill) => new Uint8Array(32).fill(fill)), instructions: [instruction], computeUnitLimit: 1, loadedAccountsDataSizeLimit: 1,
  };
  const build = (over: Partial<Message>) => serializeMessageV2({ ...valid, ...over });
  const oneByte: Record<string, (value: number) => Uint8Array> = {
    numRequiredSignatures: (value) => build({ numRequiredSignatures: value }),
    numReadonlySignedAccounts: (value) => build({ numRequiredSignatures: 255, numReadonlySignedAccounts: value }),
    numReadonlyUnsignedAccounts: (value) => build({ numReadonlyUnsignedAccounts: value }),
    programIndex: (value) => build({ instructions: [{ ...instruction, programIndex: value }] }),
    accountIndexes: (value) => build({ instructions: [{ ...instruction, accountIndexes: [0, value] }] }),
    "the bump of a signature": (value) => encodeMlDsaTypedSignature(value, new Uint8Array(1312), new Uint8Array(2420)),
    "the scheme of an address": (value) => typedSignerAddressAtBump(wallet(1).publicKey, wallet(1).bump, value),
    "the bump of an address": (value) => typedSignerAddressAtBump(wallet(1).publicKey, value),
  };
  it.each(Object.entries(oneByte))("%s takes one byte", (_, encode) => {
    for (const value of [256, 257, 65_536, 2 ** 32 + 1, -1, -256, 1.5, NaN, Infinity]) expect(() => encode(value), String(value)).toThrow();
  });

  it("doesn't round the bump of an address", () => {
    const signer = [1, 2, 3, 4, 5, 6].map(wallet).find(({ bump }) => bump < 255)!;
    expect(typedSignerAddressAtBump(signer.publicKey, signer.bump)).toEqual(signer.address);
    expect(() => typedSignerAddressAtBump(signer.publicKey, signer.bump + 0.5)).toThrow("not an integer");
  });

  it("says which number it was", () => {
    expect(() => oneByte.programIndex!(257)).toThrow("257 doesn't fit in u8");
    expect(() => oneByte.accountIndexes!(-1)).toThrow("-1 doesn't fit in u8");
    expect(() => oneByte.accountIndexes!(1.5)).toThrow("1.5 cannot be converted to a BigInt because it is not an integer");
  });

  it("keeps the largest and the smallest value", () => {
    const at = build({}).length - 6;
    const encoded = build({ instructions: [{ programIndex: 255, accountIndexes: [0, 255], data: new Uint8Array(0xffff) }] });
    expect([...encoded.subarray(at, at + 6)]).toEqual([255, 2, 0xff, 0xff, 0, 255]);
    expect(encoded).toHaveLength(at + 6 + 0xffff);
  });

  it("covers counts and lengths", () => {
    const accounts = (count: number) => build({ instructions: [{ ...instruction, accountIndexes: new Array<number>(count).fill(0) }] });
    expect(accounts(255)).toHaveLength(accounts(0).length + 255);
    expect(() => accounts(256)).toThrow("256 doesn't fit in u8");
    expect(() => build({ instructions: [{ ...instruction, data: new Uint8Array(0x10000) }] })).toThrow("exceeds u16");
    expect(() => build({ addresses: new Array<Uint8Array>(256).fill(new Uint8Array(32)) })).toThrow("Too many addresses");
    expect(() => build({ instructions: new Array<typeof instruction>(256).fill(instruction) })).toThrow("Too many instructions");
  });

  it.each(["computeUnitLimit", "loadedAccountsDataSizeLimit"] as const)("%s takes four bytes", (name) => {
    expect(() => build({ [name]: 2 ** 32 - 1 })).not.toThrow();
    for (const value of [2 ** 32, -1, 1.5]) expect(() => build({ [name]: value }), String(value)).toThrow();
  });

  it("a Mainnet transaction never holds another amount or fee than it was given", () => {
    const [payer, payTo, recentBlockhash] = [5, 6, 7].map((fill) => base58Encode(new Uint8Array(32).fill(fill))) as [string, string, string];
    const bridge = (over: object) => buildBridgeTransaction({ payer, payTo, asset: "SOL", amount: 1n, authorizationHash: "0".repeat(64), recentBlockhash, ...over });
    expect(() => bridge({ amount: 2n ** 64n - 1n, computeUnitPrice: 2n ** 64n - 1n })).not.toThrow();
    for (const value of [2n ** 64n + 1n, -1n]) {
      expect(() => bridge({ amount: value })).toThrow(`${value} doesn't fit in u64`);
      expect(() => bridge({ computeUnitPrice: value })).toThrow(`${value} doesn't fit in u64`);
    }
    // The memo's length has one byte, and only up to 127.
    expect(() => bridge({ authorizationHash: "0".repeat(121) })).not.toThrow();
    for (const length of [122, 250, 300]) expect(() => bridge({ authorizationHash: "0".repeat(length) }), String(length)).toThrow("too long");
  });
});
