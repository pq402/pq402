import type { Point } from './key-shape';

/** A flat outline made solid: two faces, a bevel and the walls. Six numbers a corner: position and normal. */
const area = (p: readonly Point[]) => p.reduce((sum, [x, y], i) => { const [u, v] = p[(i + 1) % p.length]!; return sum + x * v - u * y; }, 0) / 2;
const wound = (p: readonly Point[], sign: 1 | -1) => (Math.sign(area(p)) === sign ? [...p] : [...p].reverse());
const normal = (a: Point, b: Point): Point => { const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1; return [dy / len, -dx / len]; };

/** Moves each corner inwards, along the line that halves its angle. */
function inset(p: readonly Point[], by: number): Point[] {
  return p.map((point, i) => {
    const n1 = normal(p[(i + p.length - 1) % p.length]!, point), n2 = normal(point, p[(i + 1) % p.length]!);
    const nx = n1[0] + n2[0], ny = n1[1] + n2[1], len = Math.hypot(nx, ny) || 1, k = by / Math.max(0.5, (nx * n1[0] + ny * n1[1]) / len);
    return [point[0] - (nx / len) * k, point[1] - (ny / len) * k];
  });
}

const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];
/** Ear clipping, with one bridge to a hole. The outlines here have about a hundred corners at most. */
export function triangles(outline: readonly Point[], hole?: readonly Point[]): [Point, Point, Point][] {
  let p = wound(outline, 1);
  if (hole) {
    const h = wound(hole, -1), hi = h.reduce((best, q, i) => (q[0] > h[best]![0] ? i : best), 0), from = h[hi]!;
    const sees = (to: Point) => p.every((a, i) => { const b = p[(i + 1) % p.length]!; return a === to || b === to || !(cross(from, to, a) * cross(from, to, b) < 0 && cross(a, b, from) * cross(a, b, to) < 0); });
    const pi = p.map((q, i) => ({ i, d: Math.hypot(q[0] - from[0], q[1] - from[1]) })).sort((a, b) => a.d - b.d).find(({ i }) => p[i]![0] > from[0] && sees(p[i]!))!.i;
    p = [...p.slice(0, pi + 1), ...h.slice(hi), ...h.slice(0, hi + 1), ...p.slice(pi)];
  }
  const out: [Point, Point, Point][] = [], left = [...p];
  while (left.length > 2) {
    const n = left.length, corner = (k: number) => [left[(k + n - 1) % n]!, left[k]!, left[(k + 1) % n]!] as [Point, Point, Point];
    const ear = left.findIndex((_, k) => {
      const [a, b, c] = corner(k);
      return cross(a, b, c) > 1e-9 && left.every((q) => same(q, a) || same(q, b) || same(q, c) || !(cross(a, b, q) >= 0 && cross(b, c, q) >= 0 && cross(c, a, q) >= 0));
    });
    // Three corners in a line make no ear. Dropping one changes nothing.
    if (ear < 0) { const flat = left.findIndex((_, k) => Math.abs(cross(...corner(k))) <= 1e-9); left.splice(Math.max(0, flat), 1); continue; }
    out.push(corner(ear));
    left.splice(ear, 1);
  }
  return out;
}

export function solid(outline: readonly Point[], { hole, depth, bevel = 0.05, z = 0 }: { hole?: readonly Point[]; depth: number; bevel?: number; z?: number }): number[] {
  const data: number[] = [], put = (x: number, y: number, h: number, nx: number, ny: number, nz: number) => { data.push(x, y, z + h, nx, ny, nz); };
  const o = wound(outline, 1), h = hole && wound(hole, -1), half = depth / 2, wall = half - bevel;
  const io = inset(o, bevel), ih = h && inset(h, Math.min(bevel, 0.03));
  for (const [a, b, c] of triangles(io, ih)) {
    for (const q of [a, b, c]) put(q[0], q[1], half, 0, 0, 1);
    for (const q of [a, c, b]) put(q[0], q[1], -half, 0, 0, -1);
  }
  const side = (ring: Point[], inner: Point[]) => ring.forEach((a, i) => {
    const n = ring.length, j = (i + 1) % n, b = ring[j]!, flat = normal(a, b);
    // Neighbours that turn only a little share a normal, so curves look round and corners stay sharp.
    const shared = (m: Point): Point => { if (m[0] * flat[0] + m[1] * flat[1] < 0.8) return flat; const x = m[0] + flat[0], y = m[1] + flat[1], l = Math.hypot(x, y); return [x / l, y / l]; };
    const na = shared(normal(ring[(i + n - 1) % n]!, a)), nb = shared(normal(b, ring[(j + 1) % n]!)), ia = inner[i]!, ib = inner[j]!;
    const quad = (p: Point, ph: number, q: Point, qh: number, r: Point, rh: number, s: Point, sh: number, np: Point, nq: Point, up: number) => {
      const k = up ? Math.SQRT1_2 : 1;
      for (const [v, z1, m] of [[p, ph, np], [q, qh, nq], [r, rh, nq], [p, ph, np], [r, rh, nq], [s, sh, np]] as const) put(v[0], v[1], z1, m[0] * k, m[1] * k, up * k);
    };
    quad(a, -wall, b, -wall, b, wall, a, wall, na, nb, 0);
    quad(a, wall, b, wall, ib, half, ia, half, na, nb, 1);
    quad(ia, -half, ib, -half, b, -wall, a, -wall, na, nb, -1);
  });
  side(o, io);
  if (h && ih) side(h, ih);
  return data;
}
