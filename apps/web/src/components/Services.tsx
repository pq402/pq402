'use client';
import { useRef } from 'react';
import { services } from '@/content/home';
import { within } from '@/lib/math';
import { useProgress } from '@/lib/scroll';
import { BridgeDiagram, FacilitatorDiagram, SdkDiagram } from './CardDiagrams';
import { Copy } from './Code';
import { Render, type RenderName } from './Render';
import { Button, Command, Heading, Unbroken } from './ui';
import css from './Services.module.css';

const diagrams = [SdkDiagram, FacilitatorDiagram, BridgeDiagram];
/** The kit, its two ML-DSA-44 signers, and the receipt that Bridge Mode returns. */
const renders: RenderName[] = ['code', 'pens', 'receipt'];

export function Services() {
  const stack = useRef<HTMLDivElement>(null);
  const cards = useRef<(HTMLElement | null)[]>([]);
  const n = services.items.length;
  // Each card holds for one screen, then dims while the next one covers it. The last never dims.
  useProgress(stack, (p) => cards.current.forEach((c, i) => c?.style.setProperty('--away', String(within(p, (i + 1) / n, (i + 2) / n)))), 1, 1);
  return (
    <section aria-label={services.eyebrow} id="services" className={`section ${css.section}`}>
      <div className="grid"><div className={css.head}><Heading {...services} /></div></div>
      <div ref={stack} className={css.stack}>
        {services.items.map((s, i) => { const Diagram = diagrams[i]!; return (
          <article key={s.title} ref={(el) => { cards.current[i] = el; }} className={css.card}>
            <div className={css.inner}>
              <div className={css.demo} data-dark={i === 1 || undefined}><Diagram /></div>
              <div className={css.info}>
                <div className={css.meta}><b>{String(i + 1).padStart(2, '0')}</b><span>{s.tag}</span></div>
                <div className={css.top}><h3 className="title">{s.title}</h3><Render name={renders[i]!} /></div>
                {s.command && <div className={css.command}><Command>{s.command}</Command><Copy text={s.command} what={`command for ${s.title}`} /></div>}
                <ol className={css.points}>{s.points.map((p, k) => <li key={p} className="label"><span>{String(k + 1).padStart(2, '0')}</span><span><Unbroken>{p}</Unbroken></span></li>)}</ol>
                <Button href={s.action.href}>{s.action.label}</Button>
              </div>
            </div>
          </article>
        ); })}
      </div>
    </section>
  );
}
