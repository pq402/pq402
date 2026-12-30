import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { getLenis } from '@/lib/scroll';
import type { Run } from './use-attack';

/** How long a trackpad may still roll out after the press. */
const COAST_MS = 3_000, GAP_MS = 200;
/** A trackpad's roll only gets weaker. A mouse wheel that turns on sends the same large step again, and that's the visitor. */
const weaker = (now: number, before: number) => Math.sign(now) === Math.sign(before) && (Math.abs(now) < Math.abs(before) || (Math.abs(now) <= 40 && Math.abs(now) <= Math.abs(before) + 1));
const KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', 'Tab']);

/**
 * Brings the first screen into view when an attack starts, and makes sure that it's there when the answer comes, unless the visitor has moved the
 * page since. Two things made the glide end too low: Lenis takes an element's place from where it believes the page to be, which is wrong after the browser
 * has moved it, and a trackpad that still rolls out from before the press starts a glide of its own.
 */
export function useLanding(box: RefObject<HTMLElement | null>, run: Run) {
  const now = useRef({ on: false, left: false, gliding: false, since: 0, wheel: -Infinity, delta: 0 });
  const glide = useCallback((duration: number) => {
    const lenis = getLenis(), top = box.current!.getBoundingClientRect().top + window.scrollY;
    if (!lenis) { window.scrollTo({ top, behavior: 'instant' }); return; }
    if (Math.abs(lenis.animatedScroll - window.scrollY) > 1) lenis.resize();
    now.current.gliding = true;
    lenis.scrollTo(top, { duration, onComplete: () => { now.current.gliding = false; } });
  }, [box]);
  const land = useCallback(() => {
    const at = performance.now();
    Object.assign(now.current, { on: true, left: false, since: at });
    glide(0.7);
  }, [glide]);

  useEffect(() => {
    const left = () => { now.current.left = true; };
    const wheel = (event: WheelEvent) => {
      const n = now.current, rolls = event.timeStamp - n.wheel < GAP_MS && weaker(event.deltaY, n.delta);
      n.wheel = event.timeStamp; n.delta = event.deltaY;
      if (!n.on || n.left || event.ctrlKey) return;
      if (rolls && event.timeStamp - n.since < COAST_MS) { if (event.cancelable) event.preventDefault(); event.stopImmediatePropagation(); } else left();
    };
    const key = (event: KeyboardEvent) => { if (KEYS.has(event.key) || (event.key === ' ' && !(event.target as Element).closest?.('a, button, input, textarea, summary'))) left(); };
    // The scroll bar, and links or buttons that lead elsewhere on the page. The press that starts an attack comes before `land`.
    const press = (event: MouseEvent) => { if (event.clientX >= document.documentElement.clientWidth || (event.type === 'click' && event.detail < 2)) left(); };
    const how = { capture: true, passive: true };
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    window.addEventListener('touchmove', left, how); window.addEventListener('keydown', key, how); window.addEventListener('pointerdown', press, how); window.addEventListener('click', press, how);
    return () => {
      window.removeEventListener('wheel', wheel, how);
      window.removeEventListener('touchmove', left, how); window.removeEventListener('keydown', key, how); window.removeEventListener('pointerdown', press, how); window.removeEventListener('click', press, how);
    };
  }, []);

  const answered = run.state === 'done' || run.state === 'failed';
  useEffect(() => {
    if (!answered) return;
    const check = () => { const n = now.current; if (n.on && !n.left && Math.abs(box.current?.getBoundingClientRect().top ?? 0) > 1) glide(0.4); };
    if (!now.current.gliding) check();
    // Once more when every glide has ended.
    const last = setTimeout(() => { check(); now.current.on = false; }, 900);
    return () => clearTimeout(last);
  }, [answered, run, box, glide]);
  return land;
}
