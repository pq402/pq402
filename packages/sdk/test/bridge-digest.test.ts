import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair,
  base58Encode,
  bridgeFetch,
  broadcastBridgePayment,
  buildBridgeTransaction,
  checkSignedBridgeTransaction,
  concatBytes,
  createFacilitator,
  createPaywall,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  digestBridgeTransaction,
  mainnetWalletFromSecretKey,
  MemoryPaymentStore,
  NETWORK_MAINNET_BRIDGE,
  prepareBridgePayment,
  qavviReviewChallenge,
  sendPayment,
  signBridgeAuthorization,
  signDeliveryReceipt,
  splitAmounts,
  utf8ToBytes,
  verifyBridgeAuthorization,
  verifyDeliveryReceipt,
  verifyQavviReviewBinding,
  type BridgePaymentOptions,
  type Facilitator,
  type FacilitatorRequest,
  type PreparedBridgePayment,
  type SignedBridgeAuthorization,
  type SignedDeliveryReceipt,
} from "../src/index.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const buyer = mainnetWalletFromSecretKey(fill(21));
const [seller, partner] = [22, 23].map((n) => mainnetWalletFromSecretKey(fill(n)).address) as [string, string];
const keypair = deriveMlDsa44Keypair(fill(1));
const receiptKey = deriveMlDsa65Keypair(fill(2));
const authorizationKey = deriveMlDsa65Keypair(fill(24));
const PRICE = 1_000_000n;
const URL_A = "https://shop.test/report";
const API = "https://facilitator.test/api/v1";
/** The blockhash that the stand-in network gives out. */
const recentBlockhash = base58Encode(fill(8));
const HASH = "ab".repeat(32);
const splits = splitAmounts(PRICE, [{ payTo: seller, bps: 7_500 }, { payTo: partner, bps: 2_500 }]);

type Build = Parameters<typeof buildBridgeTransaction>[0];
const build = (over: Partial<Build> = {}) =>
  buildBridgeTransaction({ payer: buyer.address, payTo: seller, asset: "SOL", amount: PRICE, authorizationHash: HASH, recentBlockhash, ...over });
const sign = (wire: Uint8Array) => buyer.signTransaction(wire) as Uint8Array;
/** Adds an instruction at the end. `program` is counted from the end of the account list. */
function withInstruction(wire: Uint8Array, program: number, data: Uint8Array): Uint8Array {
  const keys = wire[68]!;
  const count = 69 + 32 * keys + 32;
  return concatBytes(wire.subarray(0, count), Uint8Array.of(wire[count]! + 1), wire.subarray(count + 1), Uint8Array.of(keys - program, 0, data.length), data);
}
/** In these transactions the last two accounts are the Memo and Compute Budget programs. */
const addMemo = (wire: Uint8Array, text: string) => withInstruction(wire, 2, utf8ToBytes(text));
const addHeapFrame = (wire: Uint8Array) => withInstruction(wire, 1, Uint8Array.of(1, 0, 128, 0, 0));

describe("addresses of another length", () => {
  const long = (n: number) => base58Encode(new Uint8Array(n).fill(7));

  it("never builds a payment to someone else from an address and a blockhash that make up for each other", () => {
    // Together they are as long as a correct pair, so the result could be parsed, with another recipient.
    expect(() => build({ payTo: long(31), recentBlockhash: long(33) })).toThrow("Address must decode to 32 bytes");
    expect(() => build({ recentBlockhash: long(33) })).toThrow("Blockhash must decode to 32 bytes");
  });

  it.each(["SOL", "USDC"])("refuses each address of a payment in %s", (asset) => {
    for (const wrong of [long(31), long(33), ""]) {
      for (const over of [{ payer: wrong }, { payTo: wrong }, { reference: wrong }]) expect(() => build({ asset, ...over })).toThrow("must decode to 32 bytes");
    }
    expect(build({ asset, reference: long(32) }).length).toBeGreaterThan(0);
  });
});

