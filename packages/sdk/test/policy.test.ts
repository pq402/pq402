import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSpendingPolicy, type PolicyEvent, type PolicyPayment, type PolicyStore, type SpendingPolicyOptions } from "../src/agents/policy.js";

const HOUR = 3_600_000;
const START = Date.parse("2027-01-10T12:00:00Z");
const A = "https://a.test";
const B = "https://b.test";
const pay = (amount: bigint, over: Partial<PolicyPayment> = {}): PolicyPayment => ({ seller: A, network: "test", asset: "SOL", amount, ...over });
const real = (amount: bigint, asset: string, seller = A) => pay(amount, { network: "mainnet", asset, seller });
const code = (promise: Promise<unknown>) => promise.then(() => "allowed", (error: { code?: string }) => error.code);
const thrown = (action: () => void) => {
  try {
    action();
    return "allowed";
  } catch (error) {
    return (error as { code?: string }).code;
  }
};
const day = (lamports: bigint, over: Partial<SpendingPolicyOptions> = {}): SpendingPolicyOptions => ({ test: { perDay: { lamports } }, ...over });

/** Takes real turns of the event loop, and fails or waits when told to. */
class Store implements PolicyStore {
  text: string | null = null;
  failRead = false;
  failWrite = false;
  writes = 0;
  gate: Promise<void> | null = null;
  async read() {
    await new Promise((resolve) => setImmediate(resolve));
    if (this.failRead) throw new Error("no read");
    return this.text;
  }
  async write(text: string) {
    await new Promise((resolve) => setImmediate(resolve));
    await this.gate;
    if (this.failWrite) throw new Error("no write");
    this.writes += 1;
    this.text = text;
  }
  hold(): () => void {
    let open!: () => void;
    this.gate = new Promise((resolve) => (open = () => ((this.gate = null), resolve())));
    return open;
  }
  get state() {
    return JSON.parse(this.text!) as { stopped: boolean; frozen: boolean; blocked: number; entries: Array<{ amount: string; at: number }> };
  }
}
const turns = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: START }));
afterEach(() => void vi.useRealTimers());

describe("the rules at creation", () => {
  it.each<[string, unknown]>([
    ["no options", {}],
    ["an empty network", { test: {} }],
    ["an empty limit", { test: { perDay: {} } }],
    ["a limit that is undefined", { test: { perDay: { lamports: undefined } } }],
    ["a limit that is undefined beside another", { mainnet: { perDay: { lamports: 5n, usdc: undefined } } }],
    ["a store without functions", { store: { read: async () => null } }],
    ["a store that is null", { store: null }],
    ["no sellers", { test: { sellers: {} } }],
    ["an empty seller", { test: { sellers: { [A]: {} } } }],
    ["a negative limit", { test: { perDay: { lamports: -1n } } }],
    ["a number", { test: { perDay: { lamports: 5 } } }],
    ["NaN", { mainnet: { perSellerPerDay: { usdc: NaN } } }],
    ["null", { test: { perDay: null } }],
    ["USDC on the test network", { test: { perDay: { usdc: 5n } } }],
    ["an unknown option", { perDay: { lamports: 5n } }],
    ["an unknown rule", { test: { perday: { lamports: 5n } } }],
    ["an unknown unit", { test: { perDay: { lamports: 5n, sol: 5n } } }],
    ["a seller with a path", { test: { sellers: { [`${A}/`]: { lamports: 5n } } } }],
    ["a seller without https", { test: { sellers: { "http://a.test": { lamports: 5n } } } }],
    ["freezeAfter 0", { freezeAfter: 0 }],
    ["freezeAfter 1.5", { freezeAfter: 1.5 }],
    ["a date without a time", { expiresAt: "2027-01-31" }],
    ["a date without a time zone", { expiresAt: "2027-01-31T18:00:00" }],
    ["February 30", { expiresAt: "2027-02-30T18:00:00Z" }],
    ["month 13", { expiresAt: "2027-13-01T18:00:00Z" }],
    ["hour 25", { expiresAt: "2027-01-31T25:00:00Z" }],
    ["an invalid Date", { expiresAt: new Date(NaN) }],
  ])("refuses %s", (_, options) => {
    expect(() => createSpendingPolicy(options as SpendingPolicyOptions)).toThrow();
  });
});

