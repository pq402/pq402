'use client';
import type { ReactNode } from 'react';
import css from './Showcase.module.css';

/** Two views of one thing. Both keep their place, so the card never changes height. */
export function Switch({ label, options, value, onChange }: { label: string; options: readonly [string, string]; value: number; onChange: (value: number) => void }) {
  return (
    <div role="group" aria-label={label} className={`${css.switch} ${css.live}`} data-at={value}>
      {options.map((option, i) => <button key={option} type="button" aria-pressed={value === i} onClick={() => onChange(i)}>{option}</button>)}
    </div>
  );
}

export const Views = ({ value, children }: { value: number; children: [ReactNode, ReactNode] }) => (
  <div className={css.views}>
    {children.map((child, i) => <div key={i} data-on={value === i || undefined} inert={value !== i}>{child}</div>)}
  </div>
);
