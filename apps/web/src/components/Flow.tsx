'use client';
import { useRef, useState } from 'react';
import { closing, flow } from '@/content/home';
import { useProgress } from '@/lib/scroll';
import { EnvelopeDiagram, KeyDiagram, SettleDiagram } from './Diagrams';
import { Button, Heading, Unbroken } from './ui';
import css from './Flow.module.css';

const diagrams = [KeyDiagram, EnvelopeDiagram, SettleDiagram];

export function Flow() {
  return (
    <section aria-label={flow.eyebrow} id="how" className={`section ${css.flow}`}>
      <Heading {...flow} />
      <ol className={css.steps}>{flow.items.map((item, i) => <Step key={item.step} item={item} index={i} />)}</ol>
    </section>
  );
}

function Step({ item, index }: { item: (typeof flow.items)[number]; index: number }) {
  const root = useRef<HTMLLIElement>(null);
  const [on, setOn] = useState(false);
  useProgress(root, (p) => { if (p > 0) setOn(true); }, 0.7, 0.3);
  const Diagram = diagrams[index]!;
  return (
    <li ref={root} className={css.step} data-on={on || undefined} style={{ '--i': index } as React.CSSProperties}>
      <div className={css.meta}><b>{String(index + 1).padStart(2, '0')}</b><span>{item.who}</span></div>
      <div className={css.figure}><Diagram /></div>
      <h3 className="subtitle">{item.step}</h3>
      <p><Unbroken>{item.body}</Unbroken></p>
      <code>{item.message}</code>
    </li>
  );
}

export function Closing() {
  return (
    <section aria-label="Get started" className={"section"}>
      <div className={css.bars} aria-hidden>{[3, 4, 2, 4, 1, 4].map((n, i) => <i key={i} style={{ width: `${n * 0.8}rem` }} />)}</div>
      <div className="grid"><div data-reveal className={`half ${css.copy}`}><h2 className="headline"><Unbroken>{closing.title}</Unbroken></h2><Button href={closing.action.href}>{closing.action.label}</Button></div></div>
    </section>
  );
}
