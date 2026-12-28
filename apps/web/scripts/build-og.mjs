// Social cards: 1200 by 630 at 2x, one for each page that has its own artwork. Drawn from the site's own shapes and fonts,
// photographed by the Chrome installed on this machine, then hashed into src/lib/metadata.ts. Run by hand: pnpm og
// X keeps an image for as long as its URL stays the same. The hash in the query gives a changed card a new URL,
// and the plain path keeps working for posts that already point at it.
import { execFileSync } from 'node:child_process'; import { createHash } from 'node:crypto';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
import { picture } from './build-art.mjs';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WIDTH = 1200, HEIGHT = 630, SCALE = 2;
const INK = '#393838', VIOLET = '#594ce9', GLOW = '#a49cff';
const MARK = 'M118.5 12.0L224.5 73.0L226.5 106.0L189.5 129.0L180.5 129.0L156.5 113.0L193.5 90.0L121.5 47.0L115.5 48.0L67.5 77.0L114.5 106.0L114.5 140.0L31.5 92.0L30.5 64.0Z M138.5 121.0L226.5 174.0L226.5 210.0L203.5 199.0L129.5 244.0L29.5 184.0L29.5 152.0L67.5 130.0L95.5 148.0L62.5 169.0L126.5 207.0L134.5 207.0L177.5 181.0L138.5 156.0Z';

const art = (body, attrs = '') => `<svg class="art" viewBox="0 0 560 630" fill="none" stroke-width="2" stroke-linejoin="round" ${attrs}>${body}</svg>`;

/** /check: an exposed key, as the report draws it. The bits are a hash of the page's name, not anyone's address. */
function keyGrid() {
  const bits = [...createHash('sha256').update('pq402.com/check').digest()].map((b) => b.toString(2).padStart(8, '0')).join('');
  const cell = 28, x0 = 56, y0 = 91;
  return art([...bits].map((bit, i) => {
    const x = x0 + (i % 16) * cell, y = y0 + Math.floor(i / 16) * cell;
    return bit === '1' ? `<rect x="${x + 3}" y="${y + 3}" width="22" height="22" fill="#fff"/>` : `<rect x="${x + 12}" y="${y + 12}" width="4" height="4" fill="#fff" opacity=".5"/>`;
  }).join(''));
}
/** /docs: what one call to client.fetch does. */
const flow = () => `<div class="flow"><code>await client.<b>fetch</b>(url)</code>${[['402', 'Payment required'], ['2×', 'ML-DSA-44 signatures'], ['200', 'Paid, with a receipt']].map(([n, what]) => `<p><i>${n}</i><span>${what}</span></p>`).join('')}</div>`;
/** /quantum: the curve from the page. Shor's algorithm runs from the public key back to the secret one. */
function curve() {
  const points = Array.from({ length: 1440 }, (_, i) => {
    const t = (i / 1440) * 2 * Math.PI, k = 34 * (Math.cos(t) * Math.sin(t)) ** 2;
    const s = 236 * Math.sqrt(k < 1e-6 ? 1 : (Math.sqrt(1 + 4 * k) - 1) / (2 * k));
    return [280 + s * Math.cos(t), 330 - s * Math.sin(t)];
  });
  const at = (i) => points[i].map((n) => n.toFixed(1)).join(' '), [qx, qy] = points[592], [gx, gy] = points[64];
  return art(`<path d="M0 330H560M280 0V630" stroke="#d3d3d6"/><path d="M${points.map((_, i) => at(i)).join('L')}Z" stroke="${INK}" stroke-width="4"/>
    <path d="M${at(64)}L${at(1264)}L${at(912)}L${at(224)}L${at(592)}" stroke="#a9a9ad"/>
    <path d="M${qx} ${qy}C${qx - 6} -40 ${gx + 30} -40 ${gx} ${gy - 20}" stroke="${VIOLET}" stroke-width="5"/><path d="M${gx - 13} ${gy - 37}L${gx} ${gy - 17}L${gx + 15} ${gy - 35}" stroke="${VIOLET}" stroke-width="5"/>
    <circle cx="${qx}" cy="${qy}" r="14" fill="${VIOLET}" stroke="#fff" stroke-width="4"/><circle cx="${gx}" cy="${gy}" r="12" fill="#fff" stroke="${INK}" stroke-width="4"/>`);
}

