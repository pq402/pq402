import type { Verdict } from '@/lib/exposure';
import { site } from '@/config/site';

/** Words for one wallet's report. The page, the social card and the post use the same titles, so they can't disagree. */
export const verdictTitles: Record<Verdict, string> = {
  exposed: 'Public key exposed',
  unused: 'Not on-chain yet',
  no_key: 'No private key',
  not_wallet: 'Not a wallet',
  unconfirmed: 'Not confirmed',
};

/** Each line on the card has to be true of every address that gets that verdict. */
export const cardLines: Record<Verdict, [string, string]> = {
  exposed: ['Mainnet shows this wallet’s Ed25519 key.', 'A long-term risk, not a compromise.'],
  unused: ['Mainnet has no record of this address.', 'First use will show its Ed25519 key.'],
  no_key: ['Not an Ed25519 public key.', 'Only a program can control it.'],
  not_wallet: ['Not an ordinary wallet, so a', 'wallet report doesn’t apply.'],
  unconfirmed: ['Mainnet couldn’t be read just now.', 'Open the link to check again.'],
};

const posts: Record<Verdict, string> = {
  exposed: 'This Solana wallet’s Ed25519 public key is visible on Mainnet, as it is for almost every Solana wallet. That’s a long-term quantum risk, not a sign of compromise. Check any address with @pq402dev:',
  unused: 'Mainnet has no record of this Solana address yet. Its first transaction will show its Ed25519 public key. Check any address with @pq402dev:',
  no_key: 'This Solana address isn’t an Ed25519 public key, so it has no private key to work out. Only a program can control it. Check any address with @pq402dev:',
  not_wallet: 'This Solana address isn’t an ordinary wallet. See what Mainnet shows about any address with @pq402dev:',
  unconfirmed: 'Is a Solana wallet’s Ed25519 public key visible on Mainnet? Check any address with @pq402dev:',
};

export const shortAddress = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
export const reportPath = (address: string) => `/check?${new URLSearchParams({ wallet: address })}`;
export const cardPath = (address: string) => `/api/og/check?${new URLSearchParams({ wallet: address })}`;

/** The text never holds an address, a balance or a count. The link holds the address, because it opens the report. */
export const sharePost = (address: string, verdict: Verdict) =>
  `https://x.com/intent/tweet?${new URLSearchParams({ text: posts[verdict], url: site.url + reportPath(address) })}`;
