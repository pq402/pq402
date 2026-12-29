import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPq402Fetch, createPq402Tool, type AgentPayment, type Pq402FetchOptions } from "../src/agents/index.js";
import { createSpendingPolicy, type PolicyBlock, type PolicyEvent, type PolicyHold, type PolicyPayment, type PolicyStore, type SpendingPolicy, type SpendingPolicyOptions } from "../src/agents/policy.js";
import { startSimulator, type Simulator } from "../src/cli/dev/server.js";
import {
  agentFromKeypair,
  createFacilitator,
  createPaywall,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  mainnetWalletFromSecretKey,
  MemoryPaymentStore,
  NETWORK_MAINNET_BRIDGE,
} from "../src/index.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";

// One test for each rule of the design. Written from the design, without looking at the code.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.parse("2027-01-10T12:00:00Z");
const A = "https://a.test";
const C = "https://c.test";
const USDC = { network: "mainnet", asset: "USDC" } as const;

const pay = (amount: bigint, over: Partial<PolicyPayment> = {}): PolicyPayment => ({ seller: A, network: "test", asset: "SOL", amount, ...over });
const outcome = (promise: Promise<unknown>) => promise.then(() => "ok", (error: { code?: string }) => error.code ?? `no code: ${String(error)}`);
const verdict = (call: () => void) => {
  try {
    call();
    return "ok";
  } catch (error) {
    return (error as { code?: string }).code;
  }
};
/** Pays as the payer does. */
async function spend(policy: SpendingPolicy, payment: PolicyPayment): Promise<PolicyHold> {
  const hold = await policy.reserve(payment);
  hold.confirm();
  await hold.sent();
  return hold;
}
const ticks = async () => {
  for (let n = 0; n < 5; n += 1) await new Promise(setImmediate);
};
class Store implements PolicyStore {
  state: string | null;
  fail: "read" | "write" | null = null;
  constructor(state: string | null = null) {
    this.state = state;
  }
  async read() {
    if (this.fail === "read") throw new Error("disk");
    return this.state;
  }
  async write(state: string) {
    if (this.fail === "write") throw new Error("disk");
    this.state = state;
  }
}
const day = (lamports: bigint, over: SpendingPolicyOptions = {}) => createSpendingPolicy({ test: { perDay: { lamports } }, ...over });

