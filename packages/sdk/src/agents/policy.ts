import { ASSET_SOL, ASSET_USDC, isSecureUrl } from "../index.js";
import { Pq402AgentError, REFUSED } from "./payer.js";

/** Amounts are in the asset's smallest unit: lamports, and millionths of a USDC. */
export interface SpendingLimits {
  lamports?: bigint;
  usdc?: bigint;
}

export interface SpendingRules {
  /** The most to pay in any 24 hours, to everyone together. */
  perDay?: SpendingLimits;
  /** The most to pay one seller in any 24 hours. A seller is the origin of the URL that asked for the payment. */
  perSellerPerDay?: SpendingLimits;
  /** Other daily limits for single sellers, by origin. They replace `perSellerPerDay` asset by asset. */
  sellers?: Record<string, SpendingLimits>;
}

/** Keeps the policy's state between restarts. For one process: two that share a store can overspend. */
export interface PolicyStore {
  read(): Promise<string | null>;
  write(state: string): Promise<void>;
}

export interface SpendingPolicyOptions {
  /** Rules for test money, in lamports of test SOL. */
  test?: SpendingRules;
  /** Rules for real money. */
  mainnet?: SpendingRules;
  /** No payment is made from this time on. ISO 8601 with a time zone, or a Date. */
  expiresAt?: string | Date;
  /** Freezes the policy after this many blocked payments in a row. */
  freezeAfter?: number;
  /** Without it, the state is lost when the process ends. */
  store?: PolicyStore;
  /** For your log. What it throws is ignored. */
  onEvent?: (event: PolicyEvent) => void;
}

export type PolicyBlock = "policy_stopped" | "policy_frozen" | "policy_expired" | "policy_unavailable" | "over_day_limit" | "over_seller_limit" | "over_call_limit" | "over_budget";

export interface PolicyPayment {
  /** Origin of the URL that asked for the payment. */
  seller: string;
  network: "test" | "mainnet";
  asset: string;
  amount: bigint;
}

/** The amount is text, so that an event can be written as JSON. */
export type PolicyEvent = { type: "blocked"; reason: PolicyBlock; payment: Omit<PolicyPayment, "amount"> & { amount: string } } | { type: "frozen" | "stopped" | "resumed" };

export interface PolicyStatus {
  state: "active" | "stopped" | "frozen" | "expired";
  expiresAt: string | null;
  /** Blocked payments in a row, and how many freeze the policy. */
  blocked: number;
  freezeAfter: number | null;
  /** Spent and reserved in the last 24 hours. `seller` is null for the limit on everyone together. */
  limits: Array<{ network: "test" | "mainnet"; asset: string; seller: string | null; limit: string; used: string; remaining: string }>;
}

export interface PolicyHold {
  /** Throws if the policy was stopped, froze or expired since. Call it as the last step before a payment can leave. */
  confirm(): void;
  /** Gives the money back. Call it only if nothing was paid. An unknown outcome stays counted. */
  release(): Promise<void>;
  /** The payment was sent. Ends the row of blocked payments. */
  sent(): Promise<void>;
}

export interface SpendingPolicy {
  /** Checks a payment and holds its amount, or throws a `Pq402AgentError` whose code is a `PolicyBlock`. */
  reserve(payment: PolicyPayment): Promise<PolicyHold>;
  /** Counts a payment that another limit refused, `maxPerCall` or `budget`. */
  refused(payment: PolicyPayment, reason: "over_call_limit" | "over_budget"): Promise<void>;
  /** Blocks every payment that hasn't been sent, until `resume`. If it throws, that ends with this process, because the store failed. */
  stop(): Promise<void>;
  /** Ends a stop or a freeze. Only for a person: never give it to a model. */
  resume(): Promise<void>;
  status(): Promise<PolicyStatus>;
}

type Network = PolicyPayment["network"];
type Limits = Map<string, bigint>;

