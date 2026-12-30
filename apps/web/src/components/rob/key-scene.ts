import { BLANK, type Break, circle, COLLAR, cutsOf, HEAD, HEAD_MARK, type KeyShape, LENGTH, LOCK_MARK, pieces, type Point, roundedRect } from './key-shape';
import { solid } from './mesh';

/** Draws the lock and the key with WebGL, without a library. */
export type Ending = 'ready' | 'trying' | 'broken' | 'opened';

type Vec = [number, number, number];
type Mat = Float32Array;
const mul = (a: Mat, b: Mat): Mat => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!; return o; };
const move = (x: number, y: number, z: number): Mat => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
const turn = (axis: 0 | 1 | 2, a: number): Mat => {
  const m = move(0, 0, 0), [i, j] = [(axis + 1) % 3, (axis + 2) % 3] as [number, number], c = Math.cos(a), s = Math.sin(a);
  m[i * 4 + i] = c; m[i * 4 + j] = s; m[j * 4 + i] = -s; m[j * 4 + j] = c;
  return m;
};
const grow = (k: number): Mat => new Float32Array([k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1]);
const chain = (...all: Mat[]) => all.reduce(mul);
const lens = (fov: number, ratio: number): Mat => { const f = 1 / Math.tan(fov / 2), near = 1, far = 60; return new Float32Array([f / ratio, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]); };

const VERTEX = `attribute vec3 p; attribute vec3 n; uniform mat4 view; uniform mat4 model; varying vec3 N; varying vec3 P;
void main() { vec4 w = model * vec4(p, 1.); P = w.xyz; N = mat3(model) * n; gl_Position = view * w; }`;
/** A small photo studio: a soft box above, a strip light on the left, a pink floor. `dark` turns the room lights down and leaves the strip. */
const FRAGMENT = `precision highp float; varying vec3 N; varying vec3 P; uniform vec3 eye; uniform vec3 color; uniform float steel; uniform float dark; uniform float flash; uniform vec3 spot;
float box(vec2 p, vec2 size, float soft) { vec2 d = abs(p) - size; return smoothstep(soft, -soft, max(d.x, d.y)); }
vec3 room(vec3 r) {
  vec3 c = mix(vec3(.50, .27, .38), vec3(.80, .74, .77), smoothstep(-.55, .7, r.y));
  c *= 1. - .62 * exp(-pow((r.y + .02) * 5.5, 2.));
  c *= mix(1., .42, dark);
  float up = max(r.y, .001);
  c += vec3(1., .98, .96) * box(r.xz / up - vec2(.1, .35), vec2(1.15, .5), .16) * step(.001, r.y) * mix(.95, .62, dark);
  c += mix(vec3(1., .96, .98), vec3(1., .70, .90), dark) * box(vec2(r.x + .66, r.y - .06), vec2(.07, .62), .05) * mix(.75, 1.25, dark);
  return c;
}
void main() {
  if (steel < -.5) {
    float under = .50 * exp(-dot(P.xz / vec2(1.5, 2.2), P.xz / vec2(1.5, 2.2))) + .26 * exp(-dot((P.xz - vec2(4.6, 0.)) / vec2(2.6, .8), (P.xz - vec2(4.6, 0.)) / vec2(2.6, .8)));
    float a = under * (1. - dark); gl_FragColor = vec4(vec3(.36, .05, .20) * a, a); return;
  }
  vec3 n = normalize(N), v = normalize(eye - P); if (dot(n, v) < 0.) n = -n;
  vec3 r = reflect(-v, n), l = normalize(vec3(-.35, .85, .75));
  float lit = max(dot(n, l) * .8 + .2, 0.), edge = pow(1. - max(dot(n, v), 0.), 5.), fresnel = .045 + .75 * edge;
  vec3 around = room(r);
  float near = exp(-dot(P - spot, P - spot) * .9) * flash;
  vec3 metal = around * vec3(.90, .86, .88) * (.55 + .5 * lit);
  vec3 bounce = vec3(1., .55, .78) * max(-n.y, 0.) * .22;
  vec3 paint = color * ((.34 + .78 * lit) * mix(1., .92, dark) + bounce) + around * fresnel + vec3(1., .55, .80) * edge * dark * .55;
  vec3 c = mix(paint, metal * color, steel) + vec3(1., .62, .38) * near * 1.6;
  gl_FragColor = vec4(min(c, 1.), 1.);
}`;

