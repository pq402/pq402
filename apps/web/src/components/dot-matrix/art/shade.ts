import { dither, hit, reach, type Sdf } from '../../redesign/dots/core';
import type { Matrix } from '../matrix';

/** Solid objects for the security cards: a dark body, one lit bevel at the top and left, and a side at the lower right. */
export type Layer = (x: number, y: number) => string | null;
/** Drawn from back to front. `dark` prints ink G, which runs together, in the dark color. */
export type Sheet = { rows: Matrix; dark?: boolean };

export const flat = (shape: Sdf, color: string): Layer => (x, y) => (hit(shape, x, y) ? color : null);
/** How much light is left after each step inwards, once the solid part of the bevel ends. */
const FADE = [0.75, 0.5, 0.25];
/** The only dithered part: light that is solid for a few dots from the top and left edges, then stops within three more. */
export const bevel = (shape: Sdf, color: string, top = 3, left = 2): Layer => (x, y) => {
  if (!hit(shape, x, y)) return null;
  const share = (dx: number, dy: number, solid: number) => { const n = reach(shape, x, y, dx, dy, solid + 4); return n <= solid ? 1 : (FADE[n - solid - 1] ?? 0); };
  return dither(x, y, Math.max(share(0, -1, top), share(-1, 0, left))) ? color : null;
};
/** The thickness of a slab, towards the lower right. It has no dots in front of it. */
export const side = (shape: Sdf, depth: number): Layer => (x, y) => {
  if (hit(shape, x, y)) return null;
  for (let i = 1; i <= depth; i++) if (hit(shape, x - i, y - i)) return 'G';
  return null;
};
export const draw = (cols: number, rows: number, ...layers: Layer[]): Matrix =>
  Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x) => { for (const layer of layers) { const c = layer(x, y); if (c) return c; } return '.'; }).join(''));
/** Pixel lettering, with its corner at (x0, y0). */
export const letters = (rows: readonly string[], x0: number, y0: number, color: string): Layer => (x, y) => (rows[y - y0]?.[x - x0] === '#' ? color : null);
