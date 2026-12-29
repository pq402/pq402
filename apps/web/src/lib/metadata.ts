import type { Metadata } from 'next';
import { site } from '@/config/site';
import { tokenShown } from '@/config/token';
import { cardPath, reportPath, shortAddress } from '@/content/check';
import { pages } from '@/content/site-map';
import { allPages, isTokenPage, type AnyPageKey } from '@/content/token-pages';

/** Each card as a short MP4 that loops, for apps that play one in a link preview, such as Messages. The rest show the still card. `pnpm og video` draws them. */
const videos = {
  home: '/og/home.mp4?v=4858b4cb',
  agent: '/og/agent.mp4?v=7c250565',
  check: '/og/check.mp4?v=a1a7f54d',
  docs: '/og/docs.mp4?v=889cbeae',
  quantum: '/og/quantum.mp4?v=298f1cbd',
  challenges: '/og/challenges.mp4?v=72209c50',
} as const;
/** Full addresses: Next adds the site's to a relative image, but not to a video. */
const video = (card: keyof typeof videos) => [{ url: new URL(videos[card], site.url).href, width: 1200, height: 630, type: 'video/mp4' }];

/** The home page's tags, and the defaults for the rest. Its card comes from app/opengraph-image.png and twitter-image.png. */
export const rootMetadata: Metadata = {
  metadataBase: new URL(site.url),
  title: site.title,
  description: site.description,
  alternates: { canonical: '/' },
  openGraph: { type: 'website', url: '/', siteName: site.name, title: site.title, description: site.description, videos: video('home') },
  twitter: { card: 'summary_large_image', site: '@usepqpay', title: site.title, description: site.description },
};

/** Social cards, drawn by scripts/build-og.mjs. It also writes the hashes, so a changed card gets a new URL. */
export const cards = {
  home: { url: '/og/home.png?v=50d3d28a', alt: 'Post-quantum payments for AI agents. A wallet, a spending limit and a way to pay on Solana. A running hare carrying a coin, drawn in dots.' },
  agent: { url: '/og/agent.png?v=470f5df1', alt: 'Watch an agent pay. Each square is one byte of a post-quantum signature. A real ML-DSA-65 signature drawn as rows of colored squares.' },
  check: { url: '/og/check.png?v=dff49eab', alt: 'Your wallet’s quantum risk score. Graded A to F, with no wallet connection. An open eye, drawn in dots.' },
  docs: { url: '/og/docs.png?v=1dc5ba2c', alt: 'Build post-quantum payments. Docs for @pq402xyz/sdk: checkout, paywalls and agents. A plug about to meet its socket, drawn in dots.' },
  quantum: { url: '/og/quantum.png?v=b3fadaa0', alt: 'Why Solana needs new signatures. What a quantum computer could do to Ed25519, and what resists it. A six-sided padlock, drawn in dots.' },
  challenges: { url: '/og/challenges.png?v=f1e382eb', alt: 'Ten quantum challenges passed. Our results in Solana’s Quantum Readiness Challenges. A flag on its pole, drawn in dots.' },
} as const;

/** For the pages that are hidden until launch. */
export const tokenCards = {
  token: { url: '/og/token.png?v=588e64cb', alt: 'One page for the $PQPAY address. If it isn’t on pq402.com/token, it isn’t ours. A running hare carrying a coin, drawn in dots.' },
  network: { url: '/og/network.png?v=7bafeb46', alt: '$PQPAY utility and treasury. Planned holder tiers, drawn in dots as open stacks of 1, 5 and 10 million, and where creator fees are meant to go.' },
} as const;
const allCards = { ...cards, ...tokenCards };

/** Buybacks come out of the fee allocation, so they share the network card. Every page not named here shows the home card. */
const cardFor: Partial<Record<AnyPageKey, keyof typeof allCards>> = { token: 'token', network: 'network', buybacks: 'network', agent: 'agent', check: 'check', docs: 'docs', quantum: 'quantum', challenges: 'challenges' };
/** Named here because a page's own openGraph block replaces the root one, image included. */
const image = (key: AnyPageKey) => [{ ...allCards[cardFor[key] ?? 'home'], width: 2400, height: 1260, type: 'image/png' }];

/** No canonical: the one from the root layout would point every missing page at the home page. */
export const notFoundMetadata: Metadata = { title: `Page not found | ${site.name}`, alternates: { canonical: null } };

export function pageMetadata(key: AnyPageKey): Metadata {
  // A hidden page answers 404, so its tags must not describe it either.
  if (isTokenPage(key) && !tokenShown()) return notFoundMetadata;
  const page = allPages[key], card = cardFor[key] ?? 'home';
  const title = `${page.title} | ${site.name}`;
  return {
    title,
    description: page.description,
    alternates: { canonical: page.path },
    openGraph: { type: 'website', url: page.path, siteName: site.name, title, description: page.description, images: image(key), ...(card in videos && { videos: video(card as keyof typeof videos) }) },
    twitter: { card: 'summary_large_image', site: '@usepqpay', title, description: page.description, images: image(key) },
  };
}

/**
 * A checkout or a receipt. It has its own title, because the root one is about Edgenet and these can be about Mainnet.
 * No picture for the same reason. Neither page is for search engines.
 */
export function privatePageMetadata(title: string, description: string): Metadata {
  return {
    title: { absolute: title },
    description,
    robots: { index: false, follow: false },
    alternates: { canonical: null },
    openGraph: { type: 'website', siteName: site.name, title, description, images: [] },
    twitter: { card: 'summary', site: '@usepqpay', title, description, images: [] },
  };
}

/**
 * A shared report, /check/<address>, with a card drawn for that address. It states no result, because it isn't looked up here.
 * The card is named outright: a page's own `images` replace the tags Next would add for opengraph-image.ts, so both tags hold one plain URL.
 * Search engines are asked not to index these pages, so an address someone shares isn't found by searching for it.
 */
export function reportMetadata(address: string): Metadata {
  const title = `Quantum risk score for ${shortAddress(address)} | ${site.name}`;
  const description = 'An A to F grade from two facts: whether Mainnet shows this address’s Ed25519 key, and how much SOL it holds. Read-only, with no wallet connection.';
  const images = [{ url: cardPath(address), width: 1200, height: 630, type: 'image/png', alt: `Quantum risk score for ${shortAddress(address)}, from ${site.domain}/check.` }];
  return {
    title,
    description,
    robots: { index: false },
    alternates: { canonical: pages.check.path },
    openGraph: { type: 'website', url: reportPath(address), siteName: site.name, title, description, images },
    twitter: { card: 'summary_large_image', site: '@usepqpay', title, description, images },
  };
}
