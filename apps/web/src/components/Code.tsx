'use client';
import { useEffect, useRef, useState } from 'react';
import { copyText } from '@/lib/clipboard';
import css from './page.module.css';

export function Copy({ text, label = 'Copy', what }: { text: string; label?: string; what?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    setState((await copyText(text)) ? 'done' : 'failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1800);
  }
  const words = state === 'done' ? 'Copied' : state === 'failed' ? 'Not copied' : label;
  return (
    <button type="button" className={css.copy} data-state={state} onClick={() => void copy()} aria-label={what && state === 'idle' ? `Copy ${what}` : undefined}>
      {/* The hidden words hold the width, so nothing moves when the label changes. */}
      <i aria-hidden>{label}</i><i aria-hidden><Tick />Copied</i><i aria-hidden>Not copied</i>
      <span aria-live="polite"><b key={state}>{state === 'done' && <Tick />}{words}</b></span>
    </button>
  );
}

const Tick = () => <svg viewBox="0 0 12 12" aria-hidden><path d="M1.5 6.5 4.5 9.5 10.5 2.5" /></svg>;

export function Code({ children, label, wrap }: { children: string; label: string; wrap?: boolean }) {
  return (
    <div className={css.code}>
      <div className={css.codeHead}><span>{label}</span><Copy text={children} what={label} /></div>
      {/* Focusable so a keyboard can scroll it. data-lenis-prevent keeps the wheel inside it. */}
      <pre tabIndex={0} aria-label={label} data-wrap={wrap || undefined} data-lenis-prevent><code>{children}</code></pre>
    </div>
  );
}
