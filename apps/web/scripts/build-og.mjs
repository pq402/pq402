// Social cards: 1200 by 630 at 2x, one for each page that has its own artwork. Drawn from the site's own dot art, colors and fonts,
// photographed by the Chrome installed on this machine, then hashed into src/lib/metadata.ts. Run by hand: pnpm og, or pnpm og agent for one card
// X keeps an image for as long as its URL stays the same. The hash in the query gives a changed card a new URL,
// and the plain path keeps working for posts that already point at it.
// `pnpm og video` draws every card as a short MP4 that loops, and `pnpm og video docs` draws one. Messages plays it in place of the still card. It needs ffmpeg.
// The still cards need pngquant, which makes each one a half to a third of its size.
import { execFileSync } from 'node:child_process'; import { createHash } from 'node:crypto';
import fs from 'node:fs'; import { registerHooks } from 'node:module'; import os from 'node:os'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WIDTH = 1200, HEIGHT = 630, SCALE = 2;
const FIELD = 640; // Where the field starts. Text ends before it.
const MARK = 'M392 257H632a95 95 0 0 1 95 95V540a95 95 0 0 1-95 95H406V750a17 17 0 0 1-17 17H314a17 17 0 0 1-17-17V352a95 95 0 0 1 95-95ZM452.5 351.5a48 48 0 0 0-48 48V492.5a48 48 0 0 0 48 48H570a48 48 0 0 0 48-48V399.5a48 48 0 0 0-48-48Z';

// Node runs the artwork's TypeScript as it is. It only needs the file endings that the site's imports leave out.
registerHooks({ resolve: (name, context, next) => next(/^\.\.?\/[\w./-]+$/.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context) });
const load = (file) => import(pathToFileURL(path.join(WEB, 'src/components/dot-matrix', file)).href);
const [{ dotPaths, inks, width: widthOf }, { hare, hareAt, STRETCHED }, { eye }, { plug }, { padlock }, { flag }] = await Promise.all(['matrix.ts', 'art/hare-rig.ts', 'art/eye.ts', 'art/plug.ts', 'art/padlock.ts', 'art/flag.ts'].map(load));

/**
 * The site's artwork, `x` and `y` cells from the top right corner, on a halftone field that grows from nothing where the text ends.
 * `max` is the field's largest dot as a share of the pitch, `gap` keeps the field one cell away from the artwork, `swap` changes inks.
 */
/** The large drawings come as stacked sheets. A dark sheet is solid ink under the ones after it. */
const flatten = (sheets) => sheets[0].rows.map((row, y) => [...row].map((_, x) => sheets.reduce((under, { rows, dark }) => { const c = rows[y][x]; return c === '.' ? under : dark ? 'K' : c; }, '.')).join(''));
function dots(rows, { pitch, x: right, y: top, field, max = 0.6, gap = false, swap = {}, wave, swing = 0.12, motion }) {
  const width = Math.floor((WIDTH - FIELD) / pitch), height = Math.ceil(HEIGHT / pitch), left = width - right - widthOf(rows);
  const at = (x, y) => { const c = rows[y - top]?.[x - left] ?? '.'; return swap[c] ?? c; };
  if (motion) return moving({ pitch, width, height, left, top, field, max, gap, swap, wave, swing, rows, ...motion });
  const near = (x, y) => [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => (gap || !(dx || dy)) && at(x + dx, y + dy) !== '.'));
  const line = (y, cell) => Array.from({ length: width }, (_, x) => cell(x, y));
  const scene = Array.from({ length: height }, (_, y) => line(y, at).join(''));
  const ground = Array.from({ length: width }, (_, x) => {
    // In the video, a wave of larger dots passes from right to left, once for each stride.
    const swell = wave === undefined ? 1 : 1 + swing * Math.sin(2 * Math.PI * (x / 44 + wave));
    const size = 10 * max * (1 - (1 - (x + 0.5) / width) ** 1.6) * swell;
    const d = Array.from({ length: height }, (_, y) => (near(x, y) ? '' : `M${x}5 ${y}5h.01`)).join('');
    return `<path stroke="${field}" stroke-width="${size.toFixed(2)}" d="${d}"/>`;
  });
  const art = dotPaths(scene).map(([ink, d]) => `<path stroke="${inks[ink]}" stroke-width="${ink === 'G' ? 11 : 8.8}" d="${d}"/>`);
  return `<svg class="art" viewBox="0 0 ${width * 10} ${height * 10}" width="${width * pitch}" height="${height * pitch}">${ground.join('')}${art.join('')}</svg>`;
}

