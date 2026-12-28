import { box, disc, dither, dot, type Dot, type DotArt, type DotRole, FADE, hit, intersect, layers, move, pixels, polygon, reach, type Sdf, union } from './core';
import { markShape } from './mark';

type Layer = (x: number, y: number) => Dot | null;
type Piece = { shape: Sdf; at: Layer };
const paint = (shape: Sdf, role: DotRole): Layer => (x, y) => (hit(shape, x, y) ? dot(role) : null);

/** Every object is the same thing: solid charcoal, one lit edge at the upper left, a orange side and a clean gap in the field around it. */
const DEPTH = 2, GAP = 1;
const carve = (shape: Sdf, details?: Layer, depth = DEPTH): Piece => ({
  shape: (x, y) => { let near = shape(x, y); for (let i = 1; i <= depth; i++) near = Math.min(near, shape(x - i, y - i)); return near - GAP; },
  at: (x, y) => {
    if (hit(shape, x, y)) {
      const deep = reach(shape, x, y, -1, -1, 3);
      return details?.(x, y) ?? dot(deep === 1 || (!details && deep === 2 && dither(x, y, 0.5)) ? 'light' : 'shade');
    }
    for (let i = 1; i <= depth; i++) if (hit(shape, x - i, y - i)) return dot('main');
    return null;
  },
});
const place = ({ shape, at }: Piece, dx: number, dy: number): Piece => ({ shape: move(shape, dx, dy), at: (x, y) => at(x - dx, y - dy) });

// The buyer or agent, 28 by 29.
const robot = carve(
  union(box(2, 5, 26, 21, 2.5), box(0, 10, 28, 16), box(12, 0, 16, 3, 1), box(13, 3, 15, 6), box(11, 21, 17, 24), box(3, 24, 25, 28, 2), box(3, 26, 25, 28)),
  layers(paint(union(box(7, 9, 12, 14, 1), box(16, 9, 21, 14, 1), box(10, 17, 18, 18)), 'accent'), paint(union(box(12, 1, 16, 5), box(11, 21, 17, 24)), 'shade')),
);
// The seller's shop, 30 by 27.
const roof = union(polygon([[2, 2], [28, 2], [30, 7], [30, 9], [0, 9], [0, 7]]), ...[3, 9, 15, 21, 27].map((x) => disc(x, 9, 3)));
const shop = carve(
  union(roof, box(2, 0, 28, 2), box(2, 9, 28, 27), box(0, 25, 30, 27)),
  layers(
    (x, y) => (hit(roof, x, y) && y > 2 && Math.floor(x / 6) % 2 ? dot('accent') : null),
    paint(intersect(roof, box(1, 4, 30, 13)), 'shade'), paint(box(4, 9, 26, 13), 'accent'),
    paint(box(19, 20, 20, 22), 'shade'), paint(box(18, 15, 25, 25), 'accent'), paint(box(5, 15, 15, 22), 'accent'),
  ),
);
const coin = pixels('..sss..', '.saaas.', 'sammmas', 'sammmas', 'sammmas', '.saaas.', '..sss..');

/** Full below, stepping down to nothing at the top. The last rows darken into the band underneath. */
const ROWS = 44;
const field = (clear: Sdf): Layer => (x, y) => {
  if (hit(clear, x, y)) return null;
  if (y >= ROWS - 3 && dither(x, y, (y - ROWS + 4) / 3)) return dot('shade', FADE[5]);
  return dot('field', FADE[Math.min(5, Math.floor(y / 1.6))]!);
};
/** The objects, the rail between them and the field behind. */
const hull = (x: number, y: number, size: number): Sdf => polygon(([[30, 64], [118, 12], [226, 73], [226, 210], [129, 244], [29, 184]] as const).map(([u, v]) => [x + ((u - 12) * size) / 232, y + ((v - 12) * size) / 232] as const));
/** The mark, on ground that is clear inside it too. */
const lock = (x: number, y: number, size: number, depth: number): Piece => {
  const piece = carve(markShape(x, y, size), undefined, depth);
  return { ...piece, shape: union(piece.shape, hull(x, y, size)) };
};
const scene = (cols: number, pieces: Piece[], [rail, from, to]: [number, number, number]): DotArt => {
  const clear = union(...pieces.map((p) => p.shape)), behind = field(clear);
  return { cols, rows: ROWS, at: layers(...pieces.map((p) => p.at), (x, y) => (y === rail && x >= from && x < to && !hit(clear, x, y) ? dot('shade') : behind(x, y))) };
};

export const heroFlow: DotArt = {
  ...scene(144, [lock(54, 2, 35, 3), place(robot, 9, 7), place(shop, 104, 9)], [20, 39, 103]),
  riders: [{ art: coin, x: 43, y: 17, track: [39, 57] }, { art: coin, x: 93, y: 17, track: [89, 104], second: true }],
};

// On a phone the mark stands above, and the payment passes under it.
const bot = pixels('.....sss.....', '......s......', '.sssssssssss.', '.sssssssssss.', 'sssaasssaasss', 'sssaasssaasss', 'sssssssssssss', '.sssaaaaasss.', '.sssssssssss.', '.....sss.....', '.sssssssssss.', '.sssssssssss.');
const stall = pixels('.sssssssssss.', '.ssaasssaass.', 'sssaasssaasss', 'sssaasssaasss', '.saaaaaaaaas.', '.sssssssssss.', '.saaaassaaas.', '.saaaassaaas.', '.saaaassaaas.', '.sssssssaaas.', '.sssssssaaas.', 'sssssssssssss');
const small = (art: DotArt): Piece => ({ shape: (x, y) => box(0, 0, 13, 12)(x, y) - 0.5, at: art.at });
export const heroFlowPhone: DotArt = {
  ...scene(49, [lock(10, 1, 27, 2), place(small(bot), 1, 27), place(small(stall), 35, 27)], [36, 14, 35]),
  riders: [{ art: coin, x: 21, y: 33, track: [15, 34] }],
};
