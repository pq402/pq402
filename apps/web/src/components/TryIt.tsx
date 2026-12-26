import type { ReactNode } from 'react';
import { tryIt } from '@/content/home';
import { RUBRIC } from '@/lib/risk-grade';
import { Chevron, Eyebrow, Unbroken } from './ui';
import css from './TryIt.module.css';

type Figure = (typeof tryIt.items)[number]['figure'];

const figures: Record<Figure, ReactNode> = {
  limit: <span className={css.limit}><i /><i /><b>Limit</b></span>,
  price: <span className={css.price}><b>402</b><small>Payment required</small></span>,
  grade: <span className={css.grade}>{RUBRIC.map((r) => <b key={r.grade}>{r.grade}</b>)}</span>,
};

export function TryIt() {
  return (
    <section aria-labelledby="try-title" id="try" className={`section ${css.section}`}>
      <div className={css.head}><Eyebrow>{tryIt.eyebrow}</Eyebrow><h2 id="try-title" className="title">{tryIt.title}</h2></div>
      <ul className={css.list}>
        {tryIt.items.map((item) => (
          <li key={item.href}>
            <a href={item.href}>
              <span className={css.figure} aria-hidden>{figures[item.figure]}</span>
              <span className={`link-type ${css.label}`}>{item.label}<Chevron className={css.chevron} /></span>
              <span className={css.body}><Unbroken>{item.body}</Unbroken></span>
              <span className={css.tag}>{item.tag}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
