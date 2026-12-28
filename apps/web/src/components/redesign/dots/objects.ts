import type { DotArtName } from '../types';
import { box, capsule, disc, dither, dot, hit, intersect, layers, pixels, polygon, reach, solid, subtract, union } from './core';
import type { DotArt, DotRole, Point, Sdf } from './core';

type Layer = DotArt['at'];

const art = (cols: number, rows: number, ...parts: Layer[]): DotArt => ({ cols, rows, at: layers(...parts) });
const fill = (shape: Sdf, role: DotRole): Layer => (x, y) => (hit(shape, x, y) ? dot(role) : null);
const place = ({ at }: DotArt, dx: number, dy: number): Layer => (x, y) => at(x - dx, y - dy);
const cut = (hole: Sdf, layer: Layer): Layer => (x, y) => (hit(hole, x, y) ? null : layer(x, y));
type Light = { top?: number; left?: number; corner?: number };
/** A thick solid. Light reaches in from the top, the left or the upper left corner, dithering out over that many cells. */
const thick = (shape: Sdf, depth: number, { top = 0, left = 0, corner = 0 }: Light, glow = shape): Layer => {
  const from = (x: number, y: number, dx: number, dy: number, width: number) => (width ? 1 - (reach(glow, x, y, dx, dy, width + 1) - 1) / width : 0);
  const lit: Layer = (x, y) =>
    hit(shape, x, y) && dither(x, y, Math.max(from(x, y, 0, -1, top), from(x, y, -1, 0, left), from(x, y, -1, -1, corner))) ? dot('light') : null;
  return layers(lit, solid(shape, { depth, top: 0, left: 0 }));
};

/** A box with its corners cut at 45 degrees. */
const slab = (x0: number, y0: number, x1: number, y1: number, top: number, bottom = top): Sdf => (x, y) => {
  const side = Math.min(x - x0, x1 - x);
  return Math.max(-side, y0 - y, y - y1, top - 0.5 - side - (y - y0), bottom - 0.5 - side - (y1 - y));
};
const line = (points: Point[], r: number) => union(...points.slice(1).map((p, i) => capsule(points[i]!, p, r)));
/** Draws a shape along an axis that starts at (tx, ty) and runs up and to the right. */
const along = (tx: number, ty: number, shape: Sdf): Sdf => (x, y) => shape((x - tx - y + ty) / Math.SQRT2, (x - tx + y - ty) / Math.SQRT2);
const hexagon = (cx: number, cy: number, r: number): Sdf => (x, y) => {
  const dx = Math.abs(x - cx), dy = Math.abs(y - cy);
  return Math.max(dy, dx * 0.866 + dy * 0.5) - r;
};

const tag = subtract(intersect(slab(0, 2, 37, 21, 1), (x, y) => Math.abs(y - 11.5) - 4 - x), disc(6.5, 11.5, 2.6));
const price = pixels(
  'aa..aa..aaaa...aaaa.',
  'aa..aa.aaaaaa.aaaaaa',
  'aa..aa.aa..aa.aa..aa',
  'aa..aa.aa..aa.....aa',
  'aa..aa.aa..aa....aaa',
  'aaaaaa.aa..aa...aaa.',
  'aaaaaa.aa..aa..aaa..',
  '....aa.aa..aa.aaa...',
  '....aa.aa..aa.aa....',
  '....aa.aaaaaa.aaaaaa',
  '....aa..aaaa..aaaaaa',
);

const nib = along(17, 21, polygon([[-0.6, 0], [0, -0.9], [5, -2.2], [9, -4.2], [11.5, -6], [14, -6], [16.6, -4], [16.6, 4], [14, 6], [11.5, 6], [9, 4.2], [5, 2.2], [0, 0.9]]));
const ferrule = along(17, 21, box(16.6, -4, 18.4, 4));
const barrel = along(17, 21, box(18.4, -4, 25, 4));
const slit = along(17, 21, union(box(3, -0.55, 10, 0.55), disc(10.8, 0, 1.6)));
const bezier = (a: Point, b: Point, c: Point, d: Point) => Array.from({ length: 24 }, (_, i): Point => {
  const t = i / 23, u = 1 - t;
  const at = (k: 0 | 1) => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k];
  return [at(0), at(1)];
});
const signature = line([
  ...bezier([0.8, 18.5], [8, 16.5], [11.5, 4.5], [7, 4.5]),
  ...bezier([7, 4.5], [3, 4.5], [3.5, 20.5], [8, 20.5]),
  ...bezier([8, 20.5], [12, 20.5], [11, 14.5], [13.5, 20.5]),
  ...bezier([13.5, 20.5], [14, 21], [15.5, 21], [16.5, 21]),
], 0.75);

const receipt = intersect(box(4, 0, 28, 22), (x, y) => y - 17.6 - Math.abs(((x + 4) % 8) - 4));
const print = union(box(7, 3, 25, 5), box(7, 7, 19, 8), box(7, 10, 17, 11), box(7, 13, 17, 14));
const seal = disc(29.5, 11.5, 6.5);
const tick = line([[26.5, 11.5], [28.5, 13.5], [32.5, 9.5]], 1.05);

