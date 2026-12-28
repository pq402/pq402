import { captured } from '@/components/home/content';
import { EXAMPLE_ADDRESS } from '@/content/directory';
import { baseline } from '@/content/readiness';
import { charge, install } from '@/content/snippets';
import { shortAddress } from '@/content/check';
import { formatSol, quantumAudit } from '@/lib/paid-endpoints';
import { RUBRIC } from '@/lib/risk-grade';
import type { HomeCopy } from '../types';
import css from '../ProductShowcaseBand.module.css';
import { Unbroken } from '../../ui';
import { Findings } from './Findings';
import { Bar, Head } from './Head';

type Tabs = HomeCopy['showcase']['tabs'];
const answer = Object.fromEntries(captured.answer.map(([key, value]) => [key, value])) as Record<(typeof captured.answer)[number][0], string>;
const CAPTURED = '26 December 2026';

/** The first comment of the sample names the file. The other comments are left out here. */
const [file, ...lines] = charge.split('\n').filter((line, i) => !i || !line.startsWith('//'));

const calls = [
  ['Request', `POST ${quantumAudit.path}`, 'No payment attached'],
  ['Price', '402 Payment Required', `${formatSol(quantumAudit.lamports)} test SOL on Solana Edgenet`],
  ['Payment', `POST ${quantumAudit.path}`, 'TransactionV2 signed with ML-DSA-44'],
  ['Result', '200 OK', 'The answer, with an ML-DSA-65 receipt'],
] as const;

export function Agent({ copy }: { copy: Tabs['agent'] }) {
  return (
    <>
      <Head copy={copy} />
      <div className={`${css.panes} ${css.wideRight}`}>
        <section>
          <Bar title="One paid call">Test SOL</Bar>
          <ol className={css.calls}>
            {calls.map(([step, line, detail], i) => <li key={step} data-on={i === 1 || undefined}><span>{step}</span><div><code>{line}</code><small><Unbroken>{detail}</Unbroken></small></div></li>)}
          </ol>
          <Bar title="A real answer">Captured on Edgenet, {CAPTURED}</Bar>
          <dl className={css.json}>{captured.answer.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
        </section>
        <section>
          <Bar title="Charge for your own route">SDK</Bar>
          <div className={css.code}>
            <p>{file!.slice(3)}</p>
            <pre tabIndex={0} aria-label="Code sample">{lines.map((line, i) => <span key={i} data-on={line.includes('priceLamports') ? '' : undefined}><i>{i + 1}</i>{line}{'\n'}</span>)}</pre>
          </div>
          <code className={css.install}>{install}</code>
        </section>
      </div>
    </>
  );
}

export function Wallet({ copy }: { copy: Tabs['wallet'] }) {
  return (
    <>
      <Head copy={copy} />
      <div className={css.panes}>
        <section>
          <Bar title="Sample wallet">Checked {CAPTURED}</Bar>
          <div className={css.grade}><b>{answer.grade}</b><div><strong>Public key exposed</strong><code>{shortAddress(EXAMPLE_ADDRESS)}</code></div></div>
          <dl className={css.facts}>
            <div><dt>Status</dt><dd>{answer.status}</dd></div>
            <div><dt>Key scheme</dt><dd>{answer.keyScheme}</dd></div>
            <div><dt>Balance</dt><dd>{answer.sol} SOL</dd></div>
            <div><dt>Access</dt><dd>Read-only, no signature</dd></div>
          </dl>
          <form action="/check" className={css.form}>
            <label htmlFor="showcase-wallet">Check another address</label>
            <div><input id="showcase-wallet" name="wallet" required maxLength={44} pattern="[1-9A-HJ-NP-Za-km-z]{32,44}" title="A Solana address, 32 to 44 characters" placeholder="Solana address" autoComplete="off" autoCapitalize="off" spellCheck={false} /><button>Check</button></div>
          </form>
        </section>
        <section>
          <Bar title="How the grade is set">Key and balance</Bar>
          <ul className={css.rubric}>{RUBRIC.map(({ grade, rule }) => <li key={grade} data-on={grade === answer.grade || undefined}><b>{grade}</b><span>{rule}</span></li>)}</ul>
        </section>
      </div>
    </>
  );
}

const report = baseline.reports.find(({ repo }) => repo === 'pq402/pq402')!;
const findings = report.findings.map(({ rule, file, line, found, url }) => {
  const { title, why, fix } = report.rules[rule]!;
  return { file, line, found, url, title, why, fix };
});
const facts: [string, string][] = [
  ['Repository', report.repo],
  ['Commit', report.commitSha.slice(0, 7)],
  ['Files read', report.summary.filesScanned.toLocaleString('en-US')],
  ['Scanned', new Date(report.scannedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })],
];

export function Scanner({ copy }: { copy: Tabs['scanner'] }) {
  return (
    <>
      <Head copy={copy} />
      <Findings findings={findings} score={report.score!} facts={facts}>
        <form action="/readiness" className={css.form}>
          <label htmlFor="showcase-repo">Scan a public GitHub repository</label>
          <div><input id="showcase-repo" name="repo" required maxLength={180} placeholder="owner/name" autoComplete="off" autoCapitalize="off" spellCheck={false} /><button>Scan</button></div>
          <p className={css.note}>A static heuristic check, not a security audit.</p>
        </form>
      </Findings>
    </>
  );
}
