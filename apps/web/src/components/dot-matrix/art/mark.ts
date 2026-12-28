import type { Matrix } from '../matrix';

/** The P of the logo as a solid block of dots. Its face is COLS by ROWS, and its side runs DEPTH cells down and to the right. */
const COLS = 27, ROWS = 32, DEPTH = 6;
export const MARK = { cols: COLS + DEPTH, rows: ROWS + DEPTH };

const inside = (x: number, y: number, [left, top, right, bottom]: readonly number[], r: number) => {
  const dx = Math.max(left! + r - x, x - right! + r, 0), dy = Math.max(top! + r - y, y - bottom! + r, 0);
  return x >= left! && x <= right! && y >= top! && y <= bottom! && Math.hypot(dx, dy) <= r;
};
/** The logo's own outline, in the units of its SVG path: a bowl, a stem and a hole. */
const at = (col: number, row: number) => [297 + ((col + 0.5) / COLS) * 430, 257 + ((row + 0.5) / ROWS) * 510] as const;
const hole = (col: number, row: number) => inside(...at(col, row), [404.5, 351.5, 618, 540.5], 48);
const face = (col: number, row: number) => {
  const [x, y] = at(col, row);
  const solid = inside(x, y, [297, 257, 727, 635], 95) || inside(x, y, [297, 400, 406, 767], 17);
  return solid && !hole(col, row);
};

/** The coin's center, in cells: the exact middle of the hole. The hole is 13 cells wide and the coin 8, so the coin has a grid of its own. */
export const COIN = { x: 13.5, y: 12, size: 8 };
const rows = (dot: (x: number, y: number) => string, cols = MARK.cols, count = MARK.rows): Matrix => Array.from({ length: count }, (_, y) => Array.from({ length: cols }, (_, x) => dot(x, y)).join(''));

/** The near side is dark, and its far edge breaks up into light. The hole is a dark well behind the coin. */
export const markSide = rows((x, y) => {
  if (face(x, y)) return '.';
  if (hole(x, y)) return 'K';
  for (let d = 1; d <= DEPTH; d += 1) if (face(x - d, y - d)) return d >= DEPTH - 1 && (x + y) % 2 ? 'P' : 'K';
  return '.';
});
export const markFace = rows((x, y) => (face(x, y) ? 'W' : '.'));
export const markCoin = rows((x, y) => (Math.hypot(x + 0.5 - COIN.size / 2, y + 0.5 - COIN.size / 2) <= 4.3 ? 'Y' : '.'), COIN.size, COIN.size);
/** The coin from the side: one column of dots. It shows only when the turning coin is edge on. */
export const markEdge = rows(() => 'Y', 1, COIN.size);

/** The face cut into diagonal bands, from its top left corner to its foot, for the light that crosses it. */
export const BANDS = 12;
export const markBands: Matrix[] = Array.from({ length: BANDS }, (_, band) => rows((x, y) => (face(x, y) && Math.floor(((x + y) / (COLS + ROWS)) * BANDS) === band ? 'Y' : '.')));
