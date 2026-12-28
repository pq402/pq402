import type { ReactNode } from 'react';
import { Render, type RenderName } from './Render';
import { Eyebrow, Mark } from './ui';
import page from './page.module.css';
import css from './NotFound.module.css';

/** Every "not found" page. The first link is the main one. Links leave a frame, because a checkout can be shown inside another site. */
export function NotFound({ eyebrow, title, render, links, children }: { eyebrow: string; title: string; render: RenderName; links: readonly (readonly [label: string, href: string])[]; children: ReactNode }) {
  return (
    <section className={css.page}>
      <div className={css.copy}>
        <Eyebrow>{eyebrow}</Eyebrow>
        <h1 className="display">{title}</h1>
        <p>{children}</p>
        <nav aria-label="Where to go next" className={page.actions}>
          {links.map(([label, href], i) => <a key={href} href={href} target="_top" className={page.button} data-quiet={i ? '' : undefined}>{label}</a>)}
        </nav>
      </div>
      <div className={css.stage} aria-hidden>
        <Mark className={css.lock} />
        <Render name={render} size="stage" />
      </div>
    </section>
  );
}
