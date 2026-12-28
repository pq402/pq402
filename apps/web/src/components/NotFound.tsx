import type { ReactNode } from 'react';
import { Render, type RenderName } from './Render';
import band from './redesign/band.module.css';
import css from './NotFound.module.css';

/** Every "not found" page for one checkout or receipt. The first link is the main one. Links leave a frame, because a checkout can be shown inside another site. */
export function NotFound({ eyebrow, title, render, links, children }: { eyebrow: string; title: string; render: RenderName; links: readonly (readonly [label: string, href: string])[]; children: ReactNode }) {
  return (
    <section className={`${band.band} ${band.pink} ${css.page}`}>
      <div className={css.copy}>
        <p className={css.eyebrow}>{eyebrow}</p>
        <h1 className={band.title}>{title}</h1>
        <p className={`${band.lead} ${css.lead}`}>{children}</p>
        <nav aria-label="Where to go next" className={css.links}>
          {links.map(([label, href], i) => <a key={href} href={href} target="_top" className={`${band.button} ${i ? band.outline : band.accent}`}>{label}</a>)}
        </nav>
      </div>
      <div className={css.stage} aria-hidden><Render name={render} size="stage" /></div>
    </section>
  );
}
