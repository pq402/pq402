import { capsule, disc, hit, intersect, type Point, type Sdf, union } from '../../redesign/dots/core';
import type { Ink, Matrix } from '../matrix';

const DEPTH = 4;
const arc = (cx: number, cy: number, r: number, from: number, to: number, steps: number): Point[] =>
  Array.from({ length: steps + 1 }, (_, i): Point => { const a = ((from + ((to - from) * i) / steps) * Math.PI) / 180; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
const stroke = (points: Point[], r: number) => union(...points.slice(1).map((p, i) => capsule(points[i]!, p, r)));

/** The hook turns over the top, swings back under itself and drops into the stem. Both ends are cut straight. */
const hook = intersect(stroke([...arc(14, 14, 10, 180, 405, 30), [16.6, 25], [14.6, 28], [14, 31], [14, 38]], 4.2), (_, y) => y - 34, (x, y) => (x < 10 ? y - 16 : -1));
const point = disc(14, 45, 4.9);

const side = (shape: Sdf, x: number, y: number) => Array.from({ length: DEPTH }, (_, i) => i + 1).some((i) => hit(shape, x - i, y - i));
/** Light on the edge that faces the upper left: two solid dots, then one row that breaks up. */
const edge = (shape: Sdf, x: number, y: number) => {
  const px = x + 0.5, py = y + 0.5, d = shape(px, py), dx = shape(px + 0.5, py) - shape(px - 0.5, py), dy = shape(px, py + 0.5) - shape(px, py - 0.5);
  const facing = -(dx + dy) / (Math.hypot(dx, dy) * Math.SQRT2 || 1);
  return facing > 0.3 && (d > -2 || (d > -3 && (x + y) % 2 === 0));
};
const at = (x: number, y: number): Ink | '.' => {
  if (hit(hook, x, y)) return edge(hook, x, y) ? 'L' : 'P';
  if (hit(point, x, y)) return 'G';
  return side(hook, x, y) || side(point, x, y) ? 'K' : '.';
};
/** 33 by 54 dots. */
export const question: Matrix = Array.from({ length: 54 }, (_, y) => Array.from({ length: 33 }, (_, x) => at(x, y)).join(''));
