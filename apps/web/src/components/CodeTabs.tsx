'use client';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Code } from './Code';
import css from './CodeTabs.module.css';

export interface CodeTab { id: string; name: string; file: string; code: string; notes: ReactNode }

/** Tabs that follow the WAI-ARIA pattern: arrow keys, Home and End move between them. A link to `#id` opens its tab. */
export function CodeTabs({ label, tabs }: { label: string; tabs: CodeTab[] }) {
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const open = () => {
      const index = tabs.findIndex((tab) => `#${tab.id}` === location.hash);
      if (index >= 0) setActive(index);
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, [tabs]);

  function move(event: KeyboardEvent) {
    const last = tabs.length - 1;
    const next = { ArrowRight: active === last ? 0 : active + 1, ArrowLeft: active === 0 ? last : active - 1, Home: 0, End: last }[event.key];
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    setActive(next);
    list.current?.querySelectorAll('button')[next]?.focus();
  }

  return (
    <div className={css.tabs}>
      <div ref={list} role="tablist" aria-label={label} className={css.list} onKeyDown={move}>
        {tabs.map((tab, i) => (
          <button key={tab.id} id={tab.id} type="button" role="tab" aria-selected={i === active} aria-controls={`${tab.id}-code`} tabIndex={i === active ? 0 : -1} onClick={() => setActive(i)}>{tab.name}</button>
        ))}
      </div>
      {tabs.map((tab, i) => (
        <div key={tab.id} id={`${tab.id}-code`} role="tabpanel" aria-labelledby={tab.id} hidden={i !== active} className={css.panel}>
          <Code label={tab.file}>{tab.code}</Code>
          {tab.notes}
        </div>
      ))}
    </div>
  );
}
