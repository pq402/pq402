import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSpendingPolicy, type PolicyEvent, type PolicyHold, type PolicyPayment, type PolicyStatus, type PolicyStore, type SpendingLimits, type SpendingPolicy, type SpendingPolicyOptions, type SpendingRules } from "../src/agents/policy.js";

/**
 * Random lives of a policy, compared with a simple model. The model doesn't predict what the design leaves open. It
 * knows the least and the most that can be counted, and whether a stop or a freeze is on, off or uncertain.
 *
 * POLICY_SIM_SEED=17 runs one life again. POLICY_SIM_LIVES=100000 runs more of them.
 */
const LIVES = Number(process.env.POLICY_SIM_LIVES ?? 600);
const ONLY = process.env.POLICY_SIM_SEED;
const STEPS = 140;

const MINUTE = 60_000;
const DAY = 1_440 * MINUTE;
const T0 = Date.parse("2027-01-10T12:00:00Z");
const SELLERS = ["https://a.test", "https://b.test", "http://localhost:4020"];
const COUNTED = ["over_day_limit", "over_seller_limit", "over_call_limit", "over_budget"];

type Sure = "no" | "maybe" | "yes";

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const upTo = (most: number) => Math.floor(next() * (most + 1));
  return { chance: (p: number) => next() < p, upTo, pick: <T>(items: readonly T[]): T => items[upTo(items.length - 1)]! };
}
type Random = ReturnType<typeof random>;

function randomRules(r: Random, network: "test" | "mainnet"): SpendingRules | undefined {
  const limits = (most: number): SpendingLimits => {
    const both = { lamports: BigInt(r.upTo(most)), usdc: BigInt(r.upTo(most)) };
    if (network === "test" || r.chance(0.3)) return { lamports: both.lamports };
    return r.chance(0.3) ? { usdc: both.usdc } : both;
  };
  const rules: SpendingRules = {};
  if (r.chance(0.7)) rules.perDay = limits(120);
  if (r.chance(0.5)) rules.perSellerPerDay = limits(60);
  if (r.chance(0.4)) rules.sellers = Object.fromEntries(SELLERS.filter(() => r.chance(0.5)).concat(SELLERS[0]!).map((seller) => [seller, limits(80)]));
  return Object.keys(rules).length > 0 ? rules : undefined;
}

/** The model's own reading of the rules: every limit that a payment has to fit. */
function limitsFor({ test, mainnet }: SpendingPolicyOptions, { network, asset, seller }: PolicyPayment): Array<{ limit: bigint; seller: string | null }> {
  const rules = network === "test" ? test : mainnet;
  const of = (limits?: SpendingLimits) => (asset === "SOL" ? limits?.lamports : asset === "USDC" ? limits?.usdc : undefined);
  const common = of(rules?.perDay);
  const single = of(rules?.sellers?.[seller]) ?? of(rules?.perSellerPerDay);
  return [...(common === undefined ? [] : [{ limit: common, seller: null }]), ...(single === undefined ? [] : [{ limit: single, seller }])];
}

interface Payment {
  payment: PolicyPayment;
  /** asking, held, left (it may be paid), releasing, maybe (counting it is allowed) or no (it must not be counted). */
  state: "asking" | "held" | "left" | "releasing" | "maybe" | "no";
  hold?: PolicyHold;
  process: number;
  /** When it was asked for and when it left, in real time. */
  heldAt: number;
  leftAt: number;
  /** The latest time that the policy's clock showed at any of its steps. */
  stamp: number;
  stopsBefore: number;
  sent: boolean;
  sentSaved: boolean;
}

