'use client';
import { useState } from 'react';
import css from '../ProductShowcaseBand.module.css';
import { Bar } from './Head';

export type Finding = { file: string; line: number; found: string; url: string; title: string; why: string; fix: string };

/** Two panes: the findings, and the one that is open. Every detail stays in the same grid cell, so the height never changes. */
export function Findings({ findings, score, facts, children }: { findings: Finding[]; score: number; facts: [string, string][]; children: React.ReactNode }) {
  const [at, setAt] = useState(0);
  return (
    <div className={css.panes}>
      <section>
        <Bar title={`${findings.length} findings`}>Score {score} of 100</Bar>
        <ul className={css.rows}>
          {findings.map(({ title, file, line }, i) => (
            <li key={line} data-on={i === at || undefined}><button type="button" aria-pressed={i === at} onClick={() => setAt(i)}><span>{title}<small>{file.split('/').slice(-2).join('/')}</small></span><code>L{line}</code></button></li>
          ))}
        </ul>
        <dl className={css.meta}>{facts.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}</dl>
      </section>
      <section>
        <div className={css.details}>
          {findings.map(({ title, file, line, found, url, why, fix }, i) => (
            <div key={line} data-on={i === at || undefined} inert={i !== at}>
              <h4>{title}</h4>
              <div className={css.code}><p><a href={url}>{file}</a></p><pre><span data-on=""><i>{line}</i>{found}</span></pre></div>
              <h5>Why it matters</h5><p>{why}</p>
              <h5>What to change</h5><p>{fix}</p>
            </div>
          ))}
        </div>
        {children}
      </section>
    </div>
  );
}