it.each<[string, object]>([
  ...["test", "mainnet", "expiresAt", "freezeAfter", "store"].map((name): [string, object] => [name, { onEvent() {}, [name]: undefined }]),
  ["perDay", { test: { perDay: undefined, perSellerPerDay: { lamports: 5n } } }],
  ["perSellerPerDay", { test: { perDay: { lamports: 5n }, perSellerPerDay: undefined } }],
  ["usdc", { mainnet: { perDay: { lamports: 5n, usdc: undefined } } }],
  [A, { test: { sellers: { [A]: undefined } } }],
])("says that %s is undefined instead of leaving out the rule", (name, options) => {
  expect(() => createSpendingPolicy(options)).toThrow(`${name} is undefined. Leave it out, or set it`);
});

it("says what a store that fails means for stop, resume and status", async () => {
  const store = new Store();
  const policy = createSpendingPolicy(day(10n, { store }));
  await policy.reserve(pay(1n));
  store.failWrite = true;
  const text = (call: Promise<unknown>) => call.then(() => "", (error: Error) => `${(error as { code?: string }).code} ${error.message} ${String((error.cause as Error).message)}`);
  expect(await text(policy.stop())).toMatch(/^policy_unavailable Payments are stopped in this process, .* a restart would end it\. Fix the store, then call stop\(\) again\. no write$/);
  expect(await text(policy.resume())).toMatch(/^policy_unavailable .*couldn't be resumed.* call resume\(\) again\. no write$/);
  store.failRead = true;
  expect(await text(policy.status())).toMatch(/^policy_unavailable .*status can't be read.* no read$/);
});

it("says that there is no limit, not that one is used up", async () => {
  const policy = createSpendingPolicy({ mainnet: { perDay: { usdc: 5n } } });
  const refused = (payment: PolicyPayment) => policy.reserve(payment).catch((error: unknown) => error);
  expect(await refused(real(1n, "SOL"))).toMatchObject({ code: "over_day_limit", message: expect.stringContaining("no limit for SOL on Mainnet") });
  expect(await refused(pay(1n))).toMatchObject({ code: "over_day_limit", message: expect.stringContaining("no limit for SOL on the test network") });
  expect(await refused(real(6n, "USDC"))).toMatchObject({ code: "over_day_limit", message: expect.stringContaining("what is left") });
});

describe("limits", () => {
  it("allows exactly the limit for 24 hours, and not one more", async () => {
    const policy = createSpendingPolicy(day(10n));
    await policy.reserve(pay(6n));
    expect(await code(policy.reserve(pay(5n, { seller: B })))).toBe("over_day_limit");
    await policy.reserve(pay(4n, { seller: B }));
    expect(await code(policy.reserve(pay(1n)))).toBe("over_day_limit");
    vi.setSystemTime(START + 24 * HOUR - 1);
    expect(await code(policy.reserve(pay(1n)))).toBe("over_day_limit");
    vi.setSystemTime(START + 24 * HOUR);
    await policy.reserve(pay(10n));
  });

  it("limits each seller, with exceptions that replace the general limit asset by asset", async () => {
    const policy = createSpendingPolicy({ mainnet: { perSellerPerDay: { lamports: 5n, usdc: 5n }, sellers: { [B]: { usdc: 9n } } } });
    await policy.reserve(real(5n, "USDC"));
    expect(await code(policy.reserve(real(1n, "USDC")))).toBe("over_seller_limit");
    await policy.reserve(real(9n, "USDC", B));
    expect(await code(policy.reserve(real(1n, "USDC", B)))).toBe("over_seller_limit");
    expect(await code(policy.reserve(real(6n, "SOL", B)))).toBe("over_seller_limit");
    await policy.reserve(real(5n, "SOL", B));
  });

  it("refuses an asset that no limit names, unless there are no limits at all", async () => {
    const policy = createSpendingPolicy({ mainnet: { perDay: { usdc: 5n }, sellers: { [B]: { lamports: 5n } } } });
    expect(await code(policy.reserve(real(1n, "SOL")))).toBe("over_day_limit");
    expect(await code(policy.reserve(pay(1n)))).toBe("over_day_limit");
    await policy.reserve(real(1n, "SOL", B));
    await createSpendingPolicy({ freezeAfter: 1 }).reserve(real(1n, "SOL"));
  });

  it("can't be exceeded by parallel calls with a slow store", async () => {
    const store = new Store();
    const policy = createSpendingPolicy(day(3n, { store }));
    const codes = await Promise.all(Array.from({ length: 12 }, () => code(policy.reserve(pay(1n)))));
    expect(codes.filter((item) => item === "allowed")).toHaveLength(3);
    expect(store.state.entries).toHaveLength(3);
  });

  it("refuses a payment that isn't valid", async () => {
    const policy = createSpendingPolicy(day(10n));
    for (const over of [{ amount: -1n }, { amount: 1 }, { asset: "BONK" }, { network: "other" }, { seller: `${A}/x` }]) {
      expect(await code(policy.reserve(pay(1n, over as Partial<PolicyPayment>)))).toBe("policy_unavailable");
    }
    expect((await policy.status()).limits[0]!.used).toBe("0");
  });

  it("still counts what was paid before the clock went back", async () => {
    const policy = createSpendingPolicy(day(10n));
    await policy.reserve(pay(10n));
    vi.setSystemTime(START - 48 * HOUR);
    expect(await code(policy.reserve(pay(1n)))).toBe("over_day_limit");
  });

  it("counts from when the payment leaves, not from before a long review", async () => {
    const policy = createSpendingPolicy(day(10n));
    const hold = await policy.reserve(pay(10n));
    vi.setSystemTime(START + 20 * HOUR);
    hold.confirm();
    vi.setSystemTime(START + 25 * HOUR);
    expect(await code(policy.reserve(pay(1n)))).toBe("over_day_limit");
    await hold.sent();
    expect(await code(policy.reserve(pay(1n)))).toBe("over_day_limit");
    vi.setSystemTime(START + 44 * HOUR);
    const late = await policy.reserve(pay(10n));
    vi.setSystemTime(START + 68 * HOUR);
    expect(thrown(() => late.confirm())).toBe("policy_unavailable");
  });
});

describe("a payment that leaves long after it was reserved", () => {
  it("can't leave once its money was given to another, even if the clock goes back", async () => {
    const policy = createSpendingPolicy(day(10n, { freezeAfter: 9 }));
    const first = await policy.reserve(pay(10n));
    vi.setSystemTime(START + 24 * HOUR + 60_000);
    const second = await policy.reserve(pay(10n));
    vi.setSystemTime(START + 23 * HOUR);
    second.confirm();
    for (let i = 0; i < 2; i += 1) expect(thrown(() => first.confirm())).toBe("policy_unavailable");
    await policy.refused(pay(1n), "over_budget");
    await first.sent();
    expect((await policy.status()).blocked).toBe(0);
  });

  it("can't be confirmed again and again for more than 24 hours", async () => {
    const hold = await createSpendingPolicy(day(10n)).reserve(pay(10n));
    vi.setSystemTime(START + 20 * HOUR);
    hold.confirm();
    vi.setSystemTime(START + 24 * HOUR);
    expect(thrown(() => hold.confirm())).toBe("policy_unavailable");
  });

  it("still counts for 24 hours if the process ended before its result was saved", async () => {
    const store = new Store();
    const hold = await createSpendingPolicy(day(10n, { store })).reserve(pay(10n));
    vi.setSystemTime(START + 24 * HOUR - 1);
    hold.confirm();
    const policy = createSpendingPolicy(day(10n, { store }));
    vi.setSystemTime(START + 48 * HOUR - 1);
    expect(await code(policy.reserve(pay(1n)))).toBe("over_day_limit");
    vi.setSystemTime(START + 48 * HOUR);
    await policy.reserve(pay(10n));
  });

  it("counts for 24 hours, not 48, once its result was saved", async () => {
    const store = new Store();
    const hold = await createSpendingPolicy(day(10n, { store })).reserve(pay(10n));
    vi.setSystemTime(START + 5 * HOUR);
    hold.confirm();
    await hold.sent();
    const policy = createSpendingPolicy(day(10n, { store }));
    vi.setSystemTime(START + 29 * HOUR - 1);
    expect(await code(policy.reserve(pay(1n)))).toBe("over_day_limit");
    vi.setSystemTime(START + 29 * HOUR);
    await policy.reserve(pay(10n));
  });

  it("isn't added to a later one that counts for less time", async () => {
    const entry = { at: START, seller: A, network: "test", asset: "SOL", amount: "1" };
    const others = Array.from({ length: 998 }, (_, i) => ({ ...entry, id: `s${i}`, sent: true, seller: `https://s${i}.test` }));
    const entries = [{ ...entry, id: "a", sent: false }, { ...entry, id: "b", at: START + 1, sent: true }, ...others];
    const store = Object.assign(new Store(), { text: JSON.stringify({ version: 1, stopped: false, frozen: false, blocked: 0, entries }) });
    expect(await code(createSpendingPolicy(day(5_000n, { store })).reserve(pay(1n)))).toBe("policy_unavailable");
  });
});

describe("a hold", () => {
  it("gives the money back once, and can't be confirmed after that", async () => {
    const policy = createSpendingPolicy(day(10n));
    await policy.reserve(pay(4n));
    const hold = await policy.reserve(pay(4n));
    const releases = [hold.release(), hold.release()];
    expect(thrown(() => hold.confirm())).toBe("policy_unavailable");
    await Promise.all(releases);
    await hold.release();
    expect((await policy.status()).limits[0]).toMatchObject({ used: "4", remaining: "6" });
  });

  it("stays counted after it was sent, and if nobody says what became of it", async () => {
    const policy = createSpendingPolicy(day(10n));
    const hold = await policy.reserve(pay(4n));
    hold.confirm();
    await hold.sent();
    await hold.release();
    await policy.reserve(pay(4n));
    expect((await policy.status()).limits[0]!.used).toBe("8");
  });

  it("is in the store before reserve resolves", async () => {
    const store = new Store();
    const go = store.hold();
    let resolved = false;
    const reserved = createSpendingPolicy(day(10n, { store })).reserve(pay(4n)).then(() => (resolved = true));
    await turns();
    expect(resolved).toBe(false);
    go();
    await reserved;
    expect(store.state.entries).toMatchObject([{ amount: "4", at: START }]);
  });
});

describe("the end date", () => {
  it.each(["2027-01-10T15:00:00+02:00", new Date(START + HOUR)])("blocks from that moment on: %s", async (expiresAt) => {
    const policy = createSpendingPolicy(day(10n, { expiresAt }));
    vi.setSystemTime(START + HOUR - 1);
    const hold = await policy.reserve(pay(1n));
    hold.confirm();
    vi.setSystemTime(START + HOUR);
    expect(thrown(() => hold.confirm())).toBe("policy_expired");
    expect(await code(policy.reserve(pay(1n)))).toBe("policy_expired");
    expect(await policy.status()).toMatchObject({ state: "expired", expiresAt: "2027-01-10T13:00:00.000Z" });
    await policy.resume();
    expect((await policy.status()).state).toBe("expired");
  });
});

describe("stop and resume", () => {
  it("stops a payment that was reserved but not sent, before anything is saved", async () => {
    const store = new Store();
    const policy = createSpendingPolicy(day(10n, { store }));
    const hold = await policy.reserve(pay(1n));
    const go = store.hold();
    const stopping = policy.stop();
    expect(thrown(() => hold.confirm())).toBe("policy_stopped");
    go();
    await stopping;
    expect(store.state.stopped).toBe(true);
    expect(await code(policy.reserve(pay(1n)))).toBe("policy_stopped");
    await policy.resume();
    hold.confirm();
    expect((await policy.status()).limits[0]!.used).toBe("1");
  });

  it("wins over a write that was already on its way", async () => {
    const store = new Store();
    const policy = createSpendingPolicy(day(10n, { store }));
    const go = store.hold();
    const reserving = policy.reserve(pay(1n));
    await turns();
    const stopping = policy.stop();
    go();
    const hold = await reserving;
    expect(thrown(() => hold.confirm())).toBe("policy_stopped");
    await stopping;
    expect(store.state.stopped).toBe(true);
  });

  it("stays stopped if that can't be saved, and saves it with the next write", async () => {
    const store = new Store();
    const policy = createSpendingPolicy(day(10n, { store }));
    const hold = await policy.reserve(pay(1n));
    store.failWrite = true;
    expect(await code(policy.stop())).toBe("policy_unavailable");
    expect(store.state.stopped).toBe(false);
    store.failWrite = false;
    expect(await code(policy.reserve(pay(1n)))).toBe("policy_stopped");
    expect((await policy.status()).state).toBe("stopped");
    expect(thrown(() => hold.confirm())).toBe("policy_stopped");
    await hold.release();
    expect(store.state.stopped).toBe(true);
    await policy.resume();
    expect((await policy.status()).state).toBe("active");
  });

  it("wins over a resume that is still being saved or waiting", async () => {
    for (const wait of [true, false]) {
      const store = new Store();
      const policy = createSpendingPolicy(day(10n, { store }));
      await policy.stop();
      const go = store.hold();
      const resuming = policy.resume();
      if (wait) await turns();
      const stopping = policy.stop();
      go();
      await Promise.all([resuming, stopping]);
      expect((await policy.status()).state).toBe("stopped");
      expect(store.state.stopped).toBe(true);
    }
  });

  it("stays stopped if a resume can't be saved", async () => {
    const store = new Store();
    const policy = createSpendingPolicy(day(10n, { store }));
    await policy.stop();
    store.failWrite = true;
    expect(await code(policy.resume())).toBe("policy_unavailable");
    expect((await policy.status()).state).toBe("stopped");
  });
});

describe("the freeze", () => {
  it("comes after that many blocks in a row, and lasts until resume", async () => {
    const events: string[] = [];
    const policy = createSpendingPolicy(day(10n, { freezeAfter: 3, onEvent: (event) => events.push(event.type === "blocked" ? event.reason : event.type) }));
    const hold = await policy.reserve(pay(1n));
    await policy.refused(pay(1n), "over_call_limit");
    await policy.refused(pay(1n), "over_budget");
    hold.confirm();
    await hold.sent();
    expect((await policy.status()).blocked).toBe(0);
    const other = await policy.reserve(pay(1n));
    for (let i = 0; i < 3; i += 1) expect(await code(policy.reserve(pay(50n)))).toBe("over_day_limit");
    expect(thrown(() => other.confirm())).toBe("policy_frozen");
    expect(await code(policy.reserve(pay(1n)))).toBe("policy_frozen");
    await other.sent();
    await hold.sent();
    expect((await policy.status()).state).toBe("frozen");
    await policy.resume();
    expect(await policy.status()).toMatchObject({ state: "active", blocked: 0, freezeAfter: 3, limits: [{ used: "2" }] });
    expect(events).toEqual(["over_call_limit", "over_budget", "over_day_limit", "over_day_limit", "over_day_limit", "frozen", "policy_frozen", "policy_frozen", "resumed"]);
  });

  it("starts a new row after resume", async () => {
    const policy = createSpendingPolicy(day(10n, { freezeAfter: 2 }));
    for (const state of ["active", "frozen"]) {
      await policy.refused(pay(1n), "over_budget");
      expect((await policy.status()).state).toBe(state);
    }
    await policy.resume();
    await policy.refused(pay(1n), "over_budget");
    expect(await policy.status()).toMatchObject({ state: "active", blocked: 1 });
  });

  it("isn't reset by a second sent()", async () => {
    const policy = createSpendingPolicy(day(10n, { freezeAfter: 3 }));
    const hold = await policy.reserve(pay(1n));
    await hold.sent();
    await policy.refused(pay(1n), "over_budget");
    await hold.sent();
    expect((await policy.status()).blocked).toBe(1);
  });

  it("doesn't count blocks while stopped, expired or unavailable", async () => {
    const store = new Store();
    const policy = createSpendingPolicy(day(10n, { freezeAfter: 1, store, expiresAt: new Date(START + HOUR) }));
    await policy.stop();
    await code(policy.reserve(pay(1n)));
    await policy.refused(pay(1n), "over_budget");
    expect(await policy.status()).toMatchObject({ state: "stopped", blocked: 0 });
    await policy.resume();
    store.failRead = true;
    await code(policy.reserve(pay(1n)));
    store.failRead = false;
    vi.setSystemTime(START + HOUR);
    await code(policy.reserve(pay(1n)));
    expect(await policy.status()).toMatchObject({ state: "expired", blocked: 0 });
  });
});

describe("the store", () => {
  it("keeps spending, a stop and a freeze over a restart", async () => {
    const store = new Store();
    const options = day(2n ** 60n, { store, freezeAfter: 1 });
    await createSpendingPolicy(options).reserve(pay(2n ** 60n));
    expect(await code(createSpendingPolicy(options).reserve(pay(1n)))).toBe("over_day_limit");
    expect(await code(createSpendingPolicy(options).reserve(pay(1n)))).toBe("policy_frozen");
    await createSpendingPolicy(options).stop();
    expect(await createSpendingPolicy(options).status()).toMatchObject({ state: "stopped", limits: [{ used: String(2n ** 60n), remaining: "0" }] });
  });

  it("is read again for every payment", async () => {
    const store = new Store();
    const policy = createSpendingPolicy(day(10n, { store }));
    await policy.reserve(pay(1n));
    await createSpendingPolicy(day(10n, { store })).stop();
    expect(await code(policy.reserve(pay(1n)))).toBe("policy_stopped");
  });

  it("refuses while it fails, and works again after that", async () => {
    const store = new Store();
    const events: PolicyEvent[] = [];
    const policy = createSpendingPolicy(day(10n, { store, onEvent: (event) => events.push(event) }));
    store.failWrite = true;
    expect(await Promise.all([1n, 2n].map((amount) => code(policy.reserve(pay(amount)))))).toEqual(["policy_unavailable", "policy_unavailable"]);
    store.failWrite = false;
    store.failRead = true;
    expect(await code(policy.reserve(pay(1n)))).toBe("policy_unavailable");
    expect(await code(policy.status())).toBe("policy_unavailable");
    store.failRead = false;
    await policy.reserve(pay(10n));
    expect(events).toHaveLength(3);
    expect(events[0]).toEqual({ type: "blocked", reason: "policy_unavailable", payment: { ...pay(1n), amount: "1" } });
    expect(() => JSON.stringify(events)).not.toThrow();
  });

  it("lets a release be tried again if it couldn't be saved", async () => {
    const store = new Store();
    const policy = createSpendingPolicy(day(10n, { store }));
    const hold = await policy.reserve(pay(10n));
    store.failWrite = true;
    expect(await code(hold.release())).toBe("policy_unavailable");
    store.failWrite = false;
    expect(await code(policy.reserve(pay(1n)))).toBe("over_day_limit");
    await hold.release();
    await policy.reserve(pay(10n));
  });

  const entry = { id: "1", at: START, sent: true, seller: A, network: "test", asset: "SOL", amount: "1" };
  const state = { version: 1, stopped: false, frozen: false, blocked: 0, entries: [entry] };
  it("can be read in this format", async () => {
    const store = Object.assign(new Store(), { text: JSON.stringify(state) });
    expect((await createSpendingPolicy(day(10n, { store })).status()).limits[0]!.used).toBe("1");
  });
  it.each<[string, unknown]>([
    ["nothing", ""],
    ["half a file", JSON.stringify(state).slice(0, 40)],
    ["null", "null"],
    ["another version", { ...state, version: 2 }],
    ["no stop", { ...state, stopped: undefined }],
    ["no freeze", { ...state, frozen: "no" }],
    ["a negative row", { ...state, blocked: -1 }],
    ["no entries", { ...state, entries: undefined }],
    ["a negative amount", { ...state, entries: [{ ...entry, amount: "-1" }] }],
    ["an amount as a number", { ...state, entries: [{ ...entry, amount: 1 }] }],
    ["an entry without a time", { ...state, entries: [{ ...entry, at: null }] }],
    ["an entry that doesn't say if it was sent", { ...state, entries: [{ ...entry, sent: undefined }] }],
    ["an unknown asset", { ...state, entries: [{ ...entry, asset: "BONK" }] }],
  ])("refuses every payment and is left alone if it holds %s", async (_, value) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    const store = Object.assign(new Store(), { text });
    const policy = createSpendingPolicy(day(10n, { store }));
    expect(await code(policy.reserve(pay(1n)))).toBe("policy_unavailable");
    expect(await code(policy.resume())).toBe("policy_unavailable");
    expect(await code(policy.stop())).toBe("policy_unavailable");
    expect(store.text).toBe(text);
  });

  it("drops what is older than 24 hours", async () => {
    const store = new Store();
    const policy = createSpendingPolicy(day(10n, { store }));
    await policy.reserve(pay(1n));
    vi.setSystemTime(START + 24 * HOUR);
    await policy.reserve(pay(2n));
    expect(store.state.entries).toMatchObject([{ amount: "2" }]);
  });

  it("stays small, without forgetting money or a payment that is being made", async () => {
    const entries = Array.from({ length: 1_000 }, (_, i) => ({ ...entry, id: String(i), at: START - 1_000 + i, seller: i % 2 ? A : B }));
    const store = Object.assign(new Store(), { text: JSON.stringify({ ...state, entries }) });
    const policy = createSpendingPolicy(day(5_000n, { store }));
    const holds = [];
    for (let i = 0; i < 5; i += 1) holds.push(await policy.reserve(pay(10n)));
    expect(store.state.entries).toHaveLength(1_000);
    expect((await policy.status()).limits[0]!.used).toBe("1050");
    for (const hold of holds) hold.confirm();
    await Promise.all(holds.map((hold) => hold.release()));
    expect((await policy.status()).limits[0]!.used).toBe("1000");
  });

  it("refuses when it is full and nothing can be added together", async () => {
    const entries = Array.from({ length: 1_000 }, (_, i) => ({ ...entry, id: String(i), seller: `https://s${i}.test` }));
    const store = Object.assign(new Store(), { text: JSON.stringify({ ...state, entries }) });
    expect(await code(createSpendingPolicy(day(5_000n, { store })).reserve(pay(1n)))).toBe("policy_unavailable");
  });
});

it("doesn't care if onEvent throws, rejects, or calls the policy", async () => {
  const failures: Array<(event: PolicyEvent) => void> = [
    () => { throw new Error("no"); },
    async () => { throw new Error("no"); },
    async () => void (await policy.status()),
  ];
  let policy = createSpendingPolicy(day(1n));
  for (const onEvent of failures) {
    policy = createSpendingPolicy(day(1n, { onEvent, freezeAfter: 1 }));
    expect(await code(policy.reserve(pay(2n)))).toBe("over_day_limit");
    await policy.stop();
    await policy.resume();
    const hold = await policy.reserve(pay(1n));
    await policy.stop();
    expect(thrown(() => hold.confirm())).toBe("policy_stopped");
  }
  await turns();
});

it("shows what is left for each seller, and never less than zero", async () => {
  const store = new Store();
  await createSpendingPolicy(day(10n, { store })).reserve(pay(10n));
  const policy = createSpendingPolicy({ store, test: { perDay: { lamports: 5n }, perSellerPerDay: { lamports: 20n }, sellers: { [B]: { lamports: 3n } } } });
  const row = { network: "test", asset: "SOL" };
  expect(await policy.status()).toEqual({
    state: "active",
    expiresAt: null,
    blocked: 0,
    freezeAfter: null,
    limits: [
      { ...row, seller: null, limit: "5", used: "10", remaining: "0" },
      { ...row, seller: B, limit: "3", used: "0", remaining: "3" },
      { ...row, seller: A, limit: "20", used: "10", remaining: "10" },
    ],
  });
});

describe("a store that loses its state while the process runs", () => {
  it("refuses instead of forgetting a stop", async () => {
    const store = new Store();
    const policy = createSpendingPolicy(day(10n, { store }));
    await policy.stop();
    store.text = null;
    expect(await code(policy.reserve(pay(1n)))).toBe("policy_unavailable");
  });

  it("refuses instead of forgetting what was spent, also if it only read that state", async () => {
    const store = new Store();
    const first = createSpendingPolicy(day(10n, { store }));
    const hold = await first.reserve(pay(10n));
    hold.confirm();
    await hold.sent();
    const second = createSpendingPolicy(day(10n, { store }));
    await second.status();
    store.text = null;
    expect(await code(first.reserve(pay(10n)))).toBe("policy_unavailable");
    expect(await code(second.reserve(pay(10n)))).toBe("policy_unavailable");
  });
});
