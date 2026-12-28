'use client';
import Lenis from 'lenis';
import { useEffect, useRef, type RefObject } from 'react';
import { clamp } from './math';

/** One scroll source for the whole page. Lenis smooths the wheel and in-page links; touch, keys and reduced motion stay the browser's own. */
type Listener = (scroll: number) => void;
type Tracker = { el: HTMLElement; a: number; b: number; run: (p: number) => void; top: number; height: number; last: number };

const trackers = new Set<Tracker>();
const listeners = new Set<Listener>();
let viewport = 0;

let lenis: Lenis | null = null;
/** Null with reduced motion, where callers use the browser's own methods. */
export const getLenis = () => lenis;
export const getScroll = () => (typeof window === 'undefined' ? 0 : window.scrollY);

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

export function startScroll() {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const smooth = () => {
    lenis?.destroy();
    // Links stop at the page's scroll-padding-top. Panels that scroll by themselves keep their own wheel.
    // The low `lerp` is the weight: the page closes about 6% of the gap each frame, so it glides on after the wheel stops.
    lenis = still.matches ? null : new Lenis({ lerp: 0.06, wheelMultiplier: 1.1, anchors: true, allowNestedScroll: true, stopInertiaOnNavigate: true, autoRaf: true });
  };
  smooth();
  still.addEventListener('change', smooth);
  // Lenis can miss a jump the browser makes right after a wheel turn, and then measure a link from the old position.
  const settle = () => { if (lenis && lenis.isScrolling !== 'smooth' && Math.abs(lenis.animatedScroll - window.scrollY) > 1) lenis.resize(); };
  window.addEventListener('click', settle, true);
  window.addEventListener('scroll', emit, { passive: true });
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
    still.removeEventListener('change', smooth);
    window.removeEventListener('click', settle, true);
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
