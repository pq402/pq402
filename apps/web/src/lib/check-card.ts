import type { Verdict } from './exposure';

/** The artwork on the social card for a shared report. report-card.ts lays it out. */
export const ORANGE = '#ff4b1f';
const MARK = 'M392 257H632a95 95 0 0 1 95 95V540a95 95 0 0 1-95 95H406V750a17 17 0 0 1-17 17H314a17 17 0 0 1-17-17V352a95 95 0 0 1 95-95ZM452.5 351.5a48 48 0 0 0-48 48V492.5a48 48 0 0 0 48 48H570a48 48 0 0 0 48-48V399.5a48 48 0 0 0-48-48Z';
/** A fixed pattern: SHA-256 of "pq402.com/check", as on the page's own card. The real key would spell out the address the card shortens. */
const PATTERN = [...'32cc2cd7db99b2038fbaf025f94ef31cc6473364455ffd928b91f1161701dc23'].map((c) => parseInt(c, 16).toString(2).padStart(4, '0')).join('');

const svg = (viewBox: string, body: string) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`).toString('base64')}`;
export const mark = svg('152 152 720 720', `<rect x="152" y="152" width="720" height="720" rx="160" fill="#fef6f0"/><path fill="#1b181e" fill-rule="evenodd" d="${MARK}"/>`);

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
  return svg('0 0 384 384', `<path fill="${ORANGE}" d="${solid}"/><path fill="none" stroke="${ORANGE}" stroke-width="1.5" d="${lines}"/><path fill="#5d545c" d="${dots}"/>`);
}