/**
 * The same drawing between two poses, for the videos. `mix` is how far it is from `rows` to `next`: a dot that both have changes color,
 * and one that only one of them has grows or shrinks, as do the field's dots around it. `light` says how brightly a dot is lit, from 0 to 1.
 */
const LIT = { K: ['L', 0.8], L: ['W', 1], G: ['W', 0.7] };
function moving({ rows, pitch, width, height, left, top, field, max, gap, swap, wave, swing, next = rows, mix = 0, light = () => 0 }) {
  const reader = (from) => (x, y) => { const c = from[y - top]?.[x - left] ?? '.'; return swap[c] ?? c; };
  const poses = [reader(rows), reader(next)], share = Math.round(mix * 12) / 12;
  const clear = (at, x, y) => [-1, 0, 1].every((dx) => [-1, 0, 1].every((dy) => (!gap && (dx || dy)) || at(x + dx, y + dy) === '.'));
  const thick = (c) => (c === '.' ? 0 : c === 'G' ? 11 : 8.8);
  const paths = new Map(), order = [], add = (key, d) => paths.set(key, (paths.get(key) ?? '') + d);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const d = `M${x}5 ${y}5h.01`, [a, b] = poses.map((at) => at(x, y));
    const open = (clear(poses[0], x, y) ? 1 - share : 0) + (clear(poses[1], x, y) ? share : 0);
    if (open > 0) {
      const swell = 1 + swing * Math.sin(2 * Math.PI * (x / 44 + wave));
      add(`0|${field}|${(10 * max * (1 - (1 - (x + 0.5) / width) ** 1.6) * swell * open).toFixed(2)}`, d);
    }
    if (a === '.' && b === '.') continue;
    const from = a === '.' ? b : a, to = b === '.' ? a : b, lit = LIT[from] ? Math.round(light(x - left, y - top) * 12) / 12 : 0;
    if (!order.includes(from)) order.push(from);
    const ink = from !== to ? `color-mix(in srgb,${inks[to]} ${(share * 100).toFixed(1)}%,${inks[from]})` : lit ? `color-mix(in srgb,${inks[LIT[from][0]]} ${(lit * LIT[from][1] * 100).toFixed(1)}%,${inks[from]})` : inks[from];
    const size = thick(a) + (thick(b) - thick(a)) * share;
    if (size > 0) add(`${order.indexOf(from) + 1}|${ink}|${size.toFixed(2)}`, d);
  }
  const drawn = [...paths].map(([key, d]) => [key.split('|'), d]).sort(([a], [b]) => a[0] - b[0]);
  return `<svg class="art" viewBox="0 0 ${width * 10} ${height * 10}" width="${width * pitch}" height="${height * pitch}">${drawn.map(([[, ink, size], d]) => `<path style="stroke:${ink}" stroke-width="${size}" d="${d}"/>`).join('')}</svg>`;
}

/** One square for each byte of the ML-DSA-65 receipt signature in spec/vectors/receipt.json, colored as QuantumProof.tsx does. The first columns grow, as the halftone does. `signed` is how much of a square is there, from 0 to 1. */
function signature(signed = () => 1) {
  const hex = JSON.parse(fs.readFileSync(path.join(WEB, '../../spec/vectors/receipt.json'), 'utf8')).valid[0].signatureHex;
  const bytes = Buffer.from(hex, 'hex'), across = 53, pitch = 10, reach = 3, grow = 14;
  const colors = ['--pq-deep', '--pq-orange', '--color-orange-light', '--pq-pink', '--pq-pale', '--pq-paper'];
  let field = Array.from(bytes, (byte) => byte / 255 - 0.5);
  for (let pass = 0; pass < 2; pass += 1) {
    const from = field;
    field = from.map((_, i) => {
      const near = [];
      for (let y = Math.floor(i / across) - reach; y <= Math.floor(i / across) + reach; y += 1) for (let x = Math.max(0, (i % across) - reach); x <= Math.min(across - 1, (i % across) + reach); x += 1) if (from[y * across + x] !== undefined) near.push(from[y * across + x]);
      return near.reduce((sum, value) => sum + value, 0) / near.length;
    });
  }
  const spread = Math.sqrt(field.reduce((sum, value) => sum + value * value, 0) / field.length);
  const squares = field.map((value, i) => {
    const shade = Math.min(5, Math.max(0, Math.floor((0.5 + (value / spread) * 0.24 + (bytes[i] / 255 - 0.5) * 0.5) * 6)));
    const x = i % across, size = 8.6 * Math.min(1, (x + 2) / grow) * (0.22 + 0.78 * signed(x, Math.floor(i / across)));
    return `<rect x="${x * pitch + (pitch - size) / 2}" y="${Math.floor(i / across) * pitch + (pitch - size) / 2}" width="${size}" height="${size}" fill="var(${colors[shade]})"/>`;
  });
  return `<svg class="art" viewBox="0 0 ${across * pitch} ${HEIGHT}" width="${across * pitch}" height="${HEIGHT}">${squares.join('')}</svg>`;
}

