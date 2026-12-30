'use client';
import { useId, useState } from 'react';
import { useNetworkEnded } from './ByNetwork';
import css from './FaqBand.module.css';
import { Whole } from './Whole';

/** `ended` is the answer when the test network has ended, if the usual one would be false then. */
export type FaqItem = { question: string; answer: string; icon: string; ended?: string };

/** One answer at a time, the first one open. Without JavaScript the stylesheet opens them all. */
export function FaqList({ items }: { items: FaqItem[] }) {
  const [open, setOpen] = useState(0), id = useId(), ended = useNetworkEnded();
  return (
    <div className={css.list}>
      {items.map((item, i) => (
        <div key={item.question} className={css.item} data-open={open === i || undefined}>
          <h3>
            <button type="button" id={`${id}q${i}`} aria-expanded={open === i} aria-controls={`${id}a${i}`} onClick={() => setOpen(open === i ? -1 : i)}>
              <svg viewBox="0 0 24 24" aria-hidden><path d={item.icon} /></svg>
              <span><Whole>{item.question}</Whole></span>
              <i aria-hidden />
            </button>
          </h3>
          <div id={`${id}a${i}`} role="region" aria-labelledby={`${id}q${i}`} className={css.answer}>
            <div><p><Whole>{(ended && item.ended) || item.answer}</Whole></p></div>
          </div>
        </div>
      ))}
    </div>
  );
}