describe("the digest of a transaction", () => {
  const wire = build();
  const digests = digestBridgeTransaction(wire);

  it("doesn't depend on the authorization's hash or the signature, and on everything else", () => {
    const other = digestBridgeTransaction(build({ authorizationHash: "cd".repeat(32) }));
    expect(other.transactionDigest).toBe(digests.transactionDigest);
    expect([other.authorizationHash, digests.authorizationHash]).toEqual(["cd".repeat(32), HASH]);
    expect(other.messageSha256).not.toBe(digests.messageSha256);
    expect(other.messageBlake3).not.toBe(digests.messageBlake3);
    expect(digestBridgeTransaction(sign(wire))).toEqual(digests);
    const changes: Partial<Build>[] = [
      { recentBlockhash: base58Encode(fill(9)) }, { computeUnitPrice: 10_001n }, { amount: PRICE + 1n }, { payTo: partner }, { payer: partner }, { asset: "USDC" }, { reference: base58Encode(fill(77)) }, { splits },
    ];
    const seen = changes.map((change) => digestBridgeTransaction(build(change)).transactionDigest);
    expect(new Set([...seen, digests.transactionDigest]).size).toBe(changes.length + 1);
  });

  it("reads the caller's bytes and never changes them, also in a Node.js Buffer", () => {
    const buffer = Buffer.from(wire);
    expect(digestBridgeTransaction(buffer)).toEqual(digests);
    expect(buffer.equals(wire)).toBe(true);
    const inside = new Uint8Array(wire.length + 9);
    inside.set(wire, 5);
    expect(digestBridgeTransaction(inside.subarray(5, 5 + wire.length))).toEqual(digests);
  });

  it.each<[string, Partial<Build>]>([["SOL", {}], ["USDC", { asset: "USDC" }], ["a USDC split", { asset: "USDC", splits }]])("catches every changed bit of the message, for %s", async (_name, input) => {
    const original = build(input);
    const { transactionDigest } = digestBridgeTransaction(original);
    const expected = { payTo: seller, asset: input.asset ?? "SOL", amount: PRICE, authorizationHash: HASH, splits: input.splits, transactionDigest };
    expect(checkSignedBridgeTransaction(sign(original), expected)).toMatchObject({ payer: buyer.address, digests: { transactionDigest } });
    for (let i = 65; i < original.length; i += 1) {
      for (let bit = 0; bit < 8; bit += 1) {
        const changed = original.slice();
        changed[i]! ^= 1 << bit;
        let same = false;
        try {
          const found = digestBridgeTransaction(changed);
          same = found.transactionDigest === transactionDigest && found.authorizationHash === HASH;
        } catch {
          // Not a transaction with one PQ402 memo.
        }
        expect(same, `byte ${i}, bit ${bit}`).toBe(false);
      }
      // The wallet's own signature over the changed bytes doesn't help.
      const changed = original.slice();
      changed[i]! ^= 1;
      expect(checkSignedBridgeTransaction(sign(changed), expected), `byte ${i}`).toHaveProperty("reason");
    }
  });

  it.each<[string, Uint8Array]>([
    ["another PQ402 memo", addMemo(wire, `pq402:${"cd".repeat(32)}`)],
    ["the same memo twice", addMemo(wire, `pq402:${HASH}`)],
    ["a second memo that only starts like one", addMemo(wire, "pq402:x")],
    ["a memo with zeros in place of the hash", addMemo(wire, `pq402:${"0".repeat(64)}`)],
  ])("refuses %s", (_name, changed) => {
    expect(() => digestBridgeTransaction(changed)).toThrow("exactly one PQ402 memo");
    expect(checkSignedBridgeTransaction(sign(changed), { payTo: seller, asset: "SOL", amount: PRICE, authorizationHash: HASH, transactionDigest: digests.transactionDigest })).toEqual({ reason: "transaction_digest_mismatch" });
  });

  it("covers a memo of another kind like any other instruction", () => {
    const [a, b] = ["thanks", "thanks!"].map((text) => digestBridgeTransaction(addMemo(wire, text)));
    expect(new Set([a!.transactionDigest, b!.transactionDigest, digests.transactionDigest]).size).toBe(3);
  });

  it("refuses a memo with another authorization's hash", () => {
    const signed = sign(build({ authorizationHash: "cd".repeat(32) }));
    expect(checkSignedBridgeTransaction(signed, { payTo: seller, asset: "SOL", amount: PRICE, authorizationHash: HASH, transactionDigest: digests.transactionDigest })).toEqual({ reason: "authorization_not_in_transaction" });
  });
});

