import type { Facilitator } from "@pq402xyz/sdk";
import { demoPriceLamports } from "./facilitator";
import { paidEndpoints, type PaidInput } from "./paid-endpoints";

/** What the paid demo calls itself, here and in its own 402 answer. */
export const DEMO_DESCRIPTION = "PQ402 Edgenet demo resource";
/** When the entries below last changed. Update it with them. */
const LAST_UPDATED = "2026-12-26T00:00:00.000Z";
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
export function discoverResources(facilitator: Facilitator, query: URLSearchParams, supported = facilitator.getSupported()): Discovery {
  const { origin, apiBase, kinds } = supported;
  const { feePayer, signatureScheme, transactionVersion } = kinds[0]!.extra as Record<string, unknown>;
  const entry = (resource: string, amount: string, description: string, docs: string, input?: PaidInput | null) => ({
    resource,
    type: "http",
    x402Version: 2,
    accepts: [
      {
        scheme: "exact",
        network: facilitator.network,
        amount,
        asset: "SOL",
        payTo: facilitator.payTo,
        maxTimeoutSeconds: 60,
        extra: { asset: "SOL", feePayer, transactionVersion, signatureScheme },
      },
    ],
    lastUpdated: LAST_UPDATED,
    extensions: {
      pq402: {
        description,
        facilitatorUrl: apiBase,
        // A payment is too large for a header, so it goes in the body of a POST.
        methods: { price: "GET", pay: "POST" },
        testnet: true,
        receiptScheme: "ml-dsa-65",
        docs: `${origin}${docs}`,
        ...(input && { input: { field: input.field, required: input.required, description: input.description } }),
      },
    },
  });
  const all = [
    entry(`${apiBase}/demo/protected`, demoPriceLamports(), DEMO_DESCRIPTION, "/docs#agents"),
    ...paidEndpoints.map((paid) => entry(new URL(paid.path, apiBase).href, paid.lamports, paid.name, "/directory", paid.input)),
  ];

  const wants = (name: string, ...values: string[]) => !query.get(name) || values.includes(query.get(name)!);
  const matches = all.filter(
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
