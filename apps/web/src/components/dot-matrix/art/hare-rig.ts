/**
 * The hare as a skeleton that runs the way a hare does: a half-bound. Both hind feet land together, ahead of where the front feet
 * were, the back opens like a spring, the body flies at full stretch, the front feet land one after the other, and the body flies
 * again, folded, while the hind legs swing past. A foot on the ground is pinned to it and the leg is solved from the foot up, so
 * nothing slides. The roll of the hind foot, from about 17 to 123 degrees through a push, and the bound itself follow published
 * measurements of rabbits: PeerJ, https://www.ncbi.nlm.nih.gov/pmc/articles/PMC9208372/.
 */
type Point = [number, number];
type Bone = [from: Point, to: Point, r0: number, r1: number];
type Curve = readonly (readonly [time: number, value: number])[];

export const HARE = { cols: 78, rows: 45 };
/** Columns the hare covers in one stride. One pose for each keeps a planted foot on the same dots until it lifts. */
export const STRIDE_COLS = 64;
/** The moment of full stretch, both ends off the ground. */
export const STRETCHED = 0.36;
const SCALE = 0.86; // Dots for each unit of the skeleton.
const TRAVEL = STRIDE_COLS / SCALE;
const GROUND = 51.3;
const RAD = Math.PI / 180;

/** A value at a moment of the stride, on a smooth closed curve through keys at any spacing. */
function on(curve: Curve, phase: number) {
  const p = phase - Math.floor(phase), n = curve.length;
  const key = (i: number): [number, number] => { const [t, v] = curve[((i % n) + n) % n]!; return [t + Math.floor(i / n), v]; };
  let i = n - 1;
  while (i >= 0 && key(i)[0] > p) i--;
  const [t0, a] = key(i), [t1, b] = key(i + 1), [tb, va] = key(i - 1), [ta, vb] = key(i + 2), w = t1 - t0, u = (p - t0) / w;
  const m0 = ((b - va) / (t1 - tb)) * w, m1 = ((vb - a) / (ta - t0)) * w, uu = u * u, u3 = uu * u;
  return (2 * u3 - 3 * uu + 1) * a + (u3 - 2 * uu + u) * m0 + (3 * uu - 2 * u3) * b + (u3 - uu) * m1;
}

// The stride starts as the hind feet land. They push until 0.28, the front feet are down from 0.43 to 0.74.
const BODY = {
  hipX: [[0, 38], [0.14, 34.5], [0.28, 31.5], [0.4, 30], [0.52, 30.5], [0.66, 33.5], [0.8, 37.5], [0.91, 39.5]],
  hipY: [[0, 32], [0.1, 34.5], [0.2, 32.5], [0.28, 30], [0.37, 28], [0.48, 29.5], [0.6, 29], [0.73, 26], [0.86, 25], [0.94, 28]],
  chestX: [[0, 52.5], [0.14, 54.5], [0.28, 57], [0.4, 57.5], [0.54, 56.5], [0.68, 54], [0.82, 51.5], [0.92, 51.5]],
  chestY: [[0, 30.5], [0.12, 29], [0.26, 26], [0.36, 26.5], [0.46, 31.5], [0.57, 35.5], [0.67, 34.5], [0.76, 31], [0.88, 29]],
  arch: [[0, 6.6], [0.14, 3.6], [0.28, 0.6], [0.4, -0.4], [0.54, 1.4], [0.7, 4.6], [0.84, 7.4]],
  neck: [[0, -44], [0.16, -42], [0.36, -32], [0.5, -36], [0.62, -44], [0.8, -45]], // Angle of the neck.
  head: [[0, 28], [0.16, 22], [0.36, 13], [0.52, 14], [0.68, 24], [0.86, 31]], // Angle of the head.
  tail: [[0, 226], [0.2, 208], [0.36, 200], [0.56, 220], [0.74, 240]],
} satisfies Record<string, Curve>;

/** Where a foot is while it swings, from its hip or shoulder, and the angle of its last long bone through the whole stride. */
type Leg = { down: number; up: number; land: number; swing: readonly (readonly [time: number, x: number, y: number])[]; roll: Curve };
const HIND: Leg = {
  down: 0, up: 0.28, land: 48.5,
  swing: [[0.35, -23, 12.5], [0.44, -23, 7.5], [0.54, -15, 7], [0.64, -4, 10.5], [0.74, 7, 13], [0.84, 16, 14.5], [0.93, 17, 17.5]],
  roll: [[0, 26], [0.06, 18], [0.14, 34], [0.22, 78], [0.28, 122], [0.35, 150], [0.44, 176], [0.54, 184], [0.64, 142], [0.74, 82], [0.84, 32], [0.93, 18]],
};
const FORE: Leg = {
  down: 0.5, up: 0.73, land: 69.5,
  swing: [[0.79, -8, 12], [0.88, -8, 8], [0.98, -3, 7.5], [0.1, 4, 9], [0.22, 12, 7.5], [0.33, 18.5, 4.5], [0.42, 18, 9]],
  roll: [[0.5, 48], [0.58, 78], [0.66, 104], [0.73, 140], [0.79, 180], [0.88, 212], [0.98, 200], [0.1, 124], [0.22, 58], [0.33, 14], [0.42, 22]],
};