const ORANGE: Vec = [1, 0.294, 0.122], STEEL: Vec = [1, 1, 1], GROOVE: Vec = [0.66, 0.62, 0.63], CREAM: Vec = [1, 0.965, 0.94], INK: Vec = [0.13, 0.115, 0.145], HOLE: Vec = [0.03, 0.02, 0.03];
type Part = { buffer: WebGLBuffer; count: number; color: Vec; steel: number };
type Group = 'head' | 'whole' | `piece${0 | 1 | 2 | 3}` | 'lock' | 'barrel' | 'floor' | 'shard';
/** The way it breaks, and whether it's the agent's own key or one of the wallet keys, which look different. */
export type Look = { how?: Break; wallet?: boolean };
/** Where the picture goes in its canvas, in CSS pixels. */
export type Frame = { x: number; y: number; width: number; height: number };
/** What the ground behind the key needs: where the lock is, how dark the room is and how long ago the key broke. */
export type Light = { x: number; y: number; /** About half the width of the lock and key, in pixels. */ reach: number; dark: number; since: number };

const REST = { gap: 1.7, twist: 0, fall: 0 };
const INSIDE = 0.85, LEAN = 0.5, FOV = 0.46;
/** From the chain's answer to the break: the key turns a little further, then nothing moves for a moment. */
export const STRAIN_MS = 210, HUSH_MS = 170, SNAP_MS = STRAIN_MS + HUSH_MS;
const outExpo = (t: number) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t));
const outQuad = (t: number) => t * (2 - t);
const inOut = (t: number) => t * t * (3 - 2 * t);
const part = (t: number) => Math.min(1, Math.max(0, t));
const mix = (a: number, b: number, k: number) => a + (b - a) * part(k);
/** Splinters of the blade: where each one flies and how it turns. */
const SHARDS = Array.from({ length: 13 }, (_, i) => { const r = (k: number) => { const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); }; return { v: [r(1) * 5 - 1.2, 1.2 + r(2) * 4.2, r(3) * 6 - 2] as Vec, spin: [r(4) * 9 - 4.5, r(5) * 9 - 4.5] as const, size: 0.35 + r(6) * 0.85 }; });

