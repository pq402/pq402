import { type DotArt, type DotRole } from '../redesign/dots/core';

/** One string a row, one character a dot. `.` is empty; `_` clears the field behind it; `G` runs together into a solid. */
export type Matrix = readonly string[];
export const inks = {
  K: 'var(--pq-dark)', W: 'var(--pq-white)', P: 'var(--pq-orange)', L: 'var(--pq-pink)', Y: 'var(--pq-spark)', G: 'var(--pq-gold)', D: 'var(--pq-deep)', _: 'var(--ground)',
} as const;
export type Ink = keyof typeof inks;

/** Turns shape artwork into a matrix, one ink for each role. */
export const toMatrix = ({ cols, rows, at }: DotArt, ink: Partial<Record<DotRole, Ink>>): Matrix =>
  Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x) => { const dot = at(x, y); return (dot && ink[dot.role]) ?? '.'; }).join(''));

export const width = (rows: Matrix) => Math.max(0, ...rows.map((row) => row.length));

/**
 * One path for each ink, on a grid of 10 units. A dot is a line .01 long with round caps: not quite zero, because browsers have
 * disagreed about drawing lines with no length. `_` comes first, so what it clears never cuts into a dot beside it.
 */
export function dotPaths(rows: Matrix): [Ink, string][] {
  const paths = new Map<Ink, string>();
  rows.forEach((row, y) => [...row].forEach((c, x) => {
    if (Object.hasOwn(inks, c)) paths.set(c as Ink, `${paths.get(c as Ink) ?? ''}M${x}5 ${y}5h.01`);
  }));
  return [...paths].sort(([a], [b]) => +(b === '_') - +(a === '_'));
}
