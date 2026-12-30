// The picture for links to /rob: the page's own lock and key, drawn by drawLink in src/components/rob/card.ts in the Chrome on this machine.
// Run by hand: node scripts/rob-agent/og.mjs. It needs pngquant, and writes the hash into src/components/rob/tags.tsx, as X keeps a picture for as long as its URL stays the same.
import { execFileSync } from 'node:child_process'; import { createHash } from 'node:crypto';
import fs from 'node:fs'; import { createRequire } from 'node:module'; import os from 'node:os'; import path from 'node:path'; import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), at = (file) => path.join(WEB, file);
const { buildSync } = createRequire(createRequire(at('package.json')).resolve('tsx'))('esbuild');
const js = buildSync({ stdin: { contents: "import { drawLink } from '@/components/rob/card'; drawLink().then((c) => { document.body.textContent = 'PNG' + c.toDataURL('image/png') + 'END'; }, (e) => { document.body.textContent = String(e); });", resolveDir: WEB, loader: 'ts' }, bundle: true, write: false, format: 'iife', alias: { '@': at('src') } }).outputFiles[0].text;
const face = (family, file, weight) => `@font-face{font-family:"${family}";font-weight:${weight};src:url(data:font/${path.extname(file).slice(1)};base64,${fs.readFileSync(at(file)).toString('base64')})}`;
const css = fs.readFileSync(at('src/styles/tokens.css'), 'utf8') + face('Geist Serif', 'src/styles/fonts/geist-serif.woff2', 400) + face('Geist Pixel Square', 'src/styles/fonts/geist-pixel-square.woff2', 400) + face('Geist', 'assets/card-fonts/geist-latin-400-normal.woff', 400) + face('Geist', 'assets/card-fonts/geist-latin-500-normal.woff', 500);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rob-og-'));
try {
  const html = path.join(tmp, 'card.html'), png = at('public/og/rob.png'), page = at('src/components/rob/tags.tsx');
  fs.writeFileSync(html, `<!doctype html><meta charset="utf-8"><style>${css}</style><body><script>${js.replaceAll('</script', '<\\/script')}</script>`);
  const chrome = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const dom = execFileSync(chrome, ['--headless=new', '--no-first-run', '--force-color-profile=srgb', `--user-data-dir=${path.join(tmp, 'profile')}`, '--virtual-time-budget=20000', '--dump-dom', `file://${html}`], { maxBuffer: 2 ** 28, stdio: ['ignore', 'pipe', 'ignore'], timeout: 90_000 }).toString();
  const data = dom.match(/PNGdata:image\/png;base64,([\w+/=]+)END/)?.[1];
  if (!data) throw new Error(`Chrome drew nothing: ${dom.slice(-300)}`);
  fs.writeFileSync(png, Buffer.from(data, 'base64'));
  execFileSync('pngquant', ['--quality=80-100', '--speed=1', '--strip', '--force', '--output', png, '256', png]);
  const hash = createHash('sha256').update(fs.readFileSync(png)).digest('hex').slice(0, 8);
  fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace(/\/og\/rob\.png\?v=\w*/, `/og/rob.png?v=${hash}`));
  console.log(`public/og/rob.png, ${Math.round(fs.statSync(png).size / 1024)} kB, ${hash}`);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
