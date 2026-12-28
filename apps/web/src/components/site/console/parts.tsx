'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { copyText } from '@/lib/clipboard';
import css from './console.module.css';

export const n = (value: number) => value.toLocaleString('en-US');
export const short = (text: string, head = 8, tail = 6) => (text.length > head + tail + 1 ? `${text.slice(0, head)}…${text.slice(-tail)}` : text);
export const duration = (ms: number) => (ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(2)} s`);

/** The dark box: a bar with a name and a fact, then whatever it holds. */
export const Box = ({ name, fact, children }: { name: ReactNode; fact?: ReactNode; children: ReactNode }) => (
  <div className={css.box}><div className={css.boxHead}><span>{name}</span>{fact && <span>{fact}</span>}</div>{children}</div>
);

/** The line over a title, and the title with its two facts. */
export function Head({ over, aside, title, sub, fact, ok }: { over: ReactNode; aside?: ReactNode; title: string; sub: ReactNode; fact?: ReactNode; ok?: boolean }) {
  return (
    <div className={css.head}>
      <p className={css.pair}><span>{over}</span>{aside && <span>{aside}</span>}</p>
      <h4>{title}</h4>
      <p className={css.pair}><span>{sub}</span>{fact && <span className={css.fact}>{ok && <Tick />}{fact}</span>}</p>
    </div>
  );
}

export const Tick = () => <svg viewBox="0 0 16 16" className={css.icon} aria-hidden><circle cx="8" cy="8" r="6.6" /><path d="M5.2 8.3 7.2 10.2 10.9 6" /></svg>;

export function CopyButton({ text, what }: { text: string; what: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    setState((await copyText(text)) ? 'done' : 'failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1800);
  }
  return <button type="button" className={css.copy} onClick={() => void copy()} aria-label={state === 'idle' ? `Copy ${what}` : undefined}><span aria-live="polite">{{ idle: 'Copy', done: 'Copied', failed: 'Not copied' }[state]}</span></button>;
}

/** Real elapsed time. Writes to one text node a frame, without rendering. */
export function Clock({ from }: { from: number }) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0;
    const tick = () => { if (el.current) el.current.textContent = duration(performance.now() - from); frame = requestAnimationFrame(tick); };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [from]);
  return <span ref={el} aria-hidden />;
}