interface Entry extends PolicyPayment {
  id: string;
  at: number;
  /** False while it isn't known when the payment left, if it did. */
  sent: boolean;
}

interface State {
  stopped: boolean;
  frozen: boolean;
  blocked: number;
  entries: Entry[];
}

const VERSION = 1;
const DAY_MS = 86_400_000;
/** Bounds the stored state. Above it, payments to the same seller are added together. */
const MAX_ENTRIES = 1_000;
const ASSETS: Record<Network, Record<string, string>> = {
  test: { lamports: ASSET_SOL },
  mainnet: { lamports: ASSET_SOL, usdc: ASSET_USDC },
};
const DATE = /^(\d{4}-\d\d-\d\d)T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;

/** A rule that is misspelled, undefined or empty would protect nothing, so it is an error. */
function fields(value: object, name: string, keys: string[]): Array<[string, unknown]> {
  if (typeof value !== "object" || value === null) throw new Error(`${name} must be an object`);
  const extra = Object.keys(value).find((key) => !keys.includes(key));
  if (extra !== undefined) throw new Error(`${name} can't have ${extra}, only ${keys.join(", ")}`);
  const set = Object.entries(value);
  if (set.length === 0) throw new Error(`${name} is empty`);
  const unset = set.find(([, item]) => item === undefined);
  if (unset) throw new Error(`${name}: ${unset[0]} is undefined. Leave it out, or set it`);
  return set;
}

function readLimits(limits: SpendingLimits | undefined, network: Network, name: string): Limits {
  if (limits === undefined) return new Map();
  return new Map(fields(limits, name, Object.keys(ASSETS[network])).map(([unit, limit]) => {
    if (typeof limit !== "bigint" || limit < 0n) throw new Error(`${name}.${unit} must be a bigint of zero or more`);
    return [ASSETS[network][unit]!, limit];
  }));
}

function readRules(rules: SpendingRules | undefined, network: Network) {
  if (rules !== undefined) fields(rules, network, ["perDay", "perSellerPerDay", "sellers"]);
  const { perDay, perSellerPerDay, sellers } = rules ?? {};
  const origins = Object.keys(sellers ?? {});
  if (sellers !== undefined) fields(sellers, `${network}.sellers`, origins);
  const wrong = origins.find((origin) => !isOrigin(origin));
  if (wrong !== undefined) throw new Error(`${wrong} must be only a scheme and a host, with https unless it is localhost`);
  const everySeller = readLimits(perSellerPerDay, network, `${network}.perSellerPerDay`);
  return {
    day: readLimits(perDay, network, `${network}.perDay`),
    everySeller,
    sellers: new Map(origins.map((origin) => [origin, new Map([...everySeller, ...readLimits(sellers![origin], network, `The limit for ${origin}`)])])),
  };
}

function readExpiry(value: string | Date | undefined): number | null {
  if (value === undefined) return null;
  const day = typeof value === "string" ? DATE.exec(value)?.[1] : undefined;
  // Date would turn February 30 into March 2.
  const real = value instanceof Date || (day !== undefined && new Date(day).toJSON()?.startsWith(day));
  const time = real ? new Date(value).getTime() : NaN;
  if (Number.isNaN(time)) throw new Error("expiresAt must be a real date with a time and a time zone, such as 2027-01-31T18:00:00Z");
  return time;
}

function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.origin === value && isSecureUrl(url);
  } catch {
    return false;
  }
}

function isPayment({ seller, network, asset, amount }: PolicyPayment): boolean {
  return isOrigin(seller) && seller.length <= 300 && hasAsset(network, asset) && typeof amount === "bigint" && amount >= 0n && amount < 1n << 64n;
}

const hasAsset = (network: Network, asset: string) => Object.values(ASSETS[network] ?? {}).includes(asset);
const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

