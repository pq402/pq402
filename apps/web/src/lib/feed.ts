import { after } from "next/server";
import {
  base58Decode, base64ToBytes, NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE,
  type FacilitatorRequest, type SettleResult,
} from "@pq402xyz/sdk";
import { redis, redisConfig } from "./redis";

const KEY = "pq402:feed:v1";
export const FEED_SIZE = 25;
const SCHEMES = { [NETWORK_EDGENET_PQ]: "ML-DSA-44 · TxV2 0x82", [NETWORK_MAINNET_BRIDGE]: "ML-DSA-65 Bridge" } as const;

/** Public facts only: no payer, recipient, amount, resource or receipt. */
export interface FeedItem {
  /** The BLAKE3 transaction ID on Edgenet, or the Mainnet signature. */
  id: string;
  mode: keyof typeof SCHEMES;
  scheme: string;
  /** Size of the serialized transaction. Null for Bridge Mode, where the buyer sends the transaction. */
  bytes: number | null;
  asset: "SOL" | "USDC";
  /** Where to check it: the inspector for Edgenet, Solana Explorer for Mainnet. */
  link: string;
  settledAt: string;
}
/** `available` is false when the store can't be read, so an outage never looks like "nothing has settled". */
export interface Feed { ok: true; available: boolean; count: number; items: FeedItem[] }

function isSignature(text: string): boolean {
  try { return text.length <= 88 && base58Decode(text).length === 64; } catch { return false; }
}

/** Builds an entry from known fields, and returns null for anything that isn't a settlement. */
function toItem(from: { id?: unknown; mode?: unknown; bytes?: unknown; asset?: unknown; settledAt?: unknown }): FeedItem | null {
  const { id, mode, bytes, asset, settledAt } = from;
  if (typeof id !== "string" || typeof settledAt !== "string" || (asset !== "SOL" && asset !== "USDC")) return null;
  const time = new Date(settledAt);
  if (Number.isNaN(time.getTime()) || time.toISOString() !== settledAt) return null;
  if (mode === NETWORK_EDGENET_PQ && /^[0-9a-f]{64}$/.test(id) && Number.isInteger(bytes) && Number(bytes) > 0) {
    return { id, mode, scheme: SCHEMES[mode], bytes: Number(bytes), asset, link: `/inspector?tx=${id}`, settledAt };
  }
  if (mode === NETWORK_MAINNET_BRIDGE && isSignature(id)) {
    return { id, mode, scheme: SCHEMES[mode], bytes: null, asset, link: `https://explorer.solana.com/tx/${id}`, settledAt };
  }
  return null;
}

/** The entry for a settlement, or null when it failed. */
export function feedItem(request: FacilitatorRequest, result: SettleResult): FeedItem | null {
  if (!result.success || !result.receipt) return null;
  const { asset, settledAt } = result.receipt.fields;
  // The facilitator fills in its own signature, which doesn't change the length.
  const bytes = result.network === NETWORK_EDGENET_PQ ? base64ToBytes((request.paymentPayload.payload as { transaction: string }).transaction).length : null;
  return toItem({ id: result.transaction, mode: result.network, bytes, asset, settledAt });
}

/** Adds a settlement once the response is sent. It can't fail or slow down a payment. */
export async function recordSettlement(request: FacilitatorRequest, result: SettleResult): Promise<void> {
  try {
    const item = redisConfig() && feedItem(request, result);
    if (!item) return;
    const { id, mode, bytes, asset, settledAt } = item;
    const save = async () => {
      try {
        await redis(["LPUSH", KEY, JSON.stringify({ id, mode, bytes, asset, settledAt })]);
        await redis(["LTRIM", KEY, "0", String(FEED_SIZE - 1)]);
      } catch { console.warn("[pq402] A settlement could not be added to the public feed."); }
    };
    // Keeps a serverless instance alive until the write is done. Outside a request it runs now.
    try { after(save); } catch { await save(); }
  } catch { /* The payment settled, and that is what matters. */ }
}

export async function readFeed(): Promise<Feed> {
  try {
    const list = await redis(["LRANGE", KEY, "0", String(FEED_SIZE - 1)]);
    if (!Array.isArray(list)) return { ok: true, available: false, count: 0, items: [] };
    const items = list.flatMap((text) => {
      try { return toItem(JSON.parse(String(text)) as object) ?? []; } catch { return []; }
    });
    return { ok: true, available: true, count: items.length, items };
  } catch {
    return { ok: true, available: false, count: 0, items: [] };
  }
}
