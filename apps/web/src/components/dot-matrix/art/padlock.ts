import { disc, polygon, subtract, union } from '../../redesign/dots/core';
import { bevel, draw, flat, type Sheet, side } from './shade';

/** A padlock of 52 by 64 dots, all straight edges and cut corners. */
const body = polygon([[4, 25], [44, 25], [48, 29], [48, 56], [44, 60], [4, 60], [0, 56], [0, 29]]);
const shackle = subtract(
  polygon([[6, 25], [6, 10], [16, 0], [32, 0], [42, 10], [42, 25]]),
  polygon([[14, 26], [14, 13.5], [19.5, 8], [28.5, 8], [34, 13.5], [34, 26]]),
);
const keyhole = union(disc(24, 39, 6.2), polygon([[21.5, 42], [26.5, 42], [29.5, 54], [18.5, 54]]));

export const padlock: Sheet[] = [
  { dark: true, rows: draw(52, 64, flat(body, '.'), side(body, 4), flat(shackle, '.'), side(shackle, 3)) },
  { rows: draw(52, 64, flat(keyhole, 'G'), bevel(body, 'L', 4, 3), flat(body, 'K'), bevel(shackle, 'L', 3, 3), flat(shackle, 'K')) },
];