function parseState(text: string | null): State {
  if (text === null) return { stopped: false, frozen: false, blocked: 0, entries: [] };
  const { version, stopped, frozen, blocked, entries } = JSON.parse(text);
  if (version !== VERSION || typeof stopped !== "boolean" || typeof frozen !== "boolean" || !isCount(blocked) || !Array.isArray(entries)) {
    throw new Error("The stored state is damaged, or from another version");
  }
  return {
    stopped,
    frozen,
    blocked,
    entries: entries.map(({ id, at, sent, seller, network, asset, amount }) => {
      const valid = typeof id === "string" && isCount(at) && typeof sent === "boolean" && typeof seller === "string" && hasAsset(network, asset) && typeof amount === "string" && /^\d{1,40}$/.test(amount);
      if (!valid) throw new Error("A stored payment is damaged");
      return { id, at, sent, seller, network, asset, amount: BigInt(amount) };
    }),
  };
}

/** Adds the two closest payments to one seller together, at the later time, so neither is forgotten early. */
function mergeClosest(entries: Entry[], open: Map<string, number>): Entry[] {
  const latest = new Map<string, Entry>();
  let pair: [Entry, Entry] | undefined;
  for (const entry of entries.filter(({ id }) => !open.has(id)).sort((a, b) => a.at - b.at)) {
    const key = `${entry.network} ${entry.asset} ${entry.sent} ${entry.seller}`;
    const before = latest.get(key);
    if (before && (!pair || entry.at - before.at < pair[1].at - pair[0].at)) pair = [before, entry];
    latest.set(key, entry);
  }
  if (!pair) throw new Pq402AgentError("policy_unavailable", { cause: new Error("Too many payments in 24 hours") });
  const [from, to] = pair;
  to.amount += from.amount;
  return entries.filter((entry) => entry !== from);
}

/**
 * Limits on top of `allowedOrigins`, `maxPerCall` and `budget`. They run in this program and are not enforced by the
 * blockchain: whoever has the wallet's key can ignore them.
 */
