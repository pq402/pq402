'use client';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react';
import { useReducedMotion } from '@/lib/media';
import css from './Lines.module.css';

/**
 * Every line is a grey idle copy with a orange copy on top. `seek(0..1)` draws the orange one.
 * With reduced motion the orange copy is simply shown complete.
 */
export type Seek = { seek: (p: number) => void };
type Common = { ref?: Ref<Seek>; className?: string; style?: CSSProperties };

/** Straight line. `from` is where drawing starts along the line, 0..1. */
export function Line({ ref, axis, from = 0, className = '', style }: Common & { axis: 'x' | 'y'; from?: number }) {
  const el = useRef<HTMLElement>(null);
  const reduced = useReducedMotion();
  const progress = useRef(0);
  const apply = () => {
    const p = reduced ? 1 : progress.current;
    if (el.current) el.current.style.transform = axis === 'x' ? `scaleX(${p})` : `scaleY(${p})`;
  };
  useImperativeHandle(ref, () => ({ seek: (p) => { progress.current = p; apply(); } }));
  useEffect(apply);
  const origin = axis === 'x' ? `${from * 100}% 50%` : `50% ${from * 100}%`;
  return (
    <span aria-hidden className={`${css.line} ${css[axis]} ${className}`} style={style}>
      <i ref={el} style={{ transformOrigin: origin, transform: axis === 'x' ? 'scaleX(0)' : 'scaleY(0)' }} />
    </span>
  );
}

/** Curved artwork drawn from fixed coordinates, scaled evenly, with a constant 2px stroke. */
export function Curve({ ref, d, width, height, className = '', style }: Common & { d: string; width: number; height: number }) {
  return <Paths ref={ref} className={className} style={style} viewBox={`0 0 ${width} ${height}`} scaleFrom={width} paths={[d]} />;
}

/** Rounded frame, drawn both ways from the top centre to the bottom centre. */
export function Frame({ ref, className = '', style }: Common) {
  return <Sized ref={ref} className={className} style={style} build={(w, h, u) => {
    const r = 12 * u; const m = w / 2; const [x, y] = [w - 1, h - 1];
    return [
      `M${m} 1H${x - r}A${r} ${r} 0 0 1 ${x} ${1 + r}V${y - r}A${r} ${r} 0 0 1 ${x - r} ${y}H${m}`,
      `M${m} 1H${1 + r}A${r} ${r} 0 0 0 1 ${1 + r}V${y - r}A${r} ${r} 0 0 0 ${1 + r} ${y}H${m}`,
    ];
  }} />;
}

/** Three-sided bracket. `inward` draws from both feet to the centre, otherwise from the centre out. */
export function Bracket({ ref, open, inward, className = '', style }: Common & { open: 'up' | 'down'; inward?: boolean }) {
  return <Sized ref={ref} className={className} style={style} build={(w, h, u) => {
    const r = 12 * u; const m = w / 2; const x = w - 1;
    const [foot, bar, turn] = open === 'up' ? [0, h - 1, h - 1 - r] : [h, 1, 1 + r];
    const s = open === 'up' ? [0, 1] : [1, 0];
    if (inward) return [
      `M1 ${foot}V${turn}A${r} ${r} 0 0 ${s[0]} ${1 + r} ${bar}H${m}`,
      `M${x} ${foot}V${turn}A${r} ${r} 0 0 ${s[1]} ${x - r} ${bar}H${m}`,
    ];
    return [
      `M${m} ${bar}H${1 + r}A${r} ${r} 0 0 ${s[1]} 1 ${turn}V${foot}`,
      `M${m} ${bar}H${x - r}A${r} ${r} 0 0 ${s[0]} ${x} ${turn}V${foot}`,
    ];
  }} />;
}

function Sized({ build, ...rest }: Common & { build: (w: number, h: number, u: number) => string[] }) {
  const box = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState<[number, number, number]>([0, 0, 1]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setSize([el.clientWidth, el.clientHeight, window.innerWidth < 800 ? Math.min(window.innerWidth / 390, 1.2) : window.innerWidth / 1440]);
    const observer = new ResizeObserver(read);
    observer.observe(el);
    read();
    return () => observer.disconnect();
  }, []);
  const [w, h, u] = size;
  return (
    <span ref={box} aria-hidden className={`${css.box} ${rest.className ?? ''}`} style={rest.style}>
      {w > 0 && <Paths ref={rest.ref} className={css.fill} viewBox={`0 0 ${w} ${h}`} paths={build(w, h, u)} />}
    </span>
  );
}

function Paths({ ref, viewBox, paths, scaleFrom, className, style }: Common & { viewBox: string; paths: string[]; scaleFrom?: number }) {
  const svg = useRef<SVGSVGElement>(null);
  const reduced = useReducedMotion();
  const progress = useRef(0);
  const lengths = useRef<number[]>([]);
  const apply = () => {
    const p = reduced ? 1 : progress.current;
    svg.current?.querySelectorAll<SVGPathElement>('[data-live]').forEach((path, i) => {
      const len = lengths.current[i] ?? 0;
      path.style.visibility = p > 0 ? 'visible' : 'hidden';
      path.style.strokeDasharray = p >= 1 ? 'none' : `${len * p} ${len + 10}`;
    });
  };
  // Dashes on a non-scaling stroke are in screen pixels, so lengths are converted to screen size.
  const measure = () => {
    const el = svg.current;
    if (!el) return;
    const scale = scaleFrom ? el.clientWidth / scaleFrom : 1;
    lengths.current = [...el.querySelectorAll<SVGPathElement>('[data-live]')].map((p) => p.getTotalLength() * scale);
    apply();
  };
  useImperativeHandle(ref, () => ({ seek: (p) => { progress.current = p; apply(); } }));
  useLayoutEffect(measure);
  useEffect(() => {
    if (!svg.current || !scaleFrom) return;
    const observer = new ResizeObserver(measure);
    observer.observe(svg.current);
    return () => observer.disconnect();
  });
  return (
    <svg ref={svg} aria-hidden viewBox={viewBox} fill="none" className={`${css.svg} ${className ?? ''}`} style={style}>
      {paths.map((d) => <path key={`i${d}`} d={d} className={css.idle} />)}
      {paths.map((d) => <path key={`l${d}`} d={d} data-live className={css.live} style={{ visibility: 'hidden' }} />)}
    </svg>
  );
}
