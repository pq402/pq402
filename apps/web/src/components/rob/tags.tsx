import { site } from '@/config/site';

/** Drawn by scripts/rob-agent/og.mjs, which also writes the hash. */
export const PICTURE = { url: '/og/rob.png?v=5e510e07', width: 2400, height: 1260, type: 'image/png', alt: 'We leaked the keys. Rob this agent. An orange key about to enter a black lock. Solana Devnet, test SOL, unaudited.' };

/** For next/head, with the same tags that privatePageMetadata in lib/metadata.ts gives a page in src/app. Not launched: search engines are told to stay away. */
export function tags(title: string, description: string, picture?: typeof PICTURE) {
  const url = picture && new URL(picture.url, site.url).href;
  const names: [string, string][] = [
    ['viewport', 'width=device-width, initial-scale=1'], ['theme-color', '#ffffff'], ['description', description], ['robots', 'noindex, nofollow'],
    ['twitter:card', picture ? 'summary_large_image' : 'summary'], ['twitter:site', '@usepqpay'], ['twitter:title', title], ['twitter:description', description],
  ];
  const properties: [string, string][] = [['og:title', title], ['og:description', description], ['og:site_name', site.name], ['og:type', 'website']];
  if (picture && url) {
    const { width, height, type, alt } = picture;
    properties.push(['og:image', url], ['og:image:width', String(width)], ['og:image:height', String(height)], ['og:image:alt', alt], ['og:image:type', type]);
    names.push(['twitter:image', url], ['twitter:image:width', String(width)], ['twitter:image:height', String(height)], ['twitter:image:alt', alt], ['twitter:image:type', type]);
  }
  return [
    <title key="title">{title}</title>,
    ...names.map(([name, content]) => <meta key={name} name={name} content={content} />),
    ...properties.map(([property, content]) => <meta key={property} property={property} content={content} />),
    <link key="manifest" rel="manifest" href="/manifest.webmanifest" />,
    <link key="ico" rel="icon" href="/favicon.ico" sizes="48x48" type="image/x-icon" />,
    <link key="svg" rel="icon" href="/icon.svg" sizes="any" type="image/svg+xml" />,
    <link key="apple" rel="apple-touch-icon" href="/apple-icon.png" sizes="180x180" type="image/png" />,
  ];
}
