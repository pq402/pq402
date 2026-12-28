import { HARE, hareAt, STRETCHED, STRIDE_COLS, type Pose } from '../dot-matrix/art/hare-rig';

/**
 * The hero as one drawing on one dot grid. A field of dots climbs the sides of the headline and moves like grass, the hare gallops
 * through it from left to right, its wake turns to text that lifts off and thins out, and the light it touches fires.
 */
const SPEED = 84; // Columns a second: a stride takes three quarters of a second.
const HOLD = 0.9; // The hare stands at full stretch before it first leaves.
const GAP = 52; // Columns between leaving on the right and entering on the left.
const LIFE = 0.95; // The longest a character lasts where the hare was.
const FEET = 3; // Rows of field below the feet.
const TOP = 0.41; // The largest dot, as a share of the pitch.
const STEPS = 9; // Dot sizes.
const TEXT = 'HTTP/1.1 402 PAYMENT REQUIRED  ML-DSA-44  TXV2 0X82  X402  SOLANA PAYMENT  ';
const RAMP = '#%*+=-:.';

export const FIELD_ROWS = HARE.rows + FEET + 1;

const noise = (x: number, y: number) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n); };
const smooth = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * The dots a pose covers, 1 for each: its own dots, the gaps they enclose, and gaps up to three dots wide between two of them. Light
 * passes behind all of these.
 */
export function bodyOf(rows: string[]): Uint8Array {
  const { cols, rows: tall } = HARE, body = new Uint8Array(cols * tall).fill(1), open: number[] = [];
  const ink = (x: number, y: number) => (rows[y]?.[x] ?? '.') !== '.';
  // The field runs in from the edges. Whatever it can't reach is inside the hare.
  const spread = (x: number, y: number) => { if (x < 0 || x >= cols || y < 0 || y >= tall || !body[y * cols + x] || ink(x, y)) return; body[y * cols + x] = 0; open.push(y * cols + x); };
  for (let x = 0; x < cols; x++) { spread(x, 0); spread(x, tall - 1); }
  for (let y = 0; y < tall; y++) { spread(0, y); spread(cols - 1, y); }
  for (let k = 0; k < open.length; k++) { const x = open[k]! % cols, y = (open[k]! - x) / cols; spread(x + 1, y); spread(x - 1, y); spread(x, y + 1); spread(x, y - 1); }
  const reach = (x: number, y: number, dx: number, dy: number) => { for (let n = 1; n <= 3; n++) if (ink(x + dx * n, y + dy * n)) return n; return 9; };
  for (const c of open) {
    const x = c % cols, y = (c - x) / cols;
    if ([[1, 0], [0, 1], [1, 1], [1, -1]].some(([dx, dy]) => reach(x, y, dx!, dy!) + reach(x, y, -dx!, -dy!) <= 4)) body[c] = 1;
  }
  return body;
}

/** One pose for each column of a stride, drawn when it is first needed, starting from full stretch. */
const poses: (Pose & { body: Uint8Array })[] = [];
const poseAt = (column: number) => {
  const i = column % STRIDE_COLS;
  if (!poses[i]) { const pose = hareAt(STRETCHED + i / STRIDE_COLS); poses[i] = { ...pose, body: bodyOf(pose.rows) }; }
  return poses[i];
};
type Spark = { x: number; y: number; vx: number; vy: number; born: number; life: number; char: string };

export type HeroField = { stop: () => void };

/**
 * `hero` holds both canvases, `node` is the light and its label, and `onTouch` hears when the hare reaches it (true) and when a new run
 * begins (false).
 */
