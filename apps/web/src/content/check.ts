import type { Chain, Exposure, Verdict } from '@/lib/exposure';
import { gradeOf, RUBRIC } from '@/lib/risk-grade';
import type { SolPrice } from '@/lib/sol-price';
import { site } from '@/config/site';

export const READ_ONLY = 'Read-only · No signature';
export const SCORE = 'Quantum Risk Score';
/** The limit of an A: it describes an address that Mainnet hasn’t seen, and never a safe one. */
export const NOT_SAFETY = 'An A lasts until the first transaction.';

/** Words for one wallet's report. The page, the social card and the post use the same titles, so they can't disagree. */
export const verdictTitles: Record<Verdict, string> = {
  exposed: 'Public key exposed',
  unused: 'Not on-chain yet',
  no_key: 'No secret key',
  not_wallet: 'Not a wallet',
  unconfirmed: 'Not confirmed',
};

/** Each line on the card has to be true of every address that gets that verdict. */
export const cardLines: Record<Verdict, [string, string]> = {
  exposed: ['Mainnet shows this wallet’s Ed25519 key.', 'This is a long-term quantum risk.'],
  unused: ['Mainnet has no record of this address.', 'Its first use will make the key public.'],
  no_key: ['Not an Ed25519 public key.', 'Only a program can control it.'],
  not_wallet: ['The score covers ordinary wallets.', 'Open the link to see what this address is.'],
  unconfirmed: ['Mainnet couldn’t be read just now.', 'Open the link to check again.'],
};

/**
 * The posts explain the score but never state the letter: it stands for a range of balances, and it can change after the post is sent.
 * Addresses that can't be graded don't mention a score at all.
 */
const posts: Record<Verdict, string> = {
  exposed: 'This Solana wallet’s Ed25519 public key is visible on Mainnet, like almost every other wallet’s. It’s a long-term quantum risk and doesn’t mean the wallet is compromised. Get a Quantum Risk Score, A to F, for any wallet with @usepqpay:',
  unused: 'Mainnet has no record of this Solana address yet. Its first transaction will show its Ed25519 public key. Get a Quantum Risk Score, A to F, for any wallet with @usepqpay:',
  no_key: 'This Solana address isn’t an Ed25519 public key, so it has no secret key to recover. Only a program can control it. Check any address with @usepqpay:',
  not_wallet: 'This Solana address isn’t an ordinary wallet. See what Mainnet shows about any address with @usepqpay:',
  unconfirmed: 'Is a Solana wallet’s Ed25519 public key visible on Mainnet? Check any address with @usepqpay:',
};

export const shortAddress = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
export const reportPath = (address: string) => `/check/${address}`;
export const cardPath = (address: string) => `${reportPath(address)}/opengraph-image`;

/** The text never holds an address, a balance or a count. The link holds the address, because it opens the report. */
export const sharePost = (address: string, verdict: Verdict) =>
  `https://x.com/intent/tweet?${new URLSearchParams({ text: posts[verdict], url: site.url + reportPath(address) })}`;

/**
 * SOL, cut rather than rounded, so a balance just under a grade's limit never reads as if it had reached it.
 * A balance too small to show is never written as 0.
 */
export function formatSol(lamports: number): string {
  if (lamports > 0 && lamports < 1e5) return '<0.0001';
  const value = lamports < 1e12 ? Math.floor(lamports / 1e5) / 1e4 : Math.floor(lamports / 1e7) / 100;
  return value.toLocaleString('en-US', { maximumFractionDigits: 4 });
}
/** Every lamport, or the shorter form for the few balances too large for JSON to carry exactly. */
export function exactSol(lamports: number): string {
  if (!Number.isSafeInteger(lamports)) return formatSol(lamports);
  const rest = String(lamports % 1e9).padStart(9, '0').replace(/0+$/, '');
  return Math.floor(lamports / 1e9).toLocaleString('en-US') + (rest && `.${rest}`);
}

