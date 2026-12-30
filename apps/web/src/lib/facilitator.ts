import { after } from "next/server";
import { createFacilitator, MainnetRpc, MemoryPaymentStore, RedisRestPaymentStore, type ExactSettler, type Facilitator, type FacilitatorOptions, type PaymentStore, type ReviewSponsorOptions, type SettlementStore } from "@pq402xyz/sdk";
import { recordSettlement } from "./feed";
import { PAY_KEEP } from "./pay-rules";
import { publicOrigin } from "./public-origin";
import { standardExactSettings, standardExactSettler } from "./standard-exact";

const globalState = globalThis as typeof globalThis & { __pq402Facilitator?: Facilitator; __pq402Payments?: PaymentStore };

/** A QR code accepts a Mainnet transfer for longer than the facilitator itself does, so its record of used ones has to last longer too. */
class SharedPaymentStore extends RedisRestPaymentStore {
  override claim(id: string, ttlSeconds: number, holder?: string): Promise<boolean> {
    return super.claim(id, this.lifetime(id, ttlSeconds), holder);
  }
  /** A settlement's record lasts as long as its claim: while a repeat is refused, the receipt can still be found. */
  override replaceRecord(id: string, from: string | null, to: string | null, ttlSeconds: number): Promise<boolean> {
    return super.replaceRecord(id, from, to, this.lifetime(id, ttlSeconds));
  }
  private lifetime(id: string, ttlSeconds: number): number {
    return id.startsWith("mainnet:") ? Math.max(ttlSeconds, PAY_KEEP.mainnetClaim) : ttlSeconds;
  }
}

/** Vercel runs several instances, so production needs a store they all share. */
function sharedPaymentStore(): SettlementStore | undefined {
  const url = process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.KV_REST_API_TOKEN?.trim() || process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (url && token) return new SharedPaymentStore({ url, token });
  if (process.env.VERCEL) {
    console.warn("[pq402] No shared payment store is configured; simultaneous reuse across instances is not blocked.");
  }
  return undefined;
}

export type ReplayProtection = { store: "redis" | "memory"; ready: boolean };
const PROBE_CACHE_MS = 15_000;
let probe: { at: number; result: Promise<ReplayProtection> } | null = null;

/**
 * Makes the same reservation a payment makes, under a throwaway id that expires in seconds.
 * Reports only the kind of store and whether it answered, never its address or credentials.
 * Cached, so a public endpoint cannot be used to run up store traffic.
 */
export function getReplayProtection(): Promise<ReplayProtection> {
  if (probe && Date.now() - probe.at < PROBE_CACHE_MS) return probe.result;
  const store = sharedPaymentStore();
  const result: Promise<ReplayProtection> = store
    ? store.claim(`probe:${crypto.randomUUID()}`, 10).then((ready) => ({ store: "redis" as const, ready }), () => ({ store: "redis" as const, ready: false }))
    : Promise.resolve({ store: "memory", ready: true });
  probe = { at: Date.now(), result };
  return result;
}

/** Off unless both are set. The balance is in the token's smallest unit. */
export function reviewSponsor(env: Record<string, string | undefined> = process.env): ReviewSponsorOptions | undefined {
  const mint = env.PQ402_QAVVI_SPONSOR_MINT?.trim();
  const minBalance = env.PQ402_QAVVI_SPONSOR_MIN_BALANCE?.trim();
  if (!mint && !minBalance) return undefined;
  if (!mint || !minBalance) throw new Error("PQ402_QAVVI_SPONSOR_MINT and PQ402_QAVVI_SPONSOR_MIN_BALANCE only work together");
  if (!/^[1-9][0-9]{0,19}$/.test(minBalance)) throw new Error("PQ402_QAVVI_SPONSOR_MIN_BALANCE must be a whole number above zero");
  return { mint, minBalance: BigInt(minBalance) };
}

/** A mistake in the optional sponsor settings turns that hook off. It must never stop payments. */
function facilitatorWith(options: FacilitatorOptions): Facilitator {
  try {
    return createFacilitator({ ...options, reviewSponsor: reviewSponsor() });
  } catch (error) {
    // Without it. Anything else that is wrong throws again here.
    const facilitator = createFacilitator(options);
    console.error(`[pq402] The review sponsor hook is off: ${(error as Error).message}`);
    return facilitator;
  }
}

