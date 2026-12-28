// The footer wordmark: PQ402 in Geist Serif (SIL Open Font License), sampled once onto a grid of dots by the Chrome installed on
// this machine and saved as src/components/dot-matrix/art/wordmark.ts. Run by hand: node scripts/build-wordmark.mjs
import { execFileSync } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
/* global document */

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const font = fs.readFileSync(path.join(WEB, 'src/styles/fonts/geist-serif.woff2')).toString('base64');

/** `caps`: capital height in dots. `bold`: weight added to every stroke, in dots, so hairlines survive. `gap`: dots between letters. */
const sizes = {
  wordmark: { caps: 36, bold: 0.3, gap: 3, wide: 0.92 },
  wordmarkPhone: { caps: 17, bold: 0.5, gap: 2, wide: 1 },
};

/** Runs in the page. Each letter is drawn large, then moved by parts of a dot until its strokes fall cleanly between grid lines. */
const sample = async (sizes) => {
  await document.fonts.load('100px Serif402');
  const Z = 20, canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  const out = {};
  for (const [name, { caps, bold, gap, wide }] of Object.entries(sizes)) {
    ctx.font = '1000px Serif402';
    const em = (caps - bold) / (ctx.measureText('P').actualBoundingBoxAscent / 1000);
    const letters = [...'PQ402'].map((char) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.font = '1000px Serif402';
      const m = ctx.measureText(char), left = (m.actualBoundingBoxLeft / 1000) * em * wide, right = (m.actualBoundingBoxRight / 1000) * em * wide;
      const cols = Math.ceil(left + right + bold) + 2, rows = caps + 14, base = caps + 2;
      let best = null;
      for (let phase = 0; phase < 1; phase += 0.1) {
        canvas.width = cols * Z; canvas.height = rows * Z;
        ctx.setTransform(Z * wide, 0, 0, Z, (left + bold / 2 + phase) * Z, (base - bold / 2) * Z);
        ctx.font = `${em}px Serif402`; ctx.lineWidth = bold; ctx.lineJoin = 'round'; ctx.fillText(char, 0, 0); ctx.strokeText(char, 0, 0);
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height), cells = []; let clean = 0;
        for (let y = 0; y < rows; y++) { const row = []; for (let x = 0; x < cols; x++) { let ink = 0; for (let v = 0; v < Z; v++) for (let u = 0; u < Z; u++) ink += data[((y * Z + v) * canvas.width + x * Z + u) * 4 + 3]; ink /= 255 * Z * Z; row.push(ink); clean += Math.abs(ink - 0.5); } cells.push(row); }
        if (!best || clean > best.clean) best = { clean, cells };
      }
      const grid = best.cells.map((row) => row.map((ink) => ink >= 0.5));
      // A round letter that only just crosses a grid line leaves one stray dot above it.
      const first = grid.findIndex((row) => row.includes(true)); if (grid[first].filter(Boolean).length < 3 && char !== '4') grid[first].fill(false);
      // The same at the sides of a curve: a dot alone in its row, with nothing above it or nothing below it.
      const alone = grid.map((row, y) => row.map((on, x) => on && !row[x - 1] && !row[x + 1] && !(grid[y - 1]?.[x] && grid[y + 1]?.[x])));
      alone.forEach((row, y) => row.forEach((stray, x) => { if (stray) grid[y][x] = false; }));
      const used = grid[0].map((_, x) => grid.some((row) => row[x]));
      const from = used.indexOf(true), to = used.lastIndexOf(true);
      return grid.map((row) => row.slice(from, to + 1).map((on) => (on ? 'P' : '.')).join(''));
    });
    const lines = letters[0].map((_, y) => letters.map((l) => l[y]).join('.'.repeat(gap)));
    const filled = lines.map((l) => l.includes('P'));
    out[name] = lines.slice(filled.indexOf(true), filled.lastIndexOf(true) + 1);
  }
  document.body.textContent = JSON.stringify(out); document.title = 'done';
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pq402-wordmark-')), page = path.join(dir, 'page.html');
fs.writeFileSync(page, `<!doctype html><style>@font-face{font-family:Serif402;src:url(data:font/woff2;base64,${font})}</style><body><script>(${sample})(${JSON.stringify(sizes)})</script>`);
const dom = execFileSync(CHROME, ['--headless=new', '--disable-gpu', `--user-data-dir=${path.join(dir, 'profile')}`, '--virtual-time-budget=20000', '--dump-dom', pathToFileURL(page).href], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1e8, timeout: 60_000 });
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
const found = dom.match(/\{"wordmark".*\}/);
if (!found) throw new Error('Chrome returned no wordmark');
const art = JSON.parse(found[0]);
fs.writeFileSync(path.join(WEB, 'src/components/dot-matrix/art/wordmark.ts'), `import type { Matrix } from '../matrix';

// PQ402 in Geist Serif, one character a dot. Generated: node scripts/build-wordmark.mjs
${Object.entries(art).map(([name, rows]) => `export const ${name}: Matrix = [\n${rows.map((r) => `  '${r}',`).join('\n')}\n];`).join('\n')}
`);
for (const [name, rows] of Object.entries(art)) console.log(`${name}: ${rows[0].length} by ${rows.length}\n${rows.join('\n').replaceAll('.', ' ')}`);
