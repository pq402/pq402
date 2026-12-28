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
/** The end of a hand, `turn` of the way around the face. */
const tip = (turn: number, r: number): Point => [CX + r * Math.sin(turn * 2 * Math.PI), CY - r * Math.cos(turn * 2 * Math.PI)];

/** Solid pink at the upper left, solid dark at the lower right, and a short dither where they meet. */
const lit = (x: number, y: number): Ink => (dither(x, y, 0.5 - (x + 1 - CX + (y + 1 - CY)) / 14) ? 'L' : 'K');
const at = (x: number, y: number): Ink | '.' => {
  if (hit(ticks, x, y)) return 'L';
  if (hit(face, x, y)) return 'K';
  if (hit(frame, x, y)) return lit(x, y);
  if (hit(hull, x, y)) return '_';
  if (hit(cap, x, y)) return x < CX + 2 ? 'L' : 'K';
  if (hit(foot(-1), x, y)) return 'L';
  return hit(foot(1), x, y) ? 'K' : '.';
};
const vault = Array.from({ length: ROWS }, (_, y) => Array.from({ length: COLS }, (_, x) => at(x, y)));

/** A clock set in a hexagonal vault, 64 by 72 dots, showing a time of day. Without seconds it has two hands. */
export function hexvaultAt(hours: number, minutes: number, seconds?: number): Matrix {
  const past = minutes + (seconds ?? 0) / 60;
  const hands = union(capsule([CX, CY], tip((hours % 12 + past / 60) / 12, 8.5), 1.5), capsule([CX, CY], tip(past / 60, 13), 1.05), disc(CX, CY, 2.9));
  const sweep = new Set<number>();
  if (seconds !== undefined) for (let r = 0; r <= 13; r += 0.5) {
    const [x, y] = tip(seconds / 60, r);
    // Half a dot towards the upper left: the middle of the face is a corner between four dots.
    sweep.add(Math.round(y - 0.5) * COLS + Math.round(x - 0.5));
  }
  return vault.map((row, y) => row.map((ink, x) => (hit(block(CX, CY), x, y) ? 'K' : sweep.has(y * COLS + x) ? 'W' : hit(hands, x, y) ? 'G' : ink)).join(''));
}
/** Four o'clock, until the browser knows the time. */
export const hexvault = hexvaultAt(4, 0);
