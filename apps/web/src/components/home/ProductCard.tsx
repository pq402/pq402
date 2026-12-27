'use client';
import { useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { AgentTab } from './AgentTab';
import { CheckoutTab } from './CheckoutTab';
import { WireTab } from './WireTab';
import css from './ProductCard.module.css';

const TABS = ['Checkout', 'Agent 402', 'TxV2 Wire'] as const;

/** All three panels share one grid cell, so switching never moves the page. */
export function ProductCard() {
  const id = useId();
  const [tab, setTab] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent) => {
    const next = { ArrowRight: (tab + 1) % TABS.length, ArrowLeft: (tab + TABS.length - 1) % TABS.length, Home: 0, End: TABS.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setTab(next);
    list.current?.querySelectorAll('button')[next]?.focus();
  };
  return (
    <div className={css.shell}>
      <div ref={list} role="tablist" aria-label="See PQ402 work" className={css.tabs} style={{ '--tab': tab } as CSSProperties} onKeyDown={move}>
        {TABS.map((label, i) => (
          <button key={label} type="button" role="tab" id={`${id}t${i}`} aria-controls={`${id}p${i}`} aria-selected={tab === i} tabIndex={tab === i ? 0 : -1} onClick={() => setTab(i)}>{label}</button>
        ))}
      </div>
      <div className={css.surface}>
        {[<CheckoutTab key="c" />, <AgentTab key="a" active={tab === 1} />, <WireTab key="w" active={tab === 2} />].map((panel, i) => (
          <div key={i} role="tabpanel" id={`${id}p${i}`} aria-labelledby={`${id}t${i}`} data-on={tab === i || undefined} inert={tab !== i} className={css.panel}>{panel}</div>
        ))}
      </div>
    </div>
  );
}