describe("the policy alone", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: T0 }));
  afterEach(() => void vi.useRealTimers());

  it("counts a day as a rolling 24 hours", async () => {
    const policy = day(10n);
    await spend(policy, pay(6n));
    vi.setSystemTime(T0 + 13 * HOUR); // A new calendar day.
    await spend(policy, pay(4n));
    vi.setSystemTime(T0 + DAY - 1);
    expect(await outcome(policy.reserve(pay(1n)))).toBe("over_day_limit");
    vi.setSystemTime(T0 + DAY + 1);
    expect(await outcome(policy.reserve(pay(7n)))).toBe("over_day_limit");
    expect(await outcome(policy.reserve(pay(6n)))).toBe("ok");
  });

  it("counts a payment from when it could leave, not from when it was held", async () => {
    const policy = day(10n);
    const hold = await policy.reserve(pay(10n));
    vi.setSystemTime(T0 + 5 * HOUR); // A long review.
    if (verdict(() => hold.confirm()) !== "ok") return; // Too old to use is safe too.
    await hold.sent();
    vi.setSystemTime(T0 + DAY + HOUR);
    expect(await outcome(policy.reserve(pay(1n)))).toBe("over_day_limit");
  });

  it("doesn't pay twice the limit when a held payment waits longer than a day", async () => {
    const policy = day(10n);
    const slow = await policy.reserve(pay(10n));
    vi.setSystemTime(T0 + DAY + HOUR);
    const other = await policy.reserve(pay(10n)).catch(() => null);
    const left = [slow, other].filter((hold) => hold && verdict(() => hold.confirm()) === "ok");
    expect(left.length).toBeLessThanOrEqual(1);
  });

  it("doesn't pay twice the limit when the clock goes back during such a wait", async () => {
    for (const wait of [DAY + 60_000, 2 * DAY + 60_000, 9 * DAY]) {
      vi.setSystemTime(T0);
      const policy = day(10n);
      const slow = await policy.reserve(pay(10n));
      vi.setSystemTime(T0 + wait);
      const other = await policy.reserve(pay(10n)).catch(() => null);
      vi.setSystemTime(T0 + DAY - HOUR);
      const left = [slow, other].filter((hold) => hold && verdict(() => hold.confirm()) === "ok");
      expect(left.length).toBeLessThanOrEqual(1);
    }
  });

  it("counts a payment for a whole day although the process ended before its result was saved", async () => {
    const store = new Store();
    const hold = await day(10n, { store }).reserve(pay(10n));
    vi.setSystemTime(T0 + 5 * HOUR); // A long review.
    if (verdict(() => hold.confirm()) !== "ok") return;
    vi.setSystemTime(T0 + DAY + HOUR); // It left 20 hours ago.
    expect(await outcome(day(10n, { store }).reserve(pay(10n)))).toBe("over_day_limit");
  });

  it("counts it for a whole day after a second confirm too", async () => {
    const store = new Store();
    const hold = await day(10n, { store }).reserve(pay(10n));
    vi.setSystemTime(T0 + 20 * HOUR);
    hold.confirm();
    vi.setSystemTime(T0 + 40 * HOUR); // The wallet took its time to sign.
    if (verdict(() => hold.confirm()) !== "ok") return;
    vi.setSystemTime(T0 + 49 * HOUR); // It left 9 hours ago, and the process ended.
    expect(await outcome(day(10n, { store }).reserve(pay(10n)))).toBe("over_day_limit");
  });

  it("still counts entries dated in the future", async () => {
    const store = new Store();
    const policy = day(10n, { store });
    await spend(policy, pay(10n));
    vi.setSystemTime(T0 - 30 * DAY);
    expect(await outcome(policy.reserve(pay(1n)))).toBe("over_day_limit");
    expect(await outcome(day(10n, { store }).reserve(pay(1n)))).toBe("over_day_limit");
  });

  it("allows exactly the limit, and not one more", async () => {
    const huge = 2n ** 63n + 1n; // Not exact as a number.
    const store = new Store();
    await spend(day(huge, { store }), pay(huge - 1n));
    const again = day(huge, { store });
    expect(await outcome(again.reserve(pay(2n)))).toBe("over_day_limit");
    expect(await outcome(again.reserve(pay(1n)))).toBe("ok");
    expect(await outcome(again.reserve(pay(1n)))).toBe("over_day_limit");
    const seller = createSpendingPolicy({ mainnet: { perSellerPerDay: { usdc: 5n } } });
    expect(await outcome(seller.reserve(pay(6n, USDC)))).toBe("over_seller_limit");
    expect(await outcome(seller.reserve(pay(5n, USDC)))).toBe("ok");
    expect(await outcome(seller.reserve(pay(1n, USDC)))).toBe("over_seller_limit");
    expect(await outcome(seller.reserve(pay(5n, { ...USDC, seller: C })))).toBe("ok");
    expect(await outcome(day(0n).reserve(pay(1n)))).toBe("over_day_limit");
  });

  it("gives a single seller its own limit instead of the general one, asset by asset", async () => {
    const policy = createSpendingPolicy({
      mainnet: { perDay: { lamports: 100n }, perSellerPerDay: { lamports: 5n, usdc: 5n }, sellers: { [A]: { lamports: 50n }, [C]: { usdc: 9n } } },
    });
    const sol = (amount: bigint, seller: string) => outcome(policy.reserve(pay(amount, { network: "mainnet", seller })));
    const usdc = (amount: bigint, seller: string) => outcome(policy.reserve(pay(amount, { ...USDC, seller })));
    expect([await sol(51n, A), await sol(50n, A), await sol(1n, A)]).toEqual(["over_seller_limit", "ok", "over_seller_limit"]);
    expect([await usdc(6n, A), await usdc(5n, A)]).toEqual(["over_seller_limit", "ok"]); // The general limit still holds.
    expect([await usdc(10n, C), await usdc(9n, C)]).toEqual(["over_seller_limit", "ok"]);
    expect([await sol(6n, C), await sol(5n, C)]).toEqual(["over_seller_limit", "ok"]);
    for (let n = 0; n < 9; n += 1) expect(await sol(5n, `https://s${n}.test`)).toBe("ok");
    expect(await sol(1n, "https://last.test")).toBe("over_day_limit");
  });

  it("doesn't enforce a limit that isn't set, and doesn't mix networks or assets", async () => {
    const much = 2n ** 64n - 1n; // The most that Solana can move.
    const onlySellers = createSpendingPolicy({ test: { perSellerPerDay: { lamports: 5n } } });
    for (let n = 0; n < 20; n += 1) expect(await outcome(onlySellers.reserve(pay(5n, { seller: `https://s${n}.test` })))).toBe("ok");
    expect(await outcome(day(much).reserve(pay(much)))).toBe("ok");
    const policy = createSpendingPolicy({ test: { perDay: { lamports: 5n } }, mainnet: { perDay: { lamports: 6n, usdc: 7n } } });
    for (const [amount, over] of [[5n, {}], [6n, { network: "mainnet" }], [7n, USDC]] as const) {
      expect(await outcome(policy.reserve(pay(amount, over)))).toBe("ok");
      expect(await outcome(policy.reserve(pay(1n, over)))).toBe("over_day_limit");
    }
    expect(await outcome(createSpendingPolicy({ freezeAfter: 1, expiresAt: new Date(T0 + 1) }).reserve(pay(much, USDC)))).toBe("ok");
  });

  it("refuses an asset that no limit names, once there is any amount rule", async () => {
    const cases: Array<[SpendingPolicyOptions, PolicyPayment[]]> = [
      [{ test: { perDay: { lamports: 9n } } }, [pay(1n, { network: "mainnet" }), pay(1n, USDC), pay(0n, USDC)]],
      [{ mainnet: { perDay: { usdc: 9n } } }, [pay(1n), pay(1n, { network: "mainnet" })]],
      [{ mainnet: { perSellerPerDay: { usdc: 9n } } }, [pay(1n, { network: "mainnet" })]],
      [{ mainnet: { sellers: { [C]: { usdc: 9n } } } }, [pay(1n, USDC), pay(1n, { network: "mainnet", seller: C })]],
      [{ mainnet: { sellers: { [C]: { usdc: 9n } }, perSellerPerDay: { lamports: 9n } } }, [pay(1n, USDC)]],
    ];
    for (const [options, payments] of cases) {
      for (const payment of payments) {
        const policy = createSpendingPolicy({ ...options, freezeAfter: 1 });
        expect(await outcome(policy.reserve(payment)), `${Object.keys(options)} ${payment.network} ${payment.asset}`).toBe("over_day_limit");
        expect((await policy.status()).state).toBe("frozen");
      }
    }
    // No rule could name these. The payer never asks for them, so any refusal will do.
    for (const over of [{ asset: "USDC" }, { asset: "sol" }, { asset: "constructor" }, { ...USDC, asset: "EURC" }]) {
      expect(await outcome(day(9n).reserve(pay(1n, over)))).toMatch(/^(over_day_limit|policy_unavailable)$/);
    }
    const named = createSpendingPolicy({ mainnet: { sellers: { [C]: { usdc: 9n } } } });
    expect(await outcome(named.reserve(pay(9n, { ...USDC, seller: C })))).toBe("ok");
  });

  it.each<[string, unknown]>([
    ["{}", {}], ["a negative value", { lamports: -1n }], ["a number", { lamports: 5 }], ["NaN", { lamports: Number.NaN }], ["text", { lamports: "5" }], ["null", { lamports: null }],
    ["no object", null], ["an unknown asset", { lamports: 1n, sol: 1n }], ["a bad second value", { lamports: 1n, usdc: -1n }],
  ])("refuses %s as a limit at creation", (_name, limits) => {
    for (const network of ["test", "mainnet"]) {
      for (const rules of [{ perDay: limits }, { perSellerPerDay: limits }, { sellers: { [A]: limits } }, { perDay: { lamports: 1n }, sellers: { [A]: limits } }]) {
        expect(() => createSpendingPolicy({ [network]: rules } as SpendingPolicyOptions), `${network} ${Object.keys(rules)}`).toThrow();
      }
    }
  });

  it("refuses unknown keys, empty rules and USDC on the test network at creation", () => {
    const one = { lamports: 1n };
    for (const options of [
      { perDay: one }, { expireAt: "2027-02-01T00:00:00Z" }, { testnet: { perDay: one } }, { test: { perday: one } }, { test: { perDay: one, perWeek: one } },
      { test: {} }, { mainnet: {} }, { test: { perDay: { usdc: 1n } } }, { test: { perSellerPerDay: { lamports: 1n, usdc: 1n } } }, { test: { sellers: { [A]: { usdc: 1n } } } },
    ]) {
      expect(() => createSpendingPolicy(options as SpendingPolicyOptions), Object.entries(options).flatMap(([key, value]) => [key, ...Object.keys(value)]).join(".")).toThrow();
    }
  });

  it.each(["https://a.test/", "https://a.test/path", "https://A.test", "https://a.test:443", "a.test", "https://user@a.test", "https://a.test?x", "*", "", "null", " https://a.test"])("refuses the seller key %j", (key) => {
    expect(() => createSpendingPolicy({ test: { sellers: { [key]: { lamports: 1n } } } })).toThrow();
  });

  it("wants a whole number of 1 or more for freezeAfter", () => {
    for (const freezeAfter of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "3", null, 3n]) {
      expect(() => createSpendingPolicy({ freezeAfter } as SpendingPolicyOptions), String(freezeAfter)).toThrow();
    }
    createSpendingPolicy({ freezeAfter: 1 });
  });

  it("wants a real date and a time zone for expiresAt, and pays nothing from then on", async () => {
    for (const expiresAt of [
      "2027-02-01", "2027-02-01T00:00:00", "tomorrow", "", "2027-13-01T00:00:00Z", "2027-02-30T00:00:00Z", "2027-02-29T00:00:00+01:00", "2027-02-01T25:00:00Z", "Mon, 01 Feb 2027 00:00:00", new Date(Number.NaN), 1_800_000_000_000, null,
    ]) {
      expect(() => createSpendingPolicy({ expiresAt } as SpendingPolicyOptions), String(expiresAt)).toThrow();
    }
    for (const expiresAt of ["2027-01-10T13:00:00Z", "2027-01-10T14:00:00+01:00", "2027-01-10T13:00:00.000Z", new Date(T0 + HOUR)]) {
      vi.setSystemTime(T0);
      const policy = createSpendingPolicy({ expiresAt });
      const hold = await policy.reserve(pay(1n));
      vi.setSystemTime(T0 + HOUR - 1);
      expect(await outcome(policy.reserve(pay(1n)))).toBe("ok");
      vi.setSystemTime(T0 + HOUR);
      expect(await outcome(policy.reserve(pay(1n)))).toBe("policy_expired");
      expect(verdict(() => hold.confirm())).toBe("policy_expired");
      expect((await policy.status()).state).toBe("expired");
    }
  });

  it("doesn't follow a Date or rules that change after creation", async () => {
    const expiresAt = new Date(T0 + HOUR);
    const limits = { lamports: 5n };
    const policy = createSpendingPolicy({ expiresAt, test: { perDay: limits } });
    limits.lamports = 100n;
    expect(await outcome(policy.reserve(pay(6n)))).toBe("over_day_limit");
    expiresAt.setTime(T0 + DAY);
    vi.setSystemTime(T0 + 2 * HOUR);
    expect(await outcome(policy.reserve(pay(1n)))).toBe("policy_expired");
  });

  it("doesn't let parallel calls share money, with or without a store", async () => {
    for (const over of [{}, { store: new Store() }]) {
      const policy = day(10n, over);
      const results = await Promise.all(Array.from({ length: 12 }, () => outcome(policy.reserve(pay(3n)))));
      expect(results.filter((item) => item === "ok")).toHaveLength(3);
      expect(results.filter((item) => item === "over_day_limit")).toHaveLength(9);
    }
  });

  it("refuses an amount below zero, which would make room for more", async () => {
    const policy = day(10n);
    expect(await outcome(policy.reserve(pay(-5n)))).not.toBe("ok");
    expect(await outcome(policy.reserve(pay(11n)))).toBe("over_day_limit");
  });

  it("refuses at confirm what was stopped, frozen or given back since it was held", async () => {
    const policy = day(10n, { freezeAfter: 1 });
    const stopped = await policy.reserve(pay(1n));
    await policy.stop();
    expect(verdict(() => stopped.confirm())).toBe("policy_stopped");
    await policy.resume();
    const frozen = await policy.reserve(pay(1n));
    expect(await outcome(policy.reserve(pay(100n)))).toBe("over_day_limit");
    expect(verdict(() => frozen.confirm())).toBe("policy_frozen");
    await policy.resume();
    const released = await policy.reserve(pay(1n));
    const releasing = released.release();
    expect(verdict(() => released.confirm())).not.toBe("ok");
    await releasing;
    expect(verdict(() => released.confirm())).not.toBe("ok"); // Its money may be someone else's by now.
  });

  it("stops at once, even while the store is slow or a payment waits for it", async () => {
    const store = new Store();
    const policy = day(10n, { store });
    const hold = await policy.reserve(pay(1n));
    const waiting: Array<() => void> = [];
    store.write = (state) => new Promise((resolve) => waiting.push(() => resolve(void (store.state = state))));
    const reserving = policy.reserve(pay(1n)).then((late) => verdict(() => late.confirm()), (error: { code: string }) => error.code);
    await ticks();
    const stopping = policy.stop();
    expect(verdict(() => hold.confirm())).toBe("policy_stopped");
    let done = false;
    void Promise.all([reserving, stopping]).then(() => (done = true));
    while (!done) {
      waiting.shift()?.();
      await ticks();
    }
    expect(await reserving).toBe("policy_stopped");
    expect(await outcome(day(10n, { store: new Store(store.state) }).reserve(pay(1n)))).toBe("policy_stopped");
  });

  it("can't take back a payment that left before the stop, and keeps counting it", async () => {
    const policy = day(10n);
    const hold = await policy.reserve(pay(10n));
    hold.confirm();
    await policy.stop();
    await hold.sent();
    expect((await policy.status()).state).toBe("stopped"); // A late result doesn't end the stop.
    await policy.resume();
    expect(await outcome(policy.reserve(pay(1n)))).toBe("over_day_limit");
  });

  it("keeps counting what was paid, or may have been", async () => {
    const store = new Store();
    const policy = day(10n, { store });
    await spend(policy, pay(4n));
    (await policy.reserve(pay(3n))).confirm(); // No answer ever came.
    await policy.reserve(pay(2n)); // The process ends before it is sent.
    for (const one of [policy, day(10n, { store })]) {
      expect((await one.status()).limits).toEqual([{ network: "test", asset: "SOL", seller: null, limit: "10", used: "9", remaining: "1" }]);
      expect(await outcome(one.reserve(pay(2n)))).toBe("over_day_limit");
    }
    expect((await day(5n, { store }).status()).limits[0]).toMatchObject({ used: "9", remaining: "0" }); // A lower limit since.
  });

  it("gives the money back once, and only if nothing was paid", async () => {
    const store = new Store();
    const make = () => createSpendingPolicy({ test: { perDay: { lamports: 10n }, perSellerPerDay: { lamports: 8n } }, store });
    const policy = make();
    await policy.reserve(pay(2n));
    const hold = await policy.reserve(pay(6n));
    hold.confirm(); // The wallet refused to sign.
    await Promise.all([hold.release(), hold.release()]);
    await hold.release();
    for (const one of [policy, make()]) {
      expect(await outcome(one.reserve(pay(7n)))).toBe("over_seller_limit");
      await (await one.reserve(pay(6n))).release();
    }
    const sent = await spend(policy, pay(6n));
    await sent.sent();
    await sent.release().catch(() => undefined);
    expect(await outcome(policy.reserve(pay(1n)))).toBe("over_seller_limit");
  });

  it("freezes after blocks by a day, seller, call or budget limit", async () => {
    const events: PolicyEvent[] = [];
    const policy = createSpendingPolicy({ test: { perDay: { lamports: 10n }, sellers: { [C]: { lamports: 1n } } }, freezeAfter: 4, onEvent: (event) => events.push(event) });
    expect(await outcome(policy.reserve(pay(11n)))).toBe("over_day_limit");
    expect(await outcome(policy.reserve(pay(2n, { seller: C })))).toBe("over_seller_limit");
    await policy.refused(pay(1n), "over_call_limit");
    expect(await policy.status()).toMatchObject({ state: "active", blocked: 3, freezeAfter: 4 });
    await policy.refused(pay(1n), "over_budget");
    expect((await policy.status()).state).toBe("frozen");
    expect(await outcome(policy.reserve(pay(1n)))).toBe("policy_frozen");
    expect(events.map((event) => (event.type === "blocked" ? event.reason : event.type))).toEqual(["over_day_limit", "over_seller_limit", "over_call_limit", "over_budget", "frozen", "policy_frozen"]);
    expect(events[1]).toEqual({ type: "blocked", reason: "over_seller_limit", payment: { ...pay(2n, { seller: C }), amount: "2" } });
  });

  it("keeps an exact total over thousands of payments", async () => {
    const store = new Store();
    const policy = createSpendingPolicy({ test: { perDay: { lamports: 1_300n }, perSellerPerDay: { lamports: 1_040n } }, store });
    for (let n = 0; n < 1_290; n += 1) {
      vi.setSystemTime(T0 + n * 1_000);
      await spend(policy, pay(1n, { seller: n % 5 === 0 ? C : A }));
    }
    expect((await policy.status()).limits[0]).toMatchObject({ used: "1290" });
    expect(await outcome(policy.reserve(pay(9n)))).toBe("over_seller_limit"); // It has 1,032.
    expect(await outcome(policy.reserve(pay(11n, { seller: C })))).toBe("over_day_limit");
    expect(await outcome(policy.reserve(pay(10n, { seller: C })))).toBe("ok");
    vi.setSystemTime(T0 + DAY + 1_290_000);
    expect(await outcome(policy.reserve(pay(1_040n)))).toBe("ok");
  });

  it("keeps the row of blocks over a restart, so that a crash loop doesn't avoid the freeze", async () => {
    const store = new Store();
    for (let n = 0; n < 3; n += 1) expect(await outcome(day(10n, { store, freezeAfter: 3 }).reserve(pay(11n)))).toBe("over_day_limit");
    expect(await outcome(day(10n, { store, freezeAfter: 3 }).reserve(pay(1n)))).toBe("policy_frozen");
  });

  it("freezes in the middle of parallel blocks", async () => {
    const policy = day(10n, { freezeAfter: 3, store: new Store() });
    const results = await Promise.all(Array.from({ length: 6 }, () => outcome(policy.reserve(pay(11n)))));
    expect(results.sort()).toEqual([...Array(3).fill("over_day_limit"), ...Array(3).fill("policy_frozen")]);
  });

  it("starts the row again after a sent payment, not after one that is only held or given back", async () => {
    const policy = day(10n, { freezeAfter: 2 });
    await outcome(policy.reserve(pay(11n)));
    await spend(policy, pay(1n));
    expect((await policy.status()).blocked).toBe(0);
    await outcome(policy.reserve(pay(11n)));
    const hold = await policy.reserve(pay(1n));
    hold.confirm();
    await hold.release();
    expect((await policy.status()).blocked).toBe(1);
  });

  it("isn't unfrozen by a payment that is reported sent after the freeze", async () => {
    const store = new Store();
    const policy = day(10n, { freezeAfter: 2, store });
    const late = await policy.reserve(pay(1n));
    late.confirm();
    for (let n = 0; n < 2; n += 1) await outcome(policy.reserve(pay(11n)));
    await late.sent();
    await late.sent();
    for (const one of [policy, day(10n, { freezeAfter: 2, store })]) {
      expect((await one.status()).state).toBe("frozen");
      expect(await outcome(one.reserve(pay(1n)))).toBe("policy_frozen");
    }
  });

  it("doesn't add stopped, frozen, expired and unavailable blocks to the row", async () => {
    const store = new Store();
    const policy = day(10n, { freezeAfter: 2, store, expiresAt: new Date(T0 + HOUR) });
    await outcome(policy.reserve(pay(11n)));
    store.fail = "write";
    for (let n = 0; n < 3; n += 1) expect(await outcome(policy.reserve(pay(1n)))).toBe("policy_unavailable");
    store.fail = null;
    vi.setSystemTime(T0 + HOUR);
    for (let n = 0; n < 3; n += 1) expect(await outcome(policy.reserve(pay(11n)))).toBe("policy_expired");
    vi.setSystemTime(T0);
    expect(await policy.status()).toMatchObject({ state: "active", blocked: 1 });
    await policy.stop();
    for (let n = 0; n < 3; n += 1) expect(await outcome(policy.reserve(pay(11n)))).toBe("policy_stopped");
    await policy.resume();
    expect((await policy.status()).state).toBe("active");
    expect(await outcome(policy.reserve(pay(1n)))).toBe("ok");
  });

  it.each(["stopped", "frozen"] as const)("stays %s until it is resumed, also after a restart", async (state) => {
    const store = new Store();
    const events: string[] = [];
    const options = { store, freezeAfter: 1, onEvent: (event: PolicyEvent) => void events.push(event.type) };
    const policy = day(10n, options);
    await (state === "stopped" ? policy.stop() : outcome(policy.reserve(pay(11n))));
    vi.setSystemTime(T0 + 3 * DAY);
    const code = `policy_${state}` as PolicyBlock;
    expect(await outcome(policy.reserve(pay(1n)))).toBe(code);
    const restarted = day(10n, options);
    expect(await outcome(restarted.reserve(pay(1n)))).toBe(code);
    expect((await restarted.status()).state).toBe(state);
    await restarted.resume();
    expect(await outcome(restarted.reserve(pay(1n)))).toBe("ok");
    expect(await outcome(day(10n, options).reserve(pay(1n)))).toBe("ok");
    expect(events.filter((type) => type !== "blocked")).toEqual([state, "resumed"]);
  });

  it("names the state in the order stopped, frozen, expired, active", async () => {
    const policy = day(10n, { freezeAfter: 1, expiresAt: new Date(T0 + HOUR) });
    const seen = async () => [(await policy.status()).state, await outcome(policy.reserve(pay(11n)))];
    expect((await policy.status()).state).toBe("active");
    await outcome(policy.reserve(pay(11n)));
    vi.setSystemTime(T0 + HOUR);
    expect(await seen()).toEqual(["frozen", "policy_frozen"]);
    await policy.stop();
    expect(await seen()).toEqual(["stopped", "policy_stopped"]);
    await policy.resume();
    expect(await seen()).toEqual(["expired", "policy_expired"]);
  });

  it("doesn't reset what was spent when it is resumed", async () => {
    const policy = day(10n, { store: new Store() });
    await spend(policy, pay(8n));
    await policy.stop();
    await policy.resume();
    expect(await outcome(policy.reserve(pay(3n)))).toBe("over_day_limit");
    expect(await outcome(policy.reserve(pay(2n)))).toBe("ok");
  });

  it("refuses if the store can't be read or written, and holds nothing for it", async () => {
    for (const fail of ["read", "write"] as const) {
      for (const used of [false, true]) {
        const store = new Store();
        const policy = day(10n, { store });
        if (used) await (await policy.reserve(pay(1n))).release();
        store.fail = fail;
        for (let n = 0; n < 3; n += 1) expect(await outcome(policy.reserve(pay(10n)))).toBe("policy_unavailable");
        if (fail === "read") expect(await outcome(policy.status())).toBe("policy_unavailable");
        store.fail = null;
        expect(await outcome(policy.reserve(pay(10n)))).toBe("ok");
      }
    }
  });

  it("refuses if the store throws at once instead of rejecting", async () => {
    const boom = () => { throw new Error("disk"); };
    expect(await outcome(day(10n, { store: { read: boom, write: boom } }).reserve(pay(1n)))).toBe("policy_unavailable");
    expect(await outcome(day(10n, { store: { read: async () => null, write: boom } }).reserve(pay(1n)))).toBe("policy_unavailable");
  });

  it("stays stopped if the stop can't be written, says so, and writes it with the next change", async () => {
    for (const fail of ["read", "write"] as const) {
      const store = new Store();
      const policy = day(10n, { store });
      const hold = await policy.reserve(pay(1n));
      store.fail = fail;
      expect(await outcome(policy.stop())).toBe("policy_unavailable");
      expect(verdict(() => hold.confirm())).toBe("policy_stopped");
      store.fail = null;
      // The store still says that it is active, and is read again here.
      for (let n = 0; n < 2; n += 1) expect(await outcome(policy.reserve(pay(1n)))).toBe("policy_stopped");
      expect((await policy.status()).state).toBe("stopped");
      await policy.stop();
      expect(await outcome(day(10n, { store }).reserve(pay(1n)))).toBe("policy_stopped");
      await policy.resume();
      expect(await outcome(policy.reserve(pay(1n)))).toBe("ok");
    }
  });

  it("stays stopped if the resume can't be written", async () => {
    const store = new Store();
    const policy = day(10n, { store });
    await policy.stop();
    store.fail = "write";
    expect(await outcome(policy.resume())).toBe("policy_unavailable");
    store.fail = null;
    expect(await outcome(policy.reserve(pay(1n)))).toBe("policy_stopped");
  });

  it("sees what another policy object did in the same store, if they take turns", async () => {
    const store = new Store();
    const [one, two] = [day(10n, { store }), day(10n, { store })];
    const first = await one.reserve(pay(4n));
    await spend(two, pay(4n));
    expect(await outcome(one.reserve(pay(3n)))).toBe("over_day_limit");
    first.confirm();
    await first.sent(); // Must not write back a state without the other's payment.
    for (const policy of [one, two, day(10n, { store })]) expect(await outcome(policy.reserve(pay(3n)))).toBe("over_day_limit");
    const held = await one.reserve(pay(2n));
    await two.stop();
    await held.release();
    for (const policy of [one, two, day(10n, { store })]) expect(await outcome(policy.reserve(pay(1n)))).toBe("policy_stopped");
    await one.resume();
    for (const policy of [one, two]) await (await policy.reserve(pay(2n))).release();
    await two.stop();
    await one.refused(pay(1n), "over_budget");
    expect(await outcome(one.reserve(pay(1n)))).toBe("policy_stopped");
  });

  it("refuses a state that isn't its own", async () => {
    const store = new Store();
    await spend(day(10n, { store }), pay(1n));
    const good = store.state!;
    for (const damaged of ["", " ", "{", "null", "[]", "{}", "42", '"x"', "true", good.slice(0, -1), good.slice(0, good.length / 2), `${good}x`, `[${good}]`]) {
      const policy = day(10n, { store: new Store(damaged) });
      expect(await outcome(policy.reserve(pay(1n))), damaged).toBe("policy_unavailable");
      expect(await outcome(policy.status()), damaged).toBe("policy_unavailable");
    }
    expect(await outcome(day(10n, { store: { read: async () => undefined as never, write: async () => undefined } }).reserve(pay(1n)))).toBe("policy_unavailable");
  });

  it("refuses a state in which any one value is missing or of another type", async () => {
    // Every case below blocks for one reason only, so that no second one hides a value that was ignored.
    const cases: Array<[string, (policy: SpendingPolicy) => Promise<unknown>]> = [
      ["spent", (policy) => spend(policy, pay(10n))],
      ["held", (policy) => policy.reserve(pay(10n))],
      ["stopped", (policy) => policy.stop()],
      ["frozen", (policy) => outcome(policy.reserve(pay(11n)))],
    ];
    const places = (value: unknown, path: string[] = []): string[][] =>
      typeof value === "object" && value !== null ? [...(path.length ? [path] : []), ...Object.entries(value).flatMap(([key, item]) => places(item, [...path, key]))] : [path];
    for (const [name, prepare] of cases) {
      const store = new Store();
      await prepare(day(10n, { store, freezeAfter: 1 }));
      const good = store.state!;
      const open = async (state: string) => (await outcome(day(10n, { store: new Store(state), freezeAfter: 1 }).reserve(pay(1n)))) === "ok";
      expect(await open(good)).toBe(false);
      const opened: string[] = [];
      for (const path of places(JSON.parse(good))) {
        for (const value of [undefined, null, "x", {}, [[]], 0.5]) {
          const state = JSON.parse(good);
          const parent = path.slice(0, -1).reduce((item, key) => item[key], state);
          if (value === undefined) delete parent[path.at(-1)!];
          else parent[path.at(-1)!] = value;
          if (await open(JSON.stringify(state))) opened.push(`${path.join(".")} = ${JSON.stringify(value)}`);
        }
      }
      expect(opened, `${name}: ${good}`).toEqual([]);
    }
  });

  it("writes the hold before it lets the payment go on", async () => {
    const store = new Store();
    let finish: () => void = () => undefined;
    store.write = (state) => new Promise((resolve) => (finish = () => resolve(void (store.state = state))));
    const policy = day(10n, { store });
    let held = false;
    const reserving = policy.reserve(pay(10n)).then(() => (held = true));
    await ticks();
    expect(held).toBe(false);
    finish();
    await reserving;
    expect(await outcome(day(10n, { store: new Store(store.state) }).reserve(pay(1n)))).toBe("over_day_limit");
  });

  it("isn't changed by an onEvent that throws or rejects", async () => {
    for (const onEvent of [() => { throw new Error("ours"); }, () => Promise.reject(new Error("ours"))]) {
      const policy = day(10n, { freezeAfter: 2, onEvent });
      expect(await outcome(policy.reserve(pay(11n)))).toBe("over_day_limit");
      expect(await outcome(policy.stop())).toBe("ok");
      expect(await outcome(policy.reserve(pay(1n)))).toBe("policy_stopped");
      expect(await outcome(policy.resume())).toBe("ok");
      expect(await outcome(policy.reserve(pay(1n)))).toBe("ok");
      await ticks();
    }
  });
});

