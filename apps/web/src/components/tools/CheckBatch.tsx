'use client';
import { Fragment, useId, useRef, useState } from 'react';
import { formatSol, READ_ONLY, SCORE, shortAddress, usdEstimate, verdictTitles } from '@/content/check';
import type { BatchResult, BatchRow } from '@/lib/check-batch';
import { exportName, toCsv, toJson } from '@/lib/check-export';
import { BATCH_LIMIT, countEntries, notAddresses, readBatch } from '@/lib/check-input';
import type { Grade } from '@/lib/risk-grade';
import type { SolPrice } from '@/lib/sol-price';
import css from '../page.module.css';
import { reveal } from './check-reveal';
import { CheckPlan } from './CheckPlan';
import card from './CheckTool.module.css';

class Refused extends Error {}
async function request(addresses: string[]): Promise<BatchResult> {
  const response = await fetch('/api/v1/check/batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ addresses }) });
  const body = await response.json();
  if (response.status === 429) throw new Refused(`Too many checks right now. Try again in ${body.retryAfterSeconds} seconds.`);
  if (body.error === 'invalid_addresses') throw new Refused(notAddresses(body.positions));
  if (!response.ok) throw new Refused('The batch audit failed. Try again in a moment.');
  return body as BatchResult;
}

function download(result: BatchResult, type: 'csv' | 'json') {
  const url = URL.createObjectURL(new Blob([type === 'csv' ? toCsv(result) : toJson(result)], { type: type === 'csv' ? 'text/csv;charset=utf-8' : 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = exportName(result.checkedAt, type);
  link.click();
  // Safari starts the download a moment after the click.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export function CheckBatch({ examples, price }: { examples: string[]; price: SolPrice | null }) {
  const id = useId();
  const [input, setInput] = useState('');
  const [invalid, setInvalid] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BatchResult | null>(null);
  const main = useRef<HTMLDivElement>(null);
  // Editing the list or starting another audit makes earlier answers stale.
  const run = useRef(0);
  const entries = countEntries(input);

  function clear() {
    run.current++;
    setBusy(false); setInvalid(''); setError(''); setResult(null);
  }

  async function audit() {
    if (busy) return;
    clear();
    const read = readBatch(input);
    if ('error' in read) { setInvalid(read.error); return; }
    const mine = run.current;
    setBusy(true);
    reveal(main.current, id);
    try {
      const answer = await request(read.addresses);
      if (mine === run.current) setResult(answer);
    } catch (e) {
      if (mine === run.current) setError(e instanceof Refused ? e.message : 'Couldn’t reach PQ402. Check your connection and try again.');
    } finally {
      if (mine === run.current) setBusy(false);
    }
  }

  return (
    <div className={css.row}>
      <form className={`${css.side} ${card.form}`} noValidate onSubmit={(e) => { e.preventDefault(); void audit(); }}>
        <div className={css.field}>
          <label htmlFor={id}>Solana Mainnet addresses, up to {BATCH_LIMIT}</label>
          <textarea id={id} className={`${css.input} ${card.list}`} rows={8} value={input} onChange={(e) => { clear(); setInput(e.target.value); }}
            aria-invalid={Boolean(invalid)} aria-describedby={`${invalid ? `${id}-error ` : ''}${id}-count ${id}-warn`} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off" placeholder="Separate addresses with lines, commas or spaces" />
          <p id={`${id}-count`} className={css.note}>{entries} of {BATCH_LIMIT} entered</p>
          {invalid && <p id={`${id}-error`} className={css.error} role="alert">{invalid}</p>}
        </div>
        <div className={css.actions}>
          <button className={`${css.button} ${card.submit}`} aria-disabled={busy || undefined}>{busy ? 'Checking' : 'Run the batch audit'}</button>
          <button type="button" className={css.button} data-quiet onClick={() => { clear(); setInput(examples.join('\n')); }}>Use public examples</button>
        </div>
        <p className={card.readOnly}>{READ_ONLY}</p>
        <p id={`${id}-warn`} className={css.note}><b>Never paste a seed phrase or secret key.</b> PQ402 sends the addresses together to a Solana Mainnet server to read their public records, and doesn’t store them. The USD estimate uses a SOL price that PQ402 asks Coinbase for, without the addresses.</p>
      </form>
      <div ref={main} className={`${css.main} ${card.main}`} aria-busy={busy}>
        <p className="sr-only" role="status">{busy ? 'Checking the addresses.' : result ? `The batch audit is ready. ${plural(result.totals.addresses, 'address', 'addresses')} checked.` : ''}</p>
        {error ? (
          <div className={card.failed}>
            <p className={css.error} role="alert">{error}</p>
            <button type="button" className={css.button} data-quiet onClick={() => void audit()}>Try again</button>
          </div>
        ) : result ? <Report result={result} price={price} /> : (
          <>
            <h2 className="title">{busy ? 'Reading Mainnet' : 'What the batch audit shows'}</h2>
            <dl className={css.rows}>
              <div><dt>Each address</dt><dd>Its {SCORE}, A to F, the reasons, the SOL it holds and a migration plan</dd></div>
              <div><dt>Together</dt><dd>How many keys are exposed, and how much SOL they hold</dd></div>
              <div><dt>To keep</dt><dd>A JSON or CSV file, made in your browser</dd></div>
            </dl>
          </>
        )}
      </div>
    </div>
  );
}

function Report({ result, price }: { result: BatchResult; price: SolPrice | null }) {
  const { results, totals, duplicates, checkedAt, rubric } = result;
  const usd = usdEstimate(totals.exposedLamports, price, checkedAt);
  const grades = (Object.entries(totals.grades) as [Grade, number][]).filter(([, count]) => count);
  const time = `${checkedAt.slice(0, 16).replace('T', ' ')} UTC`;
  return (
    <>
      <section className={card.summary} aria-label="Batch audit totals">
        <p>{totals.complete ? 'SOL on exposed keys' : 'SOL on exposed keys, at least'}</p>
        <p className={card.amount}>{formatSol(totals.exposedLamports)} SOL</p>
        <p className={card.usd}>{usd && <><b>{usd.value}</b> {usd.source}</>}</p>
      </section>
      {!totals.complete && <p className={css.error}>{plural(totals.unread, 'address', 'addresses')} couldn’t be read, so these totals are incomplete. Run the audit again in a minute.</p>}
      <dl className={css.rows}>
        <div><dt>Exposed keys</dt><dd>{totals.exposed} of {plural(totals.addresses, 'address', 'addresses')}</dd></div>
        <div><dt>Grades</dt><dd>{[...grades.map(([grade, count]) => `${grade}: ${count}`), ...(totals.ungraded ? [`Not graded: ${totals.ungraded}`] : [])].join(', ')}</dd></div>
        {duplicates.length > 0 && <div><dt>Repeats</dt><dd>{plural(duplicates.length, 'repeated entry', 'repeated entries')} removed and counted once</dd></div>}
        <div><dt>Checked</dt><dd><time dateTime={checkedAt}>{time}</time>, rubric version {rubric.version}</dd></div>
      </dl>
      <div className={`${css.actions} ${card.actions}`}>
        <button type="button" className={css.button} onClick={() => download(result, 'csv')}>Download CSV</button>
        <button type="button" className={css.button} data-quiet onClick={() => download(result, 'json')}>Download JSON</button>
      </div>
      <table className={`${css.table} ${card.batch}`}>
        <caption className="sr-only">Result for each address</caption>
        <thead><tr><th scope="col">Grade</th><th scope="col">Address and verdict</th><th scope="col" data-num>SOL</th><th scope="col"><span className="sr-only">Details</span></th></tr></thead>
        <tbody>{results.map((row) => <Wallet key={row.address} row={row} />)}</tbody>
      </table>
      <p className={css.note}>Program-controlled addresses have no key to expose, so their SOL isn’t in the total. Tokens and NFTs aren’t read. An A isn’t a safety rating.</p>
    </>
  );
}

function Wallet({ row: { address, grade, verdict, lamports, reasons } }: { row: BatchRow }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <Fragment>
      <tr>
        <td data-grade={grade ?? 'none'}>{grade ?? <><span aria-hidden>–</span><span className="sr-only">Not graded</span></>}</td>
        <th scope="row"><code title={address}>{shortAddress(address)}</code><span>{verdictTitles[verdict]}</span></th>
        <td data-num>{lamports === null ? 'Not read' : formatSol(lamports)}</td>
        <td data-num><button type="button" className={css.copy} aria-expanded={open} aria-controls={id} aria-label={`Plan for ${shortAddress(address)}`} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Plan'}</button></td>
      </tr>
      <tr id={id} hidden={!open}>
        <td colSpan={4} className={card.detail}>
          {open && (
            <>
              <p className={card.full}><span className="sr-only">Address: </span>{address}</p>
              <dl className={css.rows}>{reasons.map(({ term, detail }) => <div key={term}><dt>{term}</dt><dd>{detail}</dd></div>)}</dl>
              <CheckPlan verdict={verdict} />
            </>
          )}
        </td>
      </tr>
    </Fragment>
  );
}