const cards = {
  agent: { title: ['Watch an', '<b class="pixel">agent</b> pay'], sub: 'Each square is one byte of a<br>post-quantum signature.', panel: 'dark', art: () => signature() },
  home: { title: ['Post-quantum', 'payments for', '<b class="pixel">AI agents</b>'], sub: 'A wallet, a spending limit and<br>a way to pay on Solana.', panel: 'pink', art: () => dots(hare, { pitch: 7, x: 2, y: 40, field: 'var(--pq-orange)', max: 0.76 }) },
  check: { title: ['Your wallet’s', 'quantum', 'risk score'], sub: 'Graded A to F.<br>No wallet connection.', panel: 'dark', art: (move) => dots(eye, { pitch: 16, x: 1, y: 9, field: 'var(--pq-orange)', max: 0.5, gap: true, swap: { K: 'P' }, ...move }) },
  docs: { title: ['Build', 'post-quantum', 'payments'], sub: 'Docs for @pq402xyz/sdk.<br>Checkout, paywalls and agents.', panel: 'paper', art: (move) => dots(plug, { pitch: 15, x: -23, y: 13, field: 'var(--pq-orange)', max: 0.6, gap: true, swap: { W: 'P' }, ...move }) },
  quantum: { title: ['Why Solana', 'needs new', 'signatures'], sub: 'What a quantum computer could<br>do to Ed25519, and what resists it.', panel: 'orange', art: (move) => dots(flatten(padlock), { pitch: 9, x: 2, y: 2, field: 'var(--pq-deep)', max: 0.8, swap: { D: '.' }, ...move }) },
  challenges: { title: ['Ten quantum', 'challenges', 'passed'], sub: 'Our results in Solana’s Quantum<br>Readiness Challenges.', panel: 'pale', art: (move) => dots(flag, { pitch: 32, x: 2, y: 5, field: 'var(--pq-orange)', max: 0.5, gap: true, ...move }) },
};

/** /network: the three planned holder tiers, one open bar for each million. Open, because none is active. */
const tiers = Array.from({ length: 39 }, (_, y) => Array.from({ length: 48 }, (_, x) => {
  const stack = Math.floor(x / 17), u = x % 17, up = 38 - y, bar = Math.floor(up / 4), millions = [1, 5, 10][stack];
  if (u > 13 || bar >= millions || up % 4 === 3 || (up % 4 === 1 && u > 0 && u < 13)) return '.';
  return bar === millions - 1 ? 'P' : 'K';
}).join(''));
// Launch day. The pages that show these answer 404 until the token's address is set.
Object.assign(cards, {
  token: { title: ['One page for', 'the $PQPAY', 'address'], sub: 'If it isn’t on pq402.com/token,<br>it isn’t ours.', panel: 'pale', art: () => dots(hare, { pitch: 8, x: 3, y: 35, field: 'var(--pq-orange)', max: 0.6 }) },
  network: { title: ['$PQPAY', 'utility and', 'treasury'], sub: 'Planned holder tiers, and where<br>creator fees are meant to go.', panel: 'paper', art: () => dots(tiers, { pitch: 10, x: 4, y: 12, field: 'var(--pq-orange)', max: 0.4, gap: true }) },
});