/** `policy` is spread in, because that option belongs to another change. */
const withPolicy = <T extends object>(options: T, policy: unknown): T => ({ ...options, ...{ policy } });

/** Notes the calls, in order. */
function logged(policy: SpendingPolicy, log: string[], broken: Partial<Record<"sent" | "release" | "refused", boolean>> = {}): SpendingPolicy {
  const run = async <T>(name: "sent" | "release" | "refused", call: () => Promise<T>) => {
    log.push(name);
    if (broken[name]) throw new Error("the policy's own trouble");
    return call();
  };
  return {
    reserve: async (payment) => {
      log.push("reserve");
      const hold = await policy.reserve(payment);
      return { confirm: () => (log.push("confirm"), hold.confirm()), release: () => run("release", () => hold.release()), sent: () => run("sent", () => hold.sent()) };
    },
    refused: (payment, reason) => run("refused", () => policy.refused(payment, reason)),
    stop: () => policy.stop(),
    resume: () => policy.resume(),
    status: () => policy.status(),
  };
}

describe("the policy in the payer, with test money", () => {
  let simulator: Simulator; // Its sample costs 1,000 lamports.
  beforeAll(async () => void (simulator = await startSimulator({ port: 0 })));
  afterAll(() => simulator.close());
  const base = (over: Partial<Pq402FetchOptions> = {}): Pq402FetchOptions => ({ allowedOrigins: [simulator.origin], maxPerCall: 1_000n, budget: 10_000n, ...over });
  const url = () => `${simulator.origin}/protected`;
  const isPayment = (input: RequestInfo | URL, init?: RequestInit) => Boolean(init?.body) && String(input) === url();
  const used = async (policy: SpendingPolicy) => (await policy.status()).limits[0]?.used;

  it("is an option of createPq402Fetch and createPq402Tool, and can be shared", async () => {
    const policy = day(2_000n);
    expect((await createPq402Fetch(withPolicy(base(), policy))(url())).status).toBe(200);
    const tool = createPq402Tool(withPolicy(base(), policy));
    expect(await tool.execute({ url: url(), method: "GET" })).toMatchObject({ ok: true });
    expect(await tool.execute({ url: url(), method: "GET" })).toMatchObject({ ok: false, error: { code: "over_day_limit" }, payment: null });
    expect(await outcome(createPq402Fetch(withPolicy(base(), policy))(url()))).toBe("over_day_limit");
  });

  it("changes nothing without it", async () => {
    const fetched = createPq402Fetch(base({ budget: 1_000n }));
    expect((await fetched(url())).status).toBe(200);
    expect(await outcome(fetched(url()))).toBe("over_budget");
    expect(fetched.budget()).toEqual([{ asset: "SOL", network: "test", limit: "1000", reserved: "1000", remaining: "0" }]);
    expect(await (fetched as unknown as { policy(): Promise<unknown> }).policy()).toBeNull();
  });

  it("refuses plain rules in place of a policy at creation", () => {
    for (const policy of [{ test: { perDay: { lamports: 1n } } }, {}, null, { reserve() {} }]) {
      expect(() => createPq402Fetch(withPolicy(base(), policy))).toThrow();
      expect(() => createPq402Tool(withPolicy(base(), policy))).toThrow();
    }
  });

  it("comes on top of allowedOrigins, maxPerCall and budget", async () => {
    const policy = day(1_000_000n, { freezeAfter: 2 });
    expect(await outcome(createPq402Fetch(withPolicy(base({ allowedOrigins: [A] }), policy))(url()))).toBe("origin_not_allowed");
    expect((await policy.status()).blocked).toBe(0);
    expect(await outcome(createPq402Fetch(withPolicy(base({ maxPerCall: 999n }), policy))(url()))).toBe("over_call_limit");
    expect((await policy.status()).blocked).toBe(1);
    expect(await outcome(createPq402Fetch(withPolicy(base({ budget: 999n }), policy))(url()))).toBe("over_budget");
    expect(await used(policy)).toBe("0");
    expect(await outcome(createPq402Fetch(withPolicy(base(), policy))(url()))).toBe("policy_frozen");
    const strict = createPq402Fetch(withPolicy(base(), day(1n)));
    expect(await outcome(strict(url()))).toBe("over_day_limit");
    expect(strict.budget()[0]!.reserved).toBe("0");
  });

  it("counts the seller by the final URL's origin", async () => {
    const policy = createSpendingPolicy({ test: { perDay: { lamports: 9_000n }, sellers: { [simulator.origin]: { lamports: 1n } } } });
    const moved: typeof fetch = async (input, init) => (String(input) === `${A}/x` ? new Response(null, { status: 302, headers: { location: url() } }) : fetch(input, init));
    expect(await outcome(createPq402Fetch(withPolicy(base({ allowedOrigins: [A, simulator.origin], fetch: moved }), policy))(`${A}/x`))).toBe("over_seller_limit");
  });

  it("reserves before the owner's hook, and confirms directly before the paid request", async () => {
    const log: string[] = [];
    const pays = createPq402Fetch(withPolicy(base({
      beforeEdgenetSign: () => void log.push("hook"),
      fetch: (input, init) => (isPayment(input, init) && log.push("send"), fetch(input, init)),
    }), logged(day(5_000n), log)));
    await pays(url());
    expect(log).toEqual(["reserve", "hook", "confirm", "send", "sent"]);
  });

  it("sends nothing after a stop during a slow review", async () => {
    const policy = day(1_000_000n);
    const paid: unknown[] = [];
    const pays = createPq402Fetch(withPolicy(base({
      beforeEdgenetSign: () => policy.stop(),
      onPayment: (payment) => paid.push(payment),
      fetch: (input, init) => (isPayment(input, init) && paid.push(input), fetch(input, init)),
    }), policy));
    expect(await outcome(pays(url()))).toBe("policy_stopped");
    expect(paid).toEqual([]);
    expect(await used(policy)).toBe("0");
    expect(pays.budget()[0]!.reserved).toBe("0");
  });

  it("gives the money back if the owner's hook refuses or the request is cancelled", async () => {
    const policy = day(1_000n);
    const cancel = new AbortController();
    for (const beforeEdgenetSign of [() => Promise.reject(new Error("no")), () => cancel.abort()]) {
      expect(await outcome(createPq402Fetch(withPolicy(base({ beforeEdgenetSign }), policy))(url(), { signal: cancel.signal }))).toBe("payment_not_made");
      expect(await used(policy)).toBe("0");
    }
  });

  it("keeps an unknown outcome counted", async () => {
    const policy = day(1_000n);
    const pays = createPq402Fetch(withPolicy(base({ fetch: (input, init) => (isPayment(input, init) ? Promise.reject(new TypeError("gone")) : fetch(input, init)) }), policy));
    expect(await outcome(pays(url()))).toBe("payment_outcome_unknown");
    expect(await outcome(pays(url()))).toBe("over_day_limit");
  });

  it("never replaces a result or an error by trouble of the policy", async () => {
    const broken = { sent: true, release: true, refused: true };
    const payments: AgentPayment[] = [];
    const pays = (over: Partial<Pq402FetchOptions>) => outcome(createPq402Fetch(withPolicy(base({ onPayment: (payment) => payments.push(payment), ...over }), logged(day(9_000n), [], broken)))(url()));
    expect(await pays({})).toBe("ok");
    expect(payments).toMatchObject([{ paid: "yes" }]);
    expect(await pays({ maxPerCall: 1n })).toBe("over_call_limit");
    expect(await pays({ budget: 1n })).toBe("over_budget");
    expect(await pays({ beforeEdgenetSign: () => Promise.reject(new Error("no")) })).toBe("payment_not_made");
  });

  it("never offers resume to a model", async () => {
    const policy = day(1_000n);
    await policy.stop();
    const tool = createPq402Tool(withPolicy(base(), policy));
    expect(JSON.stringify([tool.openai, tool.openaiChat, tool.anthropic])).not.toMatch(/resume/i);
    expect(Object.keys(tool)).not.toContain("resume");
    for (const input of [{ url: url(), method: "GET", resume: true }, { action: "resume" }, "resume"]) expect(await tool.execute(input)).toMatchObject({ error: { code: "invalid_arguments" } });
    expect(await tool.execute({ url: url(), method: "GET" })).toMatchObject({ error: { code: "policy_stopped" } });
  });

  it("says in plain words why, and that nothing was paid, without quoting a server", async () => {
    const events: PolicyEvent[] = [];
    const onEvent = (event: PolicyEvent) => void events.push(event);
    const stopped = day(1n, { onEvent });
    await stopped.stop();
    const frozen = day(1n, { freezeAfter: 1, onEvent });
    await outcome(frozen.reserve(pay(2n)));
    const cases: Array<[PolicyBlock, SpendingPolicy]> = [
      ["over_day_limit", day(1n, { onEvent })],
      ["over_seller_limit", createSpendingPolicy({ test: { perSellerPerDay: { lamports: 1n } }, onEvent })],
      ["policy_expired", createSpendingPolicy({ expiresAt: "2020-01-01T00:00:00Z", onEvent })],
      ["policy_unavailable", day(1n, { store: new Store("SECRET"), onEvent })],
      ["policy_stopped", stopped],
      ["policy_frozen", frozen],
    ];
    const quoting: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      return response.status === 402 ? Response.json({ ...(await response.json() as object), error: "SECRET words of a server" }, { status: 402 }) : response;
    };
    for (const [code, policy] of cases) {
      const { error } = await createPq402Tool(withPolicy(base({ fetch: quoting }), policy)).execute({ url: `${url()}?q=SECRET`, method: "GET" });
      expect(error?.code).toBe(code);
      expect(error?.message).toMatch(/^[A-Z].*\. Don't request it again, and tell the user\. Nothing was paid\.$/);
      expect(error?.message).not.toMatch(/—|SECRET/);
    }
    expect(events.length).toBeGreaterThan(cases.length);
    expect(JSON.stringify(events)).not.toContain("SECRET");
  });
});

