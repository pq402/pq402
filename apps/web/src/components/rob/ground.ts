import type { Light } from './key-scene';

/**
 * The site's halftone, as the ground behind the key. Orange dots grow towards the bottom on pink. When the key goes in, dark dots close in
 * around the lock. When it breaks, one wave of dots runs out from the break and the light is gone.
 */
const VERTEX = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
const FRAGMENT = `precision highp float; uniform vec2 size; uniform vec3 lock; uniform vec4 ink; uniform float unit; uniform float reach;
const vec3 PINK = vec3(1., .698, .906), ORANGE = vec3(1., .294, .122), DARK = vec3(.106, .094, .118);
float dot_(float d, float r) { float soft = .8 / (lock.z * unit); return smoothstep(r + soft, r - soft, d) * step(.02, r); }
void main() {
  vec2 q = vec2(gl_FragCoord.x, size.y * unit - gl_FragCoord.y) / unit, c = (floor(q / lock.z) + .5) * lock.z, u = c / size;
  float d = length(q - c) / lock.z, away = distance(c, lock.xy), side = abs(u.x - .5) * 2.;
  vec3 color = mix(PINK, ORANGE, dot_(d, .56 * clamp((u.y - .52 + .24 * side * side) * 1.9, 0., 1.) * smoothstep(.45, 1.5, length((c - lock.xy) * vec2(1., 1.35)) / reach)));
  color = mix(color, DARK, dot_(d, .74 * clamp((away - ink.x) / (lock.z * 15.), 0., 1.)));
  color = mix(color, ORANGE, dot_(d, ink.w * .62 * exp(-pow((away - ink.y) / 95., 2.))));
  color = mix(color, PINK, dot_(d, ink.w * .40 * exp(-pow((away - ink.y * .72) / 60., 2.))));
  color = mix(color, ORANGE, dot_(d, ink.z * .30 * clamp(1. - away / (reach * 1.05), 0., 1.)));
  gl_FragColor = vec4(color, 1.);
}`;
const POOL = 9;

export class Ground {
  private readonly gl: WebGLRenderingContext | null;
  private readonly at: Record<string, WebGLUniformLocation | null> = {};
  private size = { width: 1, height: 1, ratio: 1 };
  private drawn = '';
  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = this.gl = canvas.getContext('webgl', { alpha: false, antialias: false });
    if (!gl) return;
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
    }
    gl.bindAttribLocation(program, 0, 'p'); gl.linkProgram(program); gl.useProgram(program);
    for (const name of ['size', 'lock', 'ink', 'unit', 'reach']) this.at[name] = gl.getUniformLocation(program, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }
  get works() { return this.gl !== null && !this.gl.isContextLost(); }
  resize(width: number, height: number, ratio = Math.min(1.5, window.devicePixelRatio || 1)) {
    this.size = { width, height, ratio }; this.drawn = '';
    this.canvas.width = Math.max(1, Math.round(width * ratio)); this.canvas.height = Math.max(1, Math.round(height * ratio));
  }
  draw({ x, y, reach, dark, since }: Light) {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return;
    const { width, height, ratio } = this.size, far = Math.hypot(width, height), pitch = width < 700 ? 8 : 10, wave = Math.min(1, Math.max(0, since) / 1300), gone = since < 0 ? 0 : Math.min(1, since / 260);
    // While the room is bright, the small movements of the waiting key don't matter.
    const state = [dark, wave, gone, ...[x, y, reach].map((v) => Math.round(v / (dark ? 1 : 24)))].join();
    if (state === this.drawn) return;
    this.drawn = state;
    const pool = (far + (POOL * pitch - far) * dark) * (1 - gone) - 20 * pitch * gone;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.uniform2f(this.at.size!, width, height); gl.uniform1f(this.at.unit!, ratio); gl.uniform1f(this.at.reach!, reach); gl.uniform3f(this.at.lock!, x, y, pitch);
    gl.uniform4f(this.at.ink!, pool, far * wave, gone * dark, since < 0 ? 0 : (1 - wave) ** 0.8);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  destroy() { this.gl?.getExtension('WEBGL_lose_context')?.loseContext(); }
}
