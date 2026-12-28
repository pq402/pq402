import { expect, test } from "vitest";
import { HARE, hareAt, legsAt, STRIDE_COLS } from "@/components/dot-matrix/art/hare-rig";
import { bodyOf } from "@/components/site/hero-field";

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

test('the hind leg opens through its push, and the knee never snaps', () => {
  const knee = (p: number) => {
    const leg = legsAt(p).hind, hip = leg[0]![0], joint = leg[0]![1], hock = leg[1]![1];
    const turn = Math.abs(Math.atan2(hip[1] - joint[1], hip[0] - joint[0]) - Math.atan2(hock[1] - joint[1], hock[0] - joint[0])) * 180 / Math.PI;
    return Math.min(turn, 360 - turn);
  };
  for (let i = 0; i < steps; i++) expect(Math.abs(knee((i + 1) / steps) - knee(i / steps)), `knee snaps at pose ${i}`).toBeLessThan(12);
  for (let p = 0; p <= 0.32; p += 0.02) expect(knee(p), `leg folds during its push at ${p.toFixed(2)}`).toBeGreaterThan(75);
});

test('light stays behind the gaps inside the hare, and shows around it', () => {
  const blank = Array.from({ length: HARE.rows }, () => '.'.repeat(HARE.cols));
  const draw = (y: number, x: number, dots: string) => { blank[y] = blank[y]!.slice(0, x) + dots + blank[y]!.slice(x + dots.length); };
  draw(5, 5, 'KKKKKKKKK'); for (let y = 6; y < 13; y++) draw(y, 5, 'K.......K'); draw(13, 5, 'KKKKKKKKK'); // Closed, too wide to bridge.
  draw(20, 5, 'K...K'); draw(20, 30, 'K....K'); // A narrow gap and a wide one, both open.
  const body = bodyOf(blank), at = (x: number, y: number) => body[y * HARE.cols + x];
  expect([at(9, 9), at(7, 20), at(32, 20), at(4, 9), at(0, 0)]).toEqual([1, 1, 0, 0, 0]);
  for (let i = 0; i < steps; i++) {
    const { rows } = hareAt(i / steps), covered = bodyOf(rows);
    rows.forEach((row, y) => [...row].forEach((dot, x) => { if (dot !== '.') expect(covered[y * HARE.cols + x], `pose ${i} at ${x},${y}`).toBe(1); }));
    expect(covered[0]).toBe(0);
  }
});