describe("the policy in the payer, with real money", () => {
  const fill = (n: number) => new Uint8Array(32).fill(n);
  const buyer = mainnetWalletFromSecretKey(fill(21));
  const seller = mainnetWalletFromSecretKey(fill(22)).address;
  const keypair = deriveMlDsa44Keypair(fill(1));
  const API = "https://facilitator.test/api/v1";
  const request = { url: "https://shop.test/report", method: "GET" };
  let chain: FakeMainnet;
  let shop: typeof fetch;
  beforeEach(() => {
    chain = new FakeMainnet();
    chain.sol.set(buyer.address, 1_000_000_000n);
    const facilitator = createFacilitator({
      keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false },
      rpc: new FakeRpc(), store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false,
    });
    const paywall = createPaywall({ networks: [NETWORK_MAINNET_BRIDGE], payTo: seller, priceLamports: 1_000_000, facilitator });
    shop = (async (input, init) => (String(input) === `${API}/status` ? Response.json(await facilitator.getStatus()) : paywall(new Request(input, init), () => new Response("report")))) as typeof fetch;
  });
  const make = (policy: SpendingPolicy, mainnet: object = {}) =>
    createPq402Tool(withPolicy({
      allowedOrigins: ["https://shop.test"], maxPerCall: 0n, budget: 0n, fetch: shop,
      mainnet: { wallet: buyer, authorizationKey: deriveMlDsa65Keypair(fill(24)), rpc: chain.rpc(), api: API, maxPerCall: { lamports: 1_000_000n }, budget: { lamports: 9_000_000n }, ...mainnet },
    }, policy));
  const broadcasts = () => chain.calls.filter((call) => call === "sendTransaction").length;
  const real = (lamports: bigint, over: SpendingPolicyOptions = {}) => createSpendingPolicy({ mainnet: { perDay: { lamports } }, ...over });
  const used = async (policy: SpendingPolicy) => (await policy.status()).limits[0]?.used;

  it("enforces the day limit, and shares it between parallel calls", async () => {
    const policy = real(2_500_000n);
    const tool = make(policy);
    const results = await Promise.all([1, 2, 3].map(() => tool.execute(request)));
    expect(results.map((result) => result.error?.code ?? "ok").sort()).toEqual(["ok", "ok", "over_day_limit"]);
    expect(broadcasts()).toBe(2);
    expect(await used(policy)).toBe("2000000");
  });

  it("refuses real money that no limit of the policy names", async () => {
    expect(await make(day(1_000_000n)).execute(request)).toMatchObject({ error: { code: "over_day_limit" }, payment: null });
    expect(broadcasts()).toBe(0);
  });

  it("reserves before the owner's hook, and confirms before signing and again before sending", async () => {
    const log: string[] = [];
    chain.before = (method) => void (method === "sendTransaction" && log.push("send"));
    const wallet = { address: buyer.address, signTransaction: (...args: Parameters<typeof buyer.signTransaction>) => (log.push("sign"), buyer.signTransaction(...args)) };
    const tool = make(logged(real(5_000_000n), log), { wallet, beforeSign: () => void log.push("beforeSign"), onSigned: () => void log.push("onSigned") });
    expect(await tool.execute(request)).toMatchObject({ ok: true });
    expect(log).toEqual(["reserve", "beforeSign", "confirm", "sign", "onSigned", "confirm", "send", "sent"]);
  });

  it.each(["beforeSign", "onSigned"])("sends nothing after a stop during %s", async (hook) => {
    const policy = real(5_000_000n);
    const signTransaction = vi.fn(buyer.signTransaction.bind(buyer));
    const tool = make(policy, { wallet: { address: buyer.address, signTransaction }, [hook]: () => policy.stop() });
    expect(await tool.execute(request)).toMatchObject({ error: { code: "policy_stopped" }, payment: null });
    expect(signTransaction).toHaveBeenCalledTimes(hook === "beforeSign" ? 0 : 1);
    expect(broadcasts()).toBe(0);
    expect(await used(policy)).toBe("0");
    expect(tool.budget()[1]!.reserved).toBe("0");
  });

  it("gives the money back if the wallet declines, and counts it once it is paid", async () => {
    const policy = real(1_000_000n, { freezeAfter: 2 });
    const declines = { address: buyer.address, signTransaction: () => Promise.reject(new Error("declined")) };
    expect(await make(policy, { wallet: declines }).execute(request)).toMatchObject({ error: { code: "payment_not_made" } });
    expect(await make(policy, { budget: { lamports: 1n } }).execute(request)).toMatchObject({ error: { code: "over_budget" } });
    expect(await used(policy)).toBe("0");
    expect((await policy.status()).blocked).toBe(1);
    expect(await make(policy).execute(request)).toMatchObject({ ok: true });
    expect(await make(policy, { maxPerCall: { lamports: 1n } }).execute(request)).toMatchObject({ error: { code: "over_call_limit" } });
    expect(await make(policy).execute(request)).toMatchObject({ error: { code: "over_day_limit" } });
    expect((await policy.status()).state).toBe("frozen"); // The sent payment had set the row to 0.
    expect(broadcasts()).toBe(1);
  });
});
