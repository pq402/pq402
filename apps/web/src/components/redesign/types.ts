import type { ReactNode } from 'react';

/** The contract between the homepage's bands, their copy and the dot artwork. */
export type Link = { label: string; href: string };

/** The color behind a band or a card. Every ground sets its own text and dot colors in band.module.css. */
export type Ground = 'pink' | 'ink' | 'orange' | 'light' | 'white' | 'tint';

export type DotArtName =
  | 'hero-flow' | 'hero-flow-phone'
  | 'step-price' | 'step-sign' | 'step-receipt'
  | 'icon-link' | 'icon-paywall' | 'icon-agent' | 'icon-wallet' | 'icon-scan' | 'icon-server'
  | 'lock' | 'key' | 'stamp'
  | 'micro-reserve' | 'micro-verify' | 'micro-limit' | 'micro-encrypt'
  | 'tier-hosted' | 'tier-sdk' | 'tier-self'
  | 'question' | 'hex-lock' | 'not-found' | 'not-found-phone'
  | 'wordmark' | 'wordmark-phone';

export type DotMatrixProps = { art: DotArtName; className?: string };
/** A field of dots that fades with dot size, to fill a band or a frame behind its content. `from` is the side where the dots are largest. */
export type DotFieldProps = { from: 'bottom' | 'right' | 'center'; className?: string };

export type Card = { title: string; body: string };
export type ShowcaseTabId = 'checkout' | 'agent' | 'wallet' | 'scanner';

export type HomeCopy = {
  meta: { title: string; description: string };
  nav: { home: string; open: string; close: string; cta: Link; github: string };
  hero: { title: string; lead: string; primary: Link; secondary: Link; note: string; pill: { title: string; detail: string }; from: string; via: string; to: string; artLabel: string };
  steps: { stackLabel: string; stack: string[]; title: string; lead: string; items: Card[] };
  showcase: {
    title: string; lead: string; label: string;
    tabs: Record<ShowcaseTabId, { tab: string; heading: string; detail: string; action: Link }>;
  };
  capabilities: { title: string; lead: string; items: (Card & Link & { tag: string })[] };
  integrations: { title: string; lead: string; inLabel: string; outLabel: string; center: Card; inputs: Card[]; outputs: Card[]; note: string };
  security: { title: string; lead: string; cards: Card[]; items: Card[]; links: Link[]; action: Link };
  tiers: { title: string; lead: string; items: { name: string; scope: string; price: string; unit: string; points: string[]; action: Link; featured?: boolean }[] };
  faq: { title: string; lead: string; action: Link; items: { question: string; answer: string }[] };
  final: { title: string; lead: string; primary: Link; secondary: Link; checks: string[] };
  footer: { tagline: string; note: string; top: string };
  notFound: { code: string; title: string; lead: string; suggestion: string; links: Link[] };
};

export type BandProps = { children?: ReactNode };
