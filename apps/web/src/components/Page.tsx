import { Children, type ReactNode } from 'react';
import { allPages, type AnyPageKey } from '@/content/token-pages';
import { DotArt, type Matrix } from './dot-matrix';
import type { Sheet } from './dot-matrix/art/shade';
import { Render, type RenderName } from './Render';
import { ByNetwork } from './site/ByNetwork';
import { Unbroken } from './ui';
import css from './page.module.css';

/** Keeps names such as ML-DSA-65 on one line in the text around links and code. */
const whole = (children: ReactNode) => Children.map(children, (child) => (typeof child === 'string' ? <Unbroken>{child}</Unbroken> : child));

/** The pink band at the top of a page, behind the floating navigation. `render` puts one 3D object at the right of the header and `art` one dot drawing, on wide screens only. `stage` is one large drawing that every screen gets. `ended` has the words for after Solana's test network has ended. */
export function PageIntro({ page, eyebrow, title, render, art, stage, ended, children }: { page: AnyPageKey; eyebrow: string; title?: ReactNode; render?: RenderName; art?: Matrix | Sheet[]; stage?: Matrix; ended?: { eyebrow?: string; lead: string }; children: ReactNode }) {
  return (
    <header className={css.intro}>
      <div className="grid" data-render={render || art ? '' : undefined} data-stage={stage ? '' : undefined}>
        <div className={css.title}><p>{ended?.eyebrow ? <ByNetwork up={eyebrow} ended={ended.eyebrow} /> : eyebrow}</p><h1>{title ?? allPages[page].title}</h1></div>
        <p className={css.lead}>{ended ? <ByNetwork up={whole(children)} ended={whole(ended.lead)} /> : whole(children)}</p>
        {stage && <div className={css.stage}><DotArt rows={stage} pitch={8} pulse /></div>}
        {render && <div className={css.object}><Render name={render} size="header" /></div>}
        {art && <div className={css.drawing}>{typeof art[0] === 'string' ? <DotArt rows={art as Matrix} pitch={8} pulse /> : (art as Sheet[]).map(({ rows, dark }, i) => <DotArt key={i} rows={rows} pitch={4} className={dark ? css.darkSheet : ''} />)}</div>}
      </div>
    </header>
  );
}

/** Heading on the left, content on the right. Used by the reading pages. */
export function Row({ id, title, intro, children }: { id?: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className={css.row} data-section>
      <div className={css.side}><h2 className="title">{whole(title)}</h2>{intro && <p>{whole(intro)}</p>}</div>
      <div className={css.main}>{children}</div>
    </section>
  );
}
export const Prose = ({ children }: { children: ReactNode }) => <div className={css.prose}>{children}</div>;
export const Sections = ({ children }: { children: ReactNode }) => <div className={css.section}>{children}</div>;
