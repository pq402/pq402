'use client';
import { useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Mark, Wordmark } from '@/components/ui';
import css from '../ProductShowcaseBand.module.css';

export type ShowcaseTab = { id: string; tab: string; panel: ReactNode; network: string; access: string };
type Place = { label: string; href: string; icon: string; tab?: string };

/** The tabs and the window. Every panel stays on the page in the same grid cell, so the window keeps its height. */
export function Showcase({ label, tabs, places, field }: { label: string; tabs: ShowcaseTab[]; places: Place[]; field: ReactNode }) {
  const id = useId();
  const [at, setAt] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const active = tabs[at]!;

  function move(event: KeyboardEvent) {
    const last = tabs.length - 1;
    const to = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at ? at - 1 : last, Home: 0, End: last }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setAt(to);
    buttons.current[to]?.focus();
  }

  return (
    <>
      <div role="tablist" aria-label={label} className={css.tabs} style={{ '--at': at } as CSSProperties} onKeyDown={move}>
        {tabs.map(({ id: key, tab }, i) => (
          <button key={key} ref={(node) => { buttons.current[i] = node; }} type="button" role="tab" id={`${id}${key}`} aria-controls={`${id}${key}-panel`} aria-selected={i === at} tabIndex={i === at ? 0 : -1} onClick={() => setAt(i)}>{tab}</button>
        ))}
      </div>
      <div className={css.frame}>
        {field}
        <div className={css.window}>
          <aside className={css.side}>
            <span className={css.brand}><Mark /><Wordmark /></span>
            <ul>
              {places.map(({ label: name, href, icon, tab }) => (
                <li key={href}><a href={href} data-on={tab === active.id || undefined}><svg viewBox="0 0 16 16" aria-hidden><path d={icon} /></svg>{name}</a></li>
              ))}
            </ul>
            <dl><dt>{active.network}</dt><dd>{active.access}</dd></dl>
          </aside>
          <div className={css.panels}>
            {tabs.map(({ id: key, panel }, i) => (
              <div key={key} role="tabpanel" id={`${id}${key}-panel`} aria-labelledby={`${id}${key}`} data-on={i === at || undefined} inert={i !== at}>{panel}</div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
