import type { Facilitator } from "@pq402xyz/sdk";
import { demoPriceLamports } from "./facilitator";

/** What the paid demo calls itself, here and in its own 402 answer. */
export const DEMO_DESCRIPTION = "PQ402 Edgenet demo resource";
/** When the entry below last changed. Update it with the entry. */
const LAST_UPDATED = "2026-12-25T00:00:00.000Z";
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export interface Discovery {
  x402Version: number;
  items: object[];
  pagination: { limit: number; offset: number; total: number };
  facilitator: { url: string; kinds: ReturnType<Facilitator["getSupported"]>["kinds"] };
}

/**
 * Every 402-gated resource that pq402.com serves, in the shape of x402 v2 section 8 (`GET /discovery/resources`).
 * Bridge Mode has no demo, because it would cost real money, so it appears only among the facilitator's kinds.
 */
export function discoverResources(facilitator: Facilitator, query: URLSearchParams): Discovery {
  const { apiBase, kinds } = facilitator.getSupported();
  const { feePayer, signatureScheme, transactionVersion } = kinds[0]!.extra as Record<string, unknown>;
  const demo = {
    resource: `${apiBase}/demo/protected`,
    type: "http",
    x402Version: 2,
    accepts: [
      {
        scheme: "exact",
        network: facilitator.network,
        amount: demoPriceLamports(),
        asset: "SOL",
        payTo: facilitator.payTo,
        maxTimeoutSeconds: 60,
        extra: { asset: "SOL", feePayer, transactionVersion, signatureScheme },
      },
    ],
    lastUpdated: LAST_UPDATED,
    extensions: {
      pq402: {
        description: DEMO_DESCRIPTION,
        facilitatorUrl: apiBase,
        // A payment is too large for a header, so it goes in the body of a POST.
        methods: { price: "GET", pay: "POST" },
        testnet: true,
        receiptScheme: "ml-dsa-65",
        docs: "https://pq402.com/docs#agents",
      },
    },
  };

  const wants = (name: string, ...values: string[]) => !query.get(name) || values.includes(query.get(name)!);
  const matches = [demo].filter(
    (item) =>
      wants("type", item.type) &&
      wants("extensions", ...Object.keys(item.extensions)) &&
      item.accepts.some((a) => wants("payTo", a.payTo) && wants("scheme", a.scheme) && wants("network", a.network)),
  );
  const limit = Math.min(MAX_LIMIT, Math.max(1, wholeNumber(query.get("limit"), DEFAULT_LIMIT)));
  const offset = wholeNumber(query.get("offset"), 0);
  return {
    x402Version: 2,
    items: matches.slice(offset, offset + limit),
    pagination: { limit, offset, total: matches.length },
    facilitator: { url: apiBase, kinds },
  };
}

const wholeNumber = (value: string | null, fallback: number) => (value && /^\d{1,9}$/.test(value) ? Number(value) : fallback);
