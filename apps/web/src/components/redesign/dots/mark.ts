import { type Point, polygon, type Sdf } from './core';

/** The official mark's two outlines, as in ui.tsx: 196 by 232 units, centered in a 232 unit square. */
const top: Point[] = [[118.5, 12], [224.5, 73], [226.5, 106], [189.5, 129], [180.5, 129], [156.5, 113], [193.5, 90], [121.5, 47], [115.5, 48], [67.5, 77], [114.5, 106], [114.5, 140], [31.5, 92], [30.5, 64]];
const bottom: Point[] = [[138.5, 121], [226.5, 174], [226.5, 210], [203.5, 199], [129.5, 244], [29.5, 184], [29.5, 152], [67.5, 130], [95.5, 148], [62.5, 169], [126.5, 207], [134.5, 207], [177.5, 181], [138.5, 156]];

/** The mark in a square of `size` cells with its corner at (x0, y0). */
export const markShape = (x0: number, y0: number, size: number): Sdf => {
  const fit = ([x, y]: Point): Point => [x0 + ((x - 12) * size) / 232, y0 + ((y - 12) * size) / 232];
  return polygon(top.map(fit), bottom.map(fit));
};
