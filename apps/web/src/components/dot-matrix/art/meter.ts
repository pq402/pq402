import type { Ink, Matrix } from '../matrix';

/** A 16 by 6 meter. Dots fill row by row; the empty places are left to the ground behind it. */
export const METER = { cols: 16, rows: 6 } as const;
export const meter = (filled: number, ink: Ink): Matrix =>
  Array.from({ length: METER.rows }, (_, y) => Array.from({ length: METER.cols }, (_, x) => (y * METER.cols + x < filled ? ink : '.')).join(''));
