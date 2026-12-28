import type { ReactNode } from 'react';
import css from './site.module.css';

/** Keeps hyphenated words and package names on one line: browsers break after a hyphen or a slash. */
export const Whole = ({ children }: { children: string }): ReactNode =>
  children.split(/(\S*\w[-/]\w\S*)/).map((part, i) => (i % 2 ? <span key={i} className={css.whole}>{part}</span> : part));
