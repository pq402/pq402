'use client';
import { useState } from 'react';
import { badgeMarkdown, badgeUrl, commitUrl, groupFindings, safeLink, SCAN_COMMAND, utc, type RuleGroup } from '@/lib/readiness-client';
import type { ReadinessReport } from '@/lib/readiness-types';
import { Code } from '../Code';
import page from '../page.module.css';
import css from './Readiness.module.css';

const FIRST = 8;
const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const WHEN = { now: 'Matters on Mainnet now', activation: 'Matters after an activation on Mainnet' } as const;

export function Score({ score }: { score: number | null }) {
  if (score === null) return <span className={css.none}>No Solana code found</span>;
  return <span className={css.score}><b>{score}</b><span className={css.of}>/100</span><i aria-hidden><i style={{ width: `${score}%` }} /></i></span>;
}

/** Everything in one report. Paths are the repository's own text, so they are only ever shown as text. */
export function ReportDetails({ report }: { report: ReadinessReport }) {
  const { summary } = report;
  const groups = groupFindings(report);
  const commit = safeLink(commitUrl(report));
  return (
    <div className={css.report}>
      <dl className={page.rows}>
        <div><dt>Commit</dt><dd data-mono>{commit ? <a href={commit}>{report.commitSha}</a> : report.commitSha}</dd></div>
        <div><dt>Scanned</dt><dd><time dateTime={report.scannedAt}>{utc(report.scannedAt)}</time>, {plural(summary.filesScanned, 'file')}, rules of SDK {report.engine}</dd></div>
        <div><dt>Findings</dt><dd>{summary.high} high, {summary.medium} medium, {summary.low} low, {summary.info} for information. {summary.now} matter on Mainnet now, {summary.activation} after an activation.</dd></div>
        {summary.inTests > 0 && <div><dt>In tests</dt><dd>{plural(summary.inTests, 'finding')}, not counted and not listed</dd></div>}
        {summary.suppressed > 0 && <div><dt>Hidden by comments</dt><dd>{plural(summary.suppressed, 'finding')}</dd></div>}
      </dl>
      {!summary.complete && <p className={page.error}>Some files couldn’t be read, so findings may be missing.</p>}
      {groups.length === 0 && <p className={page.note}>{report.score === null ? 'There is no Solana code to score in this repository.' : 'These rules found nothing at this commit. That doesn’t prove that the project is ready, so test your transactions on the test network too.'}</p>}
      {groups.map((group) => <Group key={group.id} group={group} />)}
      {summary.notShown > 0 && <p className={page.note}>{plural(summary.notShown, 'more finding')} not shown here. Run the command below to list all.</p>}
      <div className={css.take}>
        {/* eslint-disable-next-line @next/next/no-img-element -- an SVG from the API, as a README shows it */}
        <img src={badgeUrl(report.repo)} alt={`Badge for ${report.repo}`} height={24} loading="lazy" />
        <Code label="Badge for your README" wrap>{badgeMarkdown(report.repo)}</Code>
        <Code label="Scan on your own computer" wrap>{SCAN_COMMAND}</Code>
      </div>
    </div>
  );
}

function Group({ group: { id, rule, findings } }: { group: RuleGroup }) {
  const [all, setAll] = useState(false);
  const source = safeLink(rule.link) ?? (rule.link.startsWith('https://') ? rule.link : null);
  return (
    <section className={css.rule}>
      <h3>{rule.title}</h3>
      <p className={css.tags}><span data-severity={rule.severity}>{rule.severity === 'info' ? 'For information' : rule.severity}</span>{WHEN[rule.when]}<code>{id}</code></p>
      <p>{rule.why}</p>
      <p><strong>What to do:</strong> {rule.fix}{source && <> <a href={source}>Source</a></>}</p>
      <ul>
        {(all ? findings : findings.slice(0, FIRST)).map((finding, i) => {
          const url = safeLink(finding.url), place = `${finding.file}:${finding.line}`;
          return <li key={`${place}:${i}`}>{url ? <a href={url}>{place}</a> : <span>{place}</span>}<small>{finding.found}</small></li>;
        })}
      </ul>
      {findings.length > FIRST && !all && <button type="button" className={page.copy} onClick={() => setAll(true)}>Show all {findings.length} findings</button>}
    </section>
  );
}
