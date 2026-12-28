/**
 * The hare as a skeleton: hips, spine, shoulders, neck, head, ears, tail and four legs of three bones each. A stride is eight key
 * poses, joined by smooth curves, and any moment of it can be drawn on the dot grid.
 */
type Point = [number, number];
type Bone = [from: Point, to: Point, r0: number, r1: number];

export const HARE = { cols: 70, rows: 45 };
const SCALE = 0.86; // Dots for each unit of the skeleton.
const GROUND = 51.3;
const RAD = Math.PI / 180;

// Eight keys: stretched, falling, front feet land, front feet push, gathered, hind feet land, hind feet push, leaving the ground.
const KEYS = {
  hipX: [24, 24, 26, 29, 32, 32, 29, 26],
  hipY: [34.5, 33, 31, 30, 31.5, 34.5, 36, 35.5],
  chestX: [50, 50, 49, 48, 46, 47, 49, 50],
  chestY: [34.5, 36, 37.5, 36.5, 33.5, 31, 30.5, 32],
  arch: [0.5, 1, 2.5, 5, 7, 5.5, 3, 1],
  neck: [-36, -33, -36, -44, -48, -48, -44, -39], // Angle of the neck.
  head: [14, 10, 12, 22, 34, 32, 24, 18], // Angle of the head: the nose dips as the body gathers.
  ear: [196, 204, 218, 224, 214, 199, 190, 190], // The ears lie back at speed and lift as the front feet land.
  tail: [200, 206, 222, 236, 240, 226, 208, 198],
  thigh: [116, 106, 80, 42, 18, 28, 62, 100],
  shin: [148, 160, 166, 142, 98, 106, 124, 138],
  foot: [160, 186, 198, 160, 56, 6, 26, 98],
  arm: [34, 56, 82, 104, 112, 74, 44, 30],
  fore: [8, 44, 88, 122, 160, 142, 76, 20],
  paw: [22, 38, 52, 112, 196, 200, 128, 48],
};
type Key = keyof typeof KEYS;

/** The value of a key at a moment of the stride, on a closed Catmull-Rom curve. */
function at(key: Key, phase: number) {
  const k = KEYS[key], f = (((phase % 1) + 1) % 1) * k.length, i = Math.floor(f), t = f - i, v = (n: number) => k[(i + n + k.length) % k.length]!;
  const [a, b, c, d] = [v(-1), v(0), v(1), v(2)];
  return b + (t / 2) * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}
const go = ([x, y]: Point, angle: number, length: number): Point => [x + Math.cos(angle * RAD) * length, y + Math.sin(angle * RAD) * length];

const hindLeg = (hip: Point, p: number): Bone[] => {
  const knee = go(hip, at('thigh', p), 8.5), hock = go(knee, at('shin', p), 9.5), ball = go(hock, at('foot', p), 8), toe = go(ball, at('foot', p) * 0.6 + (at('foot', p) > 90 ? 40 : 0), 2.5);
  return [[hip, knee, 8.6, 5.4], [knee, hock, 4.9, 2.2], [hock, ball, 2, 1.9], [ball, toe, 1.9, 1.4]];
};
const foreLeg = (chest: Point, p: number): Bone[] => {
  const elbow = go(chest, at('arm', p), 6.5), wrist = go(elbow, at('fore', p), 8.5), toe = go(wrist, at('paw', p), 3.4);
  return [[chest, elbow, 4.8, 2.9], [elbow, wrist, 2.5, 1.7], [wrist, toe, 1.7, 1.6]];
};
const ear = (root: Point, angle: number, bend: number): Bone[] => {
  const mid = go(root, angle, 10), tip = go(mid, angle + bend, 11);
  return [[root, mid, 1.7, 3], [mid, tip, 3, 0.9]];
};

