/** The dot-matrix kit. An artwork is a pure function on a grid of whole cells; everything here runs on the server. */
export type DotRole = 'main' | 'shade' | 'light' | 'accent' | 'field';
export type Dot = { role: DotRole; size: number };
/** Something that rides along a track, drawn on a disc of the ground color so the field never shows through it. x and y are where it rests. */
export type DotRider = { art: DotArt; x: number; y: number; track: [number, number]; second?: boolean };
export type DotArt = { cols: number; rows: number; at: (x: number, y: number) => Dot | null; riders?: DotRider[] };

/** Dot diameters, as a share of the pitch. FULL is for objects; the others step a field down to nothing. */
export const FULL = 0.78;
export const FADE = [0.12, 0.22, 0.32, 0.42, 0.52, 0.62] as const;
export const dot = (role: DotRole, size: number = FULL): Dot => ({ role, size });

// Signed distances in cells: negative is inside. Pass cell centers (x + .5, y + .5).
export type Sdf = (x: number, y: number) => number;
export type Point = readonly [number, number];
/** A box from (x0, y0) to (x1, y1), with rounded corners. Whole numbers fall between cells, so 2 to 6 is four cells wide. */
export const box = (x0: number, y0: number, x1: number, y1: number, radius = 0): Sdf => (x, y) => {
  const dx = Math.abs(x - (x0 + x1) / 2) - (x1 - x0) / 2 + radius, dy = Math.abs(y - (y0 + y1) / 2) - (y1 - y0) / 2 + radius;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius;
};
export const disc = (cx: number, cy: number, radius: number): Sdf => (x, y) => Math.hypot(x - cx, y - cy) - radius;
export const capsule = ([ax, ay]: Point, [bx, by]: Point, radius: number): Sdf => (x, y) => {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t) - radius;
};
/** One or more closed outlines, with the even-odd rule. */
export const polygon = (...outlines: Point[][]): Sdf => (x, y) => {
  let inside = false, near = Infinity;
  for (const points of outlines) points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]!;
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    near = Math.min(near, capsule(a, b, 0)(x, y));
  });
  return inside ? -near : near;
};
export const union = (...shapes: Sdf[]): Sdf => (x, y) => Math.min(...shapes.map((s) => s(x, y)));
export const intersect = (...shapes: Sdf[]): Sdf => (x, y) => Math.max(...shapes.map((s) => s(x, y)));
export const subtract = (from: Sdf, ...cuts: Sdf[]): Sdf => (x, y) => Math.max(from(x, y), ...cuts.map((s) => -s(x, y)));
/** Hollows a shape into a band, `width` cells wide inwards from its edge. */
export const outline = (shape: Sdf, width: number): Sdf => (x, y) => Math.max(shape(x, y), -shape(x, y) - width);
export const move = (shape: Sdf, dx: number, dy: number): Sdf => (x, y) => shape(x - dx, y - dy);
/** Is this cell in the shape? */
export const hit = (shape: Sdf, x: number, y: number) => shape(x + 0.5, y + 0.5) <= 0;

/** Ordered dithering: true for a share of cells equal to `amount` (0 to 1), in an even pattern. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
export const dither = (x: number, y: number, amount: number) => amount > (BAYER[(y & 3) * 4 + (x & 3)]! + 0.5) / 16;

/** How many cells you can step from here along (dx, dy) before leaving the shape, up to `max`. 1 is the edge itself. */
export const reach = (shape: Sdf, x: number, y: number, dx: number, dy: number, max: number) => {
  let n = 0;
  while (n < max && hit(shape, x + dx * n, y + dy * n)) n++;
  return n;
};
export type SolidOptions = {
  /** Thickness, seen at the lower right, in cells. */
  depth?: number;
  /** How far light reaches in from the top and left edges, in cells. */
  top?: number; left?: number;
  face?: DotRole; side?: DotRole; lit?: DotRole;
};
/** A thick slab: a face lit from the upper left, dithered into its own color, over a darker side. */
export const solid = (shape: Sdf, { depth = 3, top = 5, left = 3, face = 'main', side = 'shade', lit = 'light' }: SolidOptions = {}) => (x: number, y: number): Dot | null => {
  if (hit(shape, x, y)) {
    const up = top ? 1.15 - (reach(shape, x, y, 0, -1, top + 1) - 1) / top : 0;
    const across = left ? 0.8 - (reach(shape, x, y, -1, 0, left + 1) - 1) / left : 0;
    return dot(dither(x, y, Math.max(up, across)) ? lit : face);
  }
  for (let i = 1; i <= depth; i++) if (hit(shape, x - i, y - i)) return dot(side);
  return null;
};
/** The first layer that has a dot here wins. */
export const layers = (...all: ((x: number, y: number) => Dot | null)[]) => (x: number, y: number): Dot | null => {
  for (const layer of all) { const found = layer(x, y); if (found) return found; }
  return null;
};
/** Small pixel art, a character a cell: m main, s shade, l light, a accent, f field, anything else empty. */
const LETTERS: Record<string, DotRole> = { m: 'main', s: 'shade', l: 'light', a: 'accent', f: 'field' };
export const pixels = (...lines: string[]): DotArt => ({
  cols: Math.max(...lines.map((l) => l.length)), rows: lines.length,
  at: (x, y) => { const role = LETTERS[lines[y]?.[x] ?? '']; return role ? dot(role) : null; },
});

/**
 * One path per role and size. A run of dots is a line with round caps and the dash pattern `0 1`, which starts again at every
 * subpath: a dot at each whole step. Runs end .1 late, so rounding can never drop the last dot.
 */
export type DotPath = { role: DotRole; size: number; d: string };
export function dotPaths({ cols, rows, at }: DotArt): DotPath[] {
  const groups = new Map<string, DotPath>();
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols;) {
      const start = at(x, y), from = x++;
      if (!start) continue;
      for (let next = x < cols ? at(x, y) : null; next?.role === start.role && next.size === start.size; next = x < cols ? at(x, y) : null) x++;
      const key = `${start.role}${start.size}`, group = groups.get(key) ?? { ...start, d: '' };
      group.d += `M${from} ${y}h${x - from > 1 ? x - from - 1 : ''}.1`;
      groups.set(key, group);
    }
  }
  return [...groups.values()];
}
