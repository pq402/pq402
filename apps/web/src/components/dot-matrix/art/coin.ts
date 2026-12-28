import { box, capsule, disc, outline, polygon, type Sdf, subtract, union } from '../../redesign/dots/core';
import type { Ink, Matrix } from '../matrix';
import { bevel, draw, flat, type Layer, side } from './shade';

/** The thickness of a solid, printed in the ink given instead of the shading kit's own. */
const edge = (shape: Sdf, depth: number, ink: Ink): Layer => { const under = side(shape, depth); return (x, y) => (under(x, y) ? ink : null); };

/** A coin struck with the P of the logo, 48 dots square. */
const rim = disc(21, 21, 20.5);
const letter = union(subtract(box(14, 10, 29, 25, 4), box(18.5, 14.5, 24.5, 20.5, 1.5)), box(14, 14, 18.5, 32, 1));
export const coin = (thick: Ink): Matrix => draw(48, 48, edge(rim, 6, thick), flat(letter, 'K'), flat(outline(disc(21, 21, 17), 1), 'D'), bevel(rim, 'Y', 1, 1), flat(rim, 'P'));

/** Three coins lying in a pile, seen from the side. */
const slab = (y: number): Sdf => capsule([11, y], [37, y], 5);
export const pile: Matrix = draw(48, 40, ...[8, 20, 32].flatMap((y, i) => [bevel(slab(y), 'Y', 1, 0), flat(slab(y), i === 1 ? 'L' : 'P')]));

/** A flame with a bright middle, 44 by 52 dots. */
const flame = union(disc(21, 34, 15), polygon([[23, 1], [30, 11], [35, 20], [36, 34], [6, 34], [6, 25], [11, 15], [14, 21], [20, 12]]));
const heart = union(disc(21, 40, 8), polygon([[21, 22], [27, 31], [29, 40], [13, 40], [14, 33], [18, 31]]));
export const fire = (thick: Ink, body: Ink = 'P'): Matrix => draw(44, 54, edge(flame, 4, thick), flat(union(disc(21, 43, 4), polygon([[21, 33], [25, 43], [17, 43]])), 'W'), flat(heart, 'Y'), flat(flame, body));

/** Block numerals with a flat face and a deep side, for the amounts that tiers are set by. */
const GLYPHS: Record<string, readonly string[]> = {
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '0': ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  M: ['#.....#', '##...##', '###.###', '#.###.#', '#..#..#', '#.....#', '#.....#'],
};
const CELL = 4, GAP = 6, DEPTH = 3;
export function numeral(text: string, face: Ink, thick: Ink): Matrix {
  let left = 0;
  const glyphs = [...text].map((c) => { const rows = GLYPHS[c] ?? [], from = left; left += (rows[0]?.length ?? 0) * CELL + GAP; return { rows, from }; });
  const at = (x: number, y: number) => glyphs.some(({ rows, from }) => rows[Math.floor(y / CELL)]?.[Math.floor((x - from) / CELL)] === '#');
  const shape: Sdf = (x, y) => (at(Math.floor(x), Math.floor(y)) ? -1 : 1);
  return draw(left - GAP + DEPTH, 7 * CELL + DEPTH, flat(shape, face), edge(shape, DEPTH, thick));
}

/** A ring cut into shares of 100, clockwise from the top, with a gap after each. 62 dots across. */
export const ring = (parts: { share: number; ink: Ink }[]): Matrix => {
  const band = outline(disc(31, 31, 30.6), 11), total = parts.reduce((n, p) => n + p.share, 0);
  return draw(62, 62, (x, y) => {
    if (band(x + 0.5, y + 0.5) > 0) return null;
    const dx = x + 0.5 - 31, dy = y + 0.5 - 31, radius = Math.hypot(dx, dy);
    let turn = ((Math.atan2(dx, -dy) / (2 * Math.PI) + 1) % 1) * total;
    for (const { share, ink } of parts) {
      const near = Math.min(turn, share - turn) * (2 * Math.PI * radius) / total;
      if (turn <= share) return near < 1 ? null : ink;
      turn -= share;
    }
    return null;
  });
};
