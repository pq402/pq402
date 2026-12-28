import { capsule, disc, outline, polygon, type Sdf, union } from '../../redesign/dots/core';
import { bevel, draw, flat, type Sheet, side } from './shade';

/** A vault door in the shape of a shield, 52 by 64 dots, with one large handwheel. */
const cx = 24, cy = 25;
const shield = polygon([[4, 0], [44, 0], [48, 4], [48, 32], [42, 45], [24, 60], [6, 45], [0, 32], [0, 4]]);
const line: Sdf = outline((x, y) => shield(x, y) + 7, 1);
/** A handwheel: a thick ring, a hub and four spokes. */
const spoke = (dx: number, dy: number): Sdf => capsule([cx - dx * 8, cy - dy * 8], [cx + dx * 8, cy + dy * 8], 1.5);
const wheel = union(outline(disc(cx, cy, 13), 3.4), disc(cx, cy, 4.6), spoke(1, 1), spoke(1, -1));

export const vault: Sheet[] = [
  { dark: true, rows: draw(52, 64, side(shield, 4)) },
  { rows: draw(52, 64, flat(wheel, 'G'), flat(line, 'L'), bevel(shield, 'P', 3, 3), flat(shield, 'K')) },
];
