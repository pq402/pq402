import type { Matrix } from '../matrix';

/** The middle 36 columns: a plug and its socket, two solid blocks about to meet. */
const block = '.....KKKKKKKKK.......KKKKKKKKKK.....';
const pin = '.....KKKKKKKKKWWWW.....KKKKKKKK.....';
const spark = '.....KKKKKKKKKWWWW.Y...KKKKKKKK.....';
const wire = 'KKKKKKKKKKKKKK.......KKKKKKKKKKKKKKK';
const half = [block, block, block, pin, spark, pin];
const core = [...half, ...Array<string>(5).fill(wire), ...[...half].reverse()];
/** The cables run on for 24 columns each side, so they always reach the card's edges. */
export const plug: Matrix = core.map((row) => { const cable = row[0]!.repeat(24); return cable + row + cable; });
