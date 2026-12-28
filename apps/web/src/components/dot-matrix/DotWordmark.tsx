import { wordmark, wordmarkPhone } from './art/wordmark';
import css from './dot-matrix.module.css';
import { dotPaths, type Matrix, width } from './matrix';

const Word = ({ rows, className }: { rows: Matrix; className?: string }) => (
  <svg className={className} viewBox={`0 0 ${width(rows) * 10} ${rows.length * 10}`} fill="none" stroke="var(--pq-orange)" strokeWidth={8.2} strokeLinecap="round">
    {dotPaths(rows).map(([ink, d]) => <path key={ink} d={d} />)}
  </svg>
);

/** PQ402 from edge to edge of its box, in dots: 140 across, or 73 on a phone. Decoration, so the name must also be on the page as text. */
export function DotWordmark({ className = '' }: { className?: string }) {
  return (
    <div className={`${css.wordmark} ${className}`} aria-hidden>
      <Word rows={wordmark} className={css.desktop} />
      <Word rows={wordmarkPhone} className={css.phone} />
    </div>
  );
}
