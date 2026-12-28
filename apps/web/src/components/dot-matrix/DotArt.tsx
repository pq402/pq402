import type { CSSProperties } from 'react';
import css from './dot-matrix.module.css';
import { dotPaths, type Ink, inks, type Matrix, width } from './matrix';

export type DotArtProps = {
  rows: Matrix;
  /** Pixels between dots at full size. The drawing shrinks to fit its box. */
  pitch?: number;
  className?: string;
  /** Lights ripple through the drawing when it, its parent or the nearest [data-dots] card is hovered. */
  pulse?: boolean;
  /** Without a label the drawing is decoration. */
  label?: string;
};

const wait: Partial<Record<Ink, string>> = { K: '0s', P: '.06s', L: '.1s', W: '.1s', Y: '.18s' };

/** A drawing made of round dots on a whole grid: one path for each ink. */
export function DotArt({ rows, pitch = 10, className = '', pulse, label }: DotArtProps) {
  const cols = width(rows);
  return (
    <svg className={`${css.art} ${pulse ? css.pulse : ''} ${className}`} viewBox={`0 0 ${cols * 10} ${rows.length * 10}`} width={cols * pitch} height={rows.length * pitch} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} fill="none" strokeLinecap="round">
      {dotPaths(rows).map(([ink, d]) => (
        <path key={ink} d={d} stroke={inks[ink]} strokeWidth={ink === '_' ? 12 : ink === 'G' ? 11 : 8.8} style={pulse ? { '--wait': wait[ink] ?? '0s', animationName: ink === '_' ? 'none' : undefined } as CSSProperties : undefined} />
      ))}
    </svg>
  );
}
