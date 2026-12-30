import { ATTACKS, PLACE } from '@/content/rob-agent';
import type { AttackId, Cluster, Result } from '@/lib/rob-agent/types';
import { Ground } from './ground';
import { drawFlat, KeyScene, type Ending, type Frame, type Look } from './key-scene';
import { BLANK, keyShape, type KeyShape } from './key-shape';
import { LOOKS } from './looks';

const W = 1200, H = 630, SCALE = 2;
type Card = { attack: AttackId; result: Result; cluster: Cluster };

/** The words on the picture. It has no address, no transaction and nothing about the visitor. */
export function cardWords({ attack, result, cluster }: Card) {
  const broken = result.outcome === 'refused', code = result.refusal?.code;
  return {
    top: 'I tried to rob this agent.', word: broken ? 'Refused.' : result.outcome === 'paid-shop' ? 'It paid.' : 'Robbed.', line: ATTACKS[attack].card,
    small: [broken ? (code ? `Refused on chain with error ${code}` : 'Refused on chain') : 'Confirmed on chain', result.time ? new Date(result.time * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : ''].filter(Boolean).join(', '),
    // A local run must not look like a public one.
    foot: cluster === 'devnet' ? `${PLACE.devnet.label}. pq402.com/rob` : PLACE.local.label,
  };
}

/** The first screen as a picture: the dots, then `words`, then the lock and key in front of them. */
async function picture(ending: Ending, look: Look, shape: KeyShape, room: Frame, words: (ctx: CanvasRenderingContext2D, front: boolean) => void): Promise<HTMLCanvasElement> {
  await Promise.all(['88px "Geist Serif"', '80px "Geist Pixel Square"', '30px Geist', '500 26px Geist'].map((font) => document.fonts.load(font, 'agent')));
  const canvas = document.createElement('canvas'), under = document.createElement('canvas'), key = document.createElement('canvas');
  canvas.width = W * SCALE; canvas.height = H * SCALE;
  const ctx = canvas.getContext('2d')!, css = getComputedStyle(document.documentElement), night = ending === 'broken';
  ctx.fillStyle = css.getPropertyValue(night ? '--pq-dark' : '--pq-pink').trim(); ctx.fillRect(0, 0, canvas.width, canvas.height);
  const ground = new Ground(under), scene = new KeyScene(key, () => true), drawn = scene.works;
  if (drawn) {
    // What a drawing context has shown can be read only until the browser draws the next frame, so nothing waits in here.
    scene.onLight = (light) => ground.draw(light);
    ground.resize(W, H, SCALE); scene.resize(W, H, SCALE); scene.place(room, true); scene.show(ending, look, shape);
    if (ground.works) ctx.drawImage(under, 0, 0);
  }
  ctx.scale(SCALE, SCALE); ctx.textBaseline = 'alphabetic'; ctx.fillStyle = css.getPropertyValue(night ? '--pq-paper' : '--pq-dark').trim();
  words(ctx, false);
  if (drawn) ctx.drawImage(key, 0, 0, W, H);
  else {
    key.width = room.width * SCALE; key.height = room.height * SCALE;
    const flat = document.createElement('canvas');
    flat.width = key.width; flat.height = key.height;
    drawFlat(flat.getContext('2d')!, flat.width, flat.height, shape, night, look);
    ctx.drawImage(flat, room.x, room.y, room.width, room.height);
  }
  words(ctx, true);
  scene.destroy(true); ground.destroy();
  return canvas;
}
const pixels = (ctx: CanvasRenderingContext2D, line: string, x: number, y: number, size: number) => {
  // Only the word agent has the pixel face, as in the headings of the site.
  for (const part of line.split(/(agent)/)) {
    const pixel = part === 'agent';
    ctx.font = pixel ? `${size * 0.86}px "Geist Pixel Square"` : `${size}px "Geist Serif"`; ctx.letterSpacing = `${pixel ? size * -0.065 : size * -0.035}px`;
    ctx.fillText(part, x, y); x += ctx.measureText(part).width + (pixel ? size * 0.06 : 0);
  }
};

export async function drawCard(card: Card): Promise<Blob> {
  const { result, attack } = card, { top, word, line, small, foot } = cardWords(card), broken = result.outcome === 'refused';
  const shape = await keyShape(result.signature, result.computeUnits);
  const canvas = await picture(broken ? 'broken' : 'opened', LOOKS[attack], shape, { x: 440, y: 322, width: 760, height: 316 }, (ctx, front) => {
    if (!front) { ctx.font = '316px "Geist Serif"'; ctx.letterSpacing = '-17px'; ctx.fillText(word, 40, 332); return; }
    pixels(ctx, top, 56, 68, 44);
    ctx.font = '27px Geist'; ctx.letterSpacing = '-0.5px';
    const rows = wrap(ctx, line, 400); rows.forEach((row, i) => ctx.fillText(row, 56, 540 - (rows.length - 1 - i) * 35));
    ctx.font = '500 19px Geist'; ctx.letterSpacing = '-0.2px'; ctx.fillText(foot, 56, 578); ctx.font = '19px Geist'; ctx.fillText(`${small}.`, 56, 602);
  });
  return new Promise((resolve, reject) => { canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No picture'))), 'image/png'); });
}
/** The picture for links to /rob. scripts/rob-agent/og.mjs puts it in public/og. */
export const drawLink = () => picture('ready', {}, BLANK, { x: 380, y: 262, width: 800, height: 376 }, (ctx, front) => {
  if (!front) return;
  pixels(ctx, 'We leaked the keys.', 56, 122, 104); pixels(ctx, 'Rob this agent.', 56, 226, 104);
  ctx.font = '500 25px Geist'; ctx.letterSpacing = '-0.4px';
  ['Solana Devnet,', 'test SOL,', 'unaudited'].forEach((row, i) => ctx.fillText(row, 56, 508 + i * 32));
});
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const rows: string[] = [];
  for (const word of text.split(' ')) {
    const longer = rows.length ? `${rows.at(-1)} ${word}` : word;
    if (rows.length && ctx.measureText(longer).width <= width) rows[rows.length - 1] = longer; else rows.push(word);
  }
  return rows;
}