let chain: FakeMainnet;
let store: MemoryPaymentStore;
let facilitator: Facilitator;

beforeEach(() => {
  chain = new FakeMainnet();
  chain.sol.set(buyer.address, 1_000_000_000n);
  for (const [owner, amount] of [[buyer.address, 5_000_000n], [seller, 0n], [partner, 0n]] as const) chain.usdc.set(owner, amount);
  store = new MemoryPaymentStore();
  facilitator = createFacilitator({
    keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: receiptKey, ephemeral: false },
    rpc: new FakeRpc(), store, mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false,
  });
});

const shop = (async (input, init) => {
  if (String(input) === `${API}/status`) return Response.json(await facilitator.getStatus());
  const paywall = createPaywall({ networks: [NETWORK_MAINNET_BRIDGE], payTo: seller, priceLamports: PRICE, priceUsdc: PRICE, facilitator });
  return paywall(new Request(input, init), () => new Response("report"));
}) as typeof fetch;
const options = (over: Partial<BridgePaymentOptions> = {}): BridgePaymentOptions => ({
  wallet: buyer, authorizationKey, rpc: chain.rpc(), api: API, maxLamports: PRICE, fetch: shop, bindTransaction: true, ...over,
});
const inUsdc = { maxLamports: undefined, maxUsdc: PRICE };
const prepare = async (over: Partial<BridgePaymentOptions> = {}) => prepareBridgePayment(URL_A, await shop(URL_A), options(over));
const authorizationOf = (payment: PreparedBridgePayment) => (payment.payload.payload as { authorization: SignedBridgeAuthorization }).authorization;
const request = (payment: PreparedBridgePayment): FacilitatorRequest => structuredClone({ x402Version: 2, paymentPayload: payment.payload, paymentRequirements: payment.terms });
/** A wallet that signs something else than it was given. */
const wallet = (change: (wire: Uint8Array) => Uint8Array) => ({ address: buyer.address, signTransaction: (wire: Uint8Array) => sign(change(wire)) });

