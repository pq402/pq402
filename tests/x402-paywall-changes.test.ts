import { createPaywall, HEADER_PAYMENT_RESPONSE, decodeHeaderJson } from "@pq402xyz/sdk";
import { standardExact, type ExactFacilitatorOptions } from "@pq402xyz/sdk/x402";
import { describe, expect, it } from "vitest";
import { SharedStore } from "./support/shared-store.js";
import { DroppedAnswer } from "./support/svm-chain.js";
import {
  NETWORK, USDC, PRICE, chain, sponsor, seller, thief, store, newStore, limit, price, memo, transfer, usual, build, terms, request, facilitator, useChain,
  blindly, paid, offer, quickly,
} from "./support/exact.js";

/** A buyer who has paid isn't asked to pay again, whatever changes or breaks after that. */
useChain();

describe("the paywall", () => {
  describe("after a settings change while a payment is pending", () => {
    const blind = () => chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
    async function change(later: Partial<Parameters<typeof standardExact>[0]>) {
      blind();
      const wire = await build(await usual());
      const shop = (options = {}) => createPaywall({ networks: [], exact: offer(options) })(paid(wire), () => new Response("ok"));
      expect((await shop()).status).toBe(502);
      chain.onCall("getSignatureStatuses", null);
      const answer = await shop(later);
      return { answer, shop };
    }

    it.each([
      ["the fee payer's key", () => { const next = chain.createWallet(9); chain.airdrop(next.address, 1_000_000_000n); return { feePayer: next.secretKey }; }],
      ["the smallest amount", () => ({ assets: { [USDC]: PRICE + 1n } })],
      ["the list of tokens", () => ({ assets: { [chain.createWallet(8).address]: 1n } })],
      ["the list of sellers", () => ({ payTo: [thief.address] })],
      ["the compute limit", () => ({ maxComputeUnits: 50_000 })],
    ])("still serves it after a new setting for %s", quickly(async (_name, options) => {
      const { answer } = await change({ facilitator: facilitator(options()) });
      expect(answer.status).toBe(200);
      expect(decodeHeaderJson(answer.headers.get(HEADER_PAYMENT_RESPONSE)!)).toMatchObject({ success: true, transaction: expect.stringMatching(/^.{80,}$/) });
      expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
    }));

    describe("and its record is lost", () => {
      const settings: Array<[string, () => Partial<ExactFacilitatorOptions>]> = [
        ["the smallest amount", () => ({ assets: { [USDC]: PRICE + 1n } })],
        ["the list of tokens", () => ({ assets: { [chain.createWallet(8).address]: 1n } })],
        ["the list of sellers", () => ({ payTo: [thief.address] })],
        ["the compute limit", () => ({ maxComputeUnits: 50_000 })],
      ];
      const lookups = () => chain.calls.filter(({ method }) => method === "getSignatureStatuses").length;

      it.each(settings)("a buyer who paid isn't asked to pay again after a new setting for %s", async (_name, options) => {
        const wire = await build(await usual());
        const { transaction } = await facilitator().settle(request(wire));
        newStore();
        const target = facilitator(options());
        expect(await target.verify(request(wire))).toMatchObject({ isValid: false, invalidReason: "duplicate_settlement" });
        const answer = await createPaywall({ networks: [], exact: offer({ facilitator: target }) })(paid(wire), () => new Response("ok"));
        expect([answer.status, await answer.json()]).toEqual([409, expect.objectContaining({ error: "duplicate_settlement", transaction })]);
        // Nor if the seller has changed its price.
        const dearer = await createPaywall({ networks: [], exact: offer({ facilitator: facilitator(options()), amount: PRICE + 2n }) })(paid(wire), () => new Response("ok"));
        expect(dearer.status).toBe(409);
      });

      it("asks the chain once for a payment that never landed, within admit, and not at all for junk", async () => {
        const options = settings[0]![1]();
        let admitted = 0;
        const target = facilitator({ ...options, admit: () => (admitted += 1) > 0 });
        const wire = await build(await usual());
        const forged = Buffer.from(wire, "base64");
        forged[70]! ^= 1;
        for (const junk of [forged.toString("base64"), await build([limit(), price(), await transfer({ amount: 1n })])]) expect((await target.settle(request(junk))).success).toBe(false);
        expect([admitted, lookups()]).toEqual([0, 0]);
        for (let i = 0; i < 5; i += 1) expect(await target.settle(request(wire))).toMatchObject({ errorReason: "amount_below_minimum", transaction: "" });
        expect([admitted, lookups()]).toEqual([1, 1]);
        const another = await build(await usual("another"));
        expect(await facilitator({ ...options, admit: () => false }).settle(request(another))).toMatchObject({ errorReason: "rate_limited" });
        chain.onCall("getSignatureStatuses", () => { throw new DroppedAnswer(); });
        const answer = await createPaywall({ networks: [], exact: offer({ facilitator: facilitator(options) }) })(paid(another), () => new Response("ok"));
        expect([answer.status, await answer.json()]).toEqual([502, expect.objectContaining({ error: "solana_unavailable" })]);
      });
    });

    it("sends it with the old key's signature if it never went out", async () => {
      chain.onCall("sendTransaction", () => "accepted");
      const asked = request(await build(await usual()));
      const { transaction } = await facilitator().settle(asked);
      chain.onCall("sendTransaction", null);
      expect(await facilitator({ feePayer: chain.createWallet(9).secretKey }).settle(asked)).toMatchObject({ success: true, transaction });
    });

    it.each([["price", { amount: PRICE + 1n }], ["lower price", { amount: PRICE - 1n }], ["recipient", { payTo: "thief" }]])("neither serves it for another %s nor asks for more, and serves it for its own", quickly(async (_name, later) => {
      await chain.createTokenAccount(thief.address, USDC, 0n);
      const { answer, shop } = await change("payTo" in later ? { payTo: thief.address } : later);
      expect(answer.status).toBe(409);
      expect(await answer.json()).toMatchObject({ error: "duplicate_settlement", transaction: expect.stringMatching(/^.{80,}$/) });
      expect((await shop()).status).toBe(200);
      expect((await shop()).status).toBe(409);
    }));

    it("waits for a request that is just sending it before a new setting counts", async () => {
      const wire = await build(await usual());
      let changed: Promise<Response> | undefined;
      chain.onCall("simulateTransaction", async ({ run }) => {
        changed ??= createPaywall({ networks: [], exact: offer({ facilitator: facilitator({ assets: { [USDC]: PRICE + 1n } }) }) })(paid(wire), () => new Response("ok"));
        await new Promise((resolve) => setTimeout(resolve, 300));
        return run();
      });
      expect((await createPaywall({ networks: [], exact: offer() })(paid(wire), () => new Response("ok"))).status).toBe(200);
      const answer = await changed!;
      expect([answer.status, answer.headers.has("payment-required")]).toEqual([409, false]);
    });

    it("asks for the new price if the old one was never paid", async () => {
      const wire = await build(await usual());
      const later = (options = {}) => createPaywall({ networks: [], exact: offer({ amount: PRICE + 1n, ...options }) })(paid(wire), () => new Response("ok"));
      const answer = await later();
      expect([answer.status, answer.headers.has("payment-required"), answer.headers.get("cache-control")]).toEqual([402, true, "no-store"]);
      // Another facilitator can't say whether it was.
      const remote: typeof fetch = async () => Response.json({ kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: sponsor.address } }] });
      expect((await later({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote })).status).toBe(502);
      expect(await chain.tokenBalance(seller.address, USDC)).toBe(0n);
    });
  });

  it("never asks for a new payment after a move to another facilitator that keeps records", async () => {
    chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
    const wire = await build(await usual());
    const at = (options: Parameters<typeof offer>[0]) => createPaywall({ networks: [], exact: offer(options) })(paid(wire), () => new Response("ok"));
    expect((await at({})).status).toBe(502);
    chain.onCall("getSignatureStatuses", null);
    const next = chain.createWallet(9);
    chain.airdrop(next.address, 1_000_000_000n);
    const other = (options: Partial<ExactFacilitatorOptions> = {}) => facilitator({ feePayer: next.secretKey, store: new SharedStore(), ...options });
    for (const target of [other(), other({ assets: { [USDC]: PRICE + 1n } }), other({ payTo: [thief.address] })]) {
      const remote: typeof fetch = async (input, init) => Response.json(String(input).endsWith("supported") ? { kinds: [target.supported()] } : await target.settle(JSON.parse(String(init!.body))));
      for (const options of [{ facilitator: target }, { facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote }, { facilitator: target, amount: PRICE + 1n }]) {
        const answer = await at(options);
        expect([answer.status, answer.headers.has("payment-required")]).toEqual([502, false]);
      }
    }
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
  });

  describe("when something throws that shouldn't, after a payment landed", () => {
    const broken = async (): Promise<never> => { throw new TypeError("unexpected"); };
    const garbage = (method: string) => (): Partial<ExactFacilitatorOptions> => { chain.onCall(method, () => null); return {}; };
    const cases: Array<[string, () => Partial<ExactFacilitatorOptions>]> = [
      ["admit rejects", () => ({ admit: broken })],
      ["admit throws", () => ({ admit: () => { throw new TypeError("unexpected"); } })],
      ["reserve", () => ({ reserve: broken })],
      ["the store's reads", () => { store.readRecord = broken; return {}; }],
      ["the store's writes", () => { store.replaceRecord = broken; return {}; }],
      ["a record that isn't JSON", () => { store.readRecord = async () => "{"; return {}; }],
      ["a record of nothing", () => { store.readRecord = async () => "null"; return {}; }],
      ...["getSignatureStatuses", "getEpochInfo", "getFirstAvailableBlock", "sendTransaction", "simulateTransaction", "getMultipleAccounts", "getAccountInfo", "getGenesisHash"].map((method) => [method, garbage(method)] as [string, () => Partial<ExactFacilitatorOptions>]),
    ];
    it.each(cases)("%s: the buyer isn't asked to pay again", quickly(async (name, breakIt) => {
      for (const hasRecord of [true, false]) {
        newStore();
        const wire = await build(await usual(String(hasRecord)));
        chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
        const ask = (options: Partial<ExactFacilitatorOptions> = {}) => createPaywall({ networks: [], exact: offer({ facilitator: facilitator(options) }) })(paid(wire), () => new Response("ok"));
        expect((await ask()).status).toBe(502);
        chain.onCall("getSignatureStatuses", null);
        if (!hasRecord) newStore();
        const answer = await ask(breakIt());
        expect(answer.status).not.toBe(402);
        if (name.startsWith("admit")) expect(await answer.clone().json()).toMatchObject({ error: "rate_limited" });
        expect(answer.headers.has("payment-required")).toBe(false);
        for (const method of ["getSignatureStatuses", "getEpochInfo", "getFirstAvailableBlock", "sendTransaction", "simulateTransaction", "getMultipleAccounts", "getAccountInfo", "getGenesisHash"]) chain.onCall(method, null);
      }
    }));

    it("a facilitator that throws", async () => {
      const wire = await build(await usual());
      const real = facilitator();
      const exact = offer({ facilitator: { network: NETWORK, feePayer: real.feePayer, supported: () => real.supported(), isReady: async () => true, verify: broken, settle: broken } });
      const answer = await createPaywall({ networks: [], exact })(paid(wire), () => new Response("ok"));
      expect([answer.status, answer.headers.has("payment-required")]).toEqual([502, false]);
    });
  });

  describe("an RPC server that gives no usable answer", () => {
    const garbage: Array<[string, unknown]> = [
      ["getFirstAvailableBlock", null], ["getFirstAvailableBlock", "0"], ["getFirstAvailableBlock", -0.5],
      ["getEpochInfo", null], ["getEpochInfo", { absoluteSlot: null, blockHeight: 9e9 }],
      ["getSignatureStatuses", { context: { slot: null }, value: [null] }], ["getSignatureStatuses", { context: { slot: "9000000000" }, value: [null] }], ["getSignatureStatuses", { context: { slot: 9e9 }, value: [] }],
      ["getSignatureStatuses", { context: { slot: 9e9 }, value: null }], ["getSignatureStatuses", { context: { slot: 9e9 }, value: [{}] }],
      ["getSignatureStatuses", { context: { slot: 9e9 }, value: [{ confirmationStatus: "confirmed" }] }],
    ];
    it.each(garbage)("never makes a payment that landed a failed one: %s says %j", quickly(async (method, answer) => {
      const wire = await build(await usual());
      blindly();
      const ask = () => createPaywall({ networks: [], exact: offer() })(paid(wire), () => new Response("ok"));
      expect((await ask()).status).toBe(502);
      expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
      // Late enough for everything else to say that it expired.
      chain.onCall("getEpochInfo", () => ({ absoluteSlot: 5_000, blockHeight: 5_000 }));
      chain.onCall("getFirstAvailableBlock", () => 0);
      chain.onCall("getSignatureStatuses", () => ({ context: { slot: 5_000 }, value: [null] }));
      chain.onCall(method, () => answer);
      const unclear = await ask();
      expect([unclear.status, unclear.headers.has("payment-required")]).toEqual([502, false]);
      for (const name of ["getEpochInfo", "getFirstAvailableBlock", "getSignatureStatuses"]) chain.onCall(name, null);
      expect((await ask()).status).toBe(200);
    }));

    it("to getEpochInfo gets no offer, because nothing could settle", async () => {
      expect(await facilitator().isReady()).toBe(true);
      chain.onCall("getEpochInfo", () => null);
      expect(await facilitator().isReady()).toBe(false);
      expect(await offer().offer()).toBeNull();
    });

    it("doesn't turn away a buyer who has paid while there is no offer, and never answers with an empty bill", quickly(async () => {
      const wire = await build(await usual());
      blindly();
      const ask = (request?: Request) => createPaywall({ networks: [], exact: offer() })(request ?? paid(wire), () => new Response("ok"));
      expect((await ask()).status).toBe(502);
      chain.onCall("getSignatureStatuses", null);
      chain.onCall("getEpochInfo", () => null);
      expect((await ask(new Request("https://shop.example/a"))).status).toBe(503);
      expect((await ask()).status).toBe(200);
      const other = await ask(paid(wire, { ...terms(), network: "solana-edgenet-pq" }));
      expect([other.status, await other.json()]).toEqual([503, { error: "facilitator_unreachable" }]);
      const wrong = await build([limit(), price(), await transfer({ amount: 1n }), memo("wrong")]);
      const refusal = await ask(paid(wrong));
      expect([refusal.status, refusal.headers.has("payment-required")]).toEqual([503, false]);
      expect(await refusal.json()).toMatchObject({ error: "invalid_exact_svm_payload_amount_mismatch" });
    }));
  });
});
