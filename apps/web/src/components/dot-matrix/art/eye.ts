import type { Matrix } from '../matrix';

/** Half widths from the middle row outwards: 45 degree corners that flatten towards the lids. */
const lids = [17, 17, 16, 15, 14, 13, 12, 10, 8, 5], iris = [6, 6, 6, 5, 4, 3], pupil = [2, 2, 1];
const COLS = 34, MID = lids.length - 1;
const within = (half: number[], x: number, y: number) => Math.abs(x + 0.5 - COLS / 2) < (half[Math.abs(y - MID)] ?? 0);

/** An open eye: an outline two dots thick, white all round a dark iris, and one small light. */
export const eye: Matrix = Array.from({ length: 2 * MID + 1 }, (_, y) => Array.from({ length: COLS }, (_, x) => {
  if (!within(lids, x, y)) return '.';
  if (within(pupil, x, y)) return 'Y';
  const edge = [[-2, 0], [2, 0], [0, -2], [0, 2]].some(([dx, dy]) => !within(lids, x + dx!, y + dy!));
  return edge || within(iris, x, y) ? 'K' : 'W';
}).join(''));
