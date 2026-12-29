import { base58Encode, buildBridgeTransaction, MainnetRpc, type CheckoutOrder } from "@pq402xyz/sdk";
import { beforeEach, describe, expect, it } from "vitest";
import { findByReference } from "../src/lib/pay-chain";
import { buyer, FakeChain, otherBuyer, shop } from "./pay-helpers";

const order = { payTo: shop, asset: "SOL", total: "2000000" } as CheckoutOrder;
const HASH = "ab".repeat(32);
const FAILED = { InstructionError: [2, "Custom"] };

describe("looking for a QR code's payment among other transactions", () => {
  let chain: FakeChain, reference: string, asked: string[];
  beforeEach(() => {
    chain = new FakeChain(true);
    reference = base58Encode(crypto.getRandomValues(new Uint8Array(32)));
    asked = [];
  });
  const look = (wallet = buyer, since = 0) => {
    const fetch: typeof globalThis.fetch = async (url, init) => {
      const { method, params } = JSON.parse(String(init!.body)) as { method: string; params: [string] };
      if (method === "getTransaction") asked.push(params[0]);
      return chain.fetch(url, init);
    };
    return findByReference(new MainnetRpc({ url: "https://rpc.example", fetch }), reference, order, HASH, { account: wallet.address, since });
  };
  /** The payment itself, unless something about it is changed. */
  const land = async ({ wallet = buyer, amount = 2_000_000n, hash = HASH }: { wallet?: typeof buyer; amount?: bigint; hash?: string } = {}, more: Parameters<FakeChain["land"]>[1] = {}) =>
    chain.land(await wallet.signTransaction(buildBridgeTransaction({ payer: wallet.address, payTo: shop, asset: "SOL", amount, authorizationHash: hash, recentBlockhash: chain.newBlockhash(), reference })), more);
  const level = (signature: string, to: "confirmed" | "finalized", err: unknown = null) => Object.assign(chain.landed.get(signature)!, { level: to, err });

  it("asks once about each transaction that can't be the payment, and still looks at 40", async () => {
    for (let i = 0; i < 40; i += 1) await land({ wallet: otherBuyer, amount: 1n });
    expect([await look(), asked.length]).toEqual(["none", 40]);
    expect([await look(), await look(), asked.length]).toEqual(["none", "none", 40]);
    const transaction = await land();
    expect(await look()).toEqual({ transaction, payer: buyer.address });
    expect(asked.length).toBe(41);
  });
  it("asks once for many requests at the same time", async () => {
    for (let i = 0; i < 40; i += 1) await land({ wallet: otherBuyer, amount: 1n });
    expect(await Promise.all(Array.from({ length: 20 }, () => look()))).toEqual(Array<string>(20).fill("none"));
    expect(asked.length).toBe(40);
  });
  it("asks once about the exact payment by another wallet that failed", async () => {
    for (let i = 0; i < 40; i += 1) await land({ wallet: otherBuyer }, { err: FAILED });
    expect([await look(), await look(), asked.length]).toEqual(["none", "none", 40]);
    // It counts once that wallet is the one that got the transaction, and only since then.
    expect(await look(otherBuyer)).toBe("failed");
    expect(await look(otherBuyer, Date.now() + 60_000)).toBe("none");
    expect(asked.length).toBe(40);
  });
  it("doesn't ask again about exact payments that aren't final yet", async () => {
    for (let i = 0; i < 40; i += 1) await land({ wallet: otherBuyer }, { level: "confirmed" });
    expect([await look(), await look(), await look(), asked.length]).toEqual(["seen", "seen", "seen", 40]);
  });
  it("doesn't call it failed when only an older answer says so", async () => {
    const transaction = await land({}, { err: FAILED });
    const { fetch } = chain;
    const listed = [{ signature: transaction, err: null, confirmationStatus: "finalized", blockTime: Math.floor(Date.now() / 1000) }];
    chain.fetch = async (url, init) => (String(init!.body).includes("getSignaturesForAddress") ? Response.json({ jsonrpc: "2.0", id: 1, result: listed }) : fetch(url, init));
    expect(await look()).toBe("seen");
    level(transaction, "finalized");
    expect(await look()).toEqual({ transaction, payer: buyer.address });
  });
  it("finds the payment after a damaged answer about it", async () => {
    const transaction = await land();
    const { wire } = chain.landed.get(transaction)!;
    for (const damaged of [wire.slice(0, 150), ...[0, 10, 150].map((at) => wire.map((byte, i) => (i === at ? byte ^ 1 : byte)))]) {
      chain.landed.get(transaction)!.wire = damaged;
      const { fetch } = chain;
      const listed = [{ signature: transaction, err: null, confirmationStatus: "finalized", blockTime: 0 }];
      chain.fetch = async (url, init) => (String(init!.body).includes("getSignaturesForAddress") ? Response.json({ jsonrpc: "2.0", id: 1, result: listed }) : fetch(url, init));
      expect(await look()).toBe("none");
      chain.fetch = fetch;
    }
    chain.landed.get(transaction)!.wire = wire;
    expect(await look()).toEqual({ transaction, payer: buyer.address });
  });
  it("follows the payment from confirmed to final", async () => {
    const transaction = await land({}, { level: "confirmed" });
    expect([await look(), await look()]).toEqual(["seen", "seen"]);
    level(transaction, "finalized");
    expect(await look()).toEqual({ transaction, payer: buyer.address });
  });
  it.each([["failed at first, and then paid", FAILED, null], ["paid at first, and then failed", null, FAILED]])("isn't held to an earlier answer: %s", async (_, before, after) => {
    const transaction = await land({}, { level: "confirmed", err: before });
    expect(await look()).toBe("seen");
    level(transaction, "finalized", after);
    expect(await look()).toEqual(after ? "failed" : { transaction, payer: buyer.address });
  });
  it("doesn't share an answer from before the transaction was final", async () => {
    const transaction = await land({}, { level: "confirmed", err: FAILED });
    const { fetch } = chain;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let first = true;
    chain.fetch = async (url, init) => {
      const answer = await fetch(url, init);
      if (String(init!.body).includes("getTransaction") && first) { first = false; await held; }
      return answer;
    };
    const early = look();
    while (asked.length === 0) await new Promise((resolve) => setImmediate(resolve));
    level(transaction, "finalized");
    expect(await look()).toEqual({ transaction, payer: buyer.address });
    release();
    expect(await early).toBe("seen");
  });
  it("asks again when the server didn't have it, didn't answer, or sent something else", async () => {
    const transaction = await land();
    const other = await land({ wallet: otherBuyer, amount: 1n });
    const { fetch } = chain;
    let answer: () => unknown = () => null;
    chain.fetch = async (url, init) => (String(init!.body).includes(`getTransaction","params":["${transaction}`) ? Response.json({ jsonrpc: "2.0", id: 1, result: answer() }) : fetch(url, init));
    expect(await look()).toBe("seen");
    answer = () => { throw new Error("offline"); };
    await expect(look()).rejects.toThrow("offline");
    const wrong = Buffer.from(chain.landed.get(other)!.wire).toString("base64");
    answer = () => ({ transaction: [wrong, "base64"], meta: { err: null } });
    expect(await look()).toBe("none");
    chain.fetch = fetch;
    expect(await look()).toEqual({ transaction, payer: buyer.address });
  });
});
