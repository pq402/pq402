'use client';
import { Fragment, useEffect, useRef, useState } from 'react';
import { PumpPill } from '@/components/PumpPill';
import { copyText } from '@/lib/clipboard';
import { Arrow } from './Arrow';
import css from './official.module.css';

type State = 'idle' | 'done' | 'failed';
const label: Record<State, string> = { idle: 'Copy address', done: 'Copied', failed: 'Try again' };

/** The whole address in groups of four. The gaps are margins, so selecting it gives the address and nothing else. */
export function AddressBar({ address, pumpUrl, explorers }: { address: string; pumpUrl: string | null; explorers: { label: string; href: string }[] }) {
  const [state, setState] = useState<State>('idle');
  const code = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  function select() {
    const selection = window.getSelection();
    if (!selection || !code.current) return;
    const range = document.createRange();
    range.selectNodeContents(code.current);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  async function copy() {
    clearTimeout(timer.current);
    const ok = await copyText(address);
    if (!ok) select();
    setState(ok ? 'done' : 'failed');
    // A failure stays on screen, with the address selected, until the next try.
    if (ok) timer.current = setTimeout(() => setState('idle'), 4000);
  }

  const groups = address.match(/.{1,4}/g) ?? [];
  return (
    <section className={css.bar} aria-labelledby="ca">
      <div className={css.barHead}><h2 id="ca">Contract address</h2><span>{address.length} characters</span></div>
      <code ref={code} className={css.address} data-token-address translate="no">
        {groups.map((group, i) => <Fragment key={i}>{i > 0 && <wbr />}<span>{group}</span></Fragment>)}
      </code>
      <div className={css.actions}>
        <button type="button" className={css.copy} data-state={state} onClick={() => void copy()}>
          {/* As in the shared Copy button, hidden labels hold the width so nothing moves. */}
          {(['idle', 'done', 'failed'] as const).map((s) => <i key={s} aria-hidden><Icon state={s} />{label[s]}</i>)}
          <b key={state}><Icon state={state} />{label[state]}</b>
        </button>
        {pumpUrl && <a className={css.out} href={pumpUrl} target="_blank" rel="noopener"><PumpPill className={css.mark} />View on pump.fun<Arrow out /><span className="sr-only"> (opens in a new tab)</span></a>}
        <div className={css.explorers}>
          {explorers.map((l) => <a key={l.href} className={css.out} href={l.href} target="_blank" rel="noopener">{l.label}<Arrow out /><span className="sr-only"> (opens in a new tab)</span></a>)}
        </div>
        <p role="status" className={css.status}>
          {state === 'done' ? 'Copied in full. Compare it again after you paste.'
            : state === 'failed' ? 'Your browser blocked the copy. The address is selected: press Ctrl+C or ⌘C, or touch and hold it, then tap Copy.'
            : 'Compare every character. Tokens with the same name are easy to make.'}
        </p>
      </div>
    </section>
  );
}

const Icon = ({ state }: { state: State }) => <svg viewBox="0 0 16 16" aria-hidden><path d={state === 'done' ? 'M2 8.7 6 12.7 14 3.3' : 'M5.5 5.5h8v8h-8ZM10.5 5.5v-3h-8v8h3'} /></svg>;
