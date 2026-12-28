import { expect, test } from "vitest";
import { HARE, hareAt, legsAt, STRIDE_COLS } from "@/components/dot-matrix/art/hare-rig";

const SCALE = 0.86, travel = STRIDE_COLS / SCALE, steps = STRIDE_COLS;

test('a planted foot stays where it landed until it lifts', () => {
  for (const [name, bone, down, up] of [['hind', 2, 0.01, 0.27], ['fore', 2, 0.51, 0.72]] as const) {
    const at = (p: number) => legsAt(p)[name][bone]![1];
    const [x0, y0] = at(down);
    for (let p = down; p < up; p += 0.02) {
      const [x, y] = at(p);
      expect(Math.abs(x + (p - down) * travel - x0) + Math.abs(y - y0), `${name} slides at ${p.toFixed(2)}`).toBeLessThan(0.3);
    }
  }
});

test('every pose fits its grid, and the hero can center it on whole columns', () => {
  expect(HARE.cols % 2).toBe(0);
  for (let i = 0; i < steps; i++) {
    const { rows } = hareAt(i / steps);
    expect(rows.length === HARE.rows && rows.every((row) => row.length === HARE.cols && row[0] === '.' && row.at(-1) === '.'), `pose ${i}`).toBe(true);
    expect(rows[0], `pose ${i} touches the top`).not.toMatch(/[KWY]/);
  }
});
