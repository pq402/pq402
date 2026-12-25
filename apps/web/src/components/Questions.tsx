'use client';
import { useEffect, useRef, useState } from 'react';
import { questions } from '@/content/home';
import { useIsMobile } from '@/lib/media';
import { Eyebrow, Plus, Unbroken } from './ui';
import css from './Questions.module.css';

export function Questions() {
  const [open, setOpen] = useState(0);
  const mobile = useIsMobile();
  const list = useRef<HTMLUListElement>(null);
  const chosen = useRef(false);
  // The spine that was pressed goes away, so focus moves to the answer it opened.
  useEffect(() => { if (chosen.current) list.current?.querySelector<HTMLElement>('[data-open] [tabindex]')?.focus({ preventScroll: true }); }, [open]);
  return (
    <section aria-labelledby="questions-title" id="questions" className={css.section}>
      <div data-reveal className={css.head}><Eyebrow>{questions.eyebrow}</Eyebrow><h2 id="questions-title" className="subtitle">{questions.title}</h2></div>
      {/* Desktop: panels that open sideways. Mobile: a plain sideways scroll. */}
      <ul ref={list} className={css.list} tabIndex={mobile ? 0 : undefined} aria-label="Questions and answers">
        {questions.items.map((q, i) => {
          const on = open === i;
          return (
            <li key={q.question} className={css.item} data-open={on || undefined}>
              <button type="button" className={`${css.cover} desktop-only`} aria-expanded={on} aria-label={`${q.question} Show the answer`} inert={on} onClick={() => { chosen.current = true; setOpen(i); }}>
                <Plus /><span className={`label ${css.spine}`}>{q.question}</span>
              </button>
              <div className={css.content} tabIndex={mobile ? undefined : -1} inert={!on && !mobile}>
                <h3 className={css.name}>{q.question}</h3>
                <p className={css.text}><Answer text={q.answer} /></p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Answer({ text }: { text: string }) {
  return text.split(/(https:\/\/[^\s]+)/g).map((part, i) => {
    if (!part.startsWith('https://')) return <Unbroken key={i}>{part}</Unbroken>;
    const href = part.replace(/[.,;:]+$/, '');
    return <span key={i}><a href={href}>{href}</a>{part.slice(href.length)}</span>;
  });
}
