import type { Metadata } from 'next';
import { site } from '@/config/site';
import { cardPath, reportPath, shortAddress } from '@/content/check';
import { pages, type PageKey } from '@/content/site-map';

/** The home page's tags, and the defaults for the rest. Its card comes from app/opengraph-image.png and twitter-image.png. */
export const rootMetadata: Metadata = {
  metadataBase: new URL(site.url),
  title: site.title,
  description: site.description,
  alternates: { canonical: '/' },
  openGraph: { type: 'website', url: '/', siteName: site.name, title: site.title, description: site.description },
  twitter: { card: 'summary_large_image', site: '@pq402dev', title: site.title, description: site.description },
};

/** Social cards, drawn by scripts/build-og.mjs. It also writes the hashes, so a changed card gets a new URL. */
export const cards = {
  home: { url: '/og/home.png?v=ad97ea8e', alt: 'Quantum-ready HTTP 402. Post-quantum payment rails and checkout links for AI agents on Solana. A running hare carrying a coin, drawn in dots.' },
  check: { url: '/og/check.png?v=dff49eab', alt: 'Your wallet’s quantum risk score. Graded A to F, with no wallet connection. An open eye, drawn in dots.' },
  docs: { url: '/og/docs.png?v=1dc5ba2c', alt: 'Build post-quantum payments. Docs for @pq402xyz/sdk: checkout, paywalls and agents. A plug about to meet its socket, drawn in dots.' },
  quantum: { url: '/og/quantum.png?v=b3fadaa0', alt: 'Why Solana needs new signatures. What a quantum computer could do to Ed25519, and what resists it. A six-sided padlock, drawn in dots.' },
} as const;

/** Every page not named here shows the home card. */
const cardFor: Partial<Record<PageKey, keyof typeof cards>> = { check: 'check', docs: 'docs', quantum: 'quantum' };
/** Named here because a page's own openGraph block replaces the root one, image included. */
const image = (key: PageKey) => [{ ...cards[cardFor[key] ?? 'home'], width: 2400, height: 1260, type: 'image/png' }];

/** No canonical: the one from the root layout would point every missing page at the home page. */
export const notFoundMetadata: Metadata = { title: `Page not found | ${site.name}`, alternates: { canonical: null } };

export function pageMetadata(key: PageKey): Metadata {
  const page = pages[key];
  const title = `${page.title} | ${site.name}`;
  return {
    title,
    description: page.description,
    alternates: { canonical: page.path },
    openGraph: { type: 'website', url: page.path, siteName: site.name, title, description: page.description, images: image(key) },
    twitter: { card: 'summary_large_image', site: '@pq402dev', title, description: page.description, images: image(key) },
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
    twitter: { card: 'summary', site: '@pq402dev', title, description, images: [] },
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
    twitter: { card: 'summary_large_image', site: '@pq402dev', title, description, images },
  };
}
