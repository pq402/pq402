import { box, capsule, disc, dither, hit, outline, type Point, polygon, type Sdf, union } from '../../redesign/dots/core';
import type { Ink, Matrix } from '../matrix';

const COLS = 64, ROWS = 72, CX = 32, CY = 38;
/** A hexagon standing on its point. */
const hex = (r: number): Sdf => polygon(Array.from({ length: 6 }, (_, i): Point => [CX + r * Math.sin((i * Math.PI) / 3), CY - r * Math.cos((i * Math.PI) / 3)]));
const block = (x: number, y: number) => box(x - 1, y - 1, x + 1, y + 1);
const spot = (hour: number, r: number): Point => [CX + Math.round(r * Math.sin((hour * Math.PI) / 6)), CY - Math.round(r * Math.cos((hour * Math.PI) / 6))];

const hull = hex(34), frame = outline(hull, 6), face = hex(23.6);
const cap = union(box(CX - 5, 1, CX + 5, 3), box(CX - 4, 0, CX + 4, 4));
const foot = (side: number) => capsule([CX + side * 19, CY + 24], [CX + side * 24, CY + 31], 1.9);
const ticks = union(
  box(CX - 1, CY - 18, CX + 1, CY - 14), box(CX - 1, CY + 14, CX + 1, CY + 18), box(CX - 18, CY - 1, CX - 14, CY + 1), box(CX + 14, CY - 1, CX + 18, CY + 1),
  ...[1, 2, 4, 5, 7, 8, 10, 11].map((hour) => block(...spot(hour, 16))),
);
// Four o'clock.
const hands = union(box(CX - 1, CY - 13, CX + 1, CY), capsule([CX, CY], [CX + 9.5, CY + 5.5], 1.3), disc(CX, CY, 2.9));

/** Solid pink at the upper left, solid dark at the lower right, and a short dither where they meet. */
const lit = (x: number, y: number): Ink => (dither(x, y, 0.5 - (x + 1 - CX + (y + 1 - CY)) / 14) ? 'L' : 'K');
const at = (x: number, y: number): Ink | '.' => {
  if (hit(block(CX, CY), x, y)) return 'K';
  if (hit(hands, x, y)) return 'G';
  if (hit(ticks, x, y)) return 'L';
  if (hit(face, x, y)) return 'K';
  if (hit(frame, x, y)) return lit(x, y);
  if (hit(hull, x, y)) return '_';
  if (hit(cap, x, y)) return x < CX + 2 ? 'L' : 'K';
  if (hit(foot(-1), x, y)) return 'L';
  return hit(foot(1), x, y) ? 'K' : '.';
};
/** A clock set in a hexagonal vault: 64 by 72 dots. */
export const hexvault: Matrix = Array.from({ length: ROWS }, (_, y) => Array.from({ length: COLS }, (_, x) => at(x, y)).join(''));
