'use client';
import { useId, useState } from 'react';
import { Button, Plus, Unbroken } from './ui';
import css from './Accordion.module.css';

type Item = { title: string; lead: string; body: string; action: { label: string; href: string } };

export function Accordion({ items }: { items: Item[] }) {
  const [open, setOpen] = useState(0);
  const id = useId();
  return (
    <div className={css.list}>
      {items.map((item, i) => (
        <div key={item.title} className={css.item} data-open={open === i || undefined}>
          <h3>
            <button type="button" id={`${id}b${i}`} aria-expanded={open === i} aria-controls={`${id}p${i}`} onClick={() => setOpen(open === i ? -1 : i)} className={`subtitle ${css.trigger}`}>
              <span>{String(i + 1).padStart(2, '0')}</span><span className={css.name}>{item.title}</span><Plus open={open === i} className={css.plus} />
            </button>
          </h3>
          <div id={`${id}p${i}`} role="region" aria-labelledby={`${id}b${i}`} inert={open !== i} className={css.body}>
            <div><div className={css.inner}><h4 className="subtitle">{item.lead}</h4><p><Unbroken>{item.body}</Unbroken></p><Button href={item.action.href}>{item.action.label}</Button></div></div>
          </div>
        </div>
      ))}
    </div>
  );
}
