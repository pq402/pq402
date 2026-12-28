'use client';
import { useEffect, useRef, useState } from 'react';
import css from './HubBand.module.css';

type Point = [number, number];
/** The cards' rows are equal, with this gap. The hub's four ports are this far apart. */
const GAP = 12, PORTS = 34, RADIUS = 2.4, SPACING = 8.6;

/** A wire from (0, from) to (width, to). Its ends are half a dot inside, so the first and last dots touch the two edges. */
const curve = (width: number, from: number, to: number): [Point, Point, Point, Point] =>
  [[RADIUS, from], [width * 0.52, from], [width * 0.48, to], [width - RADIUS, to]];

/** Dots at even steps along the curve, both ends included. */
function dotsOn([a, b, c, d]: ReturnType<typeof curve>): Point[] {
  const at = (t: number): Point => { const u = 1 - t, mix = (k: 0 | 1) => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k]; return [mix(0), mix(1)]; };
  const line = Array.from({ length: 201 }, (_, i) => at(i / 200)), run = [0];
  for (let i = 1; i < line.length; i++) run.push(run[i - 1]! + Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]));
  const total = run[200]!, count = Math.round(total / SPACING);
  let i = 0;
  return Array.from({ length: count + 1 }, (_, n) => { while (i < 200 && run[i]! < (total * n) / count - 1e-6) i++; return line[i]!; });
}

/** The four dotted wires on one side of the hub. They are measured, so they meet the edges at any width. */
export function HubWires({ side }: { side: 'in' | 'out' }) {
  const box = useRef<HTMLDivElement>(null), [[width, height], setSize] = useState<Point>([130, 460]);
  useEffect(() => {
    const node = box.current!, watch = new ResizeObserver(([entry]) => { const { width, height } = entry!.contentRect; if (width) setSize([width, height]); });
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  const row = (height - GAP * 3) / 4;
  return (
    <div ref={box} className={`${css.wires} ${css[side]}`} aria-hidden>
      <svg data-wire={side} width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        {[0, 1, 2, 3].map((i) => {
          const card = i * (row + GAP) + row / 2, port = height / 2 + (i - 1.5) * PORTS;
          const points = side === 'in' ? curve(width, card, port) : curve(width, port, card), [a, b, c, d] = points;
          return (
            <g key={i}>
              {dotsOn(points).map(([x, y], n) => <circle key={n} cx={x.toFixed(2)} cy={y.toFixed(2)} r={RADIUS} className={n % 2 ? css.orangeDot : css.darkDot} />)}
              {[0, 1, 2].map((n) => <circle key={`p${n}`} r="3.6" className={css.packet} style={{ offsetPath: `path("M${a} C${b} ${c} ${d}")`, animationDelay: `${i * 1.7 + (side === 'out' ? 3.4 : 0) - n * 0.16}s` }} />)}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
