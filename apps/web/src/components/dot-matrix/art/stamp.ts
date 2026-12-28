import { box, disc, dither, hit, polygon, type Sdf, union } from '../../redesign/dots/core';
import { bevel, draw, flat, type Layer, letters, type Sheet, side } from './shade';

/** A rubber stamp of 52 by 64 dots. Its gold plate says ML-DSA. */
const cx = 24;
const knob = disc(cx, 13, 13);
/** The neck widens towards the block. */
const neck: Sdf = (x, y) => Math.max(22 - y, y - 34, Math.abs(x - cx) - 5 - Math.max(0, y - 26) ** 2 / 8);
const block = polygon([[4, 34], [44, 34], [48, 38], [48, 56], [44, 60], [4, 60], [0, 56], [0, 38]]);
const plate = box(4, 41, 44, 56);
/** Light falls on the upper left of the knob, and ends in one soft, round edge. */
const shine: Layer = (x, y) => (hit(knob, x, y) && dither(x, y, (14.5 - Math.hypot(x - cx + 8, y - 5)) / 5) ? 'P' : null);
const name = [
  '##...##.##.......####...####..###.',
  '###.###.##.......##.##.##....##.##',
  '#######.##.......##.##.##....##.##',
  '##.#.##.##.......##.##.###...##.##',
  '##...##.##...###.##.##..###..#####',
  '##...##.##...###.##.##...###.#####',
  '##...##.##.......##.##....##.##.##',
  '##...##.##.......##.##....##.##.##',
  '##...##.####.....####..####..##.##',
];

export const stamp: Sheet[] = [
  { dark: true, rows: draw(52, 64, side(block, 4), flat(block, '.'), flat(neck, '.'), side(union(knob, neck), 3)) },
  { rows: draw(52, 64, flat(plate, 'G')) },
  { rows: draw(52, 64, letters(name, 7, 44, 'K'), flat(plate, '.'), bevel(block, 'P', 3, 3), flat(block, 'K'), shine, flat(knob, 'K'), bevel(neck, 'P', 0, 3), flat(neck, 'K')) },
];
