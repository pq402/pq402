import type { PillText } from '@/components/TokenPill';
import { footer, groups, pages, type NavGroup, type NavLink } from './site-map';

/**
 * The token's own pages and links. They stay hidden until its address is set: see config/token.ts.
 * They live apart from site-map.ts because the browser's scripts load that file on every page. Import this one on the server only.
 */
export const tokenPages = {
  token: { path: '/token', title: '$PQPAY', description: 'The official page for the $PQPAY token address. Until an address appears here, there isn’t one.' },
  network: { path: '/network', title: '$PQPAY utility and treasury', description: 'Planned $PQPAY holder tiers, the intended creator fee allocation, and the public treasury wallet.' },
  buybacks: { path: '/buybacks', title: 'Buybacks and burns', description: 'What the public $PQPAY reserve wallet has received, bought back and burned, read from finalized Solana Mainnet transactions.' },
} as const;
export const allPages = { ...pages, ...tokenPages };
export type AnyPageKey = keyof typeof allPages;
export const isTokenPage = (key: AnyPageKey): key is keyof typeof tokenPages => key in tokenPages;

const link = (label: string, href: string): NavLink => ({ label, href });
const addToNetwork = (list: NavGroup[], add: (links: NavLink[]) => NavLink[]) => list.map((g) => (g.title === 'Network' ? { ...g, links: add(g.links) } : g));

/** The phone menu at launch. It leads with the token page, because the bar has no room for the pill on a phone. */
export const launchMenu = (): NavGroup[] => addToNetwork(groups, (links) => [
  link('$PQPAY', '/token'), link('$PQPAY utility', '/network'), link('Treasury', '/network#treasury'), link('Creator fee allocation', '/network#fees'), link('Buybacks & burns', '/buybacks'), ...links,
]);

/** The footer's columns, with one more for the token only when `token` is true. */
export const footerColumns = (token: boolean): NavGroup[] => (token ? [...footer, { ...footer[0]!, title: '$PQPAY', links: [
  link('Contract Address', '/token'), link('Holder Tiers', '/network#tiers'), link('Creator Fees', '/network#fees'), link('Treasury', '/network#treasury'), link('Buybacks', '/buybacks'), link('Reserve Wallet', '/buybacks#reserve'),
] }] : footer);

/** What the pill in the bar says. Passed to it from the layout, so the browser gets these words only after launch. */
export const pillText = (address: string): PillText => ({
  page: tokenPages.token.path, name: '$PQPAY', copy: `Copy the $PQPAY contract address, ${address}`, market: '$PQPAY on pump.fun (opens in a new tab)', marketTitle: 'View on pump.fun',
  open: 'Open address', copied: 'Copied', done: 'Contract address copied in full.', failed: 'Your browser blocked the copy. Open the token page to select the address.',
});
