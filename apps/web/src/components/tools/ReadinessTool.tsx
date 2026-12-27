'use client';
import { Fragment, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { countOf, DEFAULT_SORT, nextSort, readRepo, sameRepo, SCAN_COMMAND, scanProblem, scanRepo, ScanProblem, sortReports, utc, type SortKey } from '@/lib/readiness-client';
import type { ReadinessReport, ReadinessScanAnswer } from '@/lib/readiness-types';
import { Code } from '../Code';
import { Row } from '../Page';
import page from '../page.module.css';
import { ReportDetails, Score } from './ReadinessReport';
import css from './Readiness.module.css';

export function ReadinessTool({ reports }: { reports: ReadinessReport[] }) {
  const id = useId();
  const [input, setInput] = useState('');
  const [started, setStarted] = useState<number | null>(null);
  const [problem, setProblem] = useState<ScanProblem | null>(null);
  const [result, setResult] = useState<ReadinessScanAnswer | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  /** Counts what the visitor starts, so a late answer can't replace a newer one. */
  const turn = useRef(0);

  // A badge links here. A repository in the index opens, and any other only fills in the form.
  const openAddress = useEffectEvent(() => {
    const repo = readRepo(new URLSearchParams(window.location.search).get('repo') ?? '');
    if (!repo) return;
    const known = reports.find((report) => sameRepo(report.repo, repo));
    if (!known) { setInput(repo); return; }
    setOpen(known.repo);
    requestAnimationFrame(() => document.getElementById(rowId(known.repo))?.scrollIntoView({ block: 'center' }));
  });
  useEffect(() => openAddress(), []);
  useEffect(() => () => { turn.current += 1; }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (started !== null) return;
    const mine = (turn.current += 1);
    setProblem(null); setResult(null);
    const repo = readRepo(input);
    if (!repo) { setProblem(scanProblem({ error: 'invalid_repo' })); return; }
    setStarted(performance.now());
    try {
      const answer = await scanRepo(repo);
      if (mine === turn.current) setResult(answer);
    } catch (error) {
      if (mine === turn.current) setProblem(error instanceof ScanProblem ? error : scanProblem({}));
    } finally { if (mine === turn.current) setStarted(null); }
  }

  return (
    <>
      <Row id="scan" title="Scan a repository" intro="Any public GitHub repository, at the newest commit of its default branch. The code is read and never run.">
        <form className={css.form} onSubmit={(event) => void submit(event)} noValidate>
          <label htmlFor={`${id}repo`}>Public GitHub repository</label>
          <div className={css.search}>
            <input
              id={`${id}repo`} className={page.input} value={input} onChange={(e) => setInput(e.target.value)} placeholder="https://github.com/owner/name" type="text" inputMode="url"
              autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={200} aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}problem` : undefined}
            />
            <button type="submit" className={page.button} aria-disabled={started !== null}>{started === null ? 'Scan' : 'Scanning'}</button>
          </div>
        </form>
        <div aria-live="polite" className={css.live}>
          {started !== null && <p className={page.note}>GitHub sends the repository, then the rules read it. Large ones take longer. <Elapsed since={started} /></p>}
          {problem && <p id={`${id}problem`} className={page.error}>{problem.message}</p>}
          {result && <p className={css.done}><strong>{result.repo}</strong><Score score={result.score} /><span>{result.cached ? `This commit was scanned before, on ${utc(result.scannedAt)}.` : 'Scanned just now.'}</span></p>}
        </div>
        {problem?.showCommand && <Code label="Scan on your own computer" wrap>{SCAN_COMMAND}</Code>}
        {result && <ReportDetails report={result} />}
      </Row>
      <Row id="index" title="The index" intro="Real scans of public repositories, each at one exact commit. Open a row for the findings and what to do about them.">
        <IndexTable reports={reports} open={open} setOpen={setOpen} />
      </Row>
    </>
  );
}

const rowId = (repo: string) => `repo-${repo.replace(/[^\w-]/g, '-').toLowerCase()}`;

/** Hidden from screen readers, which would read out every step. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 200);
    return () => clearInterval(timer);
  }, []);
  return <span aria-hidden className={css.elapsed}>{(Math.max(0, now - since) / 1000).toFixed(1)} s</span>;
}

const COLUMNS: { key: SortKey; label: string }[] = [{ key: 'repo', label: 'Repository' }, { key: 'score', label: 'Score' }, { key: 'findings', label: 'Findings' }];

export function IndexTable({ reports, open, setOpen }: { reports: ReadinessReport[]; open: string | null; setOpen: (repo: string | null) => void }) {
  const [sort, setSort] = useState(DEFAULT_SORT);
  const sorted = useMemo(() => sortReports(reports, sort), [reports, sort]);
  const toggle = (repo: string) => setOpen(open === repo ? null : repo);
  /** The whole row opens for a mouse. The button in it does it for everyone else. */
  const clickRow = (event: MouseEvent, repo: string) => { if (!(event.target as Element).closest('a, button')) toggle(repo); };
  return (
    <table className={`${page.table} ${css.table}`}>
      <caption className="sr-only">Readiness scores of public repositories</caption>
      <thead>
        <tr>
          {COLUMNS.map(({ key, label }) => (
            <th key={key} scope="col" data-num={key === 'repo' ? undefined : true} aria-sort={sort.key === key ? (sort.descending ? 'descending' : 'ascending') : 'none'}>
              <button type="button" onClick={() => setSort(nextSort(sort, key))}>{label}<svg viewBox="0 0 10 10" aria-hidden data-on={sort.key === key || undefined}><path d={sort.key === key && !sort.descending ? 'M5 2 9 8H1Z' : 'M5 8 1 2h8Z'} /></svg></button>
            </th>
          ))}
          <th scope="col" data-num data-wide>Commit</th>
        </tr>
      </thead>
      <tbody>
        {sorted.map((report) => {
          const id = rowId(report.repo), shown = open === report.repo;
          return (
            <Fragment key={report.repo}>
              <tr id={id} className={css.row} data-open={shown || undefined} onClick={(event) => clickRow(event, report.repo)}>
                <th scope="row"><button type="button" aria-expanded={shown} aria-controls={`${id}-details`} onClick={() => toggle(report.repo)}><svg viewBox="0 0 10 10" aria-hidden><path d="M2.5 1 7.5 5 2.5 9" /></svg><span>{report.repo}</span></button></th>
                <td data-num><Score score={report.score} /></td>
                <td data-num>{countOf(report)}</td>
                <td data-num data-wide><code>{report.commitSha.slice(0, 7)}</code></td>
              </tr>
              <tr id={`${id}-details`} className={css.details} hidden={!shown}><td colSpan={4}>{shown && <ReportDetails report={report} />}</td></tr>
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