export class KeyScene {
  private readonly gl: WebGLRenderingContext | null;
  private readonly at: Record<string, WebGLUniformLocation | null> = {};
  private readonly groups: Record<Group, Part[]> = { head: [], whole: [], piece0: [], piece1: [], piece2: [], piece3: [], lock: [], barrel: [], floor: [], shard: [] };
  private pose = { ...REST };
  private from = { ...REST };
  private ending: Ending = 'ready';
  private shape: KeyShape = BLANK;
  private look: Look = {};
  private frame = 0;
  private started = 0;
  private last = 0;
  private dark = 0;
  private size = { width: 1, height: 1, ratio: 1 };
  private aim: Frame | null = null;
  /** Distance and place of the camera now. They glide to where the state wants them. */
  private shot: { far: number; x: number; y: number } | null = null;
  private seen = true;
  private slow = { frames: 0, time: 0, rounds: -1 };
  view = { yaw: 0, pitch: 0 };
  /** Called with each picture, for whatever is drawn behind the key. */
  onLight: ((light: Light) => void) | null = null;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly still: () => boolean) {
    this.gl = canvas.getContext('webgl', { alpha: true, antialias: true });
    if (this.gl) this.prepare(this.gl);
  }
  /** Without WebGL the caller shows a flat drawing. */
  get works() { return this.gl !== null && !this.gl.isContextLost(); }

  private prepare(gl: WebGLRenderingContext) {
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
    }
    gl.bindAttribLocation(program, 0, 'p'); gl.bindAttribLocation(program, 1, 'n');
    gl.linkProgram(program); gl.useProgram(program);
    for (const name of ['view', 'model', 'eye', 'color', 'steel', 'dark', 'flash', 'spot']) this.at[name] = gl.getUniformLocation(program, name);
    gl.enable(gl.DEPTH_TEST); gl.enableVertexAttribArray(0); gl.enableVertexAttribArray(1); gl.clearColor(0, 0, 0, 0); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.fill('lock', [
      [solid(roundedRect(-1.75, -1.6, 3.5, 4, 0.7), { depth: 1.5, bevel: 0.16, z: -0.75 }), INK, 0],
      [solid(circle(0, 0, 1.08), { hole: circle(0, 0, 0.84), depth: 0.3, bevel: 0.07 }), STEEL, 1],
      [solid(LOCK_MARK.outline.map(([x, y]): Point => [-y, x + 1.72]), { hole: LOCK_MARK.hole.map(([x, y]): Point => [-y, x + 1.72]), depth: 0.05, bevel: 0.01 }), ORANGE, 0],
    ]);
    this.fill('barrel', [[solid(circle(0, 0, 0.84), { depth: 0.1, bevel: 0.03 }), GROOVE, 1], [solid(roundedRect(-0.17, -0.54, 0.34, 1.04, 0.08, 3), { depth: 0.12, bevel: 0.005 }), HOLE, 0]]);
    const [x, y, z] = [9, -2.05, 7];
    this.fill('floor', [[[[-x, -z], [x, -z], [x, z], [-x, -z], [x, z], [-x, z]].flatMap(([a, b]) => [a! + 2, y, b!, 0, 1, 0]), INK, -1]]);
    this.fill('shard', [[solid([[-0.16, -0.07], [0.13, -0.1], [0.05, 0.12]], { depth: 0.07, bevel: 0.012 }), STEEL, 1]]);
    this.cut();
  }
  private fill(name: Group, parts: [number[], Vec, number][]) {
    const gl = this.gl!;
    for (const { buffer } of this.groups[name]) gl.deleteBuffer(buffer);
    this.groups[name] = parts.map(([data, color, steel]) => {
      const buffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      return { buffer, count: data.length / 6, color, steel };
    });
  }
  private cut() {
    const wallet = this.look.wallet === true;
    this.fill('head', [
      [solid(HEAD.outline, { hole: HEAD.hole, depth: 0.52, bevel: 0.12 }), wallet ? CREAM : ORANGE, 0], [solid(COLLAR, { depth: 0.6, bevel: 0.06 }), STEEL, 1],
      [solid(circle(2.45, 0.82, 0.35), { hole: circle(2.45, 0.82, 0.24), depth: 0.6, bevel: 0.05 }), STEEL, 1],
      [solid(HEAD_MARK.outline, { hole: HEAD_MARK.hole, depth: 0.56, bevel: 0.015 }), wallet ? INK : CREAM, 0],
    ]);
    const cuts = cutsOf(this.shape, this.look.how ?? 'snap'), broken = pieces(this.shape, cuts);
    this.count = broken.length;
    for (const [name, outline, last] of [['whole', pieces(this.shape, [])[0]!, true] as const, ...broken.map((one, i) => [`piece${i as 0 | 1 | 2 | 3}`, one, i === broken.length - 1] as const)]) {
      const xs = outline.map(([x]) => x), from = Math.max(Math.min(...xs) + 0.22, -LENGTH + 0.3), to = Math.max(...xs) - (name === 'whole' || name === 'piece0' ? 0 : 0.2);
      this.fill(name, [
        [solid(outline, { depth: 0.24, bevel: 0.035 }), STEEL, 1],
        ...(to - from > 0.1 && (!last || to - from > 0.4) ? [[solid(roundedRect(from, 0.08, to - from, 0.13, 0.05, 3), { depth: 0.262, bevel: 0.004 }), GROOVE, 1] as [number[], Vec, number]] : []),
      ]);
    }
  }
  private count = 1;

  resize(width: number, height: number, ratio = Math.min(2, window.devicePixelRatio || 1)) {
    this.size = { width, height, ratio }; this.shot = null;
    this.fit(); this.draw();
  }
  private fit() {
    const { width, height, ratio } = this.size, [w, h] = [Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio))];
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }
  /** Puts the lock and the key into a part of the canvas. The camera glides there, unless `now`. */
  place(aim: Frame, now = false) { this.aim = aim; if (now || this.still()) this.shot = null; this.wake(); }
  /** Off screen nothing is drawn. */
  watch(seen: boolean) { this.seen = seen; if (seen) this.wake(); else { cancelAnimationFrame(this.frame); this.frame = 0; } }

  /** Moves to a state. `cut` is the key of one transaction. */
  show(ending: Ending, look: Look = {}, cut?: KeyShape) {
    this.look = look; this.shape = cut ?? BLANK;
    if (this.gl) this.cut();
    // A new try starts with a whole key, outside the lock.
    const again = ending === 'trying' && (this.ending === 'broken' || this.ending === 'opened');
    this.from = again ? { ...REST } : { ...this.pose, fall: 0 };
    this.ending = ending; this.started = performance.now();
    this.wake();
  }
  private wake() {
    if (!this.gl) return;
    if (this.still()) { this.settle(); this.draw(); return; }
    if (this.seen && !this.frame) { this.last = 0; this.frame = requestAnimationFrame(this.step); }
  }
  private settle() {
    this.pose = { ...{ ready: REST, trying: { gap: 0, twist: 0.3, fall: 0 }, broken: { gap: 0, twist: LEAN, fall: 1 }, opened: { gap: 0, twist: Math.PI / 2, fall: 0 } }[this.ending] };
    this.dark = this.night; this.shot = null; this.started = -1e9;
  }
  private get night() { return this.ending === 'trying' || this.ending === 'broken' ? 1 : 0; }

  private readonly step = (now: number) => {
    const took = this.last ? Math.min(100, now - this.last) : 16, t = now - this.started, { from } = this;
    this.last = now;
    if (this.ending === 'trying') {
      // It goes in, meets the lock and works against it. It turns no further until the chain has answered.
      const work = Math.max(0, t - 420);
      this.pose = { gap: mix(from.gap, 0, inOut(part(t / 420))), twist: t < 420 ? mix(from.twist, 0, t / 420) : (0.25 + 0.05 * Math.sin(work / 520)) * (1 - Math.exp(-work / 650)), fall: 0 };
    } else if (this.ending === 'broken') {
      this.pose = { gap: mix(from.gap, 0, inOut(part(t / STRAIN_MS))), twist: mix(from.twist, LEAN, outQuad(part(t / STRAIN_MS))), fall: outExpo(Math.max(0, t - SNAP_MS) / 1900) };
    } else {
      const k = inOut(part(t / 800)), turned = this.ending === 'opened';
      this.pose = { gap: mix(from.gap, turned ? 0 : REST.gap, k), twist: mix(from.twist, turned ? Math.PI / 2 : 0, k), fall: 0 };
    }
    this.dark += (this.night - this.dark) * (1 - Math.exp(-took / 190));
    if (Math.abs(this.night - this.dark) < 0.004) this.dark = this.night;
    this.pace(took);
    // The room stays alive while the key waits. After an answer everything comes to rest.
    const rest = { ready: this.tired ? 1_200 : Infinity, trying: 60_000, broken: 3_600, opened: 2_400 }[this.ending];
    // However few frames there were, the last one shows the key in its place.
    if (t >= rest) this.shot = null;
    this.glide(took);
    this.draw(now);
    this.frame = t < rest && this.seen ? requestAnimationFrame(this.step) : 0;
  };
  /** Too slow even with few pixels: the waiting key then stands still, so that the page scrolls well. */
  private tired = false;
  /** A slow device gets fewer pixels, never fewer steps of the story. */
  private pace(took: number) {
    const s = this.slow;
    s.frames++; s.time += took;
    if (s.frames < 24 && s.time < 700) return;
    const each = s.time / s.frames;
    s.frames = s.time = 0;
    // Some phones hold every page at 30 frames a second to save power. That isn't slow.
    // The first round doesn't count, because the page is still starting. After that it takes two slow ones in a row.
    s.rounds = s.rounds < 0 ? 0 : each > 38 ? s.rounds + 1 : 0;
    if (s.rounds < 2) return;
    s.rounds = 0;
    if (this.size.ratio > 1) { this.size.ratio = each > 60 ? 1 : Math.max(1, this.size.ratio * 0.75); this.fit(); } else if (each > 60) this.tired = true;
  }
  private get target() {
    const { width, height } = this.size, aim = this.aim ?? { x: 0, y: 0, width, height }, tall = aim.width / aim.height < 1.25;
    const [wide, high] = this.ending === 'broken' ? (tall ? [7.6, 5.6] : [9.4, 5.1]) : tall ? [7.5, 5.4] : [8.2, 5.2], unit = Math.min(aim.width / wide, aim.height / high);
    return { far: height / (2 * Math.tan(FOV / 2) * unit), x: ((aim.x + aim.width / 2) / width) * 2 - 1, y: 1 - ((aim.y + aim.height / 2) / height) * 2, tall };
  }
  private glide(took: number) {
    const to = this.target;
    if (!this.shot) { this.shot = { far: to.far, x: to.x, y: to.y }; return; }
    const k = 1 - Math.exp(-took / (this.ending === 'broken' ? 420 : 300));
    for (const key of ['far', 'x', 'y'] as const) this.shot[key] += (to[key] - this.shot[key]) * k;
  }

  draw(now = performance.now()) {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return;
    const { width, height } = this.canvas, ratio = width / height, calm = this.still();
    const since = this.ending === 'broken' ? (calm ? 1e6 : now - this.started - SNAP_MS) : -1, broken = since >= 0;
    gl.viewport(0, 0, width, height); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const { gap, twist, fall } = this.pose, to = this.target, shot = this.shot ?? to;
    const sway = calm || this.ending !== 'ready' ? 0 : Math.sin(now / 1900) * part((now - this.started) / 2000);
    const { yaw, pitch } = this.view, spin = chain(turn(0, 0.24 + pitch + sway * 0.02), turn(1, (to.tall ? -0.98 : -0.7) + yaw + sway * 0.07));
    const far = shot.far, center: Vec = [(to.tall ? 1.75 : 1.95) + 0.9 * fall, -0.05 - 0.35 * fall, 0];
    const look = chain(move(0, 0, -far), spin, move(-center[0], -center[1], -center[2])), eye = eyeOf(spin, far, center), glass = lens(FOV, ratio);
    // Moves the picture without turning the camera.
    glass[8] = -shot.x; glass[9] = -shot.y;
    const view = mul(glass, look), cuts = cutsOf(this.shape, this.look.how ?? 'snap'), snapAt: Vec = [LENGTH - INSIDE + cuts[cuts.length >> 1]!, 0, 0];
    gl.uniformMatrix4fv(this.at.view!, false, view);
    gl.uniform3fv(this.at.eye!, eye); gl.uniform3fv(this.at.spot!, snapAt);
    gl.uniform1f(this.at.dark!, this.dark); gl.uniform1f(this.at.flash!, broken && !calm ? Math.exp(-since / 130) : 0);

    const seen = (i: 0 | 1) => { const w = view[3]! * snapAt[0] + view[15]!; return (view[i]! * snapAt[0] + view[12 + i]!) / w; };
    this.onLight?.({ x: ((seen(0) + 1) / 2) * this.size.width, y: ((1 - seen(1)) / 2) * this.size.height, reach: (this.size.height / (2 * Math.tan(FOV / 2) * far)) * 4.4, dark: this.dark, since });
    gl.enable(gl.BLEND); gl.depthMask(false); this.put('floor', move(0, 0, 0)); gl.depthMask(true); gl.disable(gl.BLEND);
    this.put('lock', turn(1, Math.PI / 2));
    this.put('barrel', chain(turn(0, -twist), turn(1, Math.PI / 2), move(0, 0, 0.06)));
    const root = chain(move(LENGTH - INSIDE + gap + sway * 0.05, 0, 0), turn(0, -twist));
    if (!broken) { this.put('head', root); this.put('whole', root); return; }
    // The tip stays in the lock. The rest comes away and hangs in the air. It comes to rest once, and nothing bounces.
    const how = this.look.how ?? 'snap', end = this.count - 1, x = LENGTH - INSIDE;
    this.put(`piece${end as 0 | 1 | 2 | 3}`, root);
    for (let i = 0; i < end; i++) {
      const k = (end - i) / end, about = cuts[i]!;
      const away = how === 'shatter' ? chain(move(x + 1.5 * k * fall, (i % 2 ? 0.42 : -0.34) * fall, (i % 2 ? -0.5 : 0.6) * fall), move(about, 0, 0), turn(2, (i % 2 ? 0.42 : -0.3) * fall), turn(0, -twist - (0.5 + i * 0.5) * fall), move(-about, 0, 0))
        : how === 'thrown' ? chain(move(x + 2.1 * fall, 0.35 * fall, 0.9 * fall), move(1, 0, 0), turn(2, 0.62 * fall), turn(0, -twist - 0.35 * fall), move(-1, 0, 0))
        : how === 'head' ? chain(move(x + 1.0 * fall, -0.62 * fall, 0.9 * fall), move(1.6, 0, 0), turn(2, -0.95 * fall), turn(0, -twist - 0.3 * fall), move(-1.6, 0, 0))
        : chain(move(x + 2.25 * fall, -0.5 * fall, 0.9 * fall), turn(2, -0.2 * fall), turn(0, -twist - 0.45 * fall));
      if (!i) this.put('head', away);
      this.put(`piece${i as 0 | 1 | 2 | 3}`, away);
    }
    // Slow at first, as in a slowed film, then at full speed until they're gone.
    const s = since / 1000, time = s < 0.5 ? s * 0.45 : 0.225 + (s - 0.5) * 1.1;
    if (!calm && time < 2.2) for (const { v, spin: [a, c], size } of SHARDS) this.put('shard', chain(move(snapAt[0] + v[0] * time, v[1] * time - 4.6 * time * time, v[2] * time), turn(0, a * time), turn(2, c * time), grow(size)));
  }
  private put(name: Group, model: Mat) {
    const gl = this.gl!;
    gl.uniformMatrix4fv(this.at.model!, false, model);
    for (const { buffer, count, color, steel } of this.groups[name]) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
      gl.uniform3fv(this.at.color!, color); gl.uniform1f(this.at.steel!, steel);
      gl.drawArrays(gl.TRIANGLES, 0, count);
    }
  }
  /** `free` gives the drawing context back at once. Not for a canvas that stays on the page: it couldn't draw again. */
  destroy(free = false) { this.seen = false; cancelAnimationFrame(this.frame); if (free) this.gl?.getExtension('WEBGL_lose_context')?.loseContext(); }
}
/** The camera in the scene's own coordinates: the inverse of a turn is its transpose. */
function eyeOf(spin: Mat, far: number, [x, y, z]: Vec): Vec { return [spin[2]! * far + x, spin[6]! * far + y, spin[10]! * far + z]; }

