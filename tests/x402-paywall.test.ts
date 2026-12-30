import { createFacilitator, createPaywall, HEADER_PAYMENT_RESPONSE, HEADER_PAYMENT_SIGNATURE, MainnetRpc, MemoryPaymentStore, decodeHeaderJson, type PaymentRequirements } from "@pq402xyz/sdk";
import { withPaywall } from "@pq402xyz/sdk/next";
import { describe, expect, it, vi } from "vitest";
import {
  NETWORK, USDC, SYSTEM, PRICE, chain, sponsor, buyer, seller, thief, store, ata, limit, price, transfer, usual, build, terms, request, facilitator, useChain,
  refused, blindly, paid, offer, quickly,
} from "./support/exact.js";

/** The paywall in front of the facilitator. */
useChain();

describe("the paywall", () => {
  it("serves only what is paid at its own price, and says why not in PAYMENT-RESPONSE", async () => {
    let served = 0;
    const shop = createPaywall({ networks: [], exact: offer() });
    const handler = () => { served += 1; return new Response("ok"); };
    const cheap = terms({ amount: "1" }, { paymentFlow: "upfront" });
    const answer = await shop(paid(await build([limit(), price(), await transfer({ amount: 1n })]), cheap), handler);
    expect(answer.status).toBe(402);
    expect(JSON.parse(atob(answer.headers.get(HEADER_PAYMENT_RESPONSE)!))).toMatchObject({ success: false, errorReason: "invalid_payment_requirements" });
    expect(served).toBe(0);
    const good = paid(await build(await usual()));
    expect((await shop(good.clone(), handler)).status).toBe(200);
    // The buyer who lost the answer and asks again must not be asked for more money.
    const again = await shop(good, handler);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "duplicate_settlement", transaction: expect.any(String) });
    expect(again.headers.get("payment-required")).toBeNull();
    expect(served).toBe(1);
  });

  it("refuses a transfer that Bridge Mode could count again, whatever the facilitator says", async () => {
    const wire = await build(await usual(`pq402:${"ab".repeat(32)}`));
    await refused(request(wire), "invalid_exact_svm_payload_memo_mismatch");
    let asked = 0;
    const careless = { network: NETWORK, feePayer: sponsor.address, supported: () => ({ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: sponsor.address } }), isReady: async () => true, verify: async () => ({ isValid: true }),
      settle: async () => { asked += 1; return { success: true, transaction: "x", network: NETWORK }; } };
    const answer = await createPaywall({ networks: [], exact: offer({ facilitator: careless }) })(paid(wire), () => new Response("ok"));
    expect(answer.status).toBe(402);
    expect(asked).toBe(0);
  });

  it("answers 502, not 402, while a payment may still land, and serves the same payment later", async () => {
    chain.onCall("getSignatureStatuses", () => ({ context: { slot: 1 }, value: [null] }));
    const shop = createPaywall({ networks: [], exact: offer() });
    const payment = paid(await build(await usual()));
    const pending = await shop(payment.clone(), () => new Response("ok"));
    expect(pending.status).toBe(502);
    expect(await pending.json()).toMatchObject({ error: "settlement_pending" });
    chain.onCall("getSignatureStatuses", null);
    expect((await shop(payment, () => new Response("ok"))).status).toBe(200);
  });

  it("answers 402 only if nothing can have been sent", async () => {
    const wire = await build(await usual());
    const result = (errorReason: string, transaction = "", status = 200) => ({ status, body: { success: false, errorReason, transaction, network: NETWORK } });
    const cases: Array<[number, { status: number; body: unknown }]> = [
      [402, result("invalid_exact_svm_payload_amount_mismatch")],
      [402, result("invalid_exact_svm_payload_signature_invalid", "", 400)],
      // These depend on the chain or on settings, so another facilitator can say them once the payment has landed.
      ...["unsupported_transaction_version", "invalid_payment_requirements", "invalid_exact_svm_fee_payer_not_managed_by_facilitator", "pay_to_not_allowed", "invalid_exact_svm_recipient_ata_missing",
        ...["excessive_signers", "unknown_instruction", "no_transfer_instruction", "transaction_instructions_order", "transaction_instructions_compute_limit_instruction", "transaction_instructions_compute_price_instruction"].map((name) => `invalid_exact_svm_payload_${name}`),
        ...["simulation_failed", "sender_ata_not_found", "receiver_ata_not_found", "instructions_compute_price_instruction_too_high", "instructions_compute_limit_instruction_too_high"].map((name) => `invalid_exact_svm_payload_transaction_${name}`),
      ].map((reason) => [502, result(reason)] as [number, { status: number; body: unknown }]),
      [502, result("invalid_exact_svm_transaction_simulation_failed")],
      [502, result("transaction_failed")],
      [502, result("internal_error", "", 500)],
      [502, result("invalid_exact_svm_payload_amount_mismatch", "", 500)],
      [502, result("rate_limited", "", 429)],
      [502, result("invalid_exact_svm_payload_amount_mismatch", "", 429)],
      [502, result("invalid_exact_svm_payload_amount_mismatch", "5".repeat(87))],
      [502, result("settlement_pending", "5".repeat(87))],
      [502, result("payment_store_unavailable")],
      [409, result("duplicate_settlement")],
      [502, { status: 200, body: { success: true, transaction: "", network: NETWORK } }],
      [502, { status: 200, body: { success: true, transaction: "5".repeat(87), network: "eip155:1" } }],
      [502, { status: 200, body: "nonsense" }],
      [502, { status: 200, body: null }],
    ];
    // One that says it keeps records has looked for the payment first.
    const ours: typeof cases = [
      ...cases.slice(0, 2),
      [402, result("invalid_exact_svm_transaction_simulation_failed")],
      [402, result("pay_to_not_allowed")],
      ...["excessive_signers", "unknown_instruction", "no_transfer_instruction", "transaction_instructions_order", "transaction_instructions_compute_limit_instruction"].map((name) => [402, result(`invalid_exact_svm_payload_${name}`)] as (typeof cases)[number]),
      [402, result("invalid_exact_svm_transaction_failed", "5".repeat(87))],
      [502, result("invalid_exact_svm_payload_transaction_simulation_failed")],
      [502, result("invalid_exact_svm_transaction_simulation_failed", "5".repeat(87))],
      [502, result("solana_unavailable")],
    ];
    const plain = { ...facilitator().supported(), extra: { feePayer: sponsor.address } };
    for (const [kind, [expected, { status, body }]] of [...cases.map((one) => [plain, one] as const), ...ours.map((one) => [facilitator().supported(), one] as const)]) {
      const remote: typeof fetch = async (input) => (String(input).endsWith("supported") ? Response.json({ kinds: [kind] }) : Response.json(body, { status }));
      const shop = createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote }) });
      const answer = await shop(paid(wire), () => new Response("ok"));
      expect([JSON.stringify(body), answer.status]).toEqual([JSON.stringify(body), expected]);
      expect(answer.headers.has("payment-required")).toBe(expected === 402);
      if (expected !== 402) expect(((await answer.json()) as { message: string }).message).toContain("Don't make a new payment");
    }
  }, 60_000);

  it("never takes another facilitator's word for a refusal after an answer got lost", async () => {
    for (const reason of ["invalid_exact_svm_payload_transaction_sender_ata_not_found", "invalid_exact_svm_payload_amount_mismatch"]) {
      let calls = 0;
      const remote: typeof fetch = async (input, init) => {
        if (String(input).endsWith("supported")) return Response.json({ kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: sponsor.address } }] });
        if ((calls += 1) > 1) return Response.json({ success: false, errorReason: reason, transaction: "", network: NETWORK }, { status: 400 });
        await facilitator().settle(JSON.parse(String(init!.body)));
        throw new TypeError("connection lost");
      };
      const shop = createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote }) });
      const answer = await shop(paid(await build(await usual(reason))), () => new Response("ok"));
      expect([calls, answer.status, answer.headers.has("payment-required")]).toEqual([2, 502, false]);
    }
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(2n * PRICE);
  });

  it("never asks for a new payment while a copy that waits could still send the old one", async () => {
    const wire = await build(await usual());
    let first = true;
    // One RPC server behind the shared address doesn't know the new blockhash yet.
    chain.onCall("simulateTransaction", async ({ run }) => {
      if (!first) return run();
      first = false;
      await new Promise((resolve) => setTimeout(resolve, 500));
      return { context: { slot: 1 }, value: { err: "BlockhashNotFound", logs: [] } };
    });
    const ask = () => createPaywall({ networks: [], exact: offer() })(paid(wire), () => new Response("ok"));
    const one = ask();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const two = ask();
    expect([(await one).status, (await two).status, (await ask()).status]).toEqual([402, 402, 402]);
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(0n);
  });

  it("never asks for a new payment while a server with older settings could still send the old one", async () => {
    const wire = await build(await usual());
    const ask = (options = {}, facilitatorOptions = {}) => createPaywall({ networks: [], exact: offer({ facilitator: facilitator(facilitatorOptions), ...options }) })(paid(wire), () => new Response("ok"));
    expect((await ask({ amount: PRICE + 1n })).status).toBe(402);
    expect((await ask()).status).toBe(402);
    expect(await chain.tokenBalance(seller.address, USDC)).toBe(0n);
  });

  it("answers 502 instead of 402 if the refusal can't be recorded", async () => {
    await chain.createTokenAccount(buyer.address, USDC, 0n);
    const { replaceRecord } = store;
    store.replaceRecord = async (id, from, to, ttl) => { if (to?.includes('"refused"')) throw new Error("offline"); return replaceRecord(id, from, to, ttl); };
    const wire = await build(await usual());
    expect((await createPaywall({ networks: [], exact: offer() })(paid(wire), () => new Response("ok"))).status).toBe(502);
  });

  it("serves the buyer although the store's answer to the last write gets lost", async () => {
    const { replaceRecord } = store;
    store.replaceRecord = async (id, from, to, ttl) => { const done = await replaceRecord(id, from, to, ttl); if (to?.includes('"delivered"')) throw new Error("timed out"); return done; };
    const wire = await build(await usual());
    const ask = () => createPaywall({ networks: [], exact: offer() })(paid(wire), () => new Response("ok"));
    expect([(await ask()).status, (await ask()).status]).toEqual([200, 409]);
  });

  it("answers a payment that waits for others with a 503 that asks for the same payment, and no new bill", quickly(async () => {
    await chain.createTokenAccount(buyer.address, USDC, PRICE);
    blindly();
    chain.onCall("sendTransaction", () => "accepted");
    expect(await facilitator().settle(request(await build(await usual("first"))))).toMatchObject({ errorReason: "settlement_pending" });
    const target = facilitator();
    const remote = (answers: { lost?: boolean; attempts?: boolean; feePayer?: string }): typeof fetch => async (input, init) => {
      const { extra, ...kind } = target.supported();
      if (String(input).endsWith("supported")) return Response.json({ kinds: [{ ...kind, extra: { ...extra, attempts: answers.attempts ?? true, feePayer: answers.feePayer ?? sponsor.address } }] });
      if (answers.lost) { answers.lost = false; throw new TypeError("fetch failed"); }
      return Response.json(await target.settle(JSON.parse(String(init!.body))), { status: 400 });
    };
    let asks = 0;
    const ask = async (options: Parameters<typeof offer>[0]) => {
      // Each with a payment of its own, so that they don't wait for one another.
      const answer = await createPaywall({ networks: [], exact: offer(options) })(paid(await build(await usual(`${(asks += 1)}`))), () => new Response("ok"));
      const { error, message } = (await answer.json()) as Record<string, string>;
      expect([error, answer.headers.has("payment-required")]).toEqual(["other_payments_open", false]);
      return [answer.status, message!.includes("Nothing was sent")];
    };
    const facilitatorUrl = "https://facilitator.example";
    const results = await Promise.all([
      ask({ facilitator: target }),
      ask({ facilitator: undefined, facilitatorUrl, fetch: remote({}) }),
      // It isn't certain after a lost answer, from a facilitator without records, or for the fee payer of another one.
      ask({ facilitator: undefined, facilitatorUrl, fetch: remote({ lost: true }) }),
      ask({ facilitator: undefined, facilitatorUrl, fetch: remote({ attempts: false }) }),
      ask({ facilitator: undefined, facilitatorUrl, fetch: remote({ feePayer: thief.address }) }),
    ]);
    expect(results).toEqual([[503, true], [503, true], [502, false], [502, false], [502, false]]);
    expect(chain.calls.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
  }));

  it("doesn't let a facilitator or an RPC server that hangs hold up PQ402's own offers", async () => {
    const ended = new AbortController();
    const hang: typeof fetch = (_, init) => new Promise((_, reject) => { for (const signal of [init!.signal!, ended.signal]) signal.addEventListener("abort", () => reject(new Error("aborted"))); });
    const hanging = () => [
      offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: hang }),
      offer({ facilitator: facilitator({ fetch: hang }) }),
    ];
    const own = { payTo: seller.address, priceLamports: 1_000_000, networks: ["solana-mainnet-bridge" as const] };
    const bridge = createFacilitator({ payTo: seller.address, store: new MemoryPaymentStore(), mainnetRpc: new MainnetRpc({ url: chain.url, fetch: chain.fetch }) });
    const timed = async (work: () => Promise<Response>) => { const at = performance.now(); const { status, headers } = await work(); return { status, ms: performance.now() - at, networks: decodeHeaderJson<{ accepts?: PaymentRequirements[] }>(headers.get("payment-required")!).accepts?.map(({ network }) => network) }; };
    const ask = () => new Request("https://shop.example/a");
    for (const exact of hanging()) {
      const shop = createPaywall({ ...own, facilitator: bridge, exact });
      const first = await timed(() => shop(ask(), () => new Response("ok")));
      expect(first).toMatchObject({ status: 402, networks: ["solana-mainnet-bridge"] });
      expect(first.ms).toBeLessThan(3_500);
      // Later ones don't wait again while the same question is open.
      const second = await timed(() => shop(ask(), () => new Response("ok")));
      expect(second).toMatchObject({ status: 402, networks: ["solana-mainnet-bridge"] });
      expect(second.ms).toBeLessThan(500);
    }
    for (const exact of hanging()) {
      const paying = paid("AA==", { ...terms(), network: "solana-mainnet-bridge" });
      const answer = await timed(() => createPaywall({ ...own, facilitator: bridge, exact })(paying, () => new Response("ok")));
      expect(answer.status).toBe(402);
      expect(answer.ms).toBeLessThan(500);
    }
    ended.abort();
    // A route with nothing else to offer waits longer.
    const target = facilitator();
    const slow: typeof fetch = async () => (await new Promise((resolve) => setTimeout(resolve, 2_500)), Response.json({ kinds: [target.supported()] }));
    const only = createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: slow }) });
    expect(await timed(() => only(ask(), () => new Response("ok")))).toMatchObject({ status: 402, networks: [NETWORK] });
  }, 60_000);

  it("remembers that the facilitator knows attempts when /supported fails", async () => {
    let down = false;
    let lose = false;
    const target = facilitator();
    const remote: typeof fetch = async (input, init) => {
      if (String(input).endsWith("supported")) {
        if (down) throw new TypeError("down");
        return Response.json({ kinds: [target.supported()] });
      }
      const settled = await target.settle(JSON.parse(String(init!.body)));
      if (lose) { lose = false; throw new TypeError("connection lost"); }
      return Response.json(settled, { status: settled.success ? 200 : 400 });
    };
    const exact = offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote });
    expect(await exact.offer()).not.toBeNull();
    down = lose = true;
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now + 120_000);
    try {
      expect(await exact.offer()).toBeNull();
      const { headers } = paid(await build(await usual()));
      const required = { x402Version: 2 as const, resource: { url: "https://shop.example/a" }, accepts: [] };
      expect((await exact.respond(decodeHeaderJson(headers.get(HEADER_PAYMENT_SIGNATURE)!), required, () => new Response("ok"))).status).toBe(200);
    } finally {
      clock.mockRestore();
    }
  });

  it("serves a payment whose settlement answer got lost between the facilitator and the seller, once", async () => {
    let lose = 1;
    const target = facilitator();
    const remote = (retries: number): typeof fetch => {
      lose = retries;
      return async (input, init) => {
        if (String(input).endsWith("supported")) return Response.json({ kinds: [target.supported()] });
        const settled = await target.settle(JSON.parse(String(init!.body)));
        if (lose-- > 0) throw new TypeError("connection lost");
        return Response.json(settled, { status: settled.success ? 200 : 400 });
      };
    };
    const shop = (retries: number) => createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote(retries) }) });
    expect((await shop(1)(paid(await build(await usual("one"))), () => new Response("ok"))).status).toBe(200);
    // Lost for good at first. The buyer sends it again, several times at once, and one is served.
    const wire = await build(await usual("two"));
    const patient = shop(3);
    expect((await patient(paid(wire), () => new Response("ok"))).status).toBe(502);
    const answers = await Promise.all([1, 2, 3, 4].map(() => patient(paid(wire), () => new Response("ok"))));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409]);
  }, 20_000);

  it("names the transaction, and no receipt, if a Next.js handler fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const route = withPaywall({ networks: [], exact: offer() }, () => { throw new Error("internal detail"); });
    const answer = await route(paid(await build(await usual())), { params: Promise.resolve({}) });
    log.mockRestore();
    const { transaction } = decodeHeaderJson<{ transaction: string }>(answer.headers.get(HEADER_PAYMENT_RESPONSE)!);
    const body = (await answer.json()) as { message: string };
    expect([answer.status, body]).toEqual([500, { error: "handler_failed", message: expect.stringContaining("Look up the transaction"), transaction }]);
    expect(body.message).not.toContain("receipt");
  });

  it("keeps the place while its facilitator fails for longer than a moment", quickly(async () => {
    const target = facilitator();
    const remote = (failures: number): typeof fetch => async (input, init) => {
      if (String(input).endsWith("supported")) return Response.json({ kinds: [target.supported()] });
      const settled = await target.settle(JSON.parse(String(init!.body)));
      return (failures -= 1) >= 0 ? new Response("", { status: 503 }) : Response.json(settled);
    };
    const ask = async (note: string, failures: number, pendingTimeoutMs: number) =>
      createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote(failures), pendingTimeoutMs }) })(paid(await build(await usual(note))), () => new Response("ok"));
    expect((await ask("back in time", 5, 20_000)).status).toBe(200);
    const at = Date.now();
    expect((await ask("never back", Infinity, 4_000)).status).toBe(502);
    expect(Date.now() - at).toBeLessThan(4_500);
  }));

  it("doesn't send the attempt to a facilitator that doesn't know it", async () => {
    const bodies: string[] = [];
    const remote: typeof fetch = async (input, init) => {
      if (String(input).endsWith("supported")) return Response.json({ kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: sponsor.address } }] });
      bodies.push(String(init!.body));
      return Response.json(await facilitator().settle(JSON.parse(String(init!.body))));
    };
    const shop = createPaywall({ networks: [], exact: offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote }) });
    expect((await shop(paid(await build(await usual())), () => new Response("ok"))).status).toBe(200);
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0]!)).not.toHaveProperty("attempt");
  });

  it("says that the payment settled if the handler fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answer = await createPaywall({ networks: [], exact: offer() })(paid(await build(await usual())), () => { throw new Error("internal detail"); });
    expect(answer.status).toBe(500);
    expect(decodeHeaderJson(answer.headers.get(HEADER_PAYMENT_RESPONSE)!)).toMatchObject({ success: true });
    expect(await answer.text()).not.toContain("internal detail");
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it("makes no standard offer unless it is asked to, and none that can't settle", async () => {
    chain.onCall("getGenesisHash", () => "wrong");
    expect((await createPaywall({ networks: [], exact: offer() })(new Request("https://shop.example/a"), () => new Response("ok"))).status).toBe(503);
    expect(() => createPaywall({ networks: [] })).toThrow("needs exact");
    expect(() => createPaywall({ priceLamports: 1, exact: offer() })).toThrow("exact on Mainnet");
    // Off the curve, as a token account or an ML-DSA-44 address is.
    const offCurve = await ata(seller.address);
    expect(() => offer({ payTo: offCurve })).toThrow("ordinary Solana wallet");
    expect(() => offer({ payTo: SYSTEM })).toThrow("ordinary Solana wallet");
    for (const [feePayer, isGood] of [[sponsor.address, true], [SYSTEM, false], [offCurve, false]] as const) {
      const remote: typeof fetch = async () => Response.json({ kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer } }] });
      expect((await offer({ facilitator: undefined, facilitatorUrl: "https://facilitator.example", fetch: remote }).offer()) !== null).toBe(isGood);
    }
  });
});