/** Ordered thresholds, so light breaks into dark in an even pattern. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export type Pose = { rows: string[]; coin: Point };

/** Draws the hare at a moment of its stride, from 0 to 1. */
export function hareAt(phase: number): Pose {
  const grid = Array.from({ length: HARE.rows }, () => new Array<string>(HARE.cols).fill('.'));
  const unit = (n: number) => n / SCALE;
  const p = phase, hip: Point = [at('hipX', p), at('hipY', p)], chest: Point = [at('chestX', p), at('chestY', p)];

  // The lowest foot never goes through the ground: the whole body rides on it.
  const legs = { farHind: hindLeg([hip[0] + 2, hip[1] + 2], p - 0.07), farFore: foreLeg([chest[0] + 1.5, chest[1] + 2], p - 0.11), hind: hindLeg([hip[0] - 0.5, hip[1] + 2], p), fore: foreLeg([chest[0], chest[1] + 2.5], p) };
  const low = Math.max(...Object.values(legs).flat().map(([, b, , r]) => b[1] + r)), lift = Math.min(0, GROUND - low);

  /** `light` is how far light reaches down from the top edge of a part; `gap` leaves a line of field around it. */
  const part = (bones: Bone[], light: number, gap = 0) => {
    for (let y = 0; y < HARE.rows; y++) for (let x = 0; x < HARE.cols; x++) {
      let best = 9, nx = 0, ny = 0, near = 9;
      for (const [[ax, ay], [bx, by], r0, r1] of bones) {
        const dx = bx - ax, dy = by - ay, px = unit(x) - ax, py = unit(y) - lift - ay, t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
        const r = r0 + (r1 - r0) * t, ox = px - dx * t, oy = py - dy * t, d = Math.hypot(ox, oy);
        near = Math.min(near, d - r);
        if (d / r < best) { best = d / r; nx = ox / r; ny = oy / r; }
      }
      const row = grid[y]!;
      if (near <= 0) {
        const lit = -ny * 0.96 - nx * 0.22;
        row[x] = lit > 1 - light + (BAYER[(y % 4) * 4 + (x % 4)]! / 16) * light * 0.75 ? 'W' : 'K';
      } else if (near <= unit(gap)) row[x] = '.';
    }
  };
  /** A round of whole dots, centered on a dot. */
  const disc = (center: Point, r: number, ink: string) => {
    const cx = Math.round(center[0] * SCALE), cy = Math.round((center[1] + lift) * SCALE);
    for (let y = 0; y < HARE.rows; y++) for (let x = 0; x < HARE.cols; x++) if (Math.hypot(x - cx, y - cy) <= r) grid[y]![x] = ink;
  };

  const neck = go([chest[0] + 1, chest[1] - 2], at('neck', p), 13.5), nod = at('head', p), skull = neck, muzzle = go(skull, nod, 5.8), cheek = go(skull, nod + 52, 2.6);
  const crown = go(skull, nod + 222, 4.6), sweep = at('ear', p), lag = at('ear', p - 0.09) - sweep;

  part(legs.farHind.slice(1), 0);
  part(legs.farFore, 0);
  part(ear([crown[0] - 0.5, crown[1] + 1.8], sweep - 17, -lag * 0.8), 0);
  const rump = go(hip, 186, 9);
  disc(go(rump, at('tail', p), 3.6), 3.2, 'W');

  // Spine: deep at the haunch and the chest, narrow at the waist.
  const arch = at('arch', p), spine: Bone[] = [], along = (t: number): Point => { const m: Point = [(hip[0] + chest[0]) / 2, (hip[1] + chest[1]) / 2 - arch * 1.6 - 1]; const u = 1 - t; return [u * u * hip[0] + 2 * u * t * m[0] + t * t * chest[0], u * u * hip[1] + 2 * u * t * m[1] + t * t * chest[1]]; };
  const girth = (t: number) => 9.6 * (1 - t) + 7.6 * t - 1.2 * Math.sin(Math.PI * t);
  for (let i = 0; i < 6; i++) spine.push([along(i / 6), along((i + 1) / 6), girth(i / 6), girth((i + 1) / 6)]);
  part([...spine, [[chest[0], chest[1] - 1], skull, 6.4, 4.8]], 0.52);
  part(legs.hind.slice(0, 1), 0.3);
  part(legs.hind.slice(1), 0, 0.9);
  part(legs.hind.slice(0, 1), 0.3);
  part(legs.fore.slice(1), 0, 0.9);
  part([[skull, muzzle, 6, 3.9], [skull, cheek, 5.8, 5.2]], 0.34);
  part(ear(crown, sweep, -lag), 0.8, 0.9);

  const eye = go(skull, nod - 30, 3), ex = Math.round(eye[0] * SCALE), ey = Math.round((eye[1] + lift) * SCALE);
  for (const [x, y] of [[ex, ey], [ex + 1, ey], [ex, ey + 1], [ex + 1, ey + 1]] as Point[]) if (grid[y]) grid[y]![x] = 'Y';
  const coin = go(muzzle, nod + 16, 6.4);
  disc(coin, 3.2, 'Y');
  return { rows: grid.map((row) => row.join('')), coin: [coin[0] * SCALE, (coin[1] + lift) * SCALE] };
}

/** The hare at full stretch, for still pictures. */
export const hare = hareAt(0.02).rows;
