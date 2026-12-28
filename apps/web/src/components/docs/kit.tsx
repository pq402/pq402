import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Unbroken } from '../ui';
import { CopyCode, TabSet } from './client';
import css from './docs.module.css';
import { highlight, langOf, type Lang } from './highlight';

/** The parts documentation pages are made of. lib/docs.tsx reads the same elements to build the contents list, search and Markdown, so a page uses only these and plain HTML. */
const whole = (children: ReactNode) => Children.map(children, (c) => (typeof c === 'string' ? <Unbroken>{c}</Unbroken> : c));

export const H2 = ({ id, children }: { id: string; children: string }) => <h2 id={id}><a href={`#${id}`}>{whole(children)}</a></h2>;
export const H3 = ({ id, children }: { id: string; children: string }) => <h3 id={id}><a href={`#${id}`}>{whole(children)}</a></h3>;

export type BlockProps = { code: string; title?: string; lang?: Lang; wrap?: boolean };
/** Code with its title and a copy button. The language comes from the file name in `title` unless `lang` is set. */
export function Block({ code, title, lang, wrap }: BlockProps) {
  const lines = highlight(code, lang ?? (title ? langOf(title) : 'text'));
  return (
    <figure className={css.code}>
      <figcaption><span>{title ?? 'Code'}</span><CopyCode text={code} what={title ?? 'code'} /></figcaption>
      <pre tabIndex={0} aria-label={title ?? 'Code'} data-wrap={wrap || undefined} data-lenis-prevent-touch><code>
        {lines.map((line, i) => <span key={i}>{line.map((t, j) => (t.color ? <span key={j} style={{ color: t.color }}>{t.content}</span> : t.content))}{i < lines.length - 1 && '\n'}</span>)}
      </code></pre>
    </figure>
  );
}

export type TabProps = { name: string; code?: string; title?: string; lang?: Lang; children?: ReactNode };
export const Tab = (_: TabProps) => null;
/** Tabs with one code block each and optional notes under it. Sets that share a `sync` name remember one choice across pages. */
export function Tabs({ label, sync, children }: { label: string; sync?: string; children: ReactNode }) {
  const tabs = Children.toArray(children).filter((c): c is ReactElement<TabProps> => isValidElement(c));
  return (
    <TabSet label={label} sync={sync} names={tabs.map((t) => t.props.name)}>
      {tabs.map(({ props }) => <div key={props.name}>{props.code !== undefined && <Block code={props.code} title={props.title} lang={props.lang} />}{props.children}</div>)}
    </TabSet>
  );
}

export type NoteProps = { kind?: 'note' | 'tip' | 'warning'; title: string; children: ReactNode };
export const Note = ({ kind = 'note', title, children }: NoteProps) => <aside className={css.note} data-kind={kind}><strong>{title}</strong><div>{children}</div></aside>;

export const Step = (_: { title: string; children: ReactNode }) => null;
export function Steps({ children }: { children: ReactNode }) {
  const steps = Children.toArray(children).filter((c): c is ReactElement<{ title: string; children: ReactNode }> => isValidElement(c));
  return <ol className={css.steps}>{steps.map(({ props }) => <li key={props.title}><h3>{whole(props.title)}</h3>{props.children}</li>)}</ol>;
}

export type FieldProps = { name: string; type?: string; required?: boolean; children?: ReactNode };
/** One parameter, option or answer field. Fields can hold a nested Fields. */
export const Field = ({ name, type, required, children }: FieldProps) => (
  <div className={css.field}><dt><code>{name}</code>{type && <span>{type}</span>}{required && <em>Required</em>}</dt><dd>{children}</dd></div>
);
export const Fields = ({ title, children }: { title?: string; children: ReactNode }) => <>{title && <p className={css.fieldsTitle}>{title}</p>}<dl className={css.fields}>{children}</dl></>;

export const Card = ({ href, title, children }: { href: string; title: string; children: ReactNode }) => <li><a href={href}><strong>{title}</strong><span>{children}</span></a></li>;
export const Cards = ({ children }: { children: ReactNode }) => <ul className={css.cards}>{children}</ul>;

/** A table. On phones, one with three or more columns shows each row as a block, with the column names as labels. The roles keep it a table for screen readers there. */
export const Table = ({ label, head, rows }: { label: string; head: string[]; rows: ReactNode[][] }) => (
  <div className={css.tableFrame} data-stack={head.length > 2 || undefined} tabIndex={0} role="region" aria-label={label}>
    <table role="table" aria-label={label}>
      <thead role="rowgroup"><tr role="row">{head.map((h) => <th key={h} role="columnheader" scope="col">{h}</th>)}</tr></thead>
      <tbody role="rowgroup">{rows.map((r, i) => <tr key={i} role="row">{r.map((c, j) => <td key={j} role="cell" data-label={head[j] || undefined}>{c}</td>)}</tr>)}</tbody>
    </table>
  </div>
);

export type EndpointProps = { id: string; title: string; method: string; path: string; aside?: ReactNode; children: ReactNode };
/** One API operation: its fields on the left, its request and answer in a column that stays in view on wide screens. */
export const Endpoint = ({ id, title, method, path, aside, children }: EndpointProps) => (
  <section className={css.endpoint}>
    <div><H2 id={id}>{title}</H2><p className={css.route}><b data-method={method}>{method}</b><code>{path}</code></p>{children}</div>
    {aside && <div className={css.aside}><div>{aside}</div></div>}
  </section>
);

/** Something the text versions leave out, such as an interactive tool or a picture. */
export const Live = ({ children }: { children: ReactNode }) => <>{children}</>;