describe("a payment that binds its transaction", () => {
  it.each<[string, Partial<BridgePaymentOptions>]>([["SOL", {}], ["USDC", inUsdc]])("names the exact bytes in the authorization and the receipt, in %s", async (_name, limits) => {
    const { response, receipt, receiptProblem, payment } = await bridgeFetch(URL_A, undefined, options(limits));
    expect([response.status, receiptProblem]).toEqual([200, null]);
    const { authorizationHash, ...digests } = digestBridgeTransaction(payment!.signedTransaction);
    const authorization = authorizationOf(payment!);
    expect(authorization.fields.transactionDigest).toBe(digests.transactionDigest);
    expect(authorization.hash).toBe(authorizationHash);
    expect(receipt!.fields).toMatchObject({ ...digests, authorizationHash });
    // What landed is what was signed.
    expect(digestBridgeTransaction(chain.landed.get(payment!.transaction)!.wire)).toMatchObject(digests);
  });

  it.each<[string, (wire: Uint8Array) => Uint8Array]>([
    ["adds an instruction", addHeapFrame],
    ["adds a memo", (wire) => addMemo(wire, "sent with a wallet")],
    ["adds a PQ402 memo", (wire) => addMemo(wire, `pq402:${HASH}`)],
    ["takes a newer blockhash", (wire) => wire.slice().fill(9, 69 + 32 * wire[68]!, 101 + 32 * wire[68]!)],
    ["raises the priority fee", (wire) => build({ authorizationHash: digestBridgeTransaction(wire).authorizationHash, computeUnitPrice: 20_000n })],
    ["changes which accounts are read-only", (wire) => { const next = wire.slice(); next[67]! -= 1; return next; }],
    ["orders the accounts in another way", (wire) => {
      // Swaps the last two accounts, and the instructions that name them. It does exactly the same.
      const next = wire.slice(), keys = wire[68]!, at = 69 + 32 * (keys - 2);
      next.set(wire.subarray(at + 32, at + 64), at);
      next.set(wire.subarray(at, at + 32), at + 32);
      const first = 69 + 32 * keys + 33;
      for (const offset of [first, first + 8]) next[offset] = keys - 2;
      next[wire.length - 73] = keys - 1;
      return next;
    }],
  ])("sends nothing if the wallet %s", async (_name, change) => {
    await expect(bridgeFetch(URL_A, undefined, options({ wallet: wallet(change) }))).rejects.toThrow("The wallet changed the authorized transaction, so it wasn't sent");
    expect(chain.calls).not.toContain("sendTransaction");
  });

  it("sends nothing if the wallet's account changed after the authorization", async () => {
    const signTransaction = vi.fn(buyer.signTransaction);
    let address = buyer.address;
    const moving = { get address() { return address; }, signTransaction };
    await expect(bridgeFetch(URL_A, undefined, options({
      wallet: moving,
      review: ({ challenge }) => { address = partner; return { evidence: { challenge } }; },
    }))).rejects.toThrow("changed after it was authorized");
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it("is off by default, so a wallet may still add a fee, and always on with a review", async () => {
    const plain = await prepare({ bindTransaction: undefined, wallet: wallet(addHeapFrame) });
    expect(authorizationOf(plain).fields).not.toHaveProperty("transactionDigest");
    const review = ({ challenge }: { challenge: string }) => ({ evidence: { challenge } });
    for (const bindTransaction of [undefined, false]) {
      expect(authorizationOf(await prepare({ bindTransaction, review })).fields.transactionDigest).toMatch(/^[0-9a-f]{64}$/);
    }
    await expect(prepare({ bindTransaction: undefined, review, wallet: wallet(addHeapFrame) })).rejects.toThrow("changed the authorized transaction");
  });

  it("reports a receipt with other digests, or without them", async () => {
    const payment = await prepare();
    await broadcastBridgePayment(payment, chain.rpc());
    const answer = async (change: (fields: Partial<SignedDeliveryReceipt["fields"]>) => void) =>
      sendPayment(payment, {
        fetch: (async () => {
          const { receipt } = await (facilitator.settle(request(payment)));
          store = new MemoryPaymentStore();
          Object.assign(facilitator, { store });
          const fields = { ...receipt!.fields };
          change(fields);
          return new Response("ok", { headers: { "x-pq402-receipt": btoa(JSON.stringify(signDeliveryReceipt(fields, receiptKey))) } });
        }) as typeof fetch,
      }).then(({ receiptProblem }) => receiptProblem);
    expect(await answer(() => undefined)).toBeNull();
    expect(await answer((fields) => delete fields.transactionDigest)).toBe("for another transaction digest");
    expect(await answer((fields) => (fields.transactionDigest = HASH))).toBe("for another transaction digest");
    expect(await answer((fields) => delete fields.messageSha256)).toBe("for other transaction bytes");
    expect(await answer((fields) => (fields.messageBlake3 = HASH))).toBe("for other transaction bytes");
  });
});

describe("the facilitator compares the finalized bytes", () => {
  /** The payer's wallet signs another transaction for the same authorization and sends it without this SDK. */
  async function sentAnother(change: (wire: Uint8Array) => Uint8Array, over: Partial<BridgePaymentOptions> = {}) {
    const payment = await prepare(over);
    const transaction = await chain.rpc().sendTransaction(sign(change(payment.signedTransaction)));
    const changed = request(payment);
    (changed.paymentPayload.payload as { transaction: string }).transaction = transaction;
    return { changed, transaction };
  }

  it("refuses a transaction that pays correctly and differs in anything else, and doesn't use it up", async () => {
    for (const over of [{}, inUsdc]) {
      const { changed, transaction } = await sentAnother(addHeapFrame, over);
      expect(await facilitator.verify(changed)).toEqual({ isValid: false, invalidReason: "transaction_digest_mismatch", invalidMessage: undefined });
      expect((await facilitator.settle(changed)).errorReason).toBe("transaction_digest_mismatch");
      expect(await store.claim(`mainnet:${transaction}`, 1)).toBe(true);
    }
  });

  it("accepts the same transaction if the authorization doesn't bind it", async () => {
    const { changed } = await sentAnother(addHeapFrame, { bindTransaction: undefined });
    const { success, receipt } = await facilitator.settle(changed);
    expect(success).toBe(true);
    for (const name of ["transactionDigest", "messageSha256", "messageBlake3"]) expect(receipt!.fields).not.toHaveProperty(name);
  });

  it("fails closed if the RPC server doesn't give the bytes, or gives others", async () => {
    const payment = await prepare();
    await broadcastBridgePayment(payment, chain.rpc());
    const entry = chain.landed.get(payment.transaction)!;
    let looks = 0;
    chain.before = (method) => {
      if (method === "getTransaction" && ++looks === 2) throw { code: -32000, message: chain.url };
    };
    const down = await facilitator.verify(request(payment));
    expect(down.invalidReason).toBe("mainnet_unavailable");
    expect(JSON.stringify(down)).not.toContain("mainnet.test");
    chain.before = () => undefined;
    const wire = entry.wire;
    for (const other of [sign(addHeapFrame(wire)), concatBytes(wire, Uint8Array.of(0)), concatBytes(wire.subarray(0, 65), Uint8Array.of(0x80), wire.subarray(65), Uint8Array.of(0))]) {
      entry.wire = other;
      expect((await facilitator.verify(request(payment))).invalidReason).toBe("transaction_digest_mismatch");
    }
    entry.wire = wire;
    expect((await facilitator.settle(request(payment))).success).toBe(true);
  });

  it("refuses a digest that someone adds, removes or changes in a signed authorization", async () => {
    const [bound, plain] = [await prepare(), await prepare({ bindTransaction: undefined })];
    for (const [payment, transactionDigest, reason] of [[bound, HASH, "invalid_signature"], [bound, undefined, "invalid_signature"], [plain, HASH, "invalid_signature"], [bound, "AB", "invalid_authorization"], [bound, null, "invalid_authorization"]] as const) {
      const copy = request(payment);
      const { fields } = (copy.paymentPayload.payload as unknown as { authorization: { fields: Record<string, unknown> } }).authorization;
      if (transactionDigest === undefined) delete fields.transactionDigest;
      else fields.transactionDigest = transactionDigest;
      expect((await facilitator.verify(copy)).invalidReason).toBe(reason);
    }
  });

  it("settles a split for an order, with every digest in the receipt", async () => {
    const order = "12".repeat(32);
    const bytes = (authorizationHash: string) => build({ asset: "USDC", splits, authorizationHash });
    const { transactionDigest } = digestBridgeTransaction(bytes("0".repeat(64)));
    const authorization = signBridgeAuthorization(
      { payTo: seller, amount: String(PRICE), asset: "USDC", resource: URL_A, nonce: "bg==", expiresAt: new Date(Date.now() + 60_000).toISOString(), splits, order, transactionDigest },
      authorizationKey,
    );
    const wire = sign(bytes(authorization.hash));
    const settle = async (signed: Uint8Array) => {
      const transaction = await chain.rpc().sendTransaction(signed);
      const terms = { scheme: "exact-split", network: NETWORK_MAINNET_BRIDGE, amount: String(PRICE), asset: "USDC", payTo: "extra.splits", maxTimeoutSeconds: 60, extra: { splits, orderDigest: order } };
      return facilitator.settle({
        x402Version: 2, paymentRequirements: terms, paymentPayload: { x402Version: 2, resource: { url: URL_A }, accepted: terms, payload: { mode: NETWORK_MAINNET_BRIDGE, authorization, transaction } },
      } as FacilitatorRequest);
    };
    expect((await settle(sign(addHeapFrame(wire)))).errorReason).toBe("transaction_digest_mismatch");
    const { success, receipt } = await settle(wire);
    expect(success).toBe(true);
    const { authorizationHash, ...digests } = digestBridgeTransaction(wire);
    expect(receipt!.fields).toMatchObject({ splits, order, authorizationHash, ...digests });
    expect(verifyDeliveryReceipt(receipt!, receiptKey.publicKey).valid).toBe(true);
    expect(chain.usdc.get(partner)).toBe(500_000n);
  });
});

describe("a review and the exact transaction", () => {
  const evidenceOf = (challenge: string) => ({ version: "v1", challenge });
  const reviewed = async () => {
    let evidence!: { version: string; challenge: string };
    const { payment, receipt } = await bridgeFetch(URL_A, undefined, options({
      bindTransaction: undefined,
      review: ({ challenge, fields }) => {
        // The digest is there before the review, and the challenge covers it.
        expect(fields.transactionDigest).toMatch(/^[0-9a-f]{64}$/);
        expect(challenge).toBe(qavviReviewChallenge(fields));
        expect(qavviReviewChallenge({ ...fields, transactionDigest: HASH })).not.toBe(challenge);
        evidence = evidenceOf(challenge);
        return { evidence };
      },
    }));
    return { evidence, authorization: authorizationOf(payment!), receipt: receipt!, transaction: payment!.signedTransaction };
  };

  it("can't use one review for another payment, even with the same terms", async () => {
    const first = await reviewed();
    const signTransaction = vi.fn(buyer.signTransaction);
    await expect(bridgeFetch(URL_A, undefined, options({ wallet: { address: buyer.address, signTransaction }, review: () => ({ evidence: first.evidence }) }))).rejects.toThrow("for another payment");
    expect(signTransaction).not.toHaveBeenCalled();
    const second = await reviewed();
    expect(verifyQavviReviewBinding({ evidence: first.evidence, authorization: second.authorization })).toMatchObject({ reason: "review_digest_mismatch" });
  });

  it("shows which transaction was authorized, and refuses every other one", async () => {
    const { evidence, authorization, receipt, transaction } = await reviewed();
    const { transactionDigest } = authorization.fields;
    const all = { evidence, authorization, receipt, receiptKey: receiptKey.publicKey };
    expect(verifyQavviReviewBinding({ ...all, transaction })).toMatchObject({ valid: true, challengeChecked: true, transactionChecked: true, transactionDigest });
    expect(verifyQavviReviewBinding({ evidence, receipt, transaction })).toMatchObject({ valid: true, challengeChecked: false, transactionChecked: true });
    for (const other of [addHeapFrame(transaction), addMemo(transaction, `pq402:${HASH}`), build(), new Uint8Array(3)]) {
      for (const input of [all, { evidence, receipt }]) {
        expect(verifyQavviReviewBinding({ ...input, transaction: other })).toMatchObject({ valid: false, reason: "transaction_digest_mismatch", transactionChecked: false });
      }
    }
    const resigned = (change: object) => ({ ...all, receipt: signDeliveryReceipt({ ...receipt.fields, ...change }, receiptKey) });
    expect(verifyQavviReviewBinding(resigned({ transactionDigest: HASH }))).toMatchObject({ reason: "transaction_digest_mismatch" });
    expect(verifyQavviReviewBinding(resigned({ transactionDigest: undefined }))).toMatchObject({ reason: "no_transaction_digest" });
  });

  it("still accepts a 0.7.0 review, which names only the terms, and says so", () => {
    const fields = { payTo: seller, amount: "5", asset: "SOL", resource: URL_A, nonce: "bm9uY2U=", expiresAt: "2030-01-01T00:00:00.000Z" };
    const evidence = evidenceOf(signBridgeAuthorization(fields, authorizationKey).hash);
    const old = decodeOld(evidence, fields);
    expect(verifyBridgeAuthorization(old).valid).toBe(true);
    const checked = verifyQavviReviewBinding({ evidence, authorization: old });
    expect(checked).toMatchObject({ valid: true, challengeChecked: true, transactionChecked: false });
    expect(checked).not.toHaveProperty("transactionDigest");
    expect(verifyQavviReviewBinding({ evidence, authorization: old, transaction: build({ authorizationHash: old.hash }) })).toMatchObject({ valid: false, reason: "no_transaction_digest" });
  });
});

/** An authorization with a review and no transaction digest, as 0.7.0 makes it, after a trip through a header. */
function decodeOld(evidence: object, fields: Parameters<typeof signBridgeAuthorization>[0]): SignedBridgeAuthorization {
  const digest = verifyQavviReviewBinding({ evidence, authorization: signBridgeAuthorization(fields, authorizationKey) }).digest!;
  return decodeHeaderJson(btoa(JSON.stringify(signBridgeAuthorization({ ...fields, qavviCapsuleReview: digest }, authorizationKey))));
}
