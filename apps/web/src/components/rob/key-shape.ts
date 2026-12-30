import { clamp } from '@/lib/math';

/**
 * The key as flat outlines, in its own units: the blade runs from x = 0 at the collar to x = -LENGTH at the tip, and the head
 * is on the other side. Everything about its shape comes from one transaction: 32 bytes hashed from the signature cut the teeth,
 * and the compute that Solana used before it refused sets the place of the break. A hash can't be turned back, so the picture of
 * a key doesn't say which transaction it was.
 */
export type Point = readonly [number, number];
export type KeyShape = { teeth: number[]; snapAt: number; crack: number[] };

export const LENGTH = 3.3, TOP = 0.42, LOWEST = -0.46;
const TEETH = 7;
/** An uncut key, before there is a transaction. */
export const BLANK: KeyShape = { teeth: [0.3, 0.55, 0.2, 0.7, 0.4, 0.62, 0.25], snapAt: 0.6, crack: [0, 0.5, 0.2, 0.8, 0.4] };

export async function keyShape(signature: string, computeUnits = 0): Promise<KeyShape> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`pq402-key:${signature}`)));
  return shapeFrom(bytes, computeUnits);
}
export function shapeFrom(bytes: Uint8Array, computeUnits: number): KeyShape {
  const part = (i: number) => bytes[i]! / 255;
  // Logarithmic, because one refusal takes 150 units and another 100,000. From 0 at the head to 1 at the tip.
  const snapAt = clamp((Math.log10(Math.max(1, computeUnits)) - 2) / 3.2);
  return { teeth: Array.from({ length: TEETH }, (_, i) => part(i)), snapAt, crack: Array.from({ length: 5 }, (_, i) => part(TEETH + i)) };
}

/** Where the blade breaks. Always clear of the collar, and outside the lock. */
export const snapX = ({ snapAt }: KeyShape) => -(0.55 + snapAt * 1.35);

/** How a key fails. `snap` breaks at the place the transaction sets, `head` just behind the head, `thrown` loses its tip, `shatter` goes to pieces. */
export type Break = 'snap' | 'head' | 'thrown' | 'shatter';
export const cutsOf = (shape: KeyShape, how: Break): number[] => ({ snap: [snapX(shape)], head: [-0.24], thrown: [-2.45], shatter: [-0.72, -1.4, -2.1] })[how];

/** The lower edge from the collar to the tip: a shoulder, then a cut for each tooth. */
function lowerEdge({ teeth }: KeyShape): Point[] {
  const from = -0.4, step = (LENGTH - 0.4 - 0.42) / TEETH;
  const cuts = teeth.flatMap((depth, i): Point[] => {
    const x = from - i * step, y = LOWEST + 0.1 + depth * 0.4;
    return [[x - step * 0.42, y], [x - step * 0.62, y], [x - step, LOWEST + 0.04]];
  });
  return [[0, LOWEST], [from, LOWEST], ...cuts, [-LENGTH + 0.3, LOWEST + 0.04], [-LENGTH, -0.08]];
}
const heightAt = (edge: Point[], x: number) => {
  for (let i = 1; i < edge.length; i++) {
    const [a, b] = [edge[i - 1]!, edge[i]!];
    if (x <= a[0] && x >= b[0]) return a[0] === b[0] ? b[1] : a[1] + ((b[1] - a[1]) * (a[0] - x)) / (a[0] - b[0]);
  }
  return LOWEST;
};
/** The ragged line of the break, from the lower edge up. Both halves share it. */
function crackLine(shape: KeyShape, x: number): Point[] {
  const edge = lowerEdge(shape), low = heightAt(edge, x), n = shape.crack.length;
  // The zigzag begins above every tooth it could touch, so the outline never crosses itself.
  const reach = 0.15, clear = Math.max(low, heightAt(edge, x - reach), heightAt(edge, x + reach), ...edge.filter((p) => Math.abs(p[0] - x) < reach).map((p) => p[1])) + 0.03;
  return [[x, low], [x, clear], ...shape.crack.map((r, i): Point => [x + (i % 2 ? 1 : -1) * (0.04 + r * 0.1), clear + ((TOP - clear) * (i + 1)) / (n + 1)]), [x, TOP]];
}

/** The blade in one piece, or broken: from the collar to the tip. Neighbours share the ragged line between them. Outlines run counterclockwise. */
export function pieces(shape: KeyShape, cuts: readonly number[]): Point[][] {
  const edge = lowerEdge(shape), cracks = cuts.map((x) => crackLine(shape, x));
  return Array.from({ length: cuts.length + 1 }, (_, i) => {
    const right = cracks[i - 1], left = cracks[i], from = cuts[i - 1] ?? 1, to = cuts[i] ?? -LENGTH - 1;
    // Along the top to the tip, back along the teeth, and up the break.
    return clean([...(right ? [] : [[0, TOP] as Point]), ...(left ? [...left].reverse() : [[-LENGTH + 0.2, TOP], [-LENGTH, 0.2]] as Point[]), ...edge.filter(([x]) => x > to && x < from).reverse(), ...(right ?? [])]);
  });
}
const clean = (points: Point[]) => points.filter((p, i) => { const q = points[(i + 1) % points.length]!; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4; });

function arc(x: number, y: number, r: number, from: number, to: number, steps = 9): Point[] {
  return Array.from({ length: steps + 1 }, (_, i): Point => { const a = ((from + ((to - from) * i) / steps) * Math.PI) / 180; return [x + r * Math.cos(a), y + r * Math.sin(a)]; });
}
export const roundedRect = (x: number, y: number, w: number, h: number, r: number, steps = 9): Point[] =>
  [...arc(x + w - r, y + h - r, r, 0, 90, steps), ...arc(x + r, y + h - r, r, 90, 180, steps), ...arc(x + r, y + r, r, 180, 270, steps), ...arc(x + w - r, y + r, r, 270, 360, steps)];
export const circle = (x: number, y: number, r: number, steps = 40): Point[] => arc(x, y, r, 0, 360 - 360 / steps, steps - 1);

export const HEAD = { outline: roundedRect(0.34, -1.3, 2.6, 2.6, 0.62), hole: circle(2.45, 0.82, 0.25) };
export const COLLAR = roundedRect(-0.02, -0.66, 0.42, 1.32, 0.09, 4);
/** The site's P mark in units of its own drawing, moved to the middle and turned to lie along the key. */
const mark = (scale: number, dx: number, dy: number) => {
  const place = ([x, y]: Point): Point => [dx + (512 - y) * scale, dy - (x - 512) * scale];
  return {
    outline: [...arc(392, 352, 95, 180, 270), ...arc(632, 352, 95, 270, 360), ...arc(632, 540, 95, 0, 90), [406, 635] as Point, [406, 767] as Point, [297, 767] as Point].map(place),
    hole: roundedRect(404.5, 351.5, 213.5, 189, 48).map(place),
  };
};
export const HEAD_MARK = mark(1 / 400, 1.5, 0);
export const LOCK_MARK = mark(1 / 700, 0, 0);