const go = ([x, y]: Point, angle: number, length: number): Point => [x + Math.cos(angle * RAD) * length, y + Math.sin(angle * RAD) * length];
const since = (p: number, from: number) => p - from - Math.floor(p - from);

/** The foot on the ground stays where it landed while the body passes over it. In the air it follows its swing. */
function foot(leg: Leg, root: (p: number) => Point, p: number, floor: number): Point {
  const t = since(p, leg.down), stance = since(leg.up, leg.down);
  const planted = (s: number): Point => [leg.land - s * TRAVEL, floor];
  if (t <= stance) return planted(t);
  const keys: [number, Point][] = [[0, planted(0)], [stance * 0.5, planted(stance * 0.5)], [stance, planted(stance)]];
  for (const [time, x, y] of leg.swing) { const [rx, ry] = root(time); keys.push([since(time, leg.down), [rx + x, ry + y]]); }
  return [on(keys.map(([k, v]) => [k, v[0]] as const), t), Math.min(floor, on(keys.map(([k, v]) => [k, v[1]] as const), t))];
}

/** Two bones between fixed ends. `bend` is the side the joint points to: 1 for a knee, -1 for an elbow. */
function joint(a: Point, b: Point, l0: number, l1: number, bend: 1 | -1): Point {
  const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.min(l0 + l1 - 0.05, Math.max(Math.abs(l0 - l1) + 0.05, Math.hypot(dx, dy)));
  const turn = Math.acos(Math.max(-1, Math.min(1, (l0 * l0 + d * d - l1 * l1) / (2 * l0 * d)))) / RAD;
  return go(a, Math.atan2(dy, dx) / RAD - bend * turn, l0);
}

const hipAt = (p: number): Point => [on(BODY.hipX, p), on(BODY.hipY, p)];
const chestAt = (p: number): Point => [on(BODY.chestX, p), on(BODY.chestY, p)];
const THIGH = 10, SHIN = 11.5, FOOT = 9, ARM = 7.5, FOREARM = 10, PAW = 3.6;

/** `late` and `ahead` set the other leg of a pair off in time and place. */
const hindLeg = (p: number, late = 0, ahead = 0): Bone[] => {
  const root = (t: number): Point => { const [x, y] = hipAt(t + late); return [x + ahead, y + 2]; };
  const q = p - late, hip = root(q), ball = foot({ ...HIND, land: HIND.land + ahead }, root, q, GROUND - 1.7), roll = on(HIND.roll, q);
  const hock = go(ball, roll + 180, FOOT), knee = joint(hip, hock, THIGH, SHIN, 1), end = go(knee, Math.atan2(hock[1] - knee[1], hock[0] - knee[0]) / RAD, SHIN);
  const flat = since(q, HIND.down) <= HIND.up ? 0 : roll * 0.75, toe = go(ball, flat, 2.8);
  return [[hip, knee, 8.8, 5.2], [knee, end, 4.8, 2.1], [end, ball, 2, 1.8], [ball, toe, 1.7, 1.4]];
};
const foreLeg = (p: number, late = 0, ahead = 0): Bone[] => {
  const root = (t: number): Point => { const [x, y] = chestAt(t + late); return [x + ahead, y + 2.5]; };
  const q = p - late, chest = root(q), toe = foot({ ...FORE, land: FORE.land + ahead }, root, q, GROUND - 1.5);
  const wrist = go(toe, on(FORE.roll, q) + 180, PAW), elbow = joint(chest, wrist, ARM, FOREARM, -1), end = go(elbow, Math.atan2(wrist[1] - elbow[1], wrist[0] - elbow[0]) / RAD, FOREARM);
  return [[chest, elbow, 5, 2.9], [elbow, end, 2.5, 1.6], [end, toe, 1.6, 1.5]];
};
const ear = (root: Point, angle: number, bend: number): Bone[] => {
  const mid = go(root, angle, 10), tip = go(mid, angle + bend, 11);
  return [[root, mid, 1.7, 3], [mid, tip, 3, 0.9]];
};

/** The head: it rides the neck, but like a real hare's it stays far steadier than the chest below it. */
const LEVEL = 23.6;
const skullAt = (p: number): Point => { const [x, y] = chestAt(p), [sx, sy] = go([x + 1, y - 2], on(BODY.neck, p), 13.5); return [sx, sy + (LEVEL - sy) * 0.45]; };
/** The ears trail the head: they stream back in flight, and lift when it drops or slows. */
const earAt = (p: number) => { const a = skullAt(p - 0.09), b = skullAt(p - 0.03); return 197 + (b[1] - a[1]) * 7 - (b[0] - a[0]) * 6; };

