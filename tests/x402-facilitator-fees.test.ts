import { base58Encode, base64ToBytes, type FacilitatorRequest, type PaymentRequirements } from "@pq402xyz/sdk";
import { type ExactFacilitatorOptions } from "@pq402xyz/sdk/x402";
import { describe, expect, it, vi } from "vitest";
import { SharedStore } from "./support/shared-store.js";
import { DroppedAnswer } from "./support/svm-chain.js";
import {
  USDC, PRICE, chain, sponsor, buyer, seller, thief, store, newStore, ata, limit, price, memo, transfer, read, ZERO8, usual, build, terms, request,
  facilitator, useChain, refused, blindly, afterItsPlace, feeKeys, lamportsIn, spent, quickly,
} from "./support/exact.js";
import { until } from "./support/quick-clock.js";

/** What the facilitator that pays the network fees can lose, and what it asks of its store and of the chain. */
useChain();

describe("what the fees can cost in all", () => {
  it("refuses payments below the minimum, which an allowed seller doesn't prevent", async () => {
    const dust = terms({ amount: "1" });
    await refused(request(await build([limit(200_000n), price(50_000n), await transfer({ amount: 1n })]), dust), "amount_below_minimum", { payTo: [seller.address], assets: { [USDC]: 1_000n } });
  });

  it("stops at the budget, also for requests at once over several servers, and starts again in the next window", async () => {
    const options = { feeBudget: { lamports: 45_000n, perSeconds: 3_600 } };
    const asked = await Promise.all(Array.from({ length: 6 }, async (_, i) => request(await build([limit(200_000n), price(50_000n), await transfer(), memo(`n${i}`)]))));
    const before = chain.balance(sponsor.address);
    const results = await Promise.all(asked.map((one) => facilitator(options).settle(one)));
    // 20,000 lamports each.
    expect(results.filter(({ success }) => success)).toHaveLength(2);
    for (const { success, errorReason, transaction } of results) if (!success) expect([errorReason, transaction]).toEqual(["fee_budget_exhausted", ""]);
    expect(before - chain.balance(sponsor.address)).toBe(40_000n);
    const now = Date.now;
    Date.now = () => now() + 3_600_000;
    try {
      const refusedBefore = asked[results.findIndex(({ success }) => !success)]!;
      expect(await facilitator(options).settle(refusedBefore)).toMatchObject({ success: true });
    } finally {
      Date.now = now;
    }
  });

  it("holds a fee for a payment that failed on the chain, and names the transaction", async () => {
    chain.onCall("sendTransaction", async ({ params, run }) => {
      (params[1] as { skipPreflight: boolean }).skipPreflight = true;
      await chain.createTokenAccount(buyer.address, USDC, 0n);
      return run();
    });
    const asked = request(await build([limit(200_000n), price(50_000n), await transfer()]));
    const result = await facilitator({ feeBudget: { lamports: 20_000n } }).settle(asked);
    expect(result).toMatchObject({ success: false, errorReason: "invalid_exact_svm_transaction_failed", transaction: expect.stringMatching(/^.{80,}$/) });
    expect(await facilitator().settle(asked)).toEqual(result);
    expect(await spent()).toBe("20000");
  });

  it("releases the fee of a payment that never landed, once, in the window that held it", async () => {
    const budget = { feeBudget: { lamports: 1_000_000n, perSeconds: 3_600 } };
    chain.onCall("sendTransaction", () => "accepted");
    const lost = request(await build([limit(200_000n), price(50_000n), await transfer()]));
    const other = request(await build([limit(200_000n), price(50_000n), await transfer(), memo("other")]));
    await facilitator(budget).settle(lost);
    await facilitator(budget).settle(other);
    const [key] = await feeKeys();
    expect(await lamportsIn(key!)).toBe("40000");
    chain.expireBlockhash();
    chain.expireBlockhash();
    const now = Date.now;
    Date.now = () => now() + 3_600_000;
    try {
      const results = await Promise.all(Array.from({ length: 6 }, () => facilitator(budget).settle(lost)));
      expect(results.some(({ errorReason }) => errorReason === "invalid_exact_svm_transaction_failed")).toBe(true);
      await facilitator(budget).settle(lost);
    } finally {
      Date.now = now;
    }
    expect(await lamportsIn(key!)).toBe("20000");
    expect(await feeKeys()).toEqual([key]);
  });

  it("releases a reservation once if the payment never landed, on whatever server, and not if it failed on the chain", async () => {
    const reserved: unknown[] = [];
    const released: unknown[] = [];
    const server = () => facilitator({ reserve: async (payment) => reserved.push(payment) > 0, release: async (payment) => released.push(payment) });
    chain.onCall("sendTransaction", () => "accepted");
    const lost = request(await build(await usual("lost")));
    await server().settle(lost);
    chain.onCall("sendTransaction", async ({ params, run }) => {
      (params[1] as { skipPreflight: boolean }).skipPreflight = true;
      await chain.createTokenAccount(buyer.address, USDC, 0n);
      return run();
    });
    expect(await server().settle(request(await build(await usual("failed"))))).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed" });
    chain.onCall("sendTransaction", () => "accepted");
    chain.expireBlockhash();
    chain.expireBlockhash();
    expect(released).toEqual([]);
    await Promise.all(Array.from({ length: 6 }, () => server().settle(lost)));
    expect(await server().settle(lost)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed" });
    expect(reserved).toHaveLength(2);
    expect(released).toEqual([reserved[0]]);
    expect(released[0]).toMatchObject({ payer: buyer.address, payTo: seller.address, fee: 10_001n, at: expect.any(Number) });
  });

  it("never gives out its signature before the payment is recorded, in any answer or log", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => undefined));
    const now = Date.now;
    /** Settles where no pending record can be written. The signature is what the RPC server would be asked about. */
    const check = async (name: string, options: Partial<ExactFacilitatorOptions>, prepare: () => unknown = () => undefined) => {
      newStore();
      const asked = request(await build(await usual(name)));
      const { transaction: signature } = await facilitator({ store: new SharedStore(), fetch: async (input, init) => (String(init?.body).includes("sendTransaction") ? Response.json({ jsonrpc: "2.0", id: 1, result: "accepted" }) : fetch(input, init)) }).settle(asked);
      expect(signature).toMatch(/^.{80,}$/);
      await prepare();
      try {
        const target = facilitator(options);
        const answers = JSON.stringify([await target.verify(asked), await target.settle(asked)]);
        expect([name, answers.includes(signature), JSON.stringify(logs.map(({ mock }) => mock.calls)).includes(signature)]).toEqual([name, false, false]);
        expect(answers).toContain('"success":false');
        return answers;
      } finally {
        Date.now = now;
        for (const method of ["simulateTransaction", "getEpochInfo"]) chain.onCall(method, null);
      }
    };
    // Another request keeps the claim for as long as this one waits.
    expect(await check("claimed by another", {}, () => {
      let skipped = 0;
      Date.now = () => now() + skipped;
      const { readRecord } = store;
      store.readRecord = async (id) => {
        if (!id.startsWith("exact:")) return readRecord(id);
        skipped += 6_000;
        return JSON.stringify({ state: "claimed", at: Date.now(), by: "another" });
      };
    })).toContain("settlement_pending");
    const simulated = (err: string) => () => chain.onCall("simulateTransaction", () => ({ context: { slot: 1 }, value: { err } }));
    await check("simulation fails", {}, simulated("BlockhashNotFound"));
    await check("the server says it knows it", {}, simulated("AlreadyProcessed"));
    await check("no epoch", {}, () => chain.onCall("getEpochInfo", () => null));
    await check("not admitted", { admit: () => false });
    await check("not reserved", { reserve: async () => false });
    await check("reserve throws", { reserve: async () => { throw new Error("down"); } });
    await check("no budget", { feeBudget: { lamports: 1n } });
    await check("a setting", { maxComputeUnits: 1 });
    for (const fails of [true, false]) {
      await check(`not recorded, ${fails}`, {}, () => {
        const { replaceRecord } = store;
        store.replaceRecord = async (id, before, after, ttl) => {
          if (!after?.includes('"pending"')) return replaceRecord(id, before, after, ttl);
          if (fails) throw new Error("down");
          return false;
        };
      });
    }
    expect(chain.calls.filter(({ method }) => method === "sendTransaction")).toEqual([]);
  });

  it("gives release what reserve said it took", async () => {
    const released: unknown[] = [];
    const asked = request(await build(await usual()));
    chain.onCall("sendTransaction", () => "accepted");
    expect(await facilitator({ reserve: async () => "a b" }).settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
    chain.expireBlockhash();
    chain.expireBlockhash();
    expect(await facilitator({ release: async ({ note }) => released.push(note) }).settle(asked)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed" });
    expect(released).toEqual(["a b"]);
  });

  it("doesn't say that nothing was sent once another request has its claim", async () => {
    const asked = request(await build(await usual()));
    const now = Date.now;
    let results: unknown[] = [];
    // So slow that another request takes over, and lands it. This one's server doesn't know the blockhash.
    let isFirst = true;
    chain.onCall("simulateTransaction", async ({ run }) => {
      if (!isFirst) return run();
      isFirst = false;
      Date.now = () => now() + 21_000;
      results = [await facilitator().settle(asked)];
      return { context: { slot: 1 }, value: { err: "BlockhashNotFound" } };
    });
    const lagging: typeof fetch = async (input, init) =>
      String(init?.body).includes("getSignatureStatuses") ? Response.json({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value: [null] } }) : fetch(input, init);
    try {
      expect(await facilitator({ fetch: lagging }).settle(asked)).toMatchObject({ errorReason: "payment_store_unavailable", errorMessage: expect.stringContaining("taken over"), transaction: "" });
    } finally {
      Date.now = now;
    }
    expect(results).toEqual([expect.objectContaining({ success: true })]);
  });

  it("takes everything back even if a release throws at once", async () => {
    const options: Partial<ExactFacilitatorOptions> = { reserve: async () => true, release: () => { throw new Error("unexpected"); } };
    const { replaceRecord } = store;
    // Another request takes the claim just before the pending record.
    store.replaceRecord = async (id, before, after, ttl) => (after?.includes('"pending"') ? false : replaceRecord(id, before, after, ttl));
    expect(await facilitator(options).settle(request(await build(await usual())))).toMatchObject({ errorReason: "payment_store_unavailable" });
    expect(await spent()).toBe("0");
    const open = store.keys().find((id) => id.startsWith("exact-open:"))!;
    expect(await store.readRecord(open)).toBe("[]");
  });

  describe("a store whose answers get lost, or that gets a command twice", () => {
    type Replace = SharedStore["replaceRecord"];
    /** Both carry the change out. `lost` loses the answer, and `twice` answers for a second try, which finds the record changed. */
    const faults: Array<[string, (real: Replace) => Replace]> = [
      ["lost", (real) => async (...change) => { await real(...change); throw new Error("timeout"); }],
      ["twice", (real) => async (...change) => { await real(...change); return real(...change); }],
    ];

    it.each(faults)("still settles, once, and counts the fee once: %s", async (_name, wrap) => {
      const released: unknown[] = [];
      store.replaceRecord = wrap(store.replaceRecord);
      const options: Partial<ExactFacilitatorOptions> = { reserve: async () => true, release: async (payment) => released.push(payment) };
      for (const note of ["one", "two"]) {
        const asked = request(await build(await usual(note)));
        const { success, transaction } = await facilitator(options).settle(asked);
        expect(success).toBe(true);
        expect(await facilitator(options).settle(asked)).toMatchObject({ errorReason: "duplicate_settlement", transaction });
      }
      // 10,001 lamports each.
      expect([await spent(), released]).toEqual(["20002", []]);
      // Nothing was sent, so all of it comes back, once.
      expect(await facilitator({ ...options, feeBudget: { lamports: 30_000n } }).settle(request(await build(await usual("three"))))).toMatchObject({ errorReason: "fee_budget_exhausted" });
      expect([await spent(), released.length]).toEqual(["20002", 1]);
    });

    it.each(faults)("tells one of many requests at once that it settled: %s", async (_name, wrap) => {
      store.replaceRecord = wrap(store.replaceRecord);
      const asked = request(await build(await usual()));
      const results = await Promise.all(Array.from({ length: 10 }, () => facilitator().settle(asked)));
      expect(results.filter(({ success }) => success)).toHaveLength(1);
      expect(await spent()).toBe("10001");
    });

    it("counts every fee when many servers come to the same sum", async () => {
      const real = store.replaceRecord;
      // All of them have read the same record before one of them writes.
      store.replaceRecord = async (...change) => { await new Promise((resolve) => setTimeout(resolve, 20)); return real(...change); };
      const asked = await Promise.all(Array.from({ length: 8 }, async (_, i) => request(await build(await usual(String(i))))));
      const results = await Promise.all(asked.map((one) => facilitator({ feeBudget: { lamports: 50_005n } }).settle(one)));
      expect(results.filter(({ success }) => success)).toHaveLength(5);
      expect(await spent()).toBe("50005");
    });
  });

  it("isn't ready while the store takes no records", async () => {
    expect(await facilitator().isReady()).toBe(true);
    const { replaceRecord } = store;
    store.replaceRecord = async () => { throw new Error("OOM command not allowed"); };
    expect(await facilitator().isReady()).toBe(false);
    store.replaceRecord = async (...change) => (await replaceRecord(...change), false);
    expect(await facilitator().isReady()).toBe(false);
  });

  it("calls no payment valid while the store takes no records", async () => {
    const asked = request(await build(await usual()));
    const { replaceRecord } = store;
    store.replaceRecord = async () => { throw new Error("OOM command not allowed"); };
    expect(await facilitator().verify(asked)).toMatchObject({ isValid: false, invalidReason: "payment_store_unavailable" });
    store.replaceRecord = replaceRecord;
    expect(await facilitator().verify(asked)).toMatchObject({ isValid: true });
  });

  it("asks little about many payments from an empty account", async () => {
    await chain.createTokenAccount(buyer.address, USDC, 0n);
    const asked = await Promise.all(Array.from({ length: 50 }, async (_, i) => request(await build(await usual(String(i))))));
    const target = facilitator();
    const before = chain.calls.length;
    const results = await Promise.all(asked.map((one) => target.settle(one)));
    expect(new Set(results.map(({ errorReason }) => errorReason))).toEqual(new Set(["invalid_exact_svm_transaction_simulation_failed"]));
    expect(chain.calls.length - before).toBeLessThan(50 * 5);
  });

  it("gives a fee back to the window that held it if another request won", async () => {
    const asked = request(await build([limit(200_000n), price(50_000n), await transfer()]));
    const { replaceRecord } = store;
    const now = Date.now;
    // The claim is lost just before the payment is recorded, in the next window.
    store.replaceRecord = async (id, from, to, ttl) => {
      if (!to?.includes('"pending"')) return replaceRecord(id, from, to, ttl);
      store.replaceRecord = replaceRecord;
      Date.now = () => now() + 86_400_000;
      return false;
    };
    try {
      expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "payment_store_unavailable" });
    } finally {
      Date.now = now;
    }
    const keys = await feeKeys();
    expect(keys).toHaveLength(1);
    expect(await lamportsIn(keys[0]!)).toBe("0");
  });

  it("never sends a payment that it refused, on any server, and asks the chain once", async () => {
    await chain.createTokenAccount(buyer.address, USDC, 0n);
    const [settled, verified] = [request(await build(await usual())), request(await build(await usual("other")))];
    let admitted = 0;
    const servers = [facilitator({ admit: () => (admitted += 1) > 0 }), facilitator()];
    const reason = "invalid_exact_svm_transaction_simulation_failed";
    expect(await servers[0]!.settle(settled)).toMatchObject({ errorReason: reason });
    // A seller that hears this may ask for a new payment too.
    expect(await servers[0]!.verify(verified)).toMatchObject({ isValid: false, invalidReason: reason });
    await chain.createTokenAccount(buyer.address, USDC, 10n * PRICE);
    const calls = chain.calls.length;
    for (const asked of [settled, verified]) for (const one of servers) {
      expect(await one.settle(asked)).toMatchObject({ errorReason: reason, transaction: "" });
      expect(await one.verify(asked)).toMatchObject({ isValid: false, invalidReason: reason });
    }
    expect([admitted, chain.calls.length, await feeKeys()]).toEqual([2, calls, []]);
    expect(await servers[0]!.settle(request(await build(await usual("new"))))).toMatchObject({ success: true });
  });

  it("doesn't hold a payment to a refusal that is about the request", async () => {
    const other = thief.address;
    const changes: Array<[string, Partial<PaymentRequirements>]> = [
      ["amount", { amount: String(5n * PRICE) }], ["seller", { payTo: other }], ["asset", { asset: other }], ["memo", { extra: { feePayer: sponsor.address, memo: "another" } }],
      ["splits", { extra: { feePayer: sponsor.address, splits: [{}] } }], ["flow", { extra: { feePayer: sponsor.address, paymentFlow: "other" } }], ["fee payer", { extra: { feePayer: other } }],
    ];
    for (const [name, change] of changes) {
      const good = request(await build(await usual(name)));
      const altered = { ...good, paymentRequirements: { ...good.paymentRequirements, ...change } };
      expect([name, (await facilitator().verify(altered)).isValid]).toEqual([name, false]);
      // A paywall that has changed its price asks for a new payment after this, so `settle` keeps it. See below.
      if (!["amount", "seller", "asset"].includes(name)) expect([name, (await facilitator().settle(altered)).success]).toEqual([name, false]);
      // Nor if both sides are made up.
      const cheap = terms({ amount: "1" });
      for (const call of ["verify", "settle"] as const) await facilitator({ assets: { [USDC]: 2n } })[call]({ ...good, paymentPayload: { ...good.paymentPayload, accepted: cheap }, paymentRequirements: cheap });
      expect([name, (await facilitator().settle(good)).errorReason ?? "success"]).toEqual([name, "success"]);
    }
  });

  it("keeps a payment that it can't settle for a passing reason, and settles the same one later", async () => {
    const asked = request(await build(await usual()));
    let isBusy = true;
    const one = facilitator({ reserve: async () => !isBusy });
    expect(await one.settle(asked)).toMatchObject({ errorReason: "rate_limited" });
    chain.onCall("simulateTransaction", () => { throw new DroppedAnswer(); });
    expect(await one.settle(asked)).toMatchObject({ errorReason: "solana_unavailable" });
    expect((await one.verify(asked)).invalidReason).toBe("solana_unavailable");
    chain.onCall("simulateTransaction", null);
    isBusy = false;
    expect(await one.settle(asked)).toMatchObject({ success: true });
  });

  describe("verify while another request checks the payment", () => {
    /** What `run` gives if it starts while a settlement is in its simulation, which takes `ms`. */
    const during = async (asked: FacilitatorRequest, ms: number, run: () => Promise<unknown>) => {
      let begin!: () => void;
      const begun = new Promise<void>((resolve) => (begin = resolve));
      chain.onCall("simulateTransaction", async ({ run: simulate }) => { begin(); await new Promise((resolve) => setTimeout(resolve, ms)); return simulate(); });
      const settled = facilitator().settle(asked);
      await begun;
      const answer = run();
      await settled;
      return answer;
    };

    it("waits, and says what became of it", quickly(async () => {
      blindly();
      const good = request(await build(await usual()));
      expect(await during(good, 1_000, () => facilitator().verify(good))).toMatchObject({ isValid: true, extra: { settlement: "pending" } });
    }));

    it("never calls a payment from an empty account valid, or one that doesn't pay the terms", quickly(async () => {
      await chain.createTokenAccount(buyer.address, USDC, 0n);
      const asked = request(await build(await usual()));
      const dear = { ...asked, paymentRequirements: terms({ amount: String(5n * PRICE) }) };
      const [same, other] = (await during(asked, 1_000, () => Promise.all([facilitator().verify(asked), facilitator().verify(dear)]))) as [unknown, unknown];
      expect(same).toMatchObject({ isValid: false, invalidReason: "invalid_exact_svm_transaction_simulation_failed" });
      expect(other).toMatchObject({ isValid: false, invalidReason: "duplicate_settlement" });
    }));

    it("waits 25 seconds at most, and then doesn't call it valid either", quickly(async () => {
      const asked = request(await build(await usual()));
      // One request alone loses its claim after 20 seconds. Here others keep taking it over.
      const { readRecord } = store;
      store.readRecord = async (id) => (id.startsWith("exact:") ? JSON.stringify({ state: "claimed", at: Date.now(), by: "another" }) : readRecord(id));
      const at = Date.now();
      expect(await facilitator().verify(asked)).toMatchObject({ isValid: false, invalidReason: "settlement_pending" });
      const took = Date.now() - at;
      // Longer than any one claim, and one pause more at most.
      expect(took).toBeGreaterThan(20_000);
      expect(took).toBeLessThan(27_500);
    }));
  });

  it("isn't held up by a claim from a server whose clock is ahead", async () => {
    const asked = request(await build(await usual()));
    const now = Date.now;
    const dead: typeof fetch = (input, init) => (String(init?.body).includes("simulateTransaction") ? new Promise<Response>(() => undefined) : fetch(input, init));
    Date.now = () => now() + 600_000;
    try {
      void facilitator({ fetch: dead }).settle(asked);
      await vi.waitFor(async () => expect(store.keys().some((key) => key.startsWith("exact-open:"))).toBe(true));
    } finally {
      Date.now = now;
    }
    // The dead server's payment is also still open, but it is this one.
    expect(await facilitator().settle(asked)).toMatchObject({ success: true });
  });

  it("keeps a payment open if a request that lost its claim gives up", async () => {
    const asked = request(await build(await usual()));
    const { replaceRecord } = store;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let isWaiting = false;
    store.replaceRecord = async (id, from, to, ttl) => {
      if (!isWaiting && to?.includes('"pending"')) { isWaiting = true; await gate; }
      return replaceRecord(id, from, to, ttl);
    };
    chain.onCall("sendTransaction", () => "accepted");
    const slow = facilitator().settle(asked);
    await vi.waitFor(() => expect(isWaiting).toBe(true));
    const now = Date.now;
    Date.now = () => now() + 21_000;
    try {
      expect(await facilitator().settle(asked)).toMatchObject({ errorReason: "settlement_pending" });
      const key = store.keys().find((name) => name.startsWith("exact-open:"))!;
      const before = await store.readRecord(key);
      expect(JSON.parse(before!)).toHaveLength(1);
      release();
      await slow;
      expect(await store.readRecord(key)).toBe(before);
    } finally {
      Date.now = now;
    }
  });

  describe("payments from one account", () => {
    const openKey = () => store.keys().find((name) => name.startsWith("exact-open:"))!;
    const open = async () => (JSON.parse((await store.readRecord(openKey())) ?? "[]") as unknown[]).length;
    /** Settles a payment on a server that stops at the first call of `method`, before or after the chain got it. */
    async function stopAt(method: string, asked: FacilitatorRequest, isAfter = false) {
      let hasStopped = false;
      const dying: typeof fetch = async (input, init) => {
        if (hasStopped || String(init?.body).includes(method)) {
          if (!hasStopped && isAfter) await fetch(input, init);
          hasStopped = true;
          return new Promise<Response>(() => undefined);
        }
        return fetch(input, init);
      };
      void facilitator({ fetch: dying }).settle(asked);
      await until(() => expect(hasStopped).toBe(true), 5_000);
    }

    it("all settle at once if the balance covers them, also with a slow store", async () => {
      await chain.createTokenAccount(buyer.address, USDC, 40n * PRICE);
      const { readRecord, replaceRecord } = store;
      const slowly = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 20));
      store.readRecord = async (id) => { await slowly(); return readRecord(id); };
      store.replaceRecord = async (...change) => { await slowly(); return replaceRecord(...change); };
      // Lands 1.2 seconds after it was sent, about as on Mainnet.
      const sent = new Set<string>();
      chain.onCall("sendTransaction", async ({ params, run }) => {
        const signature = base58Encode(base64ToBytes(params[0] as string).slice(1, 65));
        if (!sent.has(signature)) setTimeout(() => void run(), 1_200);
        sent.add(signature);
        return signature;
      });
      const asked = await Promise.all(Array.from({ length: 40 }, async (_, i) => request(await build(await usual(String(i))))));
      const servers = [facilitator({ confirmTimeoutMs: 10_000 }), facilitator({ confirmTimeoutMs: 10_000 })];
      const results = await Promise.all(asked.map((one, i) => servers[i % 2]!.settle(one)));
      expect(results.map((result) => result.errorReason ?? "success")).toEqual(Array<string>(40).fill("success"));
      expect(await chain.tokenBalance(seller.address, USDC)).toBe(40n * PRICE);
    });

    it.each([
      ["its balance", `09 04 02 ${ZERO8} 04`], ["its balance, among others", `0a 04 02 04 01 00 02 ${ZERO8} 04`], ["what a delegate may spend", `09 04 06 ${ZERO8} 04`],
      ["its delegate", "09 04 03 00 00"], ["its bytes", `05 04 08 ${"ab".repeat(32)} 01 a501`],
    ])("go alone while a guard of the wallet checks %s", quickly(async (_, data) => {
      const mine = await ata(buyer.address);
      const guarded = await build([...(await usual("guarded")), read(mine, data)]);
      const [before, after] = [request(await build(await usual("before"))), request(await build(await usual("after")))];
      const waits = { errorReason: "other_payments_open", transaction: "" };
      chain.onCall("sendTransaction", () => "accepted");
      // The simulation passes here, because the test chain has no Lighthouse.
      chain.onCall("simulateTransaction", () => ({ context: { slot: 1 }, value: { err: null, logs: [] } }));
      expect(await facilitator().settle(before)).toMatchObject({ errorReason: "settlement_pending" });
      expect(await facilitator().settle(request(guarded))).toMatchObject(waits);
      chain.onCall("sendTransaction", null);
      expect(await facilitator().settle(before)).toMatchObject({ success: true });
      chain.onCall("sendTransaction", () => "accepted");
      expect(await facilitator().settle(request(guarded))).toMatchObject({ errorReason: "settlement_pending" });
      expect(await facilitator().settle(after)).toMatchObject(waits);
    }));

    it("go together while a guard checks what they don't change", async () => {
      chain.onCall("sendTransaction", () => "accepted");
      chain.onCall("simulateTransaction", () => ({ context: { slot: 1 }, value: { err: null, logs: [] } }));
      const guard = read(await ata(buyer.address), `0a 04 02 04 01 00 07 00 00`);
      for (const note of ["one", "two"]) expect(await facilitator().settle(request(await build([...(await usual(note)), guard])))).toMatchObject({ errorReason: "settlement_pending" });
    });

    it("aren't held up by one that landed before its server stopped", quickly(async () => {
      await chain.createTokenAccount(buyer.address, USDC, 2n * PRICE);
      const first = request(await build(await usual("first")));
      await stopAt("sendTransaction", first, true);
      expect(await chain.tokenBalance(seller.address, USDC)).toBe(PRICE);
      expect(await facilitator().settle(request(await build(await usual("second"))))).toMatchObject({ success: true });
      expect(await open()).toBe(0);
      expect(await afterItsPlace(() => facilitator().settle(first))).toMatchObject({ success: true });
    }));

    it("aren't held up by one that was refused, if the store failed while it was taken off the list", quickly(async () => {
      await chain.createTokenAccount(buyer.address, USDC, PRICE);
      const { replaceRecord } = store;
      store.replaceRecord = async (id, from, to, ttl) => { if (id.startsWith("exact-open:") && to === "[]") throw new Error("offline"); return replaceRecord(id, from, to, ttl); };
      chain.onCall("simulateTransaction", () => ({ context: { slot: 1 }, value: { err: "BlockhashNotFound", logs: [] } }));
      expect(await facilitator().settle(request(await build(await usual("first"))))).toMatchObject({ errorReason: "invalid_exact_svm_transaction_simulation_failed" });
      expect(await open()).toBe(1);
      store.replaceRecord = replaceRecord;
      chain.onCall("simulateTransaction", null);
      expect(await facilitator().settle(request(await build(await usual("second"))))).toMatchObject({ success: true });
    }));

    it("aren't held up by one that can't be sent any more, and that one still can't be sent twice", quickly(async () => {
      await chain.createTokenAccount(buyer.address, USDC, 2n * PRICE);
      const first = request(await build(await usual("first")));
      await stopAt("simulateTransaction", first);
      await chain.createTokenAccount(buyer.address, USDC, PRICE);
      const second = request(await build(await usual("second")));
      // Its server may only be slow, so the money stays set aside for it at first.
      expect(await facilitator().settle(second)).toMatchObject({ errorReason: "other_payments_open", transaction: "" });
      const now = Date.now;
      Date.now = () => now() + 21_000;
      try {
        expect(await facilitator().settle(second)).toMatchObject({ success: true });
      } finally {
        Date.now = now;
      }
      expect(await facilitator().settle(first)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_simulation_failed" });
    }));

  });

  it("lets a balance pay for one payment only, however many arrive together", async () => {
    await chain.createTokenAccount(buyer.address, USDC, PRICE);
    const asked = await Promise.all(Array.from({ length: 8 }, async (_, i) => request(await build(await usual(`n${i}`)))));
    const results = await Promise.all(asked.map((one) => facilitator().settle(one)));
    expect(results.filter(({ success }) => success)).toHaveLength(1);
    expect(chain.calls.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
  });

  it("settles payments from one account together if the balance covers them", async () => {
    let open = 0;
    let most = 0;
    chain.onCall("sendTransaction", async ({ run }) => {
      most = Math.max(most, (open += 1));
      await new Promise((resolve) => setTimeout(resolve, 300));
      open -= 1;
      return run();
    });
    const asked = await Promise.all(Array.from({ length: 4 }, async (_, i) => request(await build(await usual(`n${i}`)))));
    expect((await Promise.all(asked.map((one) => facilitator().settle(one)))).filter(({ success }) => success)).toHaveLength(4);
    expect(most).toBeGreaterThan(1);
  });

  it("calls admit only for good payments, and takes a reservation back only if nothing was sent", async () => {
    const seen: string[] = [];
    const options: Partial<ExactFacilitatorOptions> = {
      admit: () => seen.push("admit") > 0,
      reserve: async ({ payer, payTo }) => seen.push(`reserve ${payer === buyer.address && payTo === seller.address}`) > 0,
      release: async () => seen.push("undo"),
    };
    await facilitator(options).settle(request(await build(await usual()), terms({ amount: "1" })));
    expect(seen).toEqual([]);
    await facilitator(options).settle(request(await build([limit(), price(), await transfer({ amount: 2_000_000n })]), terms({ amount: "2000000" })));
    expect(seen).toEqual(["admit"]);
    expect(await facilitator(options).settle(request(await build(await usual())))).toMatchObject({ success: true });
    expect(seen).toEqual(["admit", "admit", "reserve true"]);
    expect(await facilitator({ ...options, feeBudget: { lamports: 1n } }).settle(request(await build(await usual("more"))))).toMatchObject({ errorReason: "fee_budget_exhausted" });
    expect(seen.slice(3)).toEqual(["admit", "reserve true", "undo"]);
    expect(await facilitator({ admit: () => false }).settle(request(await build(await usual("no"))))).toMatchObject({ errorReason: "rate_limited", transaction: "" });
    expect(await facilitator({ reserve: async () => false }).settle(request(await build(await usual("no"))))).toMatchObject({ errorReason: "rate_limited", transaction: "" });
  });

  it("refuses a buyer who pays themselves, because nothing would move", async () => {
    const mine = await ata(buyer.address);
    const own = terms({ payTo: buyer.address });
    await refused(request(await build([limit(), price(), await transfer({ to: mine })]), own), "invalid_payment_requirements");
    // Also from a second token account of the same wallet.
    await refused(request(await build([limit(), price(), await transfer({ from: chain.createWallet(20).address, to: mine })]), own), "invalid_payment_requirements");
    // Someone the seller lets spend from its account.
    const same = await ata(seller.address);
    await refused(request(await build([limit(), price(), await transfer({ from: same })])), "invalid_payment_requirements");
  });

  it("refuses the fee payer's own token account as the source, even if the buyer may spend from it", async () => {
    const own = await ata(sponsor.address);
    await refused(request(await build([limit(), price(), await transfer({ from: own })])), "invalid_exact_svm_payload_transaction_fee_payer_transferring_funds");
  });
});