/** Standard x402 payments, whose network fees this server pays. A mistake in the settings turns only them off. */
function standardExact(store: SettlementStore, shared: boolean): ExactSettler | undefined {
  try {
    const settings = standardExactSettings();
    return settings && standardExactSettler(settings, store, shared);
  } catch (error) {
    console.error(`[pq402] Standard x402 payments are off: ${(error as Error).message}`);
    return undefined;
  }
}

export function getFacilitator(): Facilitator {
  if (!globalState.__pq402Facilitator) {
    const store = sharedPaymentStore();
    const mainnetUrl = process.env.PQ402_MAINNET_RPC_URL?.trim();
    // Real money needs a record of used payments that every server shares, and an RPC server of our own choice.
    const mainnetRpc = store && mainnetUrl ? new MainnetRpc({ url: mainnetUrl, timeoutMs: 5_000 }) : undefined;
    const origin = publicOrigin();
    const payments = store ?? new MemoryPaymentStore();
    globalState.__pq402Payments = payments;
    const facilitator = facilitatorWith({ store: payments, mainnetRpc, exact: standardExact(payments, store !== undefined), ...(origin !== null && { apiBase: `${origin}/api/v1` }) });
    // Every route settles through this one method, so the public feed misses nothing and holds only real settlements.
    const settle = facilitator.settle.bind(facilitator);
    facilitator.settle = async (request) => {
      const result = await settle(request);
      await recordSettlement(request, result);
      return result;
    };
    globalState.__pq402Facilitator = facilitator;
  }
  return globalState.__pq402Facilitator;
}

const READY_WAIT_MS = 1_000;
/** Whether standard payments could be settled when that was last known. */
const lastReady = new WeakMap<ExactSettler, boolean>();

async function askReady(exact: ExactSettler): Promise<boolean> {
  const isReady = await exact.isReady();
  if (!isReady && lastReady.get(exact) !== false) console.error(`[pq402] Standard x402 payments aren't offered for now: their RPC server or the payment store gives no answer, or the fee payer ${exact.feePayer} has too little SOL`);
  lastReady.set(exact, isReady);
  return isReady;
}

/** Waits a moment for the answer. If it takes longer, this returns the last one, and "no" before there was one. */
async function isReadyNow(exact: ExactSettler): Promise<boolean> {
  const asked = askReady(exact);
  // Keeps a serverless instance alive until the answer is there for the next request. Outside a request, it comes anyway.
  try { after(() => asked); } catch { /* Not in a request. */ }
  let timer!: ReturnType<typeof setTimeout>;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(lastReady.get(exact) ?? false), READY_WAIT_MS)));
  try {
    return await Promise.race([asked, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Without standard x402 payments while their RPC server doesn't answer or their fee payer is out of SOL. A seller elsewhere would
 * otherwise go on to offer them, and buyers would sign payments that can't settle.
 */
export async function getSupportedNow(): Promise<ReturnType<Facilitator["getSupported"]>> {
  const facilitator = getFacilitator();
  const supported = facilitator.getSupported();
  const { exact } = facilitator;
  if (!exact || (await isReadyNow(exact))) return supported;
  return {
    ...supported,
    kinds: supported.kinds.filter(({ network }) => network !== exact.network),
    signers: Object.fromEntries(Object.entries(supported.signers).filter(([network]) => network !== exact.network)),
  };
}

/**
 * Marks an Edgenet payment as used without settling it, so no route here will co-sign it. A fresh payment needs a new ID.
 * If the store is down this does nothing, but then nothing settles either.
 */
export async function neverSettle(transaction: string): Promise<void> {
  getFacilitator();
  await globalState.__pq402Payments!.claim(transaction, 86_400).catch(() => false);
}

/** The record of used payments that the facilitator reads. A session reserves its deposit here, so no other route can settle it. */
export function paymentStore(): PaymentStore {
  getFacilitator();
  return globalState.__pq402Payments!;
}

export function demoPriceLamports(): string {
  return process.env.PQ402_DEMO_PRICE_LAMPORTS?.trim() || "1000";
}
