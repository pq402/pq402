import { createFacilitator, MainnetRpc, MemoryPaymentStore, RedisRestPaymentStore, type Facilitator, type PaymentStore } from "@pq402xyz/sdk";
import { recordSettlement } from "./feed";

const globalState = globalThis as typeof globalThis & { __pq402Facilitator?: Facilitator; __pq402Payments?: PaymentStore };

/** Vercel runs several instances, so production needs a store they all share. */
function sharedPaymentStore(): PaymentStore | undefined {
  const url = process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.KV_REST_API_TOKEN?.trim() || process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (url && token) return new RedisRestPaymentStore({ url, token });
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

export function getFacilitator(): Facilitator {
  if (!globalState.__pq402Facilitator) {
    const store = sharedPaymentStore();
    const mainnetUrl = process.env.PQ402_MAINNET_RPC_URL?.trim();
    // Real money needs a record of used payments that every server shares, and an RPC server of our own choice.
    const mainnetRpc = store && mainnetUrl ? new MainnetRpc({ url: mainnetUrl, timeoutMs: 5_000 }) : undefined;
    const payments = (globalState.__pq402Payments = store ?? new MemoryPaymentStore());
    const facilitator = createFacilitator({ store: payments, mainnetRpc });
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
