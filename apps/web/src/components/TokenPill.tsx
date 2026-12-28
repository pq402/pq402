'use client';
import { useEffect, useRef, useState } from 'react';
import { copyText } from '@/lib/clipboard';
import { PumpPill } from './PumpPill';
import css from './BarSlot.module.css';

/** The words come from the layout, on the server. This file is part of the script that every page loads, and before launch that must not name the token. */
export type PillText = { page: string; name: string; copy: string; market: string; marketTitle: string; open: string; copied: string; done: string; failed: string };

/** Launch slot in the bar. On phones it takes the place of the bar's button, which the menu still has. The layout passes a token only once NEXT_PUBLIC_PQ402_CA is set, and nothing renders before that. */
export function TokenPill({ address, pumpUrl, text }: { address: string; pumpUrl: string | null; text: PillText }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    clearTimeout(timer.current);
    setState((await copyText(address)) ? 'done' : 'failed');
    timer.current = setTimeout(() => setState('idle'), 4000);
  }
  return (
    <div className={css.slot} data-bar-slot>
      {pumpUrl && <a className={css.mark} href={pumpUrl} target="_blank" rel="noopener" aria-label={text.market} title={text.marketTitle}><PumpPill /></a>}
      {/* If the browser blocks the copy, the pill becomes a link to the full address, which can be selected by hand. */}
      {state === 'failed'
        ? <a href={text.page} className={css.pill} data-state={state}><b>{text.open}</b></a>
        : (
          <button type="button" className={css.pill} data-state={state} onClick={() => void copy()} aria-label={text.copy}>
            <i aria-hidden><b>{text.name}</b><svg viewBox="0 0 16 16"><path d="M5.5 5.5h8v8h-8ZM10.5 5.5v-3h-8v8h3" /></svg></i>
            {state === 'done' && <b><svg viewBox="0 0 16 16" aria-hidden><path d="M2 8.7 6 12.7 14 3.3" /></svg>{text.copied}</b>}
          </button>
        )}
      <span role="status" className="sr-only">{state === 'done' ? text.done : state === 'failed' ? text.failed : ''}</span>
    </div>
  );
}
