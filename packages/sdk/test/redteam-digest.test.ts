import { describe, expect, it } from "vitest";
import {
  agentFromKeypair, base58Encode, buildBridgeTransaction, checkSignedBridgeTransaction, concatBytes, createFacilitator, deriveMlDsa44Keypair, deriveMlDsa65Keypair, digestBridgeTransaction,
  mainnetWalletFromSecretKey, MemoryPaymentStore, NETWORK_MAINNET_BRIDGE, signBridgeAuthorization, utf8ToBytes, type FacilitatorRequest,
} from "../src/index.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";

/** Attacks on the digest of the exact transaction. */
const fill = (n: number) => new Uint8Array(32).fill(n);
const buyer = mainnetWalletFromSecretKey(fill(21));
const seller = mainnetWalletFromSecretKey(fill(22)).address;
const HASH = "ab".repeat(32);
const build = (authorizationHash = HASH) => buildBridgeTransaction({ payer: buyer.address, payTo: seller, asset: "SOL", amount: 1_000_000n, authorizationHash, recentBlockhash: base58Encode(fill(8)) });
const sign = (wire: Uint8Array) => buyer.signTransaction(wire) as Uint8Array;
const wire = build();
const { transactionDigest } = digestBridgeTransaction(wire);
const expected = { payTo: seller, asset: "SOL", amount: 1_000_000n, authorizationHash: HASH, transactionDigest };
/** Adds an instruction. The last two accounts are the Memo and Compute Budget programs. */
function add(tx: Uint8Array, data: Uint8Array, fromEnd = 2): Uint8Array {
  const keys = tx[68]!;
  const count = 69 + 32 * keys + 32;
  return concatBytes(tx.subarray(0, count), Uint8Array.of(tx[count]! + 1), tx.subarray(count + 1), Uint8Array.of(keys - fromEnd, 0, data.length), data);
}

describe("memos that read as something else", () => {
  const BOM = Uint8Array.of(0xef, 0xbb, 0xbf);
  const memo = utf8ToBytes(`pq402:${HASH}`);
  it.each<[string, Uint8Array]>([
    ["a byte order mark in front", concatBytes(BOM, memo)],
    ["bytes that aren't UTF-8 behind it", concatBytes(memo, Uint8Array.of(0xff))],
    ["a zero byte behind it", concatBytes(memo, Uint8Array.of(0))],
    ["capital hex", utf8ToBytes(`pq402:${HASH.toUpperCase()}`)],
    ["fullwidth digits", utf8ToBytes(`pq402:${"\uff10".repeat(20)}`)],
    ["only invalid bytes", Uint8Array.of(0xff, 0xfe, 0x80)],
  ])("a second memo with %s is never accepted for the digest", (_name, data) => {
    const changed = sign(add(wire, data));
    let result: unknown;
    try {
      result = checkSignedBridgeTransaction(changed, expected);
    } catch (error) {
      result = { threw: String(error) };
    }
    expect(result).toEqual({ reason: "transaction_digest_mismatch" });
  });

  it("a memo of another program is covered, not taken as the slot", () => {
    // The Compute Budget program gets the text instead.
    const changed = add(wire, memo, 1);
    expect(digestBridgeTransaction(changed).transactionDigest).not.toBe(transactionDigest);
    expect(checkSignedBridgeTransaction(sign(changed), expected)).toHaveProperty("reason");
  });

  it("the digest of a transaction whose only memo is prefixed doesn't exist", () => {
    const at = Buffer.from(wire).indexOf("pq402:");
    const only = concatBytes(wire.subarray(0, at - 1), Uint8Array.of(memo.length + 3), BOM, wire.subarray(at));
    expect(() => digestBridgeTransaction(only)).toThrow();
    expect(checkSignedBridgeTransaction(sign(only), expected)).toEqual({ reason: "transaction_digest_mismatch" });
  });
});