/** The same key as a flat drawing, for browsers without WebGL. */
export function drawFlat(ctx: CanvasRenderingContext2D, width: number, height: number, shape: KeyShape, broken: boolean, { how = 'snap', wallet = false }: Look = {}) {
  const path = (points: readonly Point[], hole?: readonly Point[]) => { ctx.beginPath(); for (const ring of [points, hole ?? []]) { ring.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); } };
  const scale = Math.min(width / 7.8, height / 5.6), parts = pieces(shape, broken ? cutsOf(shape, how) : []);
  ctx.save();
  ctx.translate(width / 2, height / 2); ctx.scale(scale, -scale); ctx.rotate(0.62);
  ctx.translate(broken ? 0.3 : 0, 0);
  parts.forEach((part, i) => { ctx.save(); ctx.translate(-i * 0.45, i % 2 ? -0.2 : 0); path(part); ctx.fillStyle = '#8f888c'; ctx.fill(); ctx.restore(); });
  path(HEAD.outline, HEAD.hole); ctx.fillStyle = wallet ? '#fef6f0' : '#ff4b1f'; ctx.fill('evenodd');
  path(COLLAR); ctx.fillStyle = '#d9d3d5'; ctx.fill();
  path(HEAD_MARK.outline, HEAD_MARK.hole); ctx.fillStyle = wallet ? '#1b181e' : '#fef6f0'; ctx.fill('evenodd');
  ctx.restore();
}
