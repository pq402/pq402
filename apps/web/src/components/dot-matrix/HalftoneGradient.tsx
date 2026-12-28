import { useId } from 'react';
import css from './dot-matrix.module.css';

export type HalftoneProps = {
  /**
   * Where the dots are largest. `bottom` fills the width. `right` starts at the middle of the box and dies away again above its last
   * rows. `edges` also grows downward, but keeps to whole dots at both sides, for the mat around the app window.
   */
  direction?: 'bottom' | 'right' | 'edges';
  color?: string;
  /** Height of the field in px. For `right`, the distance over which the dots grow. */
  size?: number;
  pitch?: number;
  /** The largest radius, in px: .41 of the pitch, or .3 for `right`. */
  max?: number;
  /** Rows at the very bottom in --pq-deep. Three for `bottom`, otherwise none. */
  deep?: number;
  className?: string;
};

const HALF = 240; // Dots on each side of the middle: 5,280px at pitch 11.
const TALL = 200; // Rows in a `right` field.
const TAIL = 12; // Rows over which a `right` field ends.
const round = (n: number) => +n.toFixed(2);

/**
 * Round dots on one grid that grow from nothing. The grid is fixed to the middle and the bottom of its box, at whole pixels, so a
 * DotArt of the same pitch lines up with it dot for dot when it has an even number of columns, is centered (or a whole number of
 * pitches from the middle) and stands a whole number of pitches above the bottom.
 */
export function HalftoneGradient({ direction = 'bottom', color = 'var(--pq-orange)', size = 400, pitch = 11, max = pitch * (direction === 'right' ? 0.3 : 0.41), deep = direction === 'bottom' ? 3 : 0, className = '' }: HalftoneProps) {
  const id = useId(), n = Math.max(1, Math.round(size / pitch)), half = HALF * pitch, c = pitch / 2;
  // Dots reach full size early and stay there, so most of the field is one even slab of color.
  const full = { bottom: 0.27, edges: 0.75, right: 1 }[direction];
  const grow = (i: number, steps: number, share = full) => max * Math.min(1, 0.15 + (0.85 * i) / (steps * share - 1));
  const url = (name: string) => `url(#${id}${name})`;

  if (direction !== 'right') return (
    <div className={`${css.field} ${className}`} aria-hidden>
      <div className={css.whole} style={direction === 'edges' ? { width: `round(down, 100%, ${2 * pitch}px)` } : undefined}>
        <svg className={css.grid} width={2 * half} height={n * pitch} style={{ marginLeft: -half }}>
          <pattern id={id} patternUnits="userSpaceOnUse" width={pitch} height={n * pitch}>
            {Array.from({ length: n }, (_, i) => <circle key={i} cx={c} cy={(i + 0.5) * pitch} r={round(grow(i, n))} fill={i >= n - deep ? 'var(--pq-deep)' : color} />)}
          </pattern>
          <rect width="100%" height="100%" fill={url('')} />
        </svg>
      </div>
    </div>
  );

  // Rows are all alike down to the tail, where each dot takes the smaller of its two sizes.
  const body = (TALL - TAIL) * pitch, tail = (j: number) => grow(TAIL - 1 - j, TAIL, 1), corner = new Map<number, string>();
  for (let j = 0; j < TAIL; j++) for (let i = 0; i < n; i++) {
    const r = Math.round(Math.min(grow(i, n), tail(j)) * 5) / 5;
    if (r) corner.set(r, `${corner.get(r) ?? ''}M${(i + 0.5) * pitch} ${body + (j + 0.5) * pitch}h.01`);
  }
  return (
    <div className={`${css.field} ${className}`} aria-hidden>
      {/* A whole number of rows, so none is cut at the top. */}
      <div className={css.whole} style={{ height: `round(down, 100%, ${pitch}px)` }}>
        <svg className={css.grid} width={half} height={TALL * pitch} fill="none">
          <pattern id={`${id}a`} patternUnits="userSpaceOnUse" width={n * pitch} height={pitch}>
            {Array.from({ length: n }, (_, i) => <circle key={i} cx={(i + 0.5) * pitch} cy={c} r={round(grow(i, n))} fill={color} />)}
          </pattern>
          <pattern id={`${id}b`} patternUnits="userSpaceOnUse" x={n * pitch} width={pitch} height={pitch}><circle cx={c} cy={c} r={max} fill={color} /></pattern>
          <pattern id={`${id}c`} patternUnits="userSpaceOnUse" x={n * pitch} y={body} width={pitch} height={TAIL * pitch}>
            {Array.from({ length: TAIL }, (_, j) => <circle key={j} cx={c} cy={(j + 0.5) * pitch} r={round(tail(j))} fill={color} />)}
          </pattern>
          <rect width={n * pitch} height={body} fill={url('a')} />
          <rect x={n * pitch} width={half} height={body} fill={url('b')} />
          <rect x={n * pitch} y={body} width={half} height={TAIL * pitch} fill={url('c')} />
          {[...corner].map(([r, d]) => <path key={r} d={d} stroke={color} strokeWidth={2 * r} strokeLinecap="round" />)}
        </svg>
      </div>
    </div>
  );
}
