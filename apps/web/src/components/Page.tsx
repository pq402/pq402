import type { ReactNode } from 'react';
import { pages, type PageKey } from '@/content/site-map';
import { Render, type RenderName } from './Render';
import { Rule } from './Rule';
import { Eyebrow } from './ui';
import css from './page.module.css';

/** `render` puts one 3D object at the right of the header, on wide screens only. */
export function PageIntro({ page, eyebrow, title, render, children }: { page: PageKey; eyebrow: string; title?: string; render?: RenderName; children: ReactNode }) {
  return (
    <>
      <header className={`grid ${css.intro}`} data-render={render && ''}>
        <div className={css.title}><Eyebrow>{eyebrow}</Eyebrow><h1 className="display">{title ?? pages[page].title}</h1></div>
        <p className={css.lead}>{children}</p>
        {render && <div className={css.object}><Render name={render} size="header" /></div>}
      </header>
      <Rule className={css.rule} />
    </>
  );
}

/** Heading on the left, content on the right. Used by the reading pages. */
export function Row({ id, title, intro, children }: { id?: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className={css.row}>
      <div className={css.side}><h2 className="title">{title}</h2>{intro && <p>{intro}</p>}</div>
      <div className={css.main}>{children}</div>
    </section>
  );
}
export const Prose = ({ children }: { children: ReactNode }) => <div className={css.prose}>{children}</div>;
export const Sections = ({ children }: { children: ReactNode }) => <div className={css.section}>{children}</div>;