const PRICE_FRESH_MS = 600_000;
const dollars = (value: number, digits: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
/** Null without a price, without SOL, or when the price and the balance were read more than ten minutes apart. */
export function usdEstimate(lamports: number, price: SolPrice | null, checkedAt: string): { value: string; source: string } | null {
  if (!price || lamports <= 0 || Math.abs(Date.parse(checkedAt) - Date.parse(price.at)) > PRICE_FRESH_MS) return null;
  const value = (lamports / 1e9) * price.usd;
  return {
    value: value < 0.01 ? 'Less than $0.01' : `About ${dollars(value, value < 1000 ? 2 : 0)}`,
    source: `Estimate at ${dollars(price.usd, 2)} per SOL, Coinbase spot price, ${price.at.slice(11, 16)} UTC`,
  };
}

/**
 * The page shows a quick answer, then a fuller one with history. The second only adds to the first: the verdict and
 * balance already on screen stay, so the grade can't change because two reads a moment apart disagreed.
 */
export function withHistory(quick: Exposure | null, full: Exposure): Exposure {
  if (!quick?.chain) return full;
  if (!full.chain || full.verdict !== quick.verdict) return quick;
  const backupKey = quick.backupKey === 'unread' ? full.backupKey : quick.backupKey;
  if (full.chain.lamports === quick.chain.lamports && full.chain.kind === quick.chain.kind) return full;
  return { ...quick, backupKey, chain: { ...quick.chain, history: full.chain.history } };
}

/** Why there is no letter. Null when there is one. */
export function notGraded(result: Exposure): string | null {
  if (gradeOf(result)) return null;
  switch (result.verdict) {
    case 'no_key': return 'Only a program can control this address, so there is no wallet key to grade.';
    case 'not_wallet': return `This address is a ${result.chain?.kind ?? 'different kind of account'}. The score covers ordinary wallets.`;
    case 'exposed': return 'The key is public, but the SOL balance couldn’t be read, and the grade depends on it.';
    default: return 'Mainnet’s record of this address couldn’t be read. Check again in a minute to get a grade.';
  }
}

const accounts: Record<Chain['kind'], string> = {
  wallet: 'A plain account. Only a program can sign for it.', none: 'Mainnet has no account at this address now.', program: 'A program.', 'token account': 'A token account.',
  'token mint': 'A token mint.', 'stake account': 'A stake account.', 'program account': 'An account that belongs to a program.',
};
/** The breakdown: each fact the grade used, then the rule it matched. */
export function reasons(result: Exposure): [term: string, detail: string][] {
  const { verdict, chain } = result, grade = gradeOf(result);
  const rows: [string, string][] = [];
  if (verdict === 'exposed') rows.push(['Public key', `Public. Mainnet has ${chain?.kind === 'wallet' ? 'an account at this address' : 'transactions that name this address'}, and the address is the key.`]);
  if (verdict === 'unused') rows.push(['Public key', 'Not public yet. Mainnet has no account and no transactions for this address. Its first transaction, sent or received, will publish the key.']);
  if (verdict === 'no_key') rows.push(['Public key', 'None. This address isn’t an Ed25519 public key.']);
  if (verdict === 'unconfirmed') rows.push(['Public key', 'Not confirmed. The address is an Ed25519 public key, but its record couldn’t be read.']);
  if (chain && (verdict === 'no_key' || verdict === 'not_wallet')) rows.push(['Account', accounts[chain.kind]]);
  if (verdict !== 'unused') rows.push(['SOL held', chain ? `${exactSol(chain.lamports)} SOL` : 'Couldn’t be read.']);
  rows.push(['Result', grade ? `Grade ${grade}. ${RUBRIC.find((step) => step.grade === grade)!.rule}.` : `Not graded. ${notGraded(result)}`]);
  return rows;
}

export const REGISTRY = 'https://github.com/solana-program/pq-key-registry';
/** Each has to say what a backup key doesn't do yet, so that nobody reads "registered" as protected. */
export const backupKeys: Record<NonNullable<Exposure['backupKey']>, { title: string; body: string }> = {
  registered: { title: 'Backup keys registered', body: 'Solana’s registry has a record of post-quantum backup keys for this wallet. They can’t sign Mainnet transactions today, so the key above is still the one that controls the funds, and the grade stays the same.' },
  none: { title: 'No backup keys registered', body: 'Solana’s registry has no record for this wallet. Registering keeps your address the same and takes a small refundable deposit.' },
  unread: { title: 'Couldn’t be read', body: 'Solana’s registry didn’t give a clear answer for this wallet. Check again in a minute.' },
  not_open: { title: 'Solana’s registry isn’t open yet', body: 'Solana is building a registry where a wallet can record post-quantum backup keys and keep its address. It isn’t on Mainnet yet, so there’s nothing to register today.' },
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function formatDay(iso: string): string {
  const date = new Date(iso);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}
/** How long before the check, in whole units, so it reads the same however long the page stays open. */
export function formatAge(iso: string, checkedAt: string): string {
  const hours = Math.max(0, Date.parse(checkedAt) - Date.parse(iso)) / 3_600_000, days = hours / 24;
  if (hours < 1) return 'Under an hour ago';
  const [count, unit] = hours < 48 ? [hours, 'hour'] : days < 90 ? [days, 'day'] : days < 730 ? [days / 30.44, 'month'] : [days / 365.25, 'year'];
  const whole = Math.floor(count);
  return `${whole} ${unit}${whole === 1 ? '' : 's'} ago`;
}