async function live(seed: number): Promise<{ left: number; codes: Set<string> }> {
  const r = random(seed);
  const serial = seed % 3 === 0;
  const failing = r.chance(0.6);
  /** A failed write may still have been written. */
  const lossy = failing && r.chance(0.4);
  const stored = r.chance(0.85);
  const real = { now: T0, offset: 0 };
  const clock = () => real.now + real.offset;
  const trail: string[] = [];
  const codes = new Set<string>();
  const fail = (why: string): never => {
    throw new Error(`${why}\nseed ${seed} (POLICY_SIM_SEED=${seed}), last steps:\n${trail.slice(-25).join("\n")}`);
  };

  // The store: every call waits until the simulation finishes it.
  let saved: string | null = null;
  let waiting: Array<{ write: string | null; finish: (how: "ok" | "failed") => void }> = [];
  let [reads, writes, failures] = [0, 0, 0];
  const ask = (write: string | null) =>
    new Promise<string | null>((resolve, reject) => {
      waiting.push({ write, finish(how) {
        if (write !== null && (how === "ok" || (lossy && r.chance(0.5)))) saved = write;
        if (how === "failed") {
          failures += 1;
          return reject(new Error("disk"));
        }
        if (write === null) reads += 1;
        else writes += 1;
        resolve(saved);
      } });
    });
  const store: PolicyStore = { read: () => ask(null), write: async (state) => void (await ask(state)) };

  const events: PolicyEvent[] = [];
  const options: SpendingPolicyOptions = {
    test: randomRules(r, "test"),
    mainnet: randomRules(r, "mainnet"),
    ...(r.chance(0.2) && { expiresAt: new Date(T0 + r.upTo(8 * DAY)) }),
    ...(r.chance(0.6) && { freezeAfter: 1 + r.upTo(6) }),
  };
  if (!options.test) delete options.test;
  if (!options.mainnet) delete options.mainnet;
  const expiresAt = options.expiresAt ? (options.expiresAt as Date).getTime() : Infinity;
  const freezeAfter = options.freezeAfter ?? Infinity;
  const amountRule = Boolean(options.test ?? options.mainnet);

  // What the model knows.
  const payments: Payment[] = [];
  let process = 0;
  let stopped: Sure = "no";
  let stops = 0;
  let stopSaved = true;
  let frozen: Sure = "no";
  let freezes = 0;
  let freezeSaved = true;
  let resuming = 0;
  /** Blocks that are certainly in a row. */
  let row = 0;
  /** The exact row, if nothing made it uncertain. */
  let exact: number | null = 0;
  let busy = 0;

  const start = (): SpendingPolicy => {
    const mine = process;
    return createSpendingPolicy({ ...options, ...(stored && { store }), onEvent(event) {
      if (mine !== process) return;
      events.push(event);
      if (event.type === "frozen") {
        frozen = resuming > 0 ? "maybe" : "yes"; // A resume that is on its way may end this one too.
        freezes += 1;
        freezeSaved = false;
      }
    } });
  };
  let policy = start();

  const settle = () => new Promise(setImmediate);
  const step = async (n = r.upTo(waiting.length - 1)) => {
    const [call] = waiting.splice(n, 1);
    call?.finish(failing && r.chance(0.15) ? "failed" : "ok");
    await settle();
  };
  const drain = async () => {
    for (let n = 0; busy > 0 || waiting.length > 0; n += 1) {
      if (n > 5_000) fail("a call never ends");
      await (waiting.length > 0 ? step() : settle());
    }
  };
  /** Follows a call, unless its process ended. */
  const track = <T>(call: Promise<T>, done: (value: T | null, code: string) => void) => {
    const mine = process;
    busy += 1;
    const end = (value: T | null, code: string) => {
      if (mine !== process) return;
      busy -= 1;
      codes.add(code);
      try {
        done(value, code);
      } catch (error) {
        problem ??= error;
      }
    };
    call.then((value) => end(value, "ok"), (error: { code?: string }) => end(null, error.code ?? fail0(error)));
  };
  let problem: unknown;
  let departures = 0;
  const fail0 = (error: unknown) => {
    problem ??= new Error(`an error without a code: ${String(error)}, seed ${seed}`);
    return "?";
  };

  const same = (one: PolicyPayment, other: PolicyPayment, seller: string | null) => one.network === other.network && one.asset === other.asset && (seller === null || one.seller === seller);
  /** The least and the most that the policy may count now. */
  const counted = (like: PolicyPayment, seller: string | null, except?: Payment) => {
    let [least, most] = [0n, 0n];
    for (const item of payments) {
      if (item === except || !same(item.payment, like, seller) || item.state === "no") continue;
      const { amount } = item.payment;
      const recent = real.now - (item.state === "left" ? item.leftAt : item.heldAt) < DAY;
      if (recent && (item.state === "left" || item.state === "held")) least += amount;
      // Without a saved result, it may have left later than the store knows, so counting it for longer is right.
      if (item.state !== "left" || item.stamp > clock() - (item.sentSaved ? 1 : 2) * DAY - 1) most += amount;
    }
    return { least, most };
  };
  /** The main property, in real time: in no 24 hours may more have been paid than a limit. */
  const checkPaid = (last: Payment) => {
    const limits = limitsFor(options, last.payment);
    if (amountRule && limits.length === 0) fail(`paid ${last.payment.asset}, which no limit names`);
    for (const { limit, seller } of limits) {
      let sum = 0n;
      for (const item of payments) if (item.state === "left" && same(item.payment, last.payment, seller) && real.now - item.leftAt < DAY) sum += item.payment.amount;
      if (sum > limit) fail(`${sum} may have been paid in 24 hours, and the limit is ${limit} for ${seller ?? "everyone"}`);
    }
  };
  const checkLines = ({ limits }: PolicyStatus, where: string, least: boolean) => {
    for (const line of limits) {
      const like = { network: line.network, asset: line.asset, seller: line.seller ?? "", amount: 0n };
      const { least: from, most } = counted(like, line.seller);
      if (BigInt(line.used) < from || (!least && BigInt(line.used) > most)) fail(`${where} counts ${line.used} for ${line.network} ${line.asset} ${line.seller}, not ${from} to ${most}`);
      const rest = BigInt(line.limit) - BigInt(line.used);
      if (BigInt(line.remaining) !== (rest > 0n ? rest : 0n)) fail(`${where}: remaining is wrong in ${JSON.stringify(line)}`);
    }
    for (const network of ["test", "mainnet"] as const) {
      for (const [key, asset] of [["lamports", "SOL"], ["usdc", "USDC"]] as const) {
        const limit = options[network]?.perDay?.[key];
        const line = limits.find((item) => item.network === network && item.asset === asset && item.seller === null);
        if (String(limit) !== String(line?.limit)) fail(`${where}: the day limit of ${network} ${asset} is ${limit}, not ${line?.limit}`);
      }
    }
  };

  /** A failed write that was written after all may have frozen it, without an event. */
  const unsure = (code: string) => {
    if (code === "policy_unavailable" && lossy && freezeAfter < Infinity && frozen === "no") frozen = "maybe";
  };

  function reserve(payment: PolicyPayment): Payment {
    const item: Payment = { payment, state: "asking", process, heldAt: real.now, leftAt: 0, stamp: clock(), stopsBefore: stops, sent: false, sentSaved: false };
    const before = { solo: busy === 0, stopped, frozen, stops, freezes, reads, writes, failures, events: events.length, row, expired: clock() >= expiresAt, offset: real.offset };
    const limits = limitsFor(options, payment).map((limit) => ({ ...limit, ...counted(payment, limit.seller) }));
    payments.push(item);
    trail.push(`reserve ${payment.amount} ${payment.network} ${payment.asset} ${payment.seller}`);
    track(policy.reserve(payment), (hold, code) => {
      trail.push(`  -> ${code}`);
      const over = limits.filter((limit) => limit.most + payment.amount > limit.limit);
      const surely = limits.filter((limit) => limit.least + payment.amount > limit.limit);
      if (hold) {
        item.state = "held";
        item.hold = hold;
        item.stamp = Math.max(item.stamp, clock());
        if (before.stopped === "yes" && before.stops === stops && stopped === "yes") fail("held money although it was stopped");
        if (before.frozen === "yes" && frozen === "yes" && before.freezes === freezes) fail("held money although it was frozen");
        if (before.expired && before.offset === real.offset) fail("held money although it had expired");
        if (before.row >= freezeAfter && row >= freezeAfter) fail(`held money after ${row} blocks in a row`);
        if (stored && reads === before.reads) fail("held money without reading the store");
        if (stored && writes === before.writes) fail("held money without a successful write");
        if (stored && real.now - item.heldAt < DAY) {
          const after = saved;
          const reader = createSpendingPolicy({ ...options, store: { read: async () => after, write: async () => undefined } });
          track(reader.status(), (status) => {
            if (!status) fail("wrote a state that can't be read");
            const line = status!.limits.find((one) => one.seller === null && same({ ...payment, network: one.network, asset: one.asset }, payment, null));
            if (item.state === "held" && line && BigInt(line.used) < payment.amount) fail("held money that the store doesn't know");
          });
        }
      } else {
        item.state = code === "policy_unavailable" && lossy ? "maybe" : "no";
        unsure(code);
        if (code === "policy_unavailable" && failures === before.failures && payment.asset !== "EURC") fail("unavailable, but the store didn't fail");
        if (COUNTED.includes(code) && failures === 0) row += 1;
      }
      if (!before.solo || !serial || failures !== before.failures || before.stopped === "maybe" || before.frozen === "maybe") {
        exact = null;
        return;
      }
      const want =
        before.stopped === "yes" ? ["policy_stopped"]
        : before.frozen === "yes" ? ["policy_frozen"]
        : before.expired ? ["policy_expired"]
        : amountRule && limits.length === 0 ? ["over_day_limit"]
        : [...(surely.length === 0 ? ["ok"] : []), ...over.map((limit) => (limit.seller === null ? "over_day_limit" : "over_seller_limit"))];
      if (payment.asset === "EURC" && code !== "ok") return; // No rule can name it, so any refusal will do.
      if (!want.includes(code)) fail(`expected ${want.join(" or ")}, got ${code}`);
      const heard = events.slice(before.events);
      if (code !== "ok" && heard.filter((event) => event.type === "blocked" && event.reason === code).length !== 1) fail(`no event, or several, for ${code}`);
      if (COUNTED.includes(code) && exact !== null) {
        exact += 1;
        if ((exact >= freezeAfter) !== heard.some((event) => event.type === "frozen")) fail(`${exact} blocks in a row, and freezeAfter is ${freezeAfter}`);
      }
    });
    return item;
  }

  function confirm(item: Payment) {
    trail.push(`confirm ${item.payment.amount}`);
    let code = "ok";
    try {
      item.hold!.confirm();
    } catch (error) {
      code = (error as { code?: string }).code ?? fail(`confirm threw ${String(error)}`);
    }
    trail.push(`  -> ${code}`);
    codes.add(`confirm ${code}`);
    if (code === "ok") {
      if (stopped === "yes") fail("left after a stop");
      if (frozen === "yes") fail("left after a freeze");
      if (clock() >= expiresAt) fail("left after the policy expired");
      item.state = "left";
      departures += 1;
      item.leftAt = real.now;
      item.stamp = Math.max(item.stamp, clock());
      checkPaid(item);
    } else {
      const fresh = real.now - item.heldAt < 5 * MINUTE && real.offset === 0;
      if (stopped === "no" && frozen === "no" && clock() < expiresAt && item.stopsBefore === stops && fresh && freezeAfter === Infinity) fail(`confirm was refused with ${code} for no reason`);
      release(item);
    }
  }

  function release(item: Payment) {
    trail.push(`release ${item.payment.amount}`);
    item.state = "releasing";
    for (let n = r.chance(0.2) ? 2 : 1; n > 0; n -= 1) {
      track(item.hold!.release(), (_, code) => {
        trail.push(`  -> released ${item.payment.amount}: ${code}`);
        if (item.state !== "no") item.state = code === "ok" ? "no" : "maybe";
      });
    }
  }

  function sent(item: Payment) {
    trail.push(`sent ${item.payment.amount}`);
    const again = item.sentSaved;
    item.sent = true;
    row = 0;
    const solo = busy === 0 && serial;
    track(item.hold!.sent(), (_, code) => {
      row = 0;
      item.stamp = Math.max(item.stamp, clock());
      if (code === "ok") item.sentSaved = true;
      if (again && serial && code === "ok") return; // Reported twice, it changes nothing.
      exact = solo && code === "ok" && frozen === "no" && stopped === "no" ? 0 : null;
    });
  }

  function stop() {
    trail.push("stop");
    stopped = "yes";
    stops += 1;
    stopSaved = false;
    const mine = stops;
    track(policy.stop(), (_, code) => {
      trail.push(`  -> stop: ${code}`);
      if (code === "ok" && mine === stops) stopSaved = true;
    });
  }

  function resume() {
    trail.push("resume");
    const before = { stopped, frozen, stops, freezes, stopSaved, solo: busy === 0 };
    stopped = stopped === "no" ? "no" : "maybe";
    frozen = frozen === "no" ? "no" : "maybe";
    row = 0;
    exact = null;
    resuming += 1;
    track(policy.resume(), (_, code) => {
      resuming -= 1;
      trail.push(`  -> resume: ${code}`);
      row = 0;
      const quiet = before.stops === stops && before.freezes === freezes;
      if (code === "ok" && quiet) {
        [stopped, frozen] = ["no", "no"];
        [stopSaved, freezeSaved] = [true, true];
      } else if (code !== "ok" && quiet && before.solo && !lossy) {
        ({ stopped, frozen } = before);
      }
    });
  }

  function refused(payment: PolicyPayment) {
    trail.push("refused");
    const before = { failures, solo: busy === 0 && stopped === "no" && frozen === "no" && clock() < expiresAt, serial };
    track(policy.refused(payment, r.pick(["over_call_limit", "over_budget"] as const)), (_, code) => {
      unsure(code);
      if (code === "ok" && failures === 0 && before.solo) row += 1;
      exact = before.solo && serial && failures === before.failures && exact !== null ? exact + 1 : null;
    });
  }

  function restart() {
    trail.push("restart");
    // What was on its way to the disk arrives in order, up to some point.
    for (const { write } of waiting.slice(0, r.upTo(waiting.length))) if (write !== null) saved = write;
    if (stored && busy > 0 && freezeAfter < Infinity && frozen === "no") frozen = "maybe";
    waiting = [];
    process += 1;
    [busy, resuming] = [0, 0];
    for (const item of payments) {
      if (item.state === "asking" || item.state === "releasing") item.state = "maybe";
      if (item.state === "left") item.stamp = Math.max(item.stamp, clock());
      item.hold = undefined;
      if (!stored) item.state = "no"; // It is documented that everything is lost.
    }
    if (!stored) [stopped, frozen, exact] = ["no", "no", 0];
    if (stored && !stopSaved) stopped = "maybe";
    if (stored && !freezeSaved) frozen = "maybe";
    if (stored && (failures > 0 || !serial)) exact = null;
    row = 0;
    policy = start();
  }

  async function check() {
    await drain();
    if (problem) throw problem;
    // With all calls ended and no failure on the way, the freeze has been written.
    if (failures === 0) freezeSaved = true;
    const failed = failures;
    let status: PolicyStatus | null = null;
    track(policy.status(), (value, code) => {
      if (!value && (code !== "policy_unavailable" || failures === failed)) fail(`status failed with ${code}`);
      status = value;
    });
    await drain();
    if (problem) throw problem;
    if (!status) return;
    const { state, blocked } = status as PolicyStatus;
    checkLines(status, "status", false);
    if ((state === "stopped") !== (stopped === "yes") && stopped !== "maybe") fail(`the state is ${state}, and stopped: ${stopped}`);
    if (stopped === "no" && frozen !== "maybe" && (state === "frozen") !== (frozen === "yes")) fail(`the state is ${state}, and frozen: ${frozen}`);
    if (stopped === "no" && frozen === "no" && (state === "expired") !== clock() >= expiresAt) fail(`the state is ${state} at the wrong time`);
    // Later steps rely on what is known now.
    if (stopped === "maybe") [stopped, stopSaved] = [state === "stopped" ? "yes" : "no", false];
    if (frozen === "maybe" && state !== "stopped") [frozen, freezeSaved] = [state === "frozen" ? "yes" : "no", false];
    if (exact !== null && state === "active" && blocked !== exact) fail(`${blocked} blocks in a row, not ${exact}`);
    if (serial && state === "active") exact = blocked;
  }

  /** No money stays held: what is certainly free can be held again. */
  async function probe() {
    await check();
    if (stopped !== "no" || frozen !== "no" || clock() >= expiresAt) return;
    const payment = { seller: r.pick(SELLERS), network: r.pick(["test", "mainnet"] as const), asset: r.pick(["SOL", "USDC"]), amount: 0n };
    const free = limitsFor(options, payment).map((limit) => limit.limit - counted(payment, limit.seller).most);
    if (free.length === 0) return;
    const amount = free.reduce((least, item) => (item < least ? item : least));
    if (amount <= 0n) return;
    const failed = failures;
    const item = reserve({ ...payment, amount });
    await drain();
    if (problem) throw problem;
    if (!item.hold && failures === failed) fail(`${amount} are free, but can't be held`);
    if (item.hold) release(item);
  }

  const payment = (): PolicyPayment => {
    const network = r.pick(["test", "mainnet"] as const);
    return { seller: r.pick(SELLERS), network, asset: r.chance(0.04) ? "EURC" : network === "mainnet" && r.chance(0.5) ? "USDC" : "SOL", amount: BigInt(1 + r.upTo(r.chance(0.1) ? 60 : 12)) };
  };
  for (let n = 0; n < STEPS; n += 1) {
    vi.setSystemTime(clock());
    const held = payments.filter((item) => item.hold && item.process === process && item.state === "held");
    const left = payments.filter((item) => item.hold && item.process === process && item.state === "left");
    const unsent = left.filter((item) => !item.sent);
    const dice = r.upTo(99);
    if (dice < 28) for (let more = serial ? 0 : r.upTo(3); more >= 0; more -= 1) reserve(payment());
    else if (dice < 48 && held.length > 0) confirm(r.pick(held));
    else if (dice < 50 && unsent.length > 0) confirm(r.pick(unsent)); // Mainnet confirms twice: before and after signing.
    else if (dice < 54 && held.length > 0) release(r.pick(held));
    else if (dice < 64 && left.length > 0) sent(r.pick(left));
    else if (dice < 68 && unsent.length > 0) release(r.pick(unsent)); // It could leave, and then certainly wasn't paid.
    else if (dice < 68) reserve(payment());
    else if (dice < 69) stop();
    else if (dice < 71) refused(payment());
    else if (dice < 74) restart();
    else if (dice < 81 && (stopped !== "no" || frozen !== "no")) resume();
    else if (dice < 85) await probe();
    else if (dice < 98) {
      real.now += r.pick([1, 1_000, 10 * MINUTE, 120 * MINUTE, 600 * MINUTE, DAY - 1, DAY + 1]);
      trail.push(`the clock shows ${new Date(clock()).toISOString()}`);
    } else {
      real.offset -= r.pick([1_000, 60 * MINUTE, 2 * DAY]);
      trail.push(`the clock goes back to ${new Date(clock()).toISOString()}`);
    }
    vi.setSystemTime(clock());
    for (const item of payments) if (item.state === "asking") item.stamp = Math.max(item.stamp, clock());
    await settle();
    if (serial) await drain();
    else for (let more = r.upTo(3); more > 0 && waiting.length > 0; more -= 1) await step();
    if (problem) throw problem;
  }
  await probe();
  await check();
  return { left: departures, codes };
}

describe("random lives of a spending policy", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: T0 }));
  afterEach(() => void vi.useRealTimers());

  it(`keeps its promises in ${ONLY ? `life ${ONLY}` : `${LIVES} lives`}`, async () => {
    let left = 0;
    const codes = new Set<string>();
    for (let seed = ONLY ? Number(ONLY) : 1; seed <= (ONLY ? Number(ONLY) : LIVES); seed += 1) {
      const life = await live(seed);
      left += life.left;
      for (const code of life.codes) codes.add(code);
    }
    if (ONLY) return;
    // It must have seen payments, and every way to be refused.
    expect(left).toBeGreaterThan(5 * LIVES);
    for (const code of ["policy_stopped", "policy_frozen", "policy_expired", "policy_unavailable", "over_day_limit", "over_seller_limit", "confirm policy_stopped", "confirm policy_frozen", "confirm policy_expired"]) expect(codes).toContain(code);
  }, 3_600_000);
});
