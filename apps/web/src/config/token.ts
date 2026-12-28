import { base58Decode } from '@pq402xyz/sdk';

/**
 * Token launch slot. While NEXT_PUBLIC_PQ402_CA is empty, nothing on the site mentions the token:
 * /token, /network and /buybacks answer 404, and the menus, footer, terms and sitemap leave it out.
 *
 * At launch, set these in Vercel (Production) and redeploy:
 *   NEXT_PUBLIC_PQ402_CA         the token's contract address. It brings all of that back
 *   NEXT_PUBLIC_PQ402_PUMP_URL   optional, for example https://pump.fun/coin/<address>
 *   NEXT_PUBLIC_PQ402_TREASURY   optional, the public treasury wallet
 *   NEXT_PUBLIC_PQ402_RESERVE    optional, the public buyback reserve wallet
 * Older names still work when these are empty: NEXT_PUBLIC_PQ402_TOKEN_CA, PQ402_TOKEN_CA, PQ402_PUMPFUN_URL,
 * NEXT_PUBLIC_PQ402_TREASURY_ADDRESS and NEXT_PUBLIC_PQ402_RESERVE_ADDRESS.
 *
 * A malformed address or a link to any other site is ignored rather than published.
 */
export function tokenConfig(env: Record<string, string | undefined> = process.env): { address: string | null; pumpUrl: string | null } {
  const address = validAddress(env.NEXT_PUBLIC_PQ402_CA?.trim() || env.NEXT_PUBLIC_PQ402_TOKEN_CA?.trim() || env.PQ402_TOKEN_CA?.trim());
  return { address, pumpUrl: address ? validPumpUrl(env.NEXT_PUBLIC_PQ402_PUMP_URL?.trim() || env.PQ402_PUMPFUN_URL?.trim(), address) : null };
}

/** Whether the site shows anything about the token. */
export const tokenShown = () => tokenConfig().address !== null;

/** Qavvi's Launchpad ends every mint it makes with its own name, and sets aside a tenth of the creator fees. */
export const launchedWithQavvi = (address: string) => address.endsWith('Qavvi');

/** Pages about the token that exist for any address, so they need no setting of their own. */
export function explorerLinks(address: string): { label: string; href: string }[] {
  return [
    { label: 'DexScreener', href: `https://dexscreener.com/solana/${address}` },
    { label: 'Solscan', href: `https://solscan.io/token/${address}` },
  ];
}

/** Public Mainnet wallets for /network and /buybacks. Empty until launch; a malformed address is ignored. */
export function walletConfig(env: Record<string, string | undefined> = process.env): { treasury: string | null; reserve: string | null } {
  return { treasury: validAddress(env.NEXT_PUBLIC_PQ402_TREASURY?.trim() || env.NEXT_PUBLIC_PQ402_TREASURY_ADDRESS?.trim()), reserve: validAddress(env.NEXT_PUBLIC_PQ402_RESERVE?.trim() || env.NEXT_PUBLIC_PQ402_RESERVE_ADDRESS?.trim()) };
}

function validAddress(value?: string): string | null {
  if (!value) return null;
  try { return base58Decode(value).length === 32 ? value : null; } catch { return null; }
}

/** The link must be on pump.fun and must point at the published address. */
function validPumpUrl(value: string | undefined, address: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const host = url.hostname === 'pump.fun' || url.hostname === 'www.pump.fun';
    return url.protocol === 'https:' && host && url.pathname.split('/').includes(address) ? url.href : null;
  } catch { return null; }
}
