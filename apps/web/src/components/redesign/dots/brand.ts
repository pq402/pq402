import type { DotArtName } from '../types';
import { dot, type DotArt, FADE, pixels, solid } from './core';
import { type GlyphName, glyphs, inked, text } from './glyphs';
import { heroFlow, heroFlowPhone } from './hero';
import { markShape } from './mark';

const mark = markShape(-1, 0, 54);

/** 404 on its way to 402: the last 4 lets go of the dots a 2 has no use for, and takes on the ones it needs. */
const missing = (cols: number, rows: number, digits: [GlyphName, number, number][], [four, two, dx, dy]: [GlyphName, GlyphName, number, number]): DotArt => {
  const still = text('main', ...digits);
  return {
    cols, rows,
    at: (x, y) => {
      const old = inked(four, x - dx, y - dy), next = inked(two, x - dx, y - dy);
      return still(x, y) ?? (next ? dot(old ? 'main' : 'light') : old ? dot('main', FADE[4]) : null);
    },
  };
};

/** A sheet of small dots with the first `filled` of them set. */
const tier = (filled: number): DotArt => ({ cols: 36, rows: 8, at: (x, y) => (y * 36 + x < filled ? dot('main') : dot('field', FADE[1])) });

export const brand = {
  'hero-flow': heroFlow,
  'hero-flow-phone': heroFlowPhone,
  'hex-lock': { cols: 58, rows: 58, at: solid(mark, { depth: 4, top: 5, left: 0 }) },
  'tier-hosted': tier(5),
  'tier-sdk': tier(60),
  'tier-self': tier(288),
  'not-found': missing(60, 24, [['four23', 0, 0], ['zero23', 20, 0]], ['four23', 'two23', 41, 0]),
  'not-found-phone': missing(44, 18, [['four17', 0, 0], ['zero17', 15, 0]], ['four17', 'two17', 30, 0]),
  wordmark: { cols: 134, rows: glyphs.Q.length, at: text('main', ['P', 0, 0], ['Q', 24, 0], ['four', 59, 0], ['zero', 85, 0], ['two', 112, 0]) },
  'wordmark-phone': pixels(
    'mmmmmmm...mmmmmm.......mmm....mmmm....mmmmm.',
    'mmmmmmmm.mmmmmmmm.....mmmm...mmmmmm..mmmmmmm',
    'mm....mm.mm....mm.....mmmm..mmm..mmm.mm...mm',
    'mm....mm.mm....mm....mm.mm..mm....mm.mm...mm',
    'mm....mm.mm....mm...mmm.mm..mm....mm......mm',
    'mm....mm.mm....mm...mm..mm..mm....mm.....mmm',
    'mmmmmmmm.mm....mm..mm...mm..mm....mm....mmm.',
    'mmmmmmm..mm....mm.mmm...mm..mm....mm...mmm..',
    'mm.......mm.mm.mm.mmmmmmmmm.mm....mm..mmm...',
    'mm.......mm.mmmmm.mmmmmmmmm.mmm..mmm.mmm....',
    'mm.......mmmmmmmm.......mm...mmmmmm..mmmmmmm',
    'mm........mmmmmmmm......mm....mmmm...mmmmmmm',
  ),
} satisfies Partial<Record<DotArtName, DotArt>>;
