'use client';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import type { Chain, Exposure, Verdict } from '@/lib/exposure';
import { site } from '@/config/site';
import { backupKeys, formatAge, formatDay, formatSol, NOT_SAFETY, notGraded, READ_ONLY, reasons, REGISTRY, reportPath, SCORE, shortAddress, usdEstimate, verdictTitles, withHistory } from '@/content/check';
import { bitsOf, looksSecret, SECRET } from '@/lib/check-input';
import { gradeOf, RUBRIC, type Grade } from '@/lib/risk-grade';
import type { SolPrice } from '@/lib/sol-price';
import { Chevron, Mark, Wordmark } from '../ui';
import css from '../page.module.css';
import { CheckBatch } from './CheckBatch';
import { CheckPlan } from './CheckPlan';
import { reveal } from './check-reveal';
import { ShareReport } from './ShareReport';
import card from './CheckTool.module.css';
import { useNetworkEnded } from '../site/ByNetwork';

/** Public addresses from Solana's docs and two large programs. None belongs to a private person. */
const EXAMPLES = [
  { name: 'Wallet', address: 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg' }, // The sample wallet in Solana's own docs.
  { name: 'Token Program', address: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
  { name: 'Program-controlled', address: '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1' }, // Raydium's pool authority.
];
const KEEP_MS = 300_000;

const n = (value: number) => value.toLocaleString('en-US');

type Art = 'open' | 'closed' | 'outline' | 'none' | 'empty' | 'reading';
type View = { title: string; body: string; badge: string; art: Art };
const verdicts: Record<Verdict, View> = {
  exposed: { title: verdictTitles.exposed, badge: 'Exposed', art: 'open',
    body: 'This wallet’s Ed25519 public key is on Mainnet, as almost every wallet’s is. That’s a long-term quantum risk. It doesn’t mean that the wallet has been compromised.' },
  unused: { title: verdictTitles.unused, badge: 'Not exposed yet', art: 'closed',
    body: 'Mainnet has no record of this address. Its first transaction, sent or received, will publish the Ed25519 key and change the grade.' },
  no_key: { title: verdictTitles.no_key, badge: 'No key to expose', art: 'none',
    body: 'Only a program can control this address, so it has no secret key to recover. The wallets behind that program may still be exposed.' },
  not_wallet: { title: verdictTitles.not_wallet, badge: 'Not assessed', art: 'empty',
    body: 'The score covers ordinary wallets, and this is another kind of account. If a wallet controls it, check that wallet instead.' },
  unconfirmed: { title: verdictTitles.unconfirmed, badge: 'Not confirmed', art: 'outline',
    body: 'Mainnet didn’t answer, so there’s no grade yet. If this address has ever been used, its key is public. Check again in a minute.' },
};
const reading: View = { title: 'Reading Mainnet', badge: 'Checking', art: 'reading', body: 'Looking up this address. It usually takes a few seconds.' };

type Fact = { value: string; detail: string };
const unread: Fact = { value: 'Couldn’t be read', detail: 'Check again' };
const waiting: Fact = { value: 'Reading', detail: 'From Mainnet' };

function transactions(h: NonNullable<Chain['history']>): Fact {
  return { value: `${n(h.transactions)}${h.capped ? '+' : ''}`, detail: h.capped ? `Latest ${n(h.transactions)} counted` : h.transactions ? 'Sent or received' : 'None on Mainnet' };
}
function signatures({ signed, read, transactions: found, capped }: NonNullable<Chain['history']>): Fact {
  if (found === 0) return { value: 'None', detail: 'No transactions found' };
  if (!read) return unread;
  const all = read === found && !capped;
  const detail = all ? `Read ${found === 1 ? 'the only one' : `all ${n(found)}`}` : `Sampled ${n(read)} of ${n(found)}${capped ? '+' : ''}`;
  return { value: signed ? 'Has signed' : all ? 'None found' : 'None in sample', detail };
}
/** The oldest and newest transaction counted. A capped list starts partway through the wallet's life, so its oldest isn't the first. */
function activity({ transactions: found, capped, oldestAt, newestAt }: NonNullable<Chain['history']>, checkedAt: string): [Fact, Fact] {
  const none: Fact = { value: 'None', detail: 'No transactions found' }, unknown: Fact = { value: 'Unknown', detail: 'Mainnet gave no time' };
  if (!found) return [none, none];
  return [
    oldestAt ? { value: formatDay(oldestAt), detail: capped ? `Oldest of the ${n(found)} counted` : formatAge(oldestAt, checkedAt) } : unknown,
    newestAt ? { value: formatDay(newestAt), detail: formatAge(newestAt, checkedAt) } : unknown,
  ];
}
function facts(result: Exposure | null, busy: boolean): [string, Fact][] {
  const missing = busy ? waiting : unread, history = result?.chain?.history;
  const wallet = !result || result.verdict === 'exposed' || result.verdict === 'unused' || result.verdict === 'unconfirmed';
  const [oldest, newest] = history ? activity(history, result!.checkedAt) : [missing, missing];
  return [
    ['Transactions', history ? transactions(history) : missing],
    ['Signatures', !wallet ? { value: 'Not assessed', detail: 'Wallets only' } : history ? signatures(history) : missing],
    [history?.capped ? 'Oldest counted' : 'First activity', oldest],
    ['Latest activity', newest],
  ];
}

/** Nothing the report shows is missing. Signatures are only shown for wallets. */
function isWhole({ verdict, chain, backupKey }: Exposure): boolean {
  const h = chain?.history;
  return Boolean(h && backupKey !== 'unread' && (h.read || !h.transactions || verdict === 'no_key' || verdict === 'not_wallet'));
}

class Refused extends Error {}
async function request(address: string, history: boolean): Promise<Exposure> {
  const response = await fetch('/api/v1/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, history }) });
  const body = await response.json();
  if (response.status === 429) throw new Refused(`Too many checks right now. Try again in ${body.retryAfterSeconds} seconds.`);
  if (body.error === 'invalid_address') throw new Refused(INVALID);
  if (!response.ok) throw new Refused('The check didn’t finish. Try again in a moment.');
  return body as Exposure;
}
const INVALID = 'That isn’t a Solana address. Paste all 32 to 44 characters.';

const MODES = { single: 'One wallet', batch: 'Up to 25 wallets' };
type Mode = keyof typeof MODES;

/** `wallet` comes from a shared link and is checked at once. `badLink` means the link's address isn't valid. */
export function CheckTool({ wallet, badLink, price }: { wallet?: string; badLink?: boolean; price: Promise<SolPrice | null> }) {
  const id = useId();
  const [mode, setMode] = useState<Mode>('single');
  // The page doesn't wait for the price. If it never arrives, the report simply has no estimate.
  const [solPrice, setSolPrice] = useState<SolPrice | null>(null);
  useEffect(() => { let here = true; price.then((p) => { if (here) setSolPrice(p); }, () => {}); return () => { here = false; }; }, [price]);
  return (
    <div className={card.tool} data-section>
      <fieldset className={`${css.choices} ${card.modes}`}>
        <legend>What to check</legend>
        {(Object.keys(MODES) as Mode[]).map((key) => <label key={key}><input type="radio" name={`${id}mode`} checked={mode === key} onChange={() => setMode(key)} /><span>{MODES[key]}</span></label>)}
      </fieldset>
      {/* Both stay mounted, so switching never loses an answer. */}
      <div hidden={mode !== 'single'}><SingleCheck wallet={wallet} badLink={badLink} price={solPrice} /></div>
      <div hidden={mode !== 'batch'}><CheckBatch examples={EXAMPLES.map(({ address }) => address)} price={solPrice} /></div>
    </div>
  );
}

function SingleCheck({ wallet, badLink, price }: { wallet?: string; badLink?: boolean; price: SolPrice | null }) {
  const id = useId();
  const [input, setInput] = useState(wallet ?? '');
  const [checked, setChecked] = useState(wallet ?? '');
  const [busy, setBusy] = useState(Boolean(wallet));
  const [invalid, setInvalid] = useState(badLink ? 'The address in this link isn’t valid. Paste one to check it.' : '');
  const [error, setError] = useState('');
  const [result, setResult] = useState<Exposure | null>(null);
  const main = useRef<HTMLDivElement>(null);

  // Editing the address or starting another check makes earlier answers stale.
  const run = useRef(0);
  // Complete answers from this visit, so switching between examples is instant and doesn't use up the limit.
  const seen = useRef(new Map<string, Exposure>());

  function clear() {
    run.current++;
    setChecked(''); setBusy(false); setInvalid(''); setError(''); setResult(null);
  }

  const open = useEffectEvent(() => { if (wallet) void check(wallet, true); });
  useEffect(() => open(), []);

  async function check(value: string, fromLink = false) {
    const address = value.trim();
    if (busy && address === checked && !fromLink) return;
    clear();
    if (!bitsOf(address)) { setInvalid(looksSecret(address) ? SECRET : address ? INVALID : 'Paste a wallet address first.'); return; }
    // The report's own link, so it can be reloaded, bookmarked and copied. The page itself doesn't reload.
    if (location.pathname !== reportPath(address)) history.replaceState(null, '', reportPath(address));
    const mine = run.current;
    setChecked(address);
    reveal(main.current, id);
    const known = seen.current.get(address);
    if (known && Date.now() - Date.parse(known.checkedAt) < KEEP_MS) { setResult(known); return; }

    setBusy(true);
    let done = false, shown: Exposure | null = null;
    // The account loads quickly and settles most cases. Its history follows.
    const quick = request(address, false).then((r) => (r.verdict === 'unconfirmed' ? null : r), () => null);
    void quick.then((r) => { if (r && mine === run.current && !done) { shown = r; setResult(r); } });
    try {
      const full = await request(address, true);
      const r = withHistory(full.chain ? shown : await quick, full);
      if (isWhole(r)) seen.current.set(address, r);
      if (mine === run.current) setResult(r);
    } catch (e) {
      // The quick answer still stands. Its missing history is marked as unread.
      const r = await quick;
      if (mine !== run.current) return;
      setResult(r);
      if (!r) setError(e instanceof Refused ? e.message : 'Couldn’t reach PQ402. Check your connection and try again.');
    } finally {
      done = true;
      if (mine === run.current) setBusy(false);
    }
  }

  const grade = result && gradeOf(result);
  const status = busy && !result ? 'Checking the address.' : result ? `${grade ? `Grade ${grade}` : 'Not graded'}. ${verdicts[result.verdict].title}. ${busy ? 'Reading its history.' : 'The report is ready.'}` : '';
  return (
    <div className={css.row}>
      <form className={`${css.side} ${card.form}`} noValidate onSubmit={(e) => { e.preventDefault(); void check(input); }}>
        <div className={css.field}>
          <label htmlFor={id}>Solana Mainnet address</label>
          <textarea id={id} className={`${css.input} ${card.field} ${card.input}`} rows={1} value={input} onChange={(e) => { clear(); setInput(e.target.value.replace(/[\r\n]+/g, '')); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}
            aria-invalid={Boolean(invalid)} aria-describedby={invalid ? `${id}-error` : `${id}-note`} enterKeyHint="go" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off" placeholder="Paste a wallet address" maxLength={100} />
          {invalid && <p id={`${id}-error`} className={css.error} role="alert">{invalid}</p>}
        </div>
        <button className={`${css.button} ${card.submit}`} aria-disabled={busy || undefined}>{busy ? 'Checking' : 'Get the score'}</button>
        <p className={card.readOnly}>{READ_ONLY}</p>
        <div className={card.examples} role="group" aria-labelledby={`${id}-examples`}>
          <p id={`${id}-examples`}>Try an example</p>
          {EXAMPLES.map(({ name, address }) => (
            <button key={address} type="button" aria-pressed={checked === address} onClick={() => { setInput(address); void check(address); }}>
              <span>{name}</span><code>{shortAddress(address)}</code>
            </button>
          ))}
        </div>
        <p id={`${id}-note`} className={`${css.note} ${card.note}`}>Only paste a public address, never a seed phrase or secret key. PQ402 looks the address up on Mainnet and caches the result for up to five minutes. The address is added to this page’s link. <a href="/privacy">Privacy</a></p>
      </form>
      <div ref={main} className={`${css.main} ${card.main}`}>
        <p className="sr-only" role="status">{status}</p>
        {error ? (
          <div className={card.failed}>
            <p className={css.error} role="alert">{error}</p>
            <button type="button" className={css.button} data-quiet onClick={() => void check(checked)}>Try again</button>
          </div>
        ) : checked ? <Report address={checked} result={result} busy={busy} price={price} retry={() => void check(checked)} /> : <Guide />}
      </div>
    </div>
  );
}

type ReportProps = { address: string; result: Exposure | null; busy: boolean; price: SolPrice | null; retry: () => void };
function Report({ address, result, busy, price, retry }: ReportProps) {
  const view = result ? verdicts[result.verdict] : reading;
  const partial = result && !busy && !(isWhole(result) && result.chain);
  const grade = result && gradeOf(result), chain = result?.chain;
  const usd = chain && usdEstimate(chain.lamports, price, result.checkedAt);
  const none = result && notGraded(result);
  return (
    <>
      <article className={card.card} data-verdict={result?.verdict ?? 'reading'} data-grade={grade ?? undefined} aria-label="Quantum exposure report" aria-busy={busy}>
        <header><span className={card.logo}><Mark /><Wordmark /></span><span>{READ_ONLY}</span></header>
        <div className={card.key} data-art={view.art}>
          <p><span>Public key</span><b>{view.badge}</b></p>
          <KeyArt bits={bitsOf(address)!} art={view.art} />
        </div>
        <div className={card.score}>
          <Badge grade={grade} waiting={!result} />
          <div><h2>{view.title}</h2><p>{view.body}</p></div>
        </div>
        <div className={card.balance}>
          <p>{result?.verdict === 'exposed' ? 'SOL on this exposed key' : 'SOL held by this address'}</p>
          <p className={card.amount}>{chain ? `${formatSol(chain.lamports)} SOL` : result ? 'Couldn’t be read' : 'Reading'}</p>
          <p className={card.usd}>{usd && <><b>{usd.value}</b> {usd.source}</>}</p>
        </div>
        <p className={card.address}><span className="sr-only">Address: </span>{address.slice(0, 22)}<wbr />{address.slice(22)}</p>
        <dl>{facts(result, busy).map(([name, fact]) => <div key={name}><dt>{name}</dt><dd>{fact.value}<small>{fact.detail}</small></dd></div>)}</dl>
        <footer>
          <span>{site.domain}/check</span>
          {result ? <time dateTime={result.checkedAt}><span>Checked </span>{result.checkedAt.slice(0, 16).replace('T', ' ')} UTC</time> : <span>Checking</span>}
        </footer>
      </article>
      <div className={card.after} data-hidden={!result || undefined}>
        <div className={`${css.actions} ${card.actions}`}>
          <ShareReport address={address} verdict={result?.verdict ?? 'unconfirmed'} />
          {partial && <button type="button" className={css.button} data-quiet onClick={retry}>Check again</button>}
        </div>
        <p className={css.note}>Sharing opens a draft on X for you to edit or post. The link contains the full address, and its picture shows the grade and the SOL balance.</p>
      </div>
      {result && (
        <section className={card.part}>
          <h3>{none ? 'Why there’s no grade' : `Why it’s ${grade === 'A' || grade === 'E' || grade === 'F' ? 'an' : 'a'} ${grade}`}</h3>
          <dl className={css.rows}>{reasons(result).map(([term, detail]) => <div key={term}><dt>{term}</dt><dd>{detail}</dd></div>)}</dl>
        </section>
      )}
      {result?.backupKey && (
        <section className={`${card.part} ${card.plan}`} data-backup-key={result.backupKey}>
          <h3>Post-quantum backup keys</h3>
          <dl className={css.rows}>
            <div><dt>{backupKeys[result.backupKey].title}</dt><dd>{backupKeys[result.backupKey].body} <a href={REGISTRY} target="_blank" rel="noopener noreferrer">Read about the registry<span className="sr-only"> (opens in a new tab)</span></a></dd></div>
          </dl>
        </section>
      )}
      {result && <CheckPlan verdict={result.verdict} backupKey={result.backupKey} />}
      <Rubric grade={grade} />
      <NextSteps />
    </>
  );
}

function Badge({ grade, waiting: pending }: { grade: Grade | null; waiting: boolean }) {
  return (
    <div className={card.badge} data-grade={grade ?? 'none'}>
      <span>{SCORE}</span>
      <b>{grade ? <><span className="sr-only">Grade </span>{grade}</> : pending ? 'Reading' : 'Not graded'}</b>
    </div>
  );
}

/** The whole scale, with this address's step marked. */
function Rubric({ grade }: { grade?: Grade | null }) {
  return (
    <section className={card.part}>
      <h3>How the score works</h3>
      <table className={`${css.table} ${card.rubric}`}>
        <thead className="sr-only"><tr><th scope="col">Grade</th><th scope="col">Rule</th></tr></thead>
        <tbody>
          {RUBRIC.map((step) => (
            <tr key={step.grade} data-current={step.grade === grade || undefined}>
              <th scope="row">{step.grade}</th><td>{step.rule}{step.grade === grade && <span>This address</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className={card.limits}>
        <li><b>{NOT_SAFETY}</b> It means that Mainnet has no record of the address, so the key isn’t public there yet.</li>
        <li><b>Receiving funds is enough to expose a key.</b> A Solana address is its public key, so signing history and activity don’t change the grade.</li>
        <li><b>The grade counts SOL.</b> Tokens and NFTs aren’t read, so a wallet can hold more than its grade suggests.</li>
        <li><b>Ordinary wallets get a grade.</b> Programs, token accounts, stake accounts and program-controlled addresses get a report without one.</li>
      </ul>
    </section>
  );
}

const STEPS = [
  { href: '/agent', name: 'Set a spending limit for an AI agent', detail: 'Sign the limit with ML-DSA-65, then watch a payment inside it settle and one above it get refused.' },
  { href: '/directory', name: 'Buy an API call', detail: 'Pay for one request over HTTP 402 and get a signed receipt.' },
  { href: '/playground#demo', name: 'Run a live payment', detail: 'Settle a post-quantum transaction from a new ML-DSA-44 wallet.' },
  { href: '/wallet', name: 'Generate a Test Wallet', detail: 'Create an ML-DSA-44 key and its Solana address in your browser.' },
];
/** What there is once Solana's test network has ended. */
const STEPS_AFTER = [
  { href: '/proof', name: 'Check a saved payment', detail: 'See the signatures and the receipt of one test network payment, and check them in your browser.' },
  { href: '/docs/local', name: 'Pay in the local simulator', detail: 'Make the same kind of payment on your computer, with simulated money.' },
  { href: '/wallet', name: 'Generate a Test Wallet', detail: 'Create an ML-DSA-44 key and its Solana address in your browser.' },
];
function NextSteps() {
  const ended = useNetworkEnded();
  return (
    <section className={card.part}>
      <h3>{ended ? 'See post-quantum payments' : 'Try post-quantum payments'}</h3>
      <ul className={card.steps}>
        {(ended ? STEPS_AFTER : STEPS).map(({ href, name, detail }) => <li key={href}><a href={href}><span><b>{name}</b>{detail}</span><Chevron /></a></li>)}
      </ul>
      <p className={css.note}>{!ended && 'Solana test network · Test SOL. '}These don’t touch or protect a Mainnet wallet.</p>
    </section>
  );
}

/** What the page shows before the first check: the two states of the artwork, then the scale. */
function Guide() {
  const bits = bitsOf(EXAMPLES[0]!.address)!;
  return (
    <>
      <h2 className="title">What the report shows</h2>
      <div className={card.states}>
        <figure><div className={card.key} data-art="open"><KeyArt bits={bits} art="open" /></div><figcaption><b>Exposed</b>Mainnet shows the key, so anyone can read all 256 bits.</figcaption></figure>
        <figure><div className={card.key} data-art="closed"><KeyArt bits={bits} art="closed" /></div><figcaption><b>Not exposed yet</b>The address has never been used on Mainnet.</figcaption></figure>
      </div>
      <dl className={`${css.rows} ${card.guide}`}>
        <div><dt>Score</dt><dd>A to F, from whether the key is public and how much SOL it holds</dd></div>
        <div><dt>Context</dt><dd>The wallet’s transactions, signing history, and first and latest activity on Mainnet</dd></div>
        <div><dt>Plan</dt><dd>What to do now, and what to do when Mainnet activates post-quantum signatures</dd></div>
      </dl>
      <Rubric />
    </>
  );
}

/**
 * The address's own 256 bits, 32 to a row. The shape carries the state, not only the colour:
 * solid squares can be read, crossed squares are covered, outlines are unconfirmed and dots hold no key.
 */
function KeyArt({ bits, art }: { bits: string; art: Art }) {
  let marks = '', dots = '';
  for (let i = 0; i < 256; i++) {
    const x = (i % 32) * 10, y = Math.floor(i / 32) * 10;
    if (art === 'closed') marks += `M${x + 1.5} ${y + 1.5}h7v7h-7zM${x + 1.5} ${y + 8.5}l7-7`;
    else if ((art === 'open' || art === 'outline') && bits[i] === '1') marks += `M${x + 1.5} ${y + 1.5}h7v7h-7z`;
    else dots += `M${x + 4.25} ${y + 4.25}h1.5v1.5h-1.5z`;
  }
  return (
    <svg viewBox="0 0 320 80" aria-hidden>
      <path className={card.dots} d={dots} /><path className={card.marks} d={marks} />
      {art === 'none' && <path className={card.strike} d="M0 80L320 0" />}
      {art === 'reading' && <rect className={card.scan} x="0" y="0" width="1" height="80" />}
    </svg>
  );
}
