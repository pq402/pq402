// Social cards: 1200 by 630 at 2x, one for each page that has its own artwork. Drawn from the site's own dot art, colors and fonts,
// photographed by the Chrome installed on this machine, then hashed into src/lib/metadata.ts. Run by hand: pnpm og
// X keeps an image for as long as its URL stays the same. The hash in the query gives a changed card a new URL,
// and the plain path keeps working for posts that already point at it.
import { execFileSync } from 'node:child_process'; import { createHash } from 'node:crypto';
import fs from 'node:fs'; import { registerHooks } from 'node:module'; import os from 'node:os'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WIDTH = 1200, HEIGHT = 630, SCALE = 2;
const FIELD = 640; // Where the field starts. Text ends before it.
const MARK = 'M392 257H632a95 95 0 0 1 95 95V540a95 95 0 0 1-95 95H406V750a17 17 0 0 1-17 17H314a17 17 0 0 1-17-17V352a95 95 0 0 1 95-95ZM452.5 351.5a48 48 0 0 0-48 48V492.5a48 48 0 0 0 48 48H570a48 48 0 0 0 48-48V399.5a48 48 0 0 0-48-48Z';

// Node runs the artwork's TypeScript as it is. It only needs the file endings that the site's imports leave out.
registerHooks({ resolve: (name, context, next) => next(/^\.\.?\/[\w./-]+$/.test(name) && !/\.\w+$/.test(name) ? `${name}.ts` : name, context) });
const load = (file) => import(pathToFileURL(path.join(WEB, 'src/components/dot-matrix', file)).href);
const [{ dotPaths, inks, width: widthOf }, { hare }, { eye }, { plug }, { padlock }] = await Promise.all(['matrix.ts', 'art/hare-rig.ts', 'art/eye.ts', 'art/plug.ts', 'art/padlock.ts'].map(load));

/**
 * The site's artwork, `x` and `y` cells from the top right corner, on a halftone field that grows from nothing where the text ends.
 * `max` is the field's largest dot as a share of the pitch, `gap` keeps the field one cell away from the artwork, `swap` changes inks.
 */
/** The large drawings come as stacked sheets. A dark sheet is solid ink under the ones after it. */
const flatten = (sheets) => sheets[0].rows.map((row, y) => [...row].map((_, x) => sheets.reduce((under, { rows, dark }) => { const c = rows[y][x]; return c === '.' ? under : dark ? 'K' : c; }, '.')).join(''));
function dots(rows, { pitch, x: right, y: top, field, max = 0.6, gap = false, swap = {} }) {
  const width = Math.floor((WIDTH - FIELD) / pitch), height = Math.ceil(HEIGHT / pitch), left = width - right - widthOf(rows);
  const at = (x, y) => { const c = rows[y - top]?.[x - left] ?? '.'; return swap[c] ?? c; };
  const near = (x, y) => [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => (gap || !(dx || dy)) && at(x + dx, y + dy) !== '.'));
  const line = (y, cell) => Array.from({ length: width }, (_, x) => cell(x, y));
  const scene = Array.from({ length: height }, (_, y) => line(y, at).join(''));
  const ground = Array.from({ length: width }, (_, x) => {
    const size = 10 * max * (1 - (1 - (x + 0.5) / width) ** 1.6);
    const d = Array.from({ length: height }, (_, y) => (near(x, y) ? '' : `M${x}5 ${y}5h.01`)).join('');
    return `<path stroke="${field}" stroke-width="${size.toFixed(2)}" d="${d}"/>`;
  });
  const art = dotPaths(scene).map(([ink, d]) => `<path stroke="${inks[ink]}" stroke-width="${ink === 'G' ? 11 : 8.8}" d="${d}"/>`);
  return `<svg class="art" viewBox="0 0 ${width * 10} ${height * 10}" width="${width * pitch}" height="${height * pitch}">${ground.join('')}${art.join('')}</svg>`;
}

const cards = {
  home: { title: ['Post-quantum', 'payments for', 'AI <b class="pixel">agents</b>'], sub: 'A wallet, a spending limit and<br>a way to pay on Solana.', panel: 'pink', art: () => dots(hare, { pitch: 7, x: 2, y: 40, field: 'var(--pq-orange)', max: 0.76 }) },
  check: { title: ['Your wallet’s', 'quantum', 'risk score'], sub: 'Graded A to F.<br>No wallet connection.', panel: 'dark', art: () => dots(eye, { pitch: 16, x: 1, y: 9, field: 'var(--pq-orange)', max: 0.5, gap: true, swap: { K: 'P' } }) },
  docs: { title: ['Build', 'post-quantum', 'payments'], sub: 'Docs for @pq402xyz/sdk.<br>Checkout, paywalls and agents.', panel: 'paper', art: () => dots(plug, { pitch: 15, x: -23, y: 13, field: 'var(--pq-orange)', max: 0.6, gap: true, swap: { W: 'P' } }) },
  quantum: { title: ['Why Solana', 'needs new', 'signatures'], sub: 'What a quantum computer could<br>do to Ed25519, and what resists it.', panel: 'orange', art: () => dots(flatten(padlock), { pitch: 9, x: 2, y: 2, field: 'var(--pq-deep)', max: 0.8, swap: { D: '.' } }) },
};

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

const chrome = findChrome();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pq402-og-'));
try {
  const hashes = {};
  for (const [name, card] of Object.entries(cards)) {
    const html = path.join(tmp, `${name}.html`), png = path.join(tmp, `${name}.png`);
    fs.writeFileSync(html, page(card));
    execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--force-color-profile=srgb', `--user-data-dir=${path.join(tmp, 'profile')}`, `--force-device-scale-factor=${SCALE}`, `--window-size=${WIDTH},${HEIGHT}`, '--virtual-time-budget=3000', `--screenshot=${png}`, pathToFileURL(html).href], { stdio: 'ignore', timeout: 60_000 });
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
