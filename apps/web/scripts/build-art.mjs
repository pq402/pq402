// Original artwork: a vault mounted in a lattice. One geometry produces the shaded picture and the line drawing,
// so the two always register exactly. Run: npm run art
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';

export const WIDTH = 1440, HEIGHT = 1632;
const VIOLET = '#594ce9';
// Parallel projection: plate runs right and slightly up, rows recede up and to the left.
const P = (x, y, z = 0, drop = 0) => [70 + 0.96 * x - 0.55 * z, 1490 - 0.24 * x - y - 0.42 * z - drop];
const poly = (pts) => 'M' + pts.map((p) => p.map((n) => n.toFixed(1)).join(' ')).join('L') + 'Z';
const arc = (cx, cy, r, a0, a1, n = 12) => Array.from({ length: n + 1 }, (_, i) => { const a = a0 + ((a1 - a0) * i) / n; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
const Q = Math.PI / 2;
const rounded = (x, y, w, h, r) => [...arc(x + w - r, y + r, r, -Q, 0), ...arc(x + w - r, y + h - r, r, 0, Q), ...arc(x + r, y + h - r, r, Q, 2 * Q), ...arc(x + r, y + r, r, 2 * Q, 3 * Q)];
const circle = (cx, cy, r) => arc(cx, cy, r, 0, 4 * Q, 72).slice(0, -1);
const hull = (pts) => { const s = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]); const half = (l) => { const o = []; for (const p of l) { while (o.length > 1 && (o.at(-1)[0] - o.at(-2)[0]) * (p[1] - o.at(-2)[1]) - (o.at(-1)[1] - o.at(-2)[1]) * (p[0] - o.at(-2)[0]) <= 0) o.pop(); o.push(p); } return o.slice(0, -1); }; return [...half(s), ...half(s.reverse())]; };
const mix = (a, b, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('');

// Lattice: nodes and struts on a regular grid. The vault is a slab mounted on its front layer.
const XS = [0, 332, 664, 996, 1328], YS = [0, 310, 620], LAYERS = 5, GAP = 238;
const f1 = (n) => n.toFixed(1);
const strut = (a, b, line, w, glow = 0) => {
  const seg = (width, colour, dy = 0) => `<path d="M${f1(a[0])} ${f1(a[1] + dy)}L${f1(b[0])} ${f1(b[1] + dy)}" stroke="${colour}" stroke-width="${width}" fill="none"/>`;
  return line ? seg(w + 2.5, VIOLET) + seg(w - 2.5, '#fff') : seg(w, mix('#c3c7cd', '#8f84f5', glow)) + seg(w * 0.55, mix('#e4e6e9', '#cdc7ff', glow), -w * 0.12);
};
const node = ([x, y], line, r) => `<circle cx="${f1(x)}" cy="${f1(y)}" r="${r}" fill="${line ? '#fff' : 'url(#node)'}"${line ? ` stroke="${VIOLET}" stroke-width="2.5"` : ''}/>`;

/** One layer of the lattice, with the struts that join it to the layer in front. */
function layer(i, { line, drop = 0, glow = 0 }) {
  const z = i * GAP, at = (x, y, dz = 0) => P(x, y, z + dz, drop);
  let s = '';
  for (const y of YS) for (let k = 1; k < XS.length; k++) s += strut(at(XS[k - 1], y), at(XS[k], y), line, 24, glow);
  for (const x of XS) for (let k = 1; k < YS.length; k++) s += strut(at(x, YS[k - 1]), at(x, YS[k]), line, 24, glow);
  for (const x of XS) for (const y of YS) s += node(at(x, y), line, 31);
  if (i > 0) for (const y of YS) for (const x of XS) s += strut(at(x, y, -24), at(x, y, -GAP + 24), line, 20, glow);
  return s;
}
function vault({ line, drop = 0, glow = 0 }) {
  const at = (pts, z) => pts.map(([x, y]) => P(x, y, z, drop)), Z = -70, DEEP = 150;
  const stroke = line ? ` stroke="${VIOLET}" stroke-width="2.5"` : '';
  const shape = (pts, fill, z = Z) => `<path d="${poly(at(pts, z))}" fill="${line ? '#fff' : fill}"${stroke}/>`;
  const outline = rounded(236, 96, 930, 428, 64), cx = 940, cy = 310;
  let s = `<path d="${poly(hull([...at(outline, Z), ...at(outline, Z + DEEP)]))}" fill="${line ? '#fff' : mix('#f4f5f6', '#b9b1ff', glow)}"${stroke}/>`;
  s += shape(outline, 'url(#plate)') + shape(rounded(266, 126, 440, 368, 40), 'url(#panel)');
  s += shape(circle(cx, cy, 176), '#c4c8ce') + shape(circle(cx, cy, 154), '#eceef0') + shape(circle(cx, cy, 112), '#d3d6db');
  for (let k = 0; k < 6; k++) { // Bolts round the door, then the handle spokes.
    const a = (k / 6) * 4 * Q + Q / 3; s += shape(circle(cx + 133 * Math.cos(a), cy + 133 * Math.sin(a), 11), '#a9adb4');
  }
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * 4 * Q + Q, n = [-Math.sin(a) * 11, Math.cos(a) * 11], e = [cx + 92 * Math.cos(a), cy + 92 * Math.sin(a)];
    s += shape([[cx + n[0], cy + n[1]], [e[0] + n[0], e[1] + n[1]], [e[0] - n[0], e[1] - n[1]], [cx - n[0], cy - n[1]]], '#9da2a9') + shape(circle(e[0], e[1], 21), '#b4b8be');
  }
  return s + shape(circle(cx, cy, 36), '#f4f5f6');
}
const expo = (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * Math.max(0, t)));
/** Full picture at `time` seconds. The lattice builds from the back, the vault lands last, then a light passes through. */
export function picture({ line = false, time = 99 } = {}) {
  let body = '';
  // The vault counts as the first piece; lattice layers follow, back to front.
  for (let i = LAYERS; i >= 0; i--) {
    const start = 0.4 + (LAYERS - i) * 0.13;
    if (!line && time < start) continue;
    const light = time > 2.2 && time < 2.95 ? Math.exp(-(((time - 2.3) / 0.5 - (LAYERS - i) / LAYERS) ** 2) / 0.06) * Math.sin(((time - 2.2) / 0.75) * Math.PI) : 0;
    const drop = line ? 0 : (1 - expo((time - start) / 0.85)) * 1500;
    body += i ? layer(i - 1, { line, drop, glow: light }) : vault({ line, drop, glow: light });
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}"><defs><linearGradient id="plate" x1="0" x2="1" y1="0" y2="1"><stop stop-color="#eceef0"/><stop offset="1" stop-color="#d2d5d9"/></linearGradient><linearGradient id="panel" x1="0" x2="1"><stop stop-color="#d9dce0"/><stop offset="1" stop-color="#e4e6e9"/></linearGradient><radialGradient id="node" cx=".38" cy=".3" r=".75"><stop stop-color="#ffffff"/><stop offset="1" stop-color="#b9bdc4"/></radialGradient></defs><rect width="100%" height="100%" fill="#fff"/><g stroke-linejoin="round" stroke-linecap="butt">${body}</g></svg>`;
}

