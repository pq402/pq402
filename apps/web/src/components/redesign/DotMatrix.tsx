import type { CSSProperties } from 'react';
import { type DotArt, dotPaths, FADE } from './dots/core';
import { brand } from './dots/brand';
import { objects } from './dots/objects';
import type { DotArtName, DotFieldProps, DotMatrixProps } from './types';
import css from './DotMatrix.module.css';

const arts: Partial<Record<DotArtName, DotArt>> = { ...objects, ...brand };
/** Artworks never change, so each is drawn once. */
const drawn = new WeakMap<DotArt, ReturnType<typeof dotPaths>>();
const paths = (art: DotArt) => drawn.get(art) ?? drawn.set(art, dotPaths(art)).get(art)!;

const Dots = ({ art }: { art: DotArt }) => paths(art).map(({ role, size, d }) => <path key={role + size} className={css[role]} strokeWidth={size} d={d} />);
const Grid = ({ art, className = '', children }: { art: DotArt; className?: string; children?: React.ReactNode }) => (
  <svg className={`${css.art} ${className}`} viewBox={`-.5 -.5 ${art.cols} ${art.rows}`} style={{ width: `calc(${art.cols} * var(--dot-pitch))` }} aria-hidden focusable="false">
    <Dots art={art} />{children}
  </svg>
);

/** One artwork at its natural size: a cell is always --dot-pitch wide. */
export function DotMatrix({ art: name, className }: DotMatrixProps) {
  const art = arts[name];
  if (!art) return null;
  return (
    <Grid art={art} className={className}>
      {art.riders?.map(({ art: rider, x, y, track: [from, to], second }) => (
        // The inner svg clips the rider at both ends of its track, where it slips behind an object.
        <svg key={x} x={from - 0.5} y={y - 1.5} width={to - from} height={rider.rows + 2} viewBox={`${from - 0.5} ${y - 1.5} ${to - from} ${rider.rows + 2}`}>
          <g className={`${css.rider} ${second ? css.second : ''}`} style={{ '--from': `${from - x - rider.cols - 1}px`, '--to': `${to - x + 1}px` } as CSSProperties}>
            <circle cx={x + rider.cols / 2 - 0.5} cy={y + rider.rows / 2 - 0.5} r={rider.cols / 2 + 0.6} />
            <g transform={`translate(${x} ${y})`}><Dots art={rider} /></g>
          </g>
        </svg>
      ))}
    </Grid>
  );
}

const rows = (size: number): DotArt => ({ cols: 146, rows: 96, at: () => ({ role: 'field', size }) });
/** From the full side: where a band starts and how deep it is, as shares of the parent. */
const bands = [...FADE].reverse().map((size, i) => ({ art: rows(size), near: i ? 0.25 + i * 0.09 : 0, span: i ? 0.09 : 0.34 }));
/** Behind diagrams: small dots that thin out towards every side. */
const middle: DotArt = {
  cols: 146, rows: 72,
  at: (x, y) => {
    const away = Math.hypot((x - 72.5) / 73, (y - 35.5) / 36), step = Math.floor((1 - away) * 5.5);
    return step < 0 ? null : { role: 'field', size: FADE[Math.min(step, 2)]! };
  },
};

/** Fills its positioned parent. Dots are largest at `from` and gone before the other side. */
export function DotField({ from, className = '' }: DotFieldProps) {
  return (
    <div className={`${css.fill} ${className}`} aria-hidden>
      <div className={css.grid}>
        {from === 'center'
          ? <Grid art={middle} className={css.center} />
          : bands.map(({ art, near, span }) => <div key={near} className={css[from]} style={{ '--near': near, '--span': span } as CSSProperties}><Grid art={art} /></div>)}
      </div>
    </div>
  );
}