const font = (family, weight, pkg) => `@font-face{font-family:"${family}";font-weight:${weight};src:url("${pathToFileURL(path.join(WEB, `node_modules/@fontsource/${pkg}/files/${pkg}-latin-${weight}-normal.woff2`))}")}`;
const styles = ['src/styles/tokens.css', 'src/components/site/site.module.css'].map((file) => fs.readFileSync(path.join(WEB, file), 'utf8')).join('');
const css = `@font-face{font-family:"Geist Pixel Square";src:url("${pathToFileURL(path.join(WEB, 'src/styles/fonts/geist-pixel-square.woff2'))}")}${font('Geist', 400, 'geist')}${font('Geist', 600, 'geist')}@font-face{font-family:"Geist Serif";src:url("${pathToFileURL(path.join(WEB, 'src/styles/fonts/geist-serif.woff2'))}")}${styles}
*{margin:0;box-sizing:border-box}html,body{overflow:hidden}
main{position:absolute;inset:0 auto auto 0;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden;font:400 32px/1.3 'Geist';letter-spacing:-.02em;-webkit-font-smoothing:antialiased}
.logo{position:absolute;left:56px;top:48px;display:flex;gap:15px;align-items:center;font:600 42px/1 "Geist";letter-spacing:-.03em}.logo span{display:grid;place-items:center;width:58px;height:58px;border-radius:12px;background:var(--pq-paper);color:var(--pq-dark)}.logo svg{width:78%}
.text{position:absolute;left:56px;bottom:48px;white-space:nowrap}
h1{margin-left:-4px;font:400 92px/1.04 "Geist Serif";letter-spacing:-.035em}
h1.two{line-height:1.08}
.text p{margin-top:30px;opacity:.8}
.art{position:absolute;right:0;top:0;fill:none;stroke-linecap:round}`;
const page = ({ title, sub, panel, art }) => `<!doctype html><meta charset="utf-8"><style>${css}</style><main class="${panel}">${art()}<div class="logo"><span><svg viewBox="212 212 600 600"><path fill="currentColor" fill-rule="evenodd" d="${MARK}"/></svg></span>PQ402</div><div class="text"><h1${title.length === 2 ? ' class="two"' : ''}>${title.join('<br>')}</h1><p>${sub}</p></div></main>`;

function findChrome() {
  const places = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'];
  const found = places.find((p) => p && fs.existsSync(p));
  if (!found) { console.error('The social cards need Google Chrome. Install it, or set CHROME_PATH to its executable.'); process.exit(1); }
  return found;
}

const FPS = 30, STRIP = 23; // Frames in one picture. Chrome can't draw a picture much taller than 16,000 pixels.
const LOOP = 12 * STRIP; // Just over nine seconds.
const smooth = (from, to, value) => { const t = Math.min(1, Math.max(0, (value - from) / (to - from))); return t * t * (3 - 2 * t); };
/** The value at `s` seconds, easing from each [start, end, value] to the next. */
const track = (s, steps) => steps.reduce((value, [from, to, target]) => value + (target - value) * smooth(from, to, s), 0);
/** The field's swell starts and ends at nothing, so the video starts and ends on the still card. */
const swell = (s) => ({ wave: s / (LOOP / FPS) * 6, swing: 0.12 * smooth(0, 0.8, s) * (1 - smooth(LOOP / FPS - 0.8, LOOP / FPS, s)) });

/** The eye in art/eye.ts with its iris moved by `look` dots and its lids `open` from 0 to 1. */
function eyeAt(look, open) {
  const middle = (eye.length - 1) / 2, across = eye[0].length, blank = '.'.repeat(across);
  // The still eye without its iris: a row's white runs between the first and last white dot.
  const white = eye.map((row) => { const [a, b] = [row.indexOf('W'), row.lastIndexOf('W')]; return a < 0 ? row : row.slice(0, a) + 'W'.repeat(b - a + 1) + row.slice(b + 1); });
  const looking = white.map((row, y) => [...row].map((c, x) => { const from = eye[y][x - look], still = white[y][x - look]; return c === 'W' && still === 'W' && from !== 'W' ? from : c; }).join(''));
  if (open >= 1) return looking;
  const reach = Math.max(2, middle * open);
  return looking.map((_, y) => {
    const away = Math.abs(y - middle);
    if (away > reach) return blank;
    // The lids keep their thickness and close over the iris, which stays the same size.
    const shape = white[Math.round(middle + (away / reach) * middle)], lid = reach - away < 2;
    return [...shape].map((c, x) => (c === '.' ? '.' : lid || c === 'K' ? 'K' : looking[y][x] === '.' ? 'K' : looking[y][x])).join('');
  });
}

