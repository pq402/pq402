'use client';
import { useEffect, useRef, type RefObject } from 'react';
import gsap from 'gsap';
import Lenis from 'lenis';
import { clamp } from './math';

/**
 * One scroll source and one frame loop for the whole page.
 * Lenis supplies all smoothing, so scroll-linked values are applied directly with no scrub.
 */
type Listener = (scroll: number) => void;
type Tracker = { el: HTMLElement; a: number; b: number; run: (p: number) => void; top: number; height: number; last: number };

const trackers = new Set<Tracker>();
const listeners = new Set<Listener>();
let lenis: Lenis | null = null;
let viewport = 0;

export const getLenis = () => lenis;
export const getScroll = () => (typeof window === 'undefined' ? 0 : (lenis?.scroll ?? window.scrollY));

const measure = (t: Tracker) => {
  const rect = t.el.getBoundingClientRect();
  t.top = rect.top + window.scrollY;
  t.height = rect.height;
};

/** track(a, b): 0 when the element's top meets the `a` line, 1 when its bottom meets the `b` line. */
const update = (t: Tracker, scroll: number) => {
  const start = t.top - viewport * t.a;
  const end = t.top + t.height - viewport * t.b;
  const p = clamp((Math.floor(scroll) - start) / (end - start || 1));
  if (p === t.last) return;
  t.last = p;
  t.run(p);
};

const emit = () => {
  const scroll = getScroll();
  trackers.forEach((t) => update(t, scroll));
  listeners.forEach((l) => l(scroll));
};

const remeasure = () => {
  viewport = window.innerHeight;
  trackers.forEach(measure);
  emit();
};

export function startScroll(smooth: boolean) {
  viewport = window.innerHeight;
  let raf: ((time: number) => void) | undefined;
  if (smooth) {
    lenis = new Lenis({ lerp: 0.1, wheelMultiplier: 1, touchMultiplier: 1, smoothWheel: true, syncTouch: false, anchors: { offset: -80 } });
    lenis.on('scroll', emit);
    raf = (time) => lenis?.raf(time * 1000);
    gsap.ticker.lagSmoothing(0);
    gsap.ticker.add(raf);
  } else {
    window.addEventListener('scroll', emit, { passive: true });
  }
  // Any layout change (resize, fonts, an accordion opening) refreshes cached positions once it settles.
  let timer: ReturnType<typeof setTimeout>;
  const queue = () => { clearTimeout(timer); timer = setTimeout(remeasure, 150); };
  const observer = new ResizeObserver(queue);
  observer.observe(document.body);
  window.addEventListener('resize', queue);
  remeasure();
  return () => {
    clearTimeout(timer);
    observer.disconnect();
    window.removeEventListener('resize', queue);
    window.removeEventListener('scroll', emit);
    if (raf) gsap.ticker.remove(raf);
    lenis?.destroy();
    lenis = null;
  };
}

export function useProgress(ref: RefObject<HTMLElement | null>, run: (p: number) => void, a = 0.75, b = 0.75) {
  const latest = useRef(run);
  useEffect(() => { latest.current = run; });
  useEffect(() => {
    if (!ref.current) return;
    const t: Tracker = { el: ref.current, a, b, run: (p) => latest.current(p), top: 0, height: 0, last: -1 };
    viewport = window.innerHeight;
    measure(t);
    trackers.add(t);
    update(t, getScroll());
    return () => { trackers.delete(t); };
  }, [ref, a, b]);
}

export function useScroll(listener: Listener) {
  const latest = useRef(listener);
  useEffect(() => { latest.current = listener; });
  useEffect(() => {
    const l: Listener = (s) => latest.current(s);
    listeners.add(l);
    l(getScroll());
    return () => { listeners.delete(l); };
  }, []);
}
