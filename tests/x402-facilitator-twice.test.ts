import { describe, expect, it } from "vitest";
import { ChainRpcError, DroppedAnswer } from "./support/svm-chain.js";
import { NETWORK, USDC, PRICE, chain, seller, store, newStore, usual, build, terms, request, facilitator, useChain, afterItsPlace, messageHash } from "./support/exact.js";

/** No payment settles twice, and none gets lost. */
useChain();

describe("settling twice", () => {
  const count = () => chain.calls.filter(({ method }) => method === "sendTransaction").length;
  const blind = () => chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
  const see = () => chain.onCall("getSignatureStatuses", null);

  it("lets one of many requests at once through, over instances that share a store", async () => {
    const asked = request(await build(await usual()));
    const results = await Promise.all(Array.from({ length: 12 }, () => facilitator().settle(asked)));
    const [won] = results.filter(({ success }) => success);
    expect(results.filter(({ success }) => success)).toHaveLength(1);
    // The others learn which transaction it was.
    for (const result of results) if (!result.success) expect(result).toMatchObject({ errorReason: "duplicate_settlement", transaction: won!.transaction });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "duplicate_settlement", transaction: won!.transaction });
    expect(await facilitator().verify(asked)).toMatchObject({ invalidReason: "duplicate_settlement" });
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
  });

  it("knows the same transfer with another fee payer signature or URL", async () => {
    const wire = Buffer.from(await build(await usual()), "base64");
    expect(await facilitator().settle(request(wire.toString("base64")))).toMatchObject({ success: true });
    wire[5] = 7;
    expect(await facilitator().settle(request(wire.toString("base64")))).toMatchObject({ errorReason: "duplicate_settlement" });
    expect(await facilitator().settle(request(wire.toString("base64"), terms(), "https://shop.example/b"))).toMatchObject({ errorReason: "duplicate_settlement" });
  });

  it("sends nothing unless it is written down first", async () => {
    const asked = request(await build(await usual()));
    store.down = true;
    expect(await facilitator().settle(asked)).toMatchObject({ success: false, errorReason: "payment_store_unavailable" });
    store.down = false;
    const { replaceRecord } = store;
    store.replaceRecord = async (id, ...rest) => { if (id.startsWith("exact:")) throw new Error("down"); return replaceRecord(id, ...rest); };
    expect(await facilitator().settle(asked)).toMatchObject({ success: false, errorReason: "payment_store_unavailable" });
    expect(count()).toBe(0);
    store.replaceRecord = replaceRecord;
    chain.onCall("sendTransaction", async ({ run }) => {
      const id = await store.readRecord(`exact:${await messageHash(asked)}`);
      expect(JSON.parse(id!)).toMatchObject({ state: "pending" });
      return run();
    });
    expect(await facilitator().settle(asked)).toMatchObject({ success: true });
  });

  it("finds a payment whose answer got lost", async () => {
    chain.onCall("sendTransaction", async ({ run }) => { await run(); throw new DroppedAnswer(); });
    expect(await facilitator().settle(request(await build(await usual())))).toMatchObject({ success: true });
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
  });

  it("isn't misled by an RPC server that sends twice and reports the second try", async () => {
    chain.onCall("sendTransaction", async ({ run }) => { await run(); return run(); });
    const asked = request(await build(await usual()));
    expect(await facilitator().settle(asked)).toMatchObject({ success: true });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "duplicate_settlement" });
  });

  it.each([["preflight failure", new ChainRpcError(-32002, "simulation failed")], ["another error", new ChainRpcError(-32005, "busy")]])("keeps a payment open after a %s, which doesn't prove that nobody has it", async (_name, error) => {
    const asked = request(await build(await usual()));
    chain.onCall("sendTransaction", async ({ run }) => { await run(); throw error; });
    blind();
    const first = await facilitator().settle(asked);
    expect(first).toMatchObject({ errorReason: "settlement_pending" });
    chain.onCall("sendTransaction", null);
    see();
    expect(await facilitator().settle(asked)).toMatchObject({ success: true, transaction: first.transaction });
  });

  it("goes on after a server died: before it sent, and after", async () => {
    for (const sends of [false, true]) {
      const asked = request(await build(await usual(`crash ${sends}`)));
      let reached!: () => void;
      const died = new Promise<void>((resolve) => (reached = resolve));
      chain.onCall("sendTransaction", async ({ run }) => { if (sends) await run(); reached(); return new Promise(() => undefined); });
      void facilitator().settle(asked);
      await died;
      chain.onCall("sendTransaction", null);
      const results = await afterItsPlace(() => Promise.all([1, 2, 3].map(() => facilitator().settle(asked))));
      expect(results.filter(({ success }) => success)).toHaveLength(1);
    }
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(2n * PRICE);
  });

  it("says pending while it can't know, then gives the result once, whatever URL is asked for", async () => {
    blind();
    const asked = request(await build(await usual()));
    const first = await facilitator().settle(asked);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", network: NETWORK });
    expect(first.transaction).not.toBe("");
    expect(await facilitator().verify(asked)).toMatchObject({ isValid: true, extra: { settlement: "pending" } });
    see();
    store.down = true;
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "payment_store_unavailable" });
    store.down = false;
    const elsewhere = request((asked.paymentPayload.payload as { transaction: string }).transaction, terms(), "https://shop.example/a?utm=1");
    const results = await Promise.all([elsewhere, asked, elsewhere, asked].map((one) => facilitator().settle(one)));
    expect(results.filter(({ success }) => success)).toHaveLength(1);
    expect(results.find(({ success }) => success)!.transaction).toBe(first.transaction);
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
  });

  it("gives up on a pending payment only when it can't land any more", async () => {
    // Taken by the server and never passed on.
    chain.onCall("sendTransaction", () => "accepted");
    const asked = request(await build(await usual()));
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    chain.expireBlockhash();
    // Past the blockhash, but not past the margin for servers that lag.
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    chain.expireBlockhash();
    chain.onCall("getSignatureStatuses", () => { throw new DroppedAnswer(); });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    see();
    for (let i = 0; i < 2; i += 1) expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed", transaction: expect.stringMatching(/^.{80,}$/) });
    expect(await facilitator().verify(asked)).toMatchObject({ isValid: false });
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(0n);
  });

  it("doesn't take a server's word that lags behind or has lost its history", async () => {
    blind();
    const asked = request(await build(await usual()));
    const { transaction } = await facilitator().settle(asked);
    chain.expireBlockhash();
    chain.expireBlockhash();
    // Its answer is from before the payment was too late.
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    // Up to date, but it no longer has the blocks from back then.
    chain.onCall("getSignatureStatuses", () => ({ context: { slot: 10_000_000_000 }, value: [null] }));
    chain.onCall("getFirstAvailableBlock", () => 9_000_000_000);
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    chain.onCall("getFirstAvailableBlock", null);
    // Wrong in a way that can't be noticed. It must not be for good.
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed" });
    chain.onCall("getSignatureStatuses", () => { throw new DroppedAnswer(); });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    see();
    expect(await facilitator().verify(asked)).toMatchObject({ isValid: true });
    expect(await facilitator().settle(asked)).toMatchObject({ success: true, transaction });
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "duplicate_settlement" });
  });

  it("knows a landed payment even if the store has lost its record", async () => {
    const asked = request(await build(await usual()));
    const { transaction } = await facilitator().settle(asked);
    newStore();
    expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "duplicate_settlement", transaction });
  });

  it("repeats a success only to the attempt that got it", async () => {
    const asked = request(await build(await usual()));
    const { transaction } = await facilitator().settle({ ...asked, attempt: "mine" });
    expect(await facilitator().settle({ ...asked, attempt: "mine" })).toMatchObject({ success: true, transaction });
    for (const attempt of ["other", "", undefined, 7 as never]) expect(await facilitator().settle({ ...asked, attempt })).toMatchObject({ errorReason: "duplicate_settlement" });
  });
});
