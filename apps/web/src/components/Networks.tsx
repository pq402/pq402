'use client';
import { useRef, useState } from 'react';
import { networks } from '@/content/home';
import { useProgress } from '@/lib/scroll';
import { CurveDiagram, LatticeDiagram } from './Diagrams';
import { Button, Heading, Unbroken } from './ui';
import css from './Networks.module.css';

/** Two panels with the same rows, so each line reads straight across. Edgenet sits on charcoal. */
export function Networks() {
  const root = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);
  const [row, setRow] = useState(-1);
  useProgress(root, (p) => { if (p > 0) setOn(true); }, 0.65, 0.3);
  return (
    <section aria-label={networks.eyebrow} id="networks" className={`section ${css.section}`}>
      <Heading {...networks} />
      <div ref={root} className={css.panels} data-on={on || undefined} onPointerLeave={() => setRow(-1)}>
        {networks.items.map((item, i) => (
          <article key={item.name} className={css.panel} data-dark={i === 1 || undefined}>
            <header><h3 className="subtitle">{item.name}</h3><span>{item.tag}</span></header>
            <figure>{i === 0 ? <CurveDiagram /> : <LatticeDiagram />}</figure>
            <p className="title">{item.lead}</p>
            <dl>
              {item.values.map((value, k) => (
                <div key={k} data-hot={row === k || undefined} data-last={k === item.values.length - 1 || undefined} onPointerEnter={() => setRow(k)}><dt>{networks.labels[k]}</dt><dd>{value}</dd></div>
              ))}
            </dl>
            <Button href={item.action.href}>{item.action.label}</Button>
          </article>
        ))}
      </div>
      <p className={css.note}><Unbroken>{networks.note}</Unbroken> <a href={networks.more.href}>{networks.more.label}</a></p>
    </section>
  );
}