export function createSpendingPolicy(options: SpendingPolicyOptions): SpendingPolicy {
  const keys = ["test", "mainnet", "expiresAt", "freezeAfter", "store", "onEvent"];
  fields(options, "The spending policy", keys);
  const { onEvent } = options;
  const freezeAfter = options.freezeAfter === undefined ? null : options.freezeAfter;
  if (options.freezeAfter !== undefined && (!Number.isSafeInteger(freezeAfter) || freezeAfter! < 1)) throw new Error("freezeAfter must be a whole number of 1 or more");
  const expiry = readExpiry(options.expiresAt);
  const rules = { test: readRules(options.test, "test"), mainnet: readRules(options.mainnet, "mainnet") };
  const hasLimits = options.test !== undefined || options.mainnet !== undefined;
  if (options.store !== undefined && (typeof options.store?.read !== "function" || typeof options.store.write !== "function")) throw new Error("store needs the functions read and write");
  let memory: string | null = null;
  const store: PolicyStore = options.store ?? { read: async () => memory, write: async (text) => void (memory = text) };

  // As last read or saved, for `confirm`, which can't wait for the store.
  let stopped = false;
  let frozen = false;
  /** Counts the calls of `stop`. Until the last one is saved, no read of the store undoes it. */
  let stops = 0;
  let savedStops = 0;
  /** Whether the store had a state. If it has none later, it lost it. */
  let known = false;
  /** Holds of this process whose payment is still being made, with the time from which they count. */
  const open = new Map<string, number>();
  let queue: Promise<unknown> = Promise.resolve();

  /** Runs one job after the other, so none decides on money that another is about to hold. */
  function inTurn<T>(job: () => Promise<T>): Promise<T> {
    const result = queue.then(job);
    queue = result.catch(() => undefined);
    return result;
  }

  async function load(): Promise<State> {
    try {
      const text = await store.read();
      if (text === null && known) throw new Error("The store lost its state");
      const state = parseState(text);
      known ||= text !== null;
      stopped = state.stopped || stops !== savedStops;
      frozen = state.frozen;
      // An entry from the future still counts, because the clock may have gone back. One that an ended process left
      // unfinished counts twice as long, because its payment could leave until 24 hours after `at`.
      state.entries = state.entries
        .map((entry) => ({ ...entry, at: Math.max(entry.at, open.get(entry.id) ?? 0) }))
        .filter(({ id, at, sent }) => Date.now() - at < (sent || open.has(id) ? DAY_MS : 2 * DAY_MS));
      // Its money may go to another payment now, so `confirm` has to refuse this one, even if the clock goes back.
      for (const id of open.keys()) if (!state.entries.some((entry) => entry.id === id)) open.set(id, -Infinity);
      return state;
    } catch (cause) {
      throw new Pq402AgentError("policy_unavailable", { cause });
    }
  }

  async function save(state: State, resume = false): Promise<void> {
    const seen = stops;
    const stop = !resume && (state.stopped || seen !== savedStops);
    const entries = state.entries.map((entry) => ({ ...entry, amount: String(entry.amount) }));
    try {
      await store.write(JSON.stringify({ version: VERSION, stopped: stop, frozen: state.frozen, blocked: state.blocked, entries }));
    } catch (cause) {
      throw new Pq402AgentError("policy_unavailable", { cause });
    }
    savedStops = seen;
    known = true;
    stopped = stop || stops !== seen;
    frozen = state.frozen;
  }

  /** For what a person calls. The text of a refused payment would be wrong there. */
  const orSay = (message: string) => (error: Pq402AgentError): never => {
    throw new Pq402AgentError(error.code, { cause: error.cause, message });
  };

  function emit(event: PolicyEvent): void {
    // Also catches the rejection of an async function.
    new Promise<void>((resolve) => resolve(onEvent?.(event))).catch(() => undefined);
  }

  const emitBlocked = (reason: PolicyBlock, payment: PolicyPayment) => emit({ type: "blocked", reason, payment: { ...payment, amount: String(payment.amount) } });

  function halted(): "policy_stopped" | "policy_frozen" | "policy_expired" | null {
    if (stopped) return "policy_stopped";
    if (frozen) return "policy_frozen";
    return expiry !== null && Date.now() >= expiry ? "policy_expired" : null;
  }

  function used({ entries }: State, network: Network, asset: string, seller: string | null): bigint {
    const counted = entries.filter((entry) => entry.network === network && entry.asset === asset && (seller === null || entry.seller === seller));
    return counted.reduce((sum, { amount }) => sum + amount, 0n);
  }

  const sellerLimits = (network: Network, seller: string) => rules[network].sellers.get(seller) ?? rules[network].everySeller;

  function overLimit(state: State, { network, asset, seller, amount }: PolicyPayment): Pq402AgentError | null {
    const day = rules[network].day.get(asset);
    const own = sellerLimits(network, seller).get(asset);
    // Otherwise a seller could ask for the asset that the owner forgot.
    if (hasLimits && day === undefined && own === undefined) {
      return new Pq402AgentError("over_day_limit", { message: `The spending policy has no limit for ${asset} on ${network === "test" ? "the test network" : "Mainnet"}, so it refuses it. ${REFUSED}` });
    }
    if (day !== undefined && used(state, network, asset, null) + amount > day) return new Pq402AgentError("over_day_limit");
    return own !== undefined && used(state, network, asset, seller) + amount > own ? new Pq402AgentError("over_seller_limit") : null;
  }

  /** Counts a blocked payment, and returns whether that froze the policy. */
  async function count(state: State): Promise<boolean> {
    if (halted()) return false;
    state.blocked += 1;
    state.frozen = freezeAfter !== null && state.blocked >= freezeAfter;
    await save(state);
    return state.frozen;
  }

  return {
    async reserve({ seller, network, asset, amount }) {
      const payment = { seller, network, asset, amount };
      const id = String(crypto.getRandomValues(new BigUint64Array(1))[0]);
      let froze = false;
      let reservedAt = 0;
      await inTurn(async () => {
        const state = await load();
        if (!isPayment(payment)) throw new Pq402AgentError("policy_unavailable", { cause: new Error("The payment is not valid") });
        const halt = halted();
        if (halt) throw new Pq402AgentError(halt);
        const over = overLimit(state, payment);
        if (over) {
          froze = await count(state);
          throw over;
        }
        if (state.entries.length >= MAX_ENTRIES) state.entries = mergeClosest(state.entries, open);
        reservedAt = Date.now();
        state.entries.push({ id, at: reservedAt, sent: false, ...payment });
        await save(state);
        open.set(id, reservedAt);
      }).catch((error: Pq402AgentError) => {
        emitBlocked(error.code as PolicyBlock, payment);
        if (froze) emit({ type: "frozen" });
        throw error;
      });

      let released = false;
      /** Does nothing the second time, unless the first couldn't be saved. */
      const close = (edit: (state: State) => void) =>
        inTurn(async () => {
          if (!open.has(id)) return;
          const state = await load();
          edit(state);
          await save(state);
          open.delete(id);
        });
      return {
        confirm() {
          const at = open.get(id);
          const reason = halted() ?? (released || at === undefined || Date.now() - Math.min(at, reservedAt) >= DAY_MS ? "policy_unavailable" : null);
          if (reason) {
            emitBlocked(reason, payment);
            throw new Pq402AgentError(reason);
          }
          // The 24 hours start when the payment leaves, not before a long review.
          open.set(id, Math.max(at!, Date.now()));
        },
        release() {
          released = true;
          return close((state) => (state.entries = state.entries.filter((entry) => entry.id !== id)));
        },
        sent: () =>
          close((state) => {
            state.blocked = 0;
            for (const entry of state.entries) if (entry.id === id) entry.sent = true;
          }),
      };
    },
    async refused({ seller, network, asset, amount }, reason) {
      const payment = { seller, network, asset, amount };
      const counted = inTurn(async () => count(await load()));
      const froze = await counted.catch(() => false);
      emitBlocked(reason, payment);
      if (froze) emit({ type: "frozen" });
      await counted;
    },
    async stop() {
      const changed = !stopped;
      stopped = true;
      stops += 1;
      if (changed) emit({ type: "stopped" });
      await inTurn(async () => save(await load())).catch(orSay("Payments are stopped in this process, but the stop couldn't be saved, so a restart would end it. Fix the store, then call stop() again."));
    },
    async resume() {
      const seen = stops;
      await inTurn(async () => {
        const state = await load();
        const changed = stopped || frozen;
        // A stop that came later wins.
        if (stops !== seen) return;
        await save({ ...state, frozen: false, blocked: 0 }, true);
        if (changed && !stopped) emit({ type: "resumed" });
      }).catch(orSay("The spending policy couldn't be resumed, because its store failed. Fix the store, then call resume() again."));
    },
    async status() {
      const state = await inTurn(load).catch(orSay("The spending policy's status can't be read, because its store failed. Payments are refused until the store works."));
      const limits = (["test", "mainnet"] as const).flatMap((network) => {
        const paid = state.entries.filter((entry) => entry.network === network).map((entry) => entry.seller);
        return [null, ...new Set([...rules[network].sellers.keys(), ...paid])].flatMap((seller) =>
          [...(seller === null ? rules[network].day : sellerLimits(network, seller))].map(([asset, limit]) => {
            const sum = used(state, network, asset, seller);
            return { network, asset, seller, limit: String(limit), used: String(sum), remaining: String(sum < limit ? limit - sum : 0n) };
          }),
        );
      });
      const states = { policy_stopped: "stopped", policy_frozen: "frozen", policy_expired: "expired" } as const;
      const halt = halted();
      return { state: halt ? states[halt] : "active", expiresAt: expiry === null ? null : new Date(expiry).toISOString(), blocked: state.blocked, freezeAfter, limits };
    },
  };
}
