import type { Metadata } from 'next';
import { createElement as h, type ReactElement } from 'react';
import { site } from '@/config/site';
import { cardLines, shortAddress, verdictTitles } from '@/content/check';
import { keyArt, mark } from './check-card';
import { lookupExposure } from './check-lookup';
import { parseAddress, type Exposure } from './exposure';
import { pageMetadata, reportMetadata } from './metadata';

/** Everything behind a shared report, /check/<address>, apart from the page itself. Plain createElement, so tests can load it. */

/** Page parameters arrive percent-encoded. An address never needs encoding, so a malformed escape is just an invalid address. */
export function addressFromPath(value: string): string | null {
  try { return parseAddress(decodeURIComponent(value)); } catch { return null; }
}

export function sharedReportMetadata(value: string): Metadata {
  const address = addressFromPath(value);
  return address ? reportMetadata(address) : { ...pageMetadata('check'), robots: { index: false } };
}

/** Crawlers give up after a few seconds, and drawing takes some of that. History is only worth a shorter wait. */
export const LOOKUP_MS = 3_500, HISTORY_MS = 2_500;

/** Null once the time is up. The timer never outlives the race. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, ms)); })]);
  } finally { clearTimeout(timer); }
}

/** Refused, failed and unconfirmed lookups all reject, so none of them can pass for a result. */
async function confirmed(address: string, history: boolean): Promise<Exposure> {
  const result = await lookupExposure(address, history);
  if (!('verdict' in result) || result.verdict === 'unconfirmed') throw new Error('Not confirmed');
  return result;
}

/** The account settles most addresses quickly. Its history, asked for at the same time, adds the counts if it arrives soon enough. */
export async function lookupForCard(address: string): Promise<Exposure | null> {
  const started = Date.now();
  const quick = confirmed(address, false), full = confirmed(address, true);
  const first = await within(Promise.any([quick, full]).catch(() => null), LOOKUP_MS);
  if (!first || first.chain?.history) return first;
  return (await within(full.catch(() => null), HISTORY_MS - (Date.now() - started))) ?? first;
}

/** Context below the verdict, never its cause. A sample without a signature proves nothing, so then it says nothing. */
export function cardFacts({ verdict, chain }: Exposure): string[] {
  const history = chain?.history;
  if (!history) return [];
  const { transactions, capped, signed } = history;
  const count = transactions === 0 ? 'No transactions found' : `${transactions.toLocaleString('en-US')}${capped ? '+' : ''} transaction${transactions === 1 && !capped ? '' : 's'}`;
  const signing = verdict !== 'exposed' || transactions === 0 || signed === null ? [] : [signed ? 'Has signed' : 'No signature found'];
  return [count, ...signing];
}

const OBSIDIAN = '#07070a', QUIET = '#a9a8b8', LINE = '#24232f';

/** Without an address it invites a check. Without a result it says "Not confirmed". The balance is never shown. */
export function reportCard(address: string | null, result: Exposure | null): ReactElement {
  const verdict = result?.verdict ?? 'unconfirmed';
  const title = address ? verdictTitles[verdict] : 'Check an address';
  const lines = address ? cardLines[verdict] : ['See whether Mainnet shows', 'its Ed25519 public key.'];
  const facts = result ? cardFacts(result) : [];
  const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } as const;
  return h('div', { style: { width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '52px 64px 44px', background: OBSIDIAN, color: '#fff', fontFamily: 'Geist', letterSpacing: '-0.02em' } },
    h('div', { style: row },
      h('div', { style: { display: 'flex', alignItems: 'center', fontFamily: 'Host Grotesk', fontWeight: 700, fontSize: 42, letterSpacing: '-0.01em' } },
        h('img', { src: mark, width: 46, height: 46, style: { marginRight: 14 } }), site.name),
      h('div', { style: { display: 'flex', fontSize: 26, color: QUIET } }, 'Quantum exposure report')),
    h('div', { style: row },
      h('div', { style: { display: 'flex', flexDirection: 'column', width: 690 } },
        h('div', { style: { display: 'flex', fontFamily: 'Geist Mono', fontSize: 34, letterSpacing: 0, color: QUIET } }, address ? shortAddress(address) : 'Solana Mainnet'),
        h('div', { style: { display: 'flex', marginTop: 18, fontFamily: 'Host Grotesk', fontWeight: 300, fontSize: 84, lineHeight: 1, letterSpacing: '-0.04em', whiteSpace: 'nowrap' } }, title),
        h('div', { style: { display: 'flex', flexDirection: 'column', marginTop: 26, fontSize: 31, lineHeight: 1.3, color: QUIET } },
          ...lines.map((line) => h('div', { key: line, style: { display: 'flex' } }, line))),
        facts.length > 0 && h('div', { style: { display: 'flex', marginTop: 28, fontSize: 28 } },
          ...facts.map((fact, i) => h('div', { key: fact, style: { display: 'flex', ...(i > 0 && { marginLeft: 24, paddingLeft: 24, borderLeft: `2px solid ${LINE}` }) } }, fact)))),
      h('img', { src: keyArt(verdict), width: 336, height: 336 })),
    h('div', { style: { ...row, paddingTop: 26, borderTop: `2px solid ${LINE}`, fontSize: 26 } },
      h('div', { style: { display: 'flex' } }, `${site.domain}/check`),
      h('div', { style: { display: 'flex', color: QUIET } }, result ? `Checked ${result.checkedAt.slice(0, 16).replace('T', ' ')} UTC` : address ? 'Solana Mainnet' : 'Read-only')));
}
