'use client';
import { useId, useState } from 'react';
import { Unbroken } from '@/components/ui';
import css from './FaqBand.module.css';

/** One answer at a time, the first one open. Without JavaScript the stylesheet opens them all. */
export function FaqList({ items }: { items: { question: string; answer: string; icon: string }[] }) {
  const [open, setOpen] = useState(0), id = useId();
  return (
    <div className={css.list}>
      {items.map((item, i) => (
        <div key={item.question} className={css.item} data-open={open === i || undefined}>
          <h3>
            <button type="button" id={`${id}q${i}`} aria-expanded={open === i} aria-controls={`${id}a${i}`} onClick={() => setOpen(open === i ? -1 : i)}>
              <svg viewBox="0 0 24 24" aria-hidden><path d={item.icon} /></svg>
              <span><Unbroken>{item.question}</Unbroken></span>
              <i aria-hidden />
            </button>
          </h3>
          <div id={`${id}a${i}`} role="region" aria-labelledby={`${id}q${i}`} className={css.answer}>
            <div><p><Unbroken>{item.answer}</Unbroken></p></div>
          </div>
        </div>
      ))}
    </div>
  );
}