/** The plug in art/plug.ts, `by` dots nearer its socket. Its pins go into the socket, the sparks go out, and `current` is where a light is on the cable. */
function plugAt(by, current) {
  const across = plug[0].length, split = 24 + 21, middle = (plug.length - 1) / 2;
  return plug.map((row, y) => Array.from({ length: across }, (_, x) => {
    if (Math.abs(y - middle) < 1 && Math.abs(x - current) < 3 && (x >= split || x - by < 24 + 14)) return 'Y';
    if (row[x] === 'Y' && !by) return 'Y';
    if (x >= split && row[x] === 'K') return 'K';
    const from = row[Math.max(0, x - by)];
    return x - by < split && from !== 'Y' ? from : '.';
  }).join(''));
}

/** What moves on each card, by frame. Each one starts on the still card, and all but the hare rest there before the loop starts again. */
const videos = {
  // One stride, which takes about three quarters of a second, as it does in the hero.
  home: { frames: STRIP, times: 13, art: (i) => dots(hareAt((STRETCHED + i / STRIP) % 1).rows, { pitch: 7, x: 2, y: 40, field: 'var(--pq-orange)', max: 0.74, wave: i / STRIP }) },
  // The squares shrink in a sweep, and a second sweep follows and signs them again, from the first byte to the last.
  agent: { art: (i) => { const s = i / FPS, front = (from, to, x, y) => smooth(0, 9, ((s - from) / (to - from)) * 81 - y - x * 0.17); return signature((x, y) => 1 - front(0.7, 3.8, x, y) + front(2.3, 7.9, x, y)); } },
  check: { art: (i) => {
    const s = i / FPS, look = track(s, [[2, 2.5, -5], [3.7, 4.4, 5], [5.7, 6.2, 0]]), from = Math.floor(look);
    const open = [1, 7.3].reduce((least, at) => Math.min(least, 1 - smooth(at, at + 0.13, s) + smooth(at + 0.2, at + 0.42, s)), 1);
    return cards.check.art({ ...swell(s), motion: { rows: eyeAt(from, open), next: eyeAt(from + 1, open), mix: look - from } });
  } },
  docs: { art: (i) => {
    const s = i / FPS, by = track(s, [[0.9, 2.5, 7], [5.9, 7.7, 0]]), from = Math.floor(by), current = s > 2.7 && s < 5.7 ? 20 + ((s - 2.7) / 3) * 46 : -9, at = Math.floor(current);
    // While the light runs the plug is still, so the two poses can be the light's.
    return cards.docs.art({ ...swell(s), motion: current > 0 ? { rows: plugAt(7, at), next: plugAt(7, at + 1), mix: current - at } : { rows: plugAt(from, -9), next: plugAt(from + 1, -9), mix: by - from } });
  } },
  quantum: { art: (i) => {
    const s = i / FPS, front = padlock[1].rows;
    const light = (x, y) => (front[y]?.[x] ?? '.') === '.' ? 0 : Math.max(...[0.8, 5].map((at) => Math.exp(-((((x + y * 0.6) - (-22 + ((s - at) / 3.2) * 132)) / 7) ** 2))));
    return cards.quantum.art({ ...swell(s), motion: { light } });
  } },
  // The flag stands still. Only the field behind it moves.
  challenges: { art: (i) => cards.challenges.art({ ...swell(i / FPS), motion: {} }) },
};

