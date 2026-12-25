'use client';
import { useRef, useState } from 'react';
import { useProgress } from '@/lib/scroll';
import css from './Timeline.module.css';

export type Milestone = { state: 'done' | 'live' | 'expected' | 'open'; when: string; title: string; body: string };
const labels = { done: 'Done', live: 'Live now', expected: 'Expected', open: 'Not scheduled' };

/** Solid line for what has happened, dashed for what is expected, dotted where there is no date. */
export function Timeline({ items }: { items: Milestone[] }) {
  const root = useRef<HTMLOListElement>(null);
  const [on, setOn] = useState(false);
  useProgress(root, (p) => { if (p > 0) setOn(true); }, 0.8, 0.4);
  return (
    <ol ref={root} className={css.line} data-on={on || undefined}>
      {items.map((m, i) => (
        <li key={m.title} data-state={m.state} style={{ '--i': i } as React.CSSProperties}>
          <i aria-hidden /><span className={css.state}>{labels[m.state]}</span>
          <h3>{m.title}</h3><b>{m.when}</b><p>{m.body}</p>
        </li>
      ))}
    </ol>
  );
}