/** Every bone at a moment, for tests and drawing. */
export const legsAt = (p: number) => ({ farHind: hindLeg(p, 0.03, 3), farFore: foreLeg(p, -0.08, -2), hind: hindLeg(p), fore: foreLeg(p) });

/** Ordered thresholds, so light breaks into dark in an even pattern. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export type Pose = { rows: string[]; coin: Point };

/** Draws the hare at a moment of its stride, from 0 to 1. */
export function hareAt(phase: number): Pose {
  const grid = Array.from({ length: HARE.rows }, () => new Array<string>(HARE.cols).fill('.'));
  const unit = (n: number) => n / SCALE;
  const p = phase, hip = hipAt(p), chest = chestAt(p), legs = legsAt(p);

  /** `light` is how far light reaches down from the top edge of a part; `gap` leaves a line of field around it. */
  const part = (bones: Bone[], light: number, gap = 0) => {
    // Only the dots around these bones are measured.
    const pad = unit(gap) + 0.5, span = (axis: 0 | 1, end: number): [number, number] => [Math.max(0, Math.floor(Math.min(...bones.map(([f, t, r0, r1]) => Math.min(f[axis] - r0, t[axis] - r1) - pad)) * SCALE)), Math.min(end - 1, Math.ceil(Math.max(...bones.map(([f, t, r0, r1]) => Math.max(f[axis] + r0, t[axis] + r1) + pad)) * SCALE))];
    const [x0, x1] = span(0, HARE.cols), [y0, y1] = span(1, HARE.rows);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      let best = 9, nx = 0, ny = 0, near = 9;
      for (const [[ax, ay], [bx, by], r0, r1] of bones) {
        const dx = bx - ax, dy = by - ay, px = unit(x) - ax, py = unit(y) - ay, t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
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
    const cx = Math.round(center[0] * SCALE), cy = Math.round(center[1] * SCALE);
    for (let y = 0; y < HARE.rows; y++) for (let x = 0; x < HARE.cols; x++) if (Math.hypot(x - cx, y - cy) <= r) grid[y]![x] = ink;
  };

  const skull = skullAt(p), nod = on(BODY.head, p), muzzle = go(skull, nod, 5.8), cheek = go(skull, nod + 52, 2.6);
  const crown = go(skull, nod + 222, 4.6), sweep = earAt(p), lag = earAt(p - 0.1) - sweep;

  part(legs.farHind.slice(1), 0);
  part(legs.farFore, 0);
  part(ear([crown[0] - 0.5, crown[1] + 1.8], sweep - 17, -lag * 0.8), 0);
  const rump = go(hip, 186, 9);
  disc(go(rump, on(BODY.tail, p), 3.6), 3.2, 'W');

  // Spine: deep at the haunch and the chest, narrow at the waist.
  const arch = on(BODY.arch, p), spine: Bone[] = [], along = (t: number): Point => { const m: Point = [hip[0] + (chest[0] - hip[0]) * 0.44, (hip[1] + chest[1]) / 2 - arch * 1.6 - 1]; const u = 1 - t; return [u * u * hip[0] + 2 * u * t * m[0] + t * t * chest[0], u * u * hip[1] + 2 * u * t * m[1] + t * t * chest[1]]; };
  const girth = (t: number) => 9.6 * (1 - t) + 7.6 * t - 1.2 * Math.sin(Math.PI * t);
  for (let i = 0; i < 6; i++) spine.push([along(i / 6), along((i + 1) / 6), girth(i / 6), girth((i + 1) / 6)]);
  part([...spine, [[chest[0], chest[1] - 1], skull, 6.4, 4.8]], 0.52);
  part(legs.hind.slice(0, 1), 0.3);
  part(legs.hind.slice(1), 0, 0.9);
  part(legs.hind.slice(0, 1), 0.3);
  part(legs.fore.slice(1), 0, 0.9);
  part([[skull, muzzle, 6, 3.9], [skull, cheek, 5.8, 5.2]], 0.34);
  part(ear(crown, sweep, -lag), 0.8, 0.9);

  const eye = go(skull, nod - 30, 3), ex = Math.round(eye[0] * SCALE), ey = Math.round(eye[1] * SCALE);
  for (const [x, y] of [[ex, ey], [ex + 1, ey], [ex, ey + 1], [ex + 1, ey + 1]] as Point[]) if (grid[y]) grid[y]![x] = 'Y';
  const coin = go(muzzle, nod + 16, 6.4);
  disc(coin, 3.2, 'Y');
  return { rows: grid.map((row) => row.join('')), coin: [coin[0] * SCALE, coin[1] * SCALE] };
}

/** The hare at full stretch, for still pictures. */
export const hare = hareAt(STRETCHED).rows;