export function heroField(hero: HTMLElement, back: HTMLCanvasElement, front: HTMLCanvasElement, node: HTMLElement, onTouch: (on: boolean) => void): HeroField {
  const field = back.getContext('2d'), ctx = front.getContext('2d');
  if (!field || !ctx) return { stop() {} };
  const style = getComputedStyle(front), color = (name: string) => style.getPropertyValue(name).trim();
  const ink = { K: color('--pq-dark'), W: color('--pq-white'), Y: color('--pq-spark') }, pink = color('--pq-pink'), orange = color('--pq-orange'), deep = color('--pq-deep');
  let cols = 0, rows = 0, cell = 10, pitch = 10, start = 0, lightX = 0, lightY = 0, crowded = false;
  let left = new Float32Array(), sparks: Spark[] = [], tiles: { orange: CanvasPattern[]; deep: CanvasPattern[] } = { orange: [], deep: [] };
  let time = 0, last = 0, frame = 0, seen = false, fired = -9, touched = false, painted = -1, drawn = '', hareX = 0;

  const tile = (fill: string, step: number) => {
    const c = document.createElement('canvas'); c.width = c.height = cell;
    const t = c.getContext('2d')!; t.fillStyle = fill; t.beginPath(); t.arc(cell / 2, cell / 2, (TOP * cell * step) / STEPS, 0, 7); t.fill();
    return field.createPattern(c, 'repeat')!;
  };

  const measure = () => {
    const w = hero.offsetWidth, h = hero.offsetHeight;
    // The still picture is sized to the window by the stylesheet, and the living one takes its size.
    const still = [...hero.querySelectorAll<HTMLElement>('[data-still]')].find((e) => e.offsetHeight);
    pitch = Math.max(4, Math.round((still?.getBoundingClientRect().height ?? 0) / FIELD_ROWS) || 8);
    cell = Math.max(4, Math.round(pitch * Math.min(2, devicePixelRatio)));
    cols = 2 * Math.ceil(w / pitch / 2); rows = Math.ceil(h / pitch);
    for (const c of [back, front]) { c.width = cols * cell; c.height = rows * cell; c.style.width = `${cols * pitch}px`; c.style.height = `${rows * pitch}px`; }
    const sizes = Array.from({ length: STEPS + 1 }, (_, i) => i);
    tiles = { orange: sizes.map((i) => tile(orange, i)), deep: sizes.map((i) => tile(deep, i)) };
    ctx.font = `600 ${cell * 1.12}px ${style.fontFamily}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    left = new Float32Array(cols * rows).fill(-9); sparks = []; painted = -1; drawn = '';
    start = Math.floor((cols - HARE.cols) / 2); // Always a whole column.
    // The light hangs at the height of the coin, on the hare's way out.
    lightX = Math.round(cols / 2 + Math.min(Math.max(46, 450 / pitch), cols / 2 - (w < 600 ? 12 : 130 / pitch))); lightY = rows - HARE.rows - FEET + 23;
    // On a phone the standing hare already covers the light, so the light first appears once the hare has left.
    crowded = start + poseAt(0).coin[0] + 8 > lightX;
    node.style.setProperty('--x', `${(lightX + 0.5) * pitch - (cols * pitch - w) / 2}px`);
    node.style.setProperty('--y', `${(FIELD_ROWS + 1) * pitch}px`);
  };

  /** How tall the field stands at a column, in rows: level under the headline, then up both sides, always moving a little. */
  const height = (x: number) => {
    const half = cols / 2, off = Math.abs(x + 0.5 - half), t = time, room = Math.max(0, Math.min(1, (half - 46) / 26)), open = smooth(0, 1.6, t);
    // Beside the headline on wide screens; only up to the button on narrow ones.
    const hill = smooth(Math.max(room && 34, half * 0.42), half * 1.04, off) * Math.max(16, (rows - FIELD_ROWS - 4) * 0.92 * room);
    const wind = Math.sin(x * 0.055 - t * 0.9) * 2.4 + Math.sin(x * 0.13 + t * 0.7) * 1.3 + Math.sin(x * 0.021 + t * 0.35) * 2.6;
    const gust = 7 * Math.exp(-(((x - hareX - 22) / 26) ** 2));
    return FIELD_ROWS + (hill + wind * (0.8 + (1.4 * hill) / 40) + gust) * open;
  };

  const paintField = () => {
    field.clearRect(0, 0, back.width, back.height);
    const level = new Uint8Array(cols * rows);
    for (let i = 0; i < cols; i++) {
      const h = height(i), fade = 13 + Math.max(0, h - FIELD_ROWS) * 0.75;
      for (let j = Math.max(0, Math.floor(rows - h)); j < rows; j++) {
        const up = rows - j, d = Math.min(1, (h - up) / fade), grain = (noise(i, j) - 0.5) * 0.16 * (1 - d);
        level[j * cols + i] = d <= 0 ? 0 : Math.round(Math.max(0, Math.min(1, 0.1 + 0.9 * d + grain)) * STEPS);
      }
    }
    for (let j = 0; j < rows; j++) {
      const set = rows - j <= 3 ? tiles.deep : tiles.orange;
      for (let i = 0; i < cols;) {
        const v = level[j * cols + i]!; let n = i + 1;
        while (n < cols && level[j * cols + n] === v) n++;
        if (v) { field.fillStyle = set[v]!; field.fillRect(i * cell, j * cell, (n - i) * cell, cell); }
        i = n;
      }
    }
  };

  const glyph = (i: number, j: number, char: string, fill: string) => {
    ctx.fillStyle = pink; ctx.fillRect(i * cell, j * cell, cell, cell);
    ctx.fillStyle = fill; ctx.fillText(char, (i + 0.5) * cell, (j + 0.54) * cell);
  };

  const draw = () => {
    const run = Math.max(0, time - HOLD), moved = Math.floor(run * SPEED), first = cols - start + GAP, lap = cols + HARE.cols + GAP;
    const x = moved < first ? start + moved : ((moved - first) % lap) - HARE.cols;
    const pose = poseAt(moved), top = rows - HARE.rows - FEET;
    if (x < hareX) { touched = false; onTouch(false); }
    hareX = x;
    const hidden = crowded && moved < first;
    if (!touched && !hidden && x + pose.coin[0] >= lightX - 3 && x < cols) { touched = true; onTouch(true); if (time > HOLD) fired = time; }

    // The field moves slowly, so it is painted 24 times a second.
    const beat = Math.floor(time * 24);
    if (beat !== painted) { painted = beat; paintField(); }
    const mark = `${x} ${beat}`;
    if (mark === drawn) return;
    drawn = mark;
    ctx.clearRect(0, 0, front.width, front.height);

    const dots = { K: new Path2D(), W: new Path2D(), Y: new Path2D() }, r = cell * 0.44, taken = new Set<number>();
    const dot = (key: 'K' | 'W' | 'Y', i: number, j: number, size = r) => { const cx = (i + 0.5) * cell, cy = (j + 0.5) * cell; dots[key].moveTo(cx + size, cy); dots[key].arc(cx, cy, size, 0, 7); };
    for (let j = 0; j < HARE.rows; j++) for (let i = Math.max(0, -x); i < HARE.cols && x + i < cols; i++) {
      const key = pose.rows[j]![i];
      if (key !== 'K' && key !== 'W' && key !== 'Y') continue;
      const c = (top + j) * cols + x + i;
      left[c] = time; taken.add(c); dot(key, x + i, top + j);
    }

    for (let j = Math.max(0, top); j < rows; j++) for (let i = 0; i < cols; i++) {
      const c = j * cols + i, age = time - left[c]!;
      if (age > LIFE || taken.has(c)) continue;
      const n = noise(i, j), a = age / (LIFE * (0.28 + 0.72 * n * n));
      if (a >= 1) {
        // Some characters lift off as they go.
        if (n > 0.3 && n < 0.352 && left[c]! > 0) sparks.push({ x: i, y: j, vx: 5 + noise(j, i) * 13, vy: -7 - noise(i + 9, j) * 13, born: time, life: 1.1 + noise(i, j + 5) * 1.5, char: TEXT.charAt((i + j * 11) % TEXT.length) });
        left[c] = -9;
        continue;
      }
      const word = a < 0.42;
      glyph(i, j, word ? TEXT.charAt((i + j * 11) % TEXT.length) : RAMP.charAt(((a - 0.42) / 0.58) * RAMP.length), word ? ink.K : orange);
    }

    sparks = sparks.filter((s) => time - s.born < s.life);
    for (const s of sparks) {
      const age = time - s.born, a = age / s.life, i = Math.round(s.x + s.vx * age + Math.sin(age * 3 + s.y) * 1.5), j = Math.round(s.y + s.vy * age);
      // They stay inside the field or just above it, clear of the headline.
      if (i < 0 || i >= cols || j < 0 || rows - j > height(i) + 4 || taken.has(j * cols + i)) continue;
      const char = s.char === ' ' || a > 0.5 ? RAMP.charAt(Math.max(0, (a - 0.5) * 2) * RAMP.length) : s.char;
      glyph(i, j, char, a < 0.5 ? ink.K : orange);
    }

    /** Whether the hare is in front of the light here. */
    const behind = (i: number, j: number) => i >= x && i < x + HARE.cols && j >= top && j < top + HARE.rows && pose.body[(j - top) * HARE.cols + i - x] === 1;

    // The touch: a ring of light runs out through the dots.
    const since = time - fired;
    if (since >= 0 && since < 1.1) {
      const radius = 4 + 46 * (1 - (1 - since / 1.1) ** 2.2), wide = 2.6 * (1 - since / 1.1) + 0.6, reach = Math.ceil(radius + wide);
      for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
        const i = lightX + dx, j = lightY + dy, off = Math.abs(Math.hypot(dx, dy) - radius);
        if (off > wide || i < 0 || i >= cols || j < 0 || j >= rows || rows - j > height(i) || behind(i, j) || noise(i, j) < since * 0.8) continue;
        dot(noise(j, i) > 0.72 ? 'W' : 'Y', i, j, r * (1 - (off / wide) * 0.5));
      }
    }
    // A stem of dots runs from the light up to its label, above the hare's ears.
    if (touched && !hidden) for (let j = lightY - 5; j >= Math.max(0, rows - FIELD_ROWS - 1); j--) {
      if ((lightY - j) % 2 && lightY - j < 5 + (time - (time > HOLD ? fired : -9)) * 90 && !taken.has(j * cols + lightX)) dot('K', lightX, j, r * 0.8);
    }
    // The light itself: a hollow ring that waits, then a full disc.
    const beatR = touched ? 3.4 + 1.6 * Math.max(0, 1 - since / 0.35) : 2.6 + 0.5 * Math.sin(time * 4);
    if (!hidden) for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
      const d = Math.hypot(dx, dy);
      if (d > beatR || (!touched && d < beatR - 1.3) || behind(lightX + dx, lightY + dy)) continue;
      dot('Y', lightX + dx, lightY + dy);
    }
    for (const key of ['K', 'W', 'Y'] as const) { ctx.fillStyle = ink[key]; ctx.fill(dots[key]); }
  };

  const tick = (now: number) => {
    frame = 0;
    if (!seen) return;
    if (time < HOLD && poses.length < STRIDE_COLS) { poseAt(poses.length); poseAt(poses.length % STRIDE_COLS); } // The stride is ready before the hare leaves.
    time += Math.min(0.05, (now - last) / 1000); // A slow frame or a hidden tab never makes the hare jump.
    last = now;
    draw();
    frame = requestAnimationFrame(tick);
  };
  const wake = () => { if (seen && !frame) { last = performance.now(); frame = requestAnimationFrame(tick); } };
  let wide = 0, tall = 0;
  const size = new ResizeObserver(() => { if (hero.offsetWidth === wide && hero.offsetHeight === tall) return; wide = hero.offsetWidth; tall = hero.offsetHeight; measure(); draw(); });
  const view = new IntersectionObserver((entries) => { seen = entries.some((entry) => entry.isIntersecting); wake(); });
  measure(); wide = hero.offsetWidth; tall = hero.offsetHeight; draw();
  size.observe(hero); view.observe(hero);
  return { stop: () => { size.disconnect(); view.disconnect(); cancelAnimationFrame(frame); } };
}
