'use client';
import { useImperativeHandle, useRef, type Ref } from 'react';
import { within } from '@/lib/math';
import { useReducedMotion } from '@/lib/media';
import { Line, type Seek } from './Lines';
import css from './TileGrid.module.css';

type Props = {
  ref?: Ref<Seek>;
  columns: number;
  rows: number;
  /** Tile the current enters through. */
  start: [column: number, row: number];
  /** One letter per tile, row by row: A has a rotor, B has a light. */
  pattern: string;
  className?: string;
};

export function TileGrid({ ref, columns, rows, start: [c0, r0], pattern, className = '' }: Props) {
  const reduced = useReducedMotion();
  const tiles = useRef<(HTMLDivElement | null)[]>([]);
  const rowLines = useRef<(Seek | null)[]>([]);
  const colLines = useRef<(Seek | null)[]>([]);
  const kinds = [...pattern.replace(/\s/g, '')];

  useImperativeHandle(ref, () => ({
    seek(e) {
      const rowSpan = 1 / Math.abs(rows - r0);
      const colSpan = c0 === 0 || c0 === columns - 1 ? 1 / columns : 1 / Math.abs(columns - c0);
      for (let c = 0; c < columns; c++) {
        const at = Math.abs(c - c0) * colSpan;
        colLines.current[c]?.seek(within(e, at, at + colSpan));
      }
      for (let r = 0; r < rows; r++) {
        const at = Math.abs(r - r0) * rowSpan;
        const p = within(e, at, at + rowSpan);
        rowLines.current[r]?.seek(p);
        const reach = (Math.floor(p * columns + 1e-6) / columns) * (c0 + 1);
        for (let c = 0; c < columns; c++) {
          tiles.current[r * columns + c]?.toggleAttribute('data-on', Math.abs(c - c0) < reach);
        }
      }
    },
  }));

  const centre = (i: number, n: number) => (i + 0.5) / n;
  return (
    <div aria-hidden className={`${css.grid} ${className}`} style={{ '--columns': columns } as React.CSSProperties}>
      <div className={css.links}>
        {Array.from({ length: columns }, (_, c) => (
          <Line key={`c${c}`} axis="y" from={r0 / (rows - 1)} ref={(l) => { colLines.current[c] = l; }}
            style={{ left: `${centre(c, columns) * 100}%`, top: `${centre(0, rows) * 100}%`, bottom: `${centre(0, rows) * 100}%` }} />
        ))}
        {Array.from({ length: rows }, (_, r) => (
          <Line key={`r${r}`} axis="x" from={c0 / (columns - 1)} ref={(l) => { rowLines.current[r] = l; }}
            style={{ top: `${centre(r, rows) * 100}%`, left: `${centre(0, columns) * 100}%`, right: `${centre(0, columns) * 100}%` }} />
        ))}
      </div>
      {kinds.map((kind, i) => (
        <div key={i} ref={(el) => { tiles.current[i] = el; }} className={css.tile} data-on={reduced || undefined}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/art/tile-${kind === 'A' ? 'a' : 'b'}.svg`} alt="" />
          {kind === 'A'
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src="/art/rotor.svg" alt="" className={css.rotor} />
            : <i className={css.light} />}
        </div>
      ))}
    </div>
  );
}
