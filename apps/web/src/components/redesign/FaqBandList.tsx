'use client';
import { useId, useState } from 'react';
import { Unbroken } from '../ui';
import band from './band.module.css';
import css from './FaqBand.module.css';

/** One drawing per question, in the order of the copy. */
const icons = [
  'M3 6h18v12H3ZM3 10h18M15 14.5h2.5',
  'M12 3l8 3v6c0 4.5-3.3 7.5-8 9-4.7-1.5-8-4.5-8-9V6ZM8.5 12l2.5 2.5 4.5-5',
  'M8 11a4 4 0 1 0 .01 0M11 12.2 20 3.5M16 7.4l3 3',
  'M4 8h15M15.5 4.5 19 8l-3.5 3.5M20 16H5M8.5 12.5 5 16l3.5 3.5',
  'M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19ZM13.5 7l3.5 3.5M13 20h7',
];

export function FaqBandList({ items }: { items: { question: string; answer: string }[] }) {
  const [open, setOpen] = useState(0);
  const id = useId();
  return (
    <div className={css.list}>
      {items.map((item, i) => (
        <div key={item.question} className={`${band.card} ${open === i ? band.ink : band.white} ${css.item}`} data-open={open === i || undefined}>
          <h3>
            <button type="button" id={`${id}q${i}`} aria-expanded={open === i} aria-controls={`${id}a${i}`} onClick={() => setOpen(open === i ? -1 : i)} className={css.question}>
              <svg viewBox="0 0 24 24" aria-hidden className={css.icon}><path d={icons[i]} /></svg>
              <span>{item.question}</span>
              <i aria-hidden className={css.plus} />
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
