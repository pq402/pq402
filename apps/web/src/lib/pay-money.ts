import { NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, type CheckoutAsset, type CheckoutNetwork } from '@pq402xyz/sdk';

const DECIMALS: Record<CheckoutAsset, number> = { SOL: 9, USDC: 6 };
export const isAmount = (value: unknown): value is string => typeof value === 'string' && /^\d{1,40}$/.test(value);

/** The smallest unit as an exact decimal, with no separators: what a spreadsheet reads as a number. */
export function plainAmount(amount: string, asset: CheckoutAsset): string {
  const decimals = DECIMALS[asset];
  if (!isAmount(amount) || decimals === undefined) return amount;
  const digits = BigInt(amount).toString().padStart(decimals + 1, '0');
  return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`.replace(/\.?0+$/, '');
}

/** For people: 1,250.00 USDC, or 0.0021 Test SOL on Edgenet. Nothing is rounded. */
export function money(amount: string, asset: CheckoutAsset, network: CheckoutNetwork): string {
  const [whole = '0', part = ''] = plainAmount(amount, asset).split('.');
  const decimals = asset === 'USDC' ? part.padEnd(2, '0') : part;
  return `${whole.replace(/\B(?=(\d{3})+$)/g, ',')}${decimals && `.${decimals}`} ${network === NETWORK_EDGENET_PQ ? 'Test ' : ''}${asset}`;
}

export const networkLabel = (network: string) =>
  network === NETWORK_EDGENET_PQ ? 'Solana Edgenet · Test SOL' : network === NETWORK_MAINNET_BRIDGE ? 'Solana Mainnet Bridge' : network;
export const isMainnet = (network: string) => network === NETWORK_MAINNET_BRIDGE;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** The same words on the server and in every browser. */
export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${two(date.getUTCHours())}:${two(date.getUTCMinutes())} UTC`;
}

export const shorten = (text: string, ends = 6) => (text.length > ends * 2 + 1 ? `${text.slice(0, ends)}…${text.slice(-ends)}` : text);

/** Null if the text isn't a transaction of that network, so nothing odd ends up in a link. */
export function transactionLink(transaction: string, network: string): string | null {
  if (network === NETWORK_EDGENET_PQ) return /^[0-9a-f]{64}$/.test(transaction) ? `/inspector?tx=${transaction}` : null;
  if (network === NETWORK_MAINNET_BRIDGE) return /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(transaction) ? `https://solscan.io/tx/${transaction}` : null;
  return null;
}
