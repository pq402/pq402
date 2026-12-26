import { shared } from './check-cache';

/** A rough USD value for the SOL a wallet holds. Server only. */
export type SolPrice = { usd: number; /** When this server read it. */ at: string };

/** One fixed public address, asked without a key and without anything about the wallet or the visitor. */
export const PRICE_URL = 'https://api.coinbase.com/v2/prices/SOL-USD/spot';
export const PRICE_TIMEOUT_MS = 1_500, PRICE_KEEP_MS = 60_000, PRICE_RETRY_MS = 15_000;
/** Far wider than any price SOL has had. Outside it, the answer is more likely broken than true. */
const MIN = 1, MAX = 100_000;

let saved: { price: SolPrice | null; until: number } | null = null;

/** Never rejects. Null means the estimate is left out. A failure is remembered briefly, so an outage isn't asked about on every page. */
export const solPrice = shared(async (): Promise<SolPrice | null> => {
  if (saved && Date.now() < saved.until) return saved.price;
  const price = await read().catch(() => null);
  saved = { price, until: Date.now() + (price ? PRICE_KEEP_MS : PRICE_RETRY_MS) };
  return price;
});

async function read(): Promise<SolPrice | null> {
  const response = await fetch(PRICE_URL, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(PRICE_TIMEOUT_MS), headers: { accept: 'application/json' } });
  if (response.status !== 200) return null;
  const usd = parsePrice(await response.text());
  return usd === null ? null : { usd, at: new Date().toISOString() };
}

export function parsePrice(text: string): number | null {
  if (text.length > 1_000) return null;
  try {
    const { data } = JSON.parse(text) as { data?: { amount?: unknown; base?: unknown; currency?: unknown } };
    if (data?.base !== 'SOL' || data.currency !== 'USD') return null;
    if (typeof data.amount !== 'string' || !/^\d{1,6}(\.\d{1,18})?$/.test(data.amount)) return null;
    const usd = Number(data.amount);
    return usd >= MIN && usd <= MAX ? usd : null;
  } catch { return null; }
}

export function resetSolPrice(): void { saved = null; }