const v = `fill="#fff" stroke="${VIOLET}" stroke-width="3"`;
const frame = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 676 285" preserveAspectRatio="none"';
// Tile A: a sealed block, lattice on the left and a lock on the right. Tile B: a payment rail with a packet on it.
const mesh = [70, 150, 230, 310], rows = [78, 142, 206];
const tileA = `<svg ${frame}><g ${v}><rect x="4" y="22" width="668" height="241" rx="34"/>${rows.map((y) => `<path d="M70 ${y}H310"/>`).join('')}${mesh.map((x) => `<path d="M${x} 78V206"/>`).join('')}${mesh.flatMap((x) => rows.map((y) => `<circle cx="${x}" cy="${y}" r="10"/>`)).join('')}<path d="M376 22V263"/><circle cx="530" cy="142.5" r="112"/></g></svg>`;
const tileB = `<svg ${frame}><g ${v}><rect x="4" y="22" width="668" height="241" rx="34"/>${Array.from({ length: 13 }, (_, i) => `<path d="M${62 + i * 46} 84V201"/>`).join('')}<rect x="32" y="92" width="612" height="16" rx="8"/><rect x="32" y="177" width="612" height="16" rx="8"/><rect x="236" y="66" width="204" height="153" rx="20"/><path d="M268 116H408M268 142H408M268 168H352"/></g></svg>`;
const rotor = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-100 -100 200 200"><g ${v.replace('stroke-width="3"', 'stroke-width="2.6"')}><circle r="96"/><circle r="70"/>${[0, 120, 240].map((a) => `<g transform="rotate(${a})"><path d="M0 0V-52"/><circle cy="-52" r="12"/></g>`).join('')}<circle r="20"/>${[0, 1, 2, 3, 4, 5].map((k) => `<circle transform="rotate(${k * 60 + 30})" cy="-83" r="5"/>`).join('')}</g></svg>`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/art');
  const files = { 'object-line.svg': picture({ line: true }), 'tile-a.svg': tileA, 'tile-b.svg': tileB, 'rotor.svg': rotor };
  for (const [name, svg] of Object.entries(files)) fs.writeFileSync(path.join(out, name), svg);
}