/** The frames are drawn one above the other, a strip at a time, then cut up again by ffmpeg. */
function video(chrome, tmp, name) {
  const { frames = LOOP, times = 1, art } = videos[name], strips = frames / STRIP, folder = path.join(tmp, name), file = path.join(WEB, `public/og/${name}.mp4`);
  fs.mkdirSync(folder);
  for (let strip = 0; strip < strips; strip += 1) {
    const mains = Array.from({ length: STRIP }, (_, i) => page({ ...cards[name], art: () => art(strip * STRIP + i) }).replace(/^.*<\/style>/s, '').replace('<main', `<main style="top:${i * HEIGHT}px"`));
    const html = path.join(folder, 'strip.html'), png = path.join(folder, `${strip}.png`);
    fs.writeFileSync(html, `<!doctype html><meta charset="utf-8"><style>${css}</style>${mains.join('')}`);
    execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--force-color-profile=srgb', `--user-data-dir=${path.join(tmp, 'profile')}`, '--force-device-scale-factor=1', `--window-size=${WIDTH},${HEIGHT * STRIP}`, '--virtual-time-budget=5000', `--screenshot=${png}`, pathToFileURL(html).href], { stdio: 'ignore', timeout: 120_000 });
    const drawn = fs.readFileSync(png).readUInt32BE(20);
    if (drawn !== HEIGHT * STRIP) throw new Error(`${name} video: Chrome returned a picture ${drawn} pixels high`);
    for (let time = 1; time < times; time += 1) fs.copyFileSync(png, path.join(folder, `${time * strips + strip}.png`));
  }
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-framerate', `${FPS}/${STRIP}`, '-i', path.join(folder, '%d.png'), '-vf', `untile=1x${STRIP},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p`, '-r', String(FPS), '-frames:v', String(frames * times), '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryslow', '-crf', '20', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', '-an', file]);
  const bytes = fs.readFileSync(file), hash = createHash('sha256').update(bytes).digest('hex').slice(0, 8);
  const meta = path.join(WEB, 'src/lib/metadata.ts'), source = fs.readFileSync(meta, 'utf8'), url = new RegExp(`(/og/${name}\\.mp4\\?v=)[0-9a-f]*`);
  if (!url.test(source)) throw new Error(`src/lib/metadata.ts has no ${name} video`);
  fs.writeFileSync(meta, source.replace(url, `$1${hash}`));
  console.log(`${name}.mp4  ${Math.round(bytes.length / 1024)} KB  ${hash}`);
}

const args = process.argv.slice(2), film = args[0] === 'video', only = film ? args.slice(1) : args;
const unknown = only.find((name) => !cards[name]);
if (unknown) { console.error(`There is no card named ${unknown}.`); process.exit(1); }
const chrome = findChrome();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pq402-og-'));
try {
  const names = Object.keys(cards).filter((name) => !only.length || only.includes(name)), hashes = {};
  if (film) for (const name of names) video(chrome, tmp, name);
  else for (const [name, card] of names.map((name) => [name, cards[name]])) {
    const html = path.join(tmp, `${name}.html`), png = path.join(tmp, `${name}.png`);
    fs.writeFileSync(html, page(card));
    execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--force-color-profile=srgb', `--user-data-dir=${path.join(tmp, 'profile')}`, `--force-device-scale-factor=${SCALE}`, `--window-size=${WIDTH},${HEIGHT}`, '--virtual-time-budget=3000', `--screenshot=${png}`, pathToFileURL(html).href], { stdio: 'ignore', timeout: 60_000 });
    // Dot art has few colors, so a palette fits it. pngquant stops with an error if 256 can't hold the card at this quality.
    execFileSync('pngquant', ['--quality=95-100', '--speed=1', '--strip', '--force', '--output', png, '256', png]);
    const image = fs.readFileSync(png), size = `${image.readUInt32BE(16)}x${image.readUInt32BE(20)}`;
    if (size !== `${WIDTH * SCALE}x${HEIGHT * SCALE}`) throw new Error(`${name}: Chrome returned ${size}`);
    hashes[name] = createHash('sha256').update(image).digest('hex').slice(0, 8);
    fs.writeFileSync(path.join(WEB, `public/og/${name}.png`), image);
    // Next.js serves these two on the home page and adds its own hash to their URLs.
    if (name === 'home') for (const f of ['opengraph-image', 'twitter-image']) fs.writeFileSync(path.join(WEB, `src/app/${f}.png`), image);
    console.log(`${name}.png  ${Math.round(image.length / 1024)} KB  ${hashes[name]}`);
  }
  const file = path.join(WEB, 'src/lib/metadata.ts');
  let source = fs.readFileSync(file, 'utf8');
  for (const [name, hash] of Object.entries(hashes)) {
    const next = source.replace(new RegExp(`(/og/${name}\\.png\\?v=)[0-9a-f]*`), `$1${hash}`);
    if (!next.includes(`/og/${name}.png?v=${hash}`)) throw new Error(`src/lib/metadata.ts has no card named ${name}`);
    source = next;
  }
  fs.writeFileSync(file, source);
} finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
