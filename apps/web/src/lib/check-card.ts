import { createElement as h, type ReactElement } from 'react';
import { site } from '@/config/site';
import { cardLines, shortAddress, verdictTitles } from '@/content/check';
import type { Verdict } from './exposure';

/** The social card for one shared report, for next/og. Plain createElement, so tests can load it. */
export const CARD = { width: 1200, height: 630 } as const;

const OBSIDIAN = '#07070a', VIOLET = '#594ce9', QUIET = '#a9a8b8', LINE = '#24232f';
const MARK = 'M118.5 12.0L224.5 73.0L226.5 106.0L189.5 129.0L180.5 129.0L156.5 113.0L193.5 90.0L121.5 47.0L115.5 48.0L67.5 77.0L114.5 106.0L114.5 140.0L31.5 92.0L30.5 64.0Z M138.5 121.0L226.5 174.0L226.5 210.0L203.5 199.0L129.5 244.0L29.5 184.0L29.5 152.0L67.5 130.0L95.5 148.0L62.5 169.0L126.5 207.0L134.5 207.0L177.5 181.0L138.5 156.0Z';
/** A fixed pattern: SHA-256 of "pq402.com/check", as on the page's own card. The real key would spell out the address the card shortens. */
const PATTERN = [...'32cc2cd7db99b2038fbaf025f94ef31cc6473364455ffd928b91f1161701dc23'].map((c) => parseInt(c, 16).toString(2).padStart(4, '0')).join('');

const svg = (viewBox: string, body: string) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`).toString('base64')}`;
const mark = svg('12 12 232 232', `<path fill="${VIOLET}" fill-rule="evenodd" d="${MARK}"/>`);

/** The same shapes as the report: solid squares can be read, crossed ones are covered, outlines are unconfirmed, dots hold no key. */
export function keyArt(verdict: Verdict): string {
  let solid = '', lines = '', dots = '';
  [...PATTERN].forEach((bit, i) => {
    const x = (i % 16) * 24, y = Math.floor(i / 16) * 24;
    if (verdict === 'unused') lines += `M${x + 3.5} ${y + 3.5}h17v17h-17zM${x + 3.5} ${y + 20.5}l17-17`;
    else if (verdict === 'exposed' && bit === '1') solid += `M${x + 3} ${y + 3}h18v18h-18z`;
    else if (verdict === 'unconfirmed' && bit === '1') lines += `M${x + 3.5} ${y + 3.5}h17v17h-17z`;
    else dots += `M${x + 10} ${y + 10}h4v4h-4z`;
  });
  return svg('0 0 384 384', `<path fill="${VIOLET}" d="${solid}"/><path fill="none" stroke="${VIOLET}" stroke-width="1.5" d="${lines}"/><path fill="#4b4a5c" d="${dots}"/>`);
}

export function checkCard(address: string, verdict: Verdict, checkedAt: string | null): ReactElement {
  const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } as const;
  return h('div', { style: { width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '52px 64px 44px', background: OBSIDIAN, color: '#fff', fontFamily: 'Geist', letterSpacing: '-0.02em' } },
    h('div', { style: row },
      h('div', { style: { display: 'flex', alignItems: 'center', fontFamily: 'Host Grotesk', fontWeight: 700, fontSize: 42, letterSpacing: '-0.01em' } },
        h('img', { src: mark, width: 46, height: 46, style: { marginRight: 14 } }), 'PQ402'),
      h('div', { style: { display: 'flex', fontSize: 26, color: QUIET } }, 'Quantum exposure report')),
    h('div', { style: { ...row } },
      h('div', { style: { display: 'flex', flexDirection: 'column', width: 660 } },
        h('div', { style: { display: 'flex', fontFamily: 'Geist Mono', fontSize: 34, letterSpacing: 0, color: QUIET } }, shortAddress(address)),
        h('div', { style: { display: 'flex', marginTop: 18, fontFamily: 'Host Grotesk', fontWeight: 300, fontSize: 88, lineHeight: 1, letterSpacing: '-0.04em' } }, verdictTitles[verdict]),
        h('div', { style: { display: 'flex', flexDirection: 'column', marginTop: 28, fontSize: 31, lineHeight: 1.3, color: QUIET } },
          ...cardLines[verdict].map((line) => h('div', { key: line, style: { display: 'flex' } }, line)))),
      h('img', { src: keyArt(verdict), width: 352, height: 352 })),
    h('div', { style: { ...row, paddingTop: 26, borderTop: `2px solid ${LINE}`, fontSize: 26 } },
      h('div', { style: { display: 'flex' } }, `${site.domain}/check`),
      h('div', { style: { display: 'flex', color: QUIET } }, checkedAt ? `Checked ${checkedAt.slice(0, 16).replace('T', ' ')} UTC` : 'Solana Mainnet')));
}