const body = slab(2, 15, 33, 33, 4, 3);
const shackle = subtract(union(disc(17.5, 9, 9), box(8.5, 9, 26.5, 15)), disc(17.5, 9, 4.7), box(13, 9, 22, 15));
const keyhole = union(disc(17.5, 22.5, 3.4), polygon([[16, 23], [19, 23], [20.2, 30], [14.8, 30]]));

const blank = along(4, 30, union(hexagon(28.5, 0, 9), box(0, -2.8, 23, 2.8), box(0, 0, 4.4, 7.8), box(9.4, 0, 13.8, 7.8)));
const key = subtract(blank, along(4, 30, hexagon(28.5, 0, 4.4)));
const groove = along(4, 30, box(3, -0.55, 18, 0.55));

const base = slab(1, 15, 33, 28, 3);
const plate = box(8, 17, 26, 26);
const handle = union(
  (x, y) => Math.hypot((x - 17) / 8.5, (y - 4.6) / 4.6) * 5 - 5,
  (x, y) => Math.max(Math.abs(x - 17) - 2.6 - Math.max(0, y - 11.5) ** 2 / 3, 7 - y, y - 15),
);
const status = pixels(
  'a..a.aaaa.aaaa',
  'a..a.a..a....a',
  'a..a.a..a....a',
  'aaaa.a..a.aaaa',
  '...a.a..a.a',
  '...a.a..a.a',
  '...a.aaaa.aaaa',
);

const curve = Array.from({ length: 25 }, (_, i): Point => { const a = Math.PI * (1 - i / 19); return [10.5 + 7 * Math.cos(a), 10.5 - 7 * Math.sin(a)]; });
const question = intersect(line([...curve, [10.5, 19], [10.5, 23]], 3.2), (x, y) => (x < 9 && y < 17 ? y - 12 : y - 23));
const point = slab(7, 27, 14, 34, 2);

export const objects = {
  'step-price': art(40, 24, place(price, 14, 6), thick(tag, 3, { top: 4, left: 3 })),
  'step-sign': art(40, 24, fill(union(slit, ferrule), 'accent'), thick(nib, 2, { corner: 3 }), thick(barrel, 2, { corner: 3 }), fill(signature, 'light'), fill(box(0, 23, 40, 24), 'main')),
  'step-receipt': art(40, 24,
    cut(tick, fill(seal, 'accent')),
    cut(disc(29.5, 11.5, 7.5), layers(fill(print, 'main'), fill(receipt, 'light'), thick(receipt, 2, {})))),
  lock: art(38, 36, fill(keyhole, 'accent'), thick(body, 3, { top: 7, left: 4 }), thick(shackle, 2, { corner: 4 })),
  key: art(38, 36, fill(groove, 'accent'), thick(key, 2, { corner: 3 }, blank)),
  stamp: art(38, 36,
    place(status, 10, 18),
    cut(plate, layers(thick(base, 3, { top: 4, left: 3 }), thick(handle, 2, { corner: 8 }))),
    fill(union(box(3, 33, 32, 34), box(3, 35, 22, 36)), 'accent')),
  question: art(24, 36, fill(point, 'light'), thick(point, 2, {}), thick(question, 3, { corner: 4 })),
  'icon-link': pixels('....mmmm.', '...m....m', '...m....m', '.aaaa...m', 'a..m.a..m', 'a...mmmm.', 'a....a...', 'a....a...', '.aaaa....'),
  'icon-paywall': pixels('...mmm...', '..mmmmm..', '..mmmmm..', '...mmm...', '.........', 'mmmmmmmmm', 'mmaaaaamm', 'mmmmmmmmm', 'mmmmmmmmm'),
  'icon-agent': pixels('....m....', '....m....', '.mmmmmmm.', 'm.......m', 'm.aa.aa.m', 'm.aa.aa.m', 'm.......m', '.mmmmmmm.', '...mmm...'),
  'icon-wallet': pixels('..mmmmm..', '.mmmmmmm.', '.........', 'mmmmmmmmm', 'mmmmmmmmm', 'mmmm.aaaa', 'mmmm.aaaa', 'mmmmmmmmm', 'mmmmmmmmm'),
  'icon-scan': pixels('mmm...mmm', 'm.......m', 'm.......m', '...aaa...', '...aaa...', '...aaa...', 'm.......m', 'm.......m', 'mmm...mmm'),
  'icon-server': pixels('mmmmmmmmm', 'mamam...m', 'mmmmmmmmm', '.........', 'mmmmmmmmm', 'mamam...m', 'mmmmmmmmm', '....m....', '..mmmmm..'),
  'micro-reserve': pixels('.mmmm.', 'mmmmmm', 'mmaamm', 'mmaamm', 'mmmmmm', '.mmmm.'),
  'micro-verify': pixels('.....a', '....aa', 'a..aaa', 'aaaaa.', '.aaa..', '..a...'),
  'micro-limit': pixels('aaaaaa', '......', '....mm', '..mmmm', 'mmmmmm', 'mmmmmm'),
  'micro-encrypt': pixels('.mmmm.', '.m..m.', 'mmmmmm', 'mmaamm', 'mmaamm', 'mmmmmm'),
} satisfies Partial<Record<DotArtName, DotArt>>;
