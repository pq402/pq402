import type { HomeCopy, ShowcaseTabId } from '../types';
import band from '../band.module.css';
import css from '../ProductShowcaseBand.module.css';

/** The top of the window: what this product does and its one main action. */
export function Head({ copy, href = copy.action.href }: { copy: HomeCopy['showcase']['tabs'][ShowcaseTabId]; href?: string }) {
  return (
    <header className={css.head}>
      <div><h3>{copy.heading}</h3><p>{copy.detail}</p></div>
      <a href={href} className={`${band.button} ${band.accent}`}>{copy.action.label}</a>
    </header>
  );
}

/** A small title with a quiet fact on its right. */
export const Bar = ({ title, children }: { title: string; children?: React.ReactNode }) => <div className={css.bar}><h4>{title}</h4>{children && <span>{children}</span>}</div>;