describe("encodings", () => {
  it("every longer spelling of every length is refused", () => {
    // A length n as [n | 0x80, 0] and as [n | 0x80, 0x80, 0].
    for (let i = 0; i < wire.length; i += 1) {
      if (i > 0 && i < 65) continue;
      for (const tail of [[0], [0x80, 0]]) {
        const longer = concatBytes(wire.subarray(0, i), Uint8Array.of(wire[i]! | 0x80, ...tail), wire.subarray(i + 1));
        let digest = "";
        try {
          digest = digestBridgeTransaction(longer).transactionDigest;
        } catch {
          // What it should do.
        }
        expect(digest, String(i)).not.toBe(transactionDigest);
      }
    }
  });

  it("versioned transactions have no digest", () => {
    const body = wire.subarray(65);
    for (const version of [0x80, 0x81, 0x82]) {
      for (const tail of [[], [0]]) {
        const versioned = concatBytes(wire.subarray(0, 65), Uint8Array.of(version), body, Uint8Array.of(...tail));
        expect(() => digestBridgeTransaction(versioned)).toThrow();
        expect(checkSignedBridgeTransaction(sign(wire).length ? versioned : wire, expected)).toEqual({ reason: "invalid_payload" });
      }
    }
  });

  it("two signatures, none, or another count of signers have no digest", () => {
    for (const count of [0, 2, 0x81]) expect(() => digestBridgeTransaction(concatBytes(Uint8Array.of(count), wire.subarray(1)))).toThrow();
    const two = wire.slice();
    two[65] = 2;
    expect(() => digestBridgeTransaction(two)).toThrow();
  });
});

describe("the facilitator", () => {
  const authorizationKey = deriveMlDsa65Keypair(fill(24));
  const keypair = deriveMlDsa44Keypair(fill(1));
  function world() {
    const chain = new FakeMainnet();
    chain.sol.set(buyer.address, 1_000_000_000n);
    const facilitator = createFacilitator({ keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false }, rpc: new FakeRpc(), store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false });
    return { chain, facilitator };
  }
  const authorize = (digest: string | undefined, nonce = "bg==") =>
    signBridgeAuthorization({ payTo: seller, amount: "1000000", asset: "SOL", resource: "https://shop.test/report", nonce, expiresAt: new Date(Date.now() + 600_000).toISOString(), ...(digest && { transactionDigest: digest }) }, authorizationKey);
  const requestOf = (authorization: object, transaction: string) => {
    const terms = { scheme: "exact", network: NETWORK_MAINNET_BRIDGE, amount: "1000000", asset: "SOL", payTo: seller, maxTimeoutSeconds: 60 };
    return { x402Version: 2, paymentRequirements: terms, paymentPayload: { x402Version: 2, resource: { url: "https://shop.test/report" }, accepted: terms, payload: { mode: NETWORK_MAINNET_BRIDGE, authorization, transaction } } } as unknown as FacilitatorRequest;
  };

  it("takes the bound transaction once, and never for another authorization with the same digest", async () => {
    const { chain, facilitator } = world();
    const [first, second] = [authorize(transactionDigest), authorize(transactionDigest, "bw==")];
    // The digest leaves the hash out, so both name the same one.
    expect(first.hash).not.toBe(second.hash);
    const transaction = await chain.rpc().sendTransaction(sign(build(first.hash)));
    expect((await facilitator.settle(requestOf(second, transaction))).errorReason).toBe("authorization_not_in_transaction");
    const results = await Promise.all([1, 2, 3].map(() => facilitator.settle(requestOf(first, transaction))));
    expect(results.filter((item) => item.success)).toHaveLength(1);
    expect(results.find((item) => item.success)!.receipt!.fields.transactionDigest).toBe(transactionDigest);
  });

  it("refuses an authorization with the digest of zeros or of the plain message", async () => {
    const { chain, facilitator } = world();
    for (const wrong of ["0".repeat(64), digestBridgeTransaction(wire).messageSha256]) {
      const authorization = authorize(wrong);
      const transaction = await chain.rpc().sendTransaction(sign(build(authorization.hash)));
      expect((await facilitator.settle(requestOf(authorization, transaction))).errorReason).toBe("transaction_digest_mismatch");
      chain.landed.clear();
    }
  });
});