const cards = {
  // The moment in the site's own film when light passes through the lattice.
  home: { title: ['Accept', 'post-quantum', 'payments'], sub: 'Checkout links and API paywalls<br>for humans and AI agents, on Solana.', panel: 'plain', art: () => picture({ time: 2.55 }).replace('<svg ', '<svg class="vault" ') },
  check: { title: ['Your wallet’s', 'quantum', 'risk score'], sub: 'Graded A to F.<br>No wallet connection.', panel: 'violet', art: keyGrid },
  docs: { title: ['Build', 'post-quantum', 'payments'], sub: 'Docs for @pq402xyz/sdk.<br>Checkout, paywalls and agents.', panel: 'dark', art: flow },
  quantum: { title: ['Why Solana', 'needs new', 'signatures'], sub: 'What a quantum computer could<br>do to Ed25519, and what resists it.', panel: 'light', art: curve },
};

const font = (family, weight, pkg) => `@font-face{font-family:"${family}";font-weight:${weight};src:url("${pathToFileURL(path.join(WEB, `node_modules/@fontsource/${pkg}/files/${pkg}-latin-${weight}-normal.woff2`))}")}`;
const css = `${font('Host Grotesk', 700, 'host-grotesk')}${font('Geist', 300, 'geist')}${font('Geist', 400, 'geist')}${font('Geist', 500, 'geist')}${font('Geist Mono', 400, 'geist-mono')}
*{margin:0;box-sizing:border-box}html,body{overflow:hidden;background:#fff}
main{position:absolute;inset:0 auto auto 0;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden;color:${INK};font:400 32px/1.25 Geist;letter-spacing:-.02em;-webkit-font-smoothing:antialiased}
.logo{position:absolute;left:56px;top:44px;display:flex;gap:13px;align-items:center;font:700 42px/1 "Host Grotesk";letter-spacing:-.03em;color:${VIOLET}}.logo svg{width:46px;height:46px}
h1{position:absolute;left:52px;top:130px;font:500 86px/1.04 Geist;letter-spacing:-.05em;white-space:nowrap}
.sub{position:absolute;left:56px;top:428px;color:#5c5c5c;white-space:nowrap}
.panel{position:absolute;left:640px;top:0;width:560px;height:${HEIGHT}px;overflow:hidden}
.light{border-left:2px solid #ebebeb;background:linear-gradient(90deg,#ebebee 2px,transparent 2px) 54px 0/56px 56px,linear-gradient(#ebebee 2px,#f6f6f7 2px) 0 34px/56px 56px}
.violet{background:${VIOLET}}.dark{color:#fff;background:linear-gradient(90deg,#424141 2px,transparent 2px) 54px 0/56px 56px,linear-gradient(#424141 2px,${INK} 2px) 0 34px/56px 56px}
.art{position:absolute;inset:0;width:560px;height:630px}.light .art{left:-1px}.art text{font:400 30px "Geist Mono";letter-spacing:0;fill:${INK}}
.plain{left:610px;width:590px;-webkit-mask-image:linear-gradient(90deg,transparent 24px,#000 200px)}.vault{position:absolute;right:-64px;top:-62px;height:690px;overflow:visible}
.flow{position:absolute;left:56px;right:48px;top:56px}.flow code{display:block;font:400 30px/1 "Geist Mono";letter-spacing:-.02em;padding-bottom:36px}.flow b{font-weight:400;color:${GLOW}}
.flow p{display:flex;align-items:center;height:132px;border-top:2px solid #6b6a6a;font-size:26px;letter-spacing:-.02em}.flow i{width:196px;font:300 100px/1 Geist;letter-spacing:-.05em}.flow p:last-child i{color:${GLOW}}`;
const page = ({ title, sub, panel, art: draw }) => `<!doctype html><meta charset="utf-8"><style>${css}</style><main><div class="panel ${panel}">${draw()}</div><div class="logo"><svg viewBox="12 12 232 232"><path fill="currentColor" fill-rule="evenodd" d="${MARK}"/></svg>PQ402</div><h1>${title.join('<br>')}</h1><p class="sub">${sub}</p></main>`;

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
