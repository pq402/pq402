import type { Metadata } from 'next';
import { createElement as h, type ReactElement } from 'react';
import { site } from '@/config/site';
import { cardLines, formatSol, NOT_SAFETY, READ_ONLY, SCORE, shortAddress, verdictTitles, withHistory } from '@/content/check';
import { keyArt, mark, VIOLET } from './check-card';
import { lookupExposure } from './check-lookup';
import { parseAddress, type Exposure } from './exposure';
import { pageMetadata, reportMetadata } from './metadata';
import { gradeOf } from './risk-grade';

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
  const later = await within(full.catch(() => null), HISTORY_MS - (Date.now() - started));
  return later ? withHistory(first, later) : first;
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

/** The balance on the card. Null when there is nothing to say: no result, or an address Mainnet has never seen. */
export function cardBalance({ verdict, chain }: Exposure): { label: string; value: string } | null {
  if (verdict === 'unused' || verdict === 'unconfirmed') return null;
  return { label: verdict === 'exposed' ? 'SOL on this exposed key' : 'SOL held by this address', value: chain ? `${formatSol(chain.lamports)} SOL` : 'Couldn’t be read' };
}

const ART = 336, CELL = ART / 16, HOLE = CELL * 10;
/** The key's pattern with the grade in the middle. The hole hides whole squares, so none is cut in half. */
function gradeTile(address: string | null, result: Exposure | null): ReactElement {
  const grade = result && gradeOf(result);
  const inside = !address ? ['A to F'] : grade ? [] : ['Not', 'graded'];
  return h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center' } },
    h('div', { style: { display: 'flex', position: 'relative', width: ART, height: ART } },
      h('img', { src: keyArt(result?.verdict ?? 'unconfirmed'), width: ART, height: ART }),
      h('div', { style: { position: 'absolute', left: (ART - HOLE) / 2, top: (ART - HOLE) / 2, width: HOLE, height: HOLE, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: OBSIDIAN, fontFamily: 'Host Grotesk', letterSpacing: '-0.03em' } },
        grade && h('div', { style: { display: 'flex', fontWeight: 700, fontSize: 210, lineHeight: 1 } }, grade),
        ...inside.map((line) => h('div', { key: line, style: { display: 'flex', fontWeight: 300, fontSize: 50, lineHeight: 1.1 } }, line)))),
    h('div', { style: { display: 'flex', marginTop: 18, fontSize: 26, color: QUIET } }, SCORE));
}

/** Without an address it invites a check. Without a result it says "Not confirmed" and shows no grade. The dollar value is never shown. */
export function reportCard(address: string | null, result: Exposure | null): ReactElement {
  const verdict = result?.verdict ?? 'unconfirmed';
  const title = address ? verdictTitles[verdict] : 'Check an address';
  const lines = address ? cardLines[verdict] : ['See whether Mainnet shows', 'its Ed25519 public key.'];
  const facts = result ? cardFacts(result) : [], balance = result && cardBalance(result);
  const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } as const;
  return h('div', { style: { width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '44px 64px 38px', background: OBSIDIAN, color: '#fff', fontFamily: 'Geist', letterSpacing: '-0.02em' } },
    h('div', { style: row },
      h('div', { style: { display: 'flex', alignItems: 'center', fontFamily: 'Host Grotesk', fontWeight: 700, fontSize: 42, letterSpacing: '-0.01em' } },
        h('img', { src: mark, width: 46, height: 46, style: { marginRight: 14 } }), site.name),
      h('div', { style: { display: 'flex', fontSize: 26 } }, READ_ONLY)),
    h('div', { style: row },
      h('div', { style: { display: 'flex', flexDirection: 'column', width: 700 } },
        h('div', { style: { display: 'flex', fontFamily: 'Geist Mono', fontSize: 34, letterSpacing: 0, color: QUIET } }, address ? shortAddress(address) : 'Solana Mainnet'),
        h('div', { style: { display: 'flex', marginTop: 12, fontFamily: 'Host Grotesk', fontWeight: 300, fontSize: 80, lineHeight: 1, letterSpacing: '-0.04em', whiteSpace: 'nowrap' } }, title),
        h('div', { style: { display: 'flex', flexDirection: 'column', marginTop: 18, fontSize: 29, lineHeight: 1.3, color: QUIET } },
          ...lines.map((line) => h('div', { key: line, style: { display: 'flex' } }, line))),
        balance && h('div', { style: { display: 'flex', flexDirection: 'column', marginTop: 26, paddingLeft: 22, borderLeft: `4px solid ${VIOLET}` } },
          h('div', { style: { display: 'flex', fontSize: 26, color: QUIET } }, balance.label),
          h('div', { style: { display: 'flex', marginTop: 4, fontFamily: 'Host Grotesk', fontWeight: 300, fontSize: 60, lineHeight: 1.1, letterSpacing: '-0.03em', whiteSpace: 'nowrap' } }, balance.value)),
        result?.verdict === 'unused' && h('div', { style: { display: 'flex', marginTop: 26, padding: '8px 0 8px 22px', borderLeft: `4px solid ${VIOLET}`, fontSize: 32 } }, NOT_SAFETY)),
      gradeTile(address, result)),
    h('div', { style: { ...row, paddingTop: 22, borderTop: `2px solid ${LINE}`, fontSize: 22, whiteSpace: 'nowrap' } },
      h('div', { style: { display: 'flex' } }, `${site.domain}/check`, ...facts.map((fact) => h('div', { key: fact, style: { display: 'flex', marginLeft: 20, paddingLeft: 20, borderLeft: `2px solid ${LINE}`, color: QUIET } }, fact))),
      h('div', { style: { display: 'flex', color: QUIET } }, result ? `Checked ${result.checkedAt.slice(0, 16).replace('T', ' ')} UTC` : 'Solana Mainnet')));
}
