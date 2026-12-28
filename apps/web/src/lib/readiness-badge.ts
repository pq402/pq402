import type { Latest } from './readiness';

const LABEL = 'Solana 3.0 Readiness';
const FONT = 'Geist,Helvetica Neue,Helvetica,Arial,sans-serif';

/** What the badge says. Null means that the repository was never scanned. */
export const badgeText = (latest: Pick<Latest, 'score'> | null) => (latest === null ? 'not scanned' : latest.score === null ? 'no Solana code' : `${latest.score}/100`);

/** A flat two-part badge in the site's colors. It holds only fixed words and a number, never a repository's name. */
export function readinessBadge(latest: Pick<Latest, 'score'> | null): string {
  const text = badgeText(latest);
  const known = latest !== null && latest.score !== null;
  const left = 146, label = left - 20, value = Math.round(text.length * 6.4), right = value + 20, width = left + right;
  // textLength keeps the words inside their boxes, whichever font a reader has.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="24" viewBox="0 0 ${width} 24" role="img" aria-label="${LABEL}: ${text}"><title>${LABEL}: ${text}</title>`
    + `<path fill="#EBEBEB" d="M0 0h${left}v24H0z"/><path fill="${known ? '#C2310B' : '#5C5C5C'}" d="M${left} 0h${right}v24H${left}z"/>`
    + `<g font-family="${FONT}" font-size="12"><text x="10" y="16" fill="#393838" textLength="${label}" lengthAdjust="spacingAndGlyphs">${LABEL}</text>`
    + `<text x="${left + 10}" y="16" fill="#FFFFFF" font-weight="500" textLength="${value}" lengthAdjust="spacingAndGlyphs">${text}</text></g></svg>`;
}
