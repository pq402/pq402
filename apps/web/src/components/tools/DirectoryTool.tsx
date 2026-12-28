'use client';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { curlFor, encryption, EXAMPLE_ADDRESS, notes, reads, sampleInput, sdkFor } from '@/content/directory';
import { loadSdk } from '@/lib/live-payment';
import { needsSample, PaidError, payAndRun, probe, sampleTransaction, type Made, type Paid, type Stage } from '@/lib/paid-client';
import { formatSol, paidEndpoints, type PaidEndpoint } from '@/lib/paid-endpoints';
import { encodeReceipt, transactionPath } from '@/lib/receipt-link';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { Copy } from '../Code';
import { Unbroken } from '../ui';
import page from '../page.module.css';
import { TestNetworkNotice } from './TestNetworkNotice';
import css from './DirectoryTool.module.css';

type Health = 'checking' | 'live' | 'unavailable';
const HEALTH: Record<Health, string> = { checking: 'Checking', live: 'Live', unavailable: 'Unavailable' };
/** Coming back to the tab checks again, at most this often. */
const RECHECK_MS = 60_000;

const STAGES: { id: Stage; label: string; makes: string; value: (made: Made) => string | undefined }[] = [
  { id: 'challenge', label: 'Get the price', makes: 'HTTP 402 with payment terms', value: (m) => m.price && `HTTP ${m.status}, ${m.price}` },
  { id: 'sign', label: 'Sign the payment', makes: 'One ML-DSA-44 wallet for this visit', value: (m) => m.payer && `Wallet ${short(m.payer, 4)}` },
  { id: 'settle', label: 'Run and settle', makes: 'Settles when the answer is ready', value: (m) => m.transaction && `ID ${short(m.transaction, 6)}` },
  { id: 'response', label: 'Verify the receipt', makes: 'ML-DSA-65, verified in this tab', value: (m) => m.receiptHash && 'Receipt signature valid' },
];
const DECRYPT: (typeof STAGES)[number] = { id: 'decrypt', label: 'Decrypt', makes: 'ML-KEM-768 and AES-256-GCM, in this tab', value: (m) => (m.decrypted ? `Bound to receipt ${short(m.receiptHash!, 6)}` : undefined) };
const short = (text: string, n: number) => `${text.slice(0, n)}…${text.slice(-n)}`;
const duration = (ms: number) => (ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(2)} s`);

type Run = { phase: 'idle' | 'running' | 'done' | 'failed'; starts: number[]; end: number; made: Made; paid: Paid | null; error: PaidError | null; encrypt: boolean };
const IDLE: Run = { phase: 'idle', starts: [], end: 0, made: {}, paid: null, error: null, encrypt: false };

export function DirectoryTool() {
  const id = useId();
  const [encrypt, setEncrypt] = useState(false);
  return (
    <>
      <TestNetworkNotice className={css.outage} />
      <div className={css.encrypt}>
        <div>
          <label><input type="checkbox" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} aria-describedby={`${id}-about ${id}-limits`} /><span>{encryption.label}</span></label>
          <p id={`${id}-about`}>{encryption.about}</p>
        </div>
        <ul id={`${id}-limits`}>{encryption.limits.map((limit) => <li key={limit}>{limit}</li>)}</ul>
      </div>
      <ul className={css.grid}>{paidEndpoints.map((endpoint) => <Card key={endpoint.id} endpoint={endpoint} encrypt={encrypt} />)}</ul>
      <dl className={css.notes} data-rise-each>{notes.map(({ title, body }) => <div key={title}><dt className="subtitle">{title}</dt><dd><Unbroken>{body}</Unbroken></dd></div>)}</dl>
    </>
  );
}

function Card({ endpoint, encrypt }: { endpoint: PaidEndpoint; encrypt: boolean }) {
  const id = useId();
  const { input: field, name, method, path, lamports, description } = endpoint;
  const [health, setHealth] = useState<Health>('checking');
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState('');
  const [sampling, setSampling] = useState(false);
  const [run, setRun] = useState<Run>(IDLE);
  const [view, setView] = useState<'run' | 'code'>('run');
  const off = useTestNetwork().state !== 'up';
  const busy = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const probedAt = useRef(0);
  const { phase, starts, error, paid } = run;
  const running = phase === 'running';
  // A run keeps the stages it started with, whatever the checkbox says by then.
  const stages = (phase === 'idle' ? encrypt : run.encrypt) ? [...STAGES, DECRYPT] : STAGES;
  const at = phase === 'idle' ? -1 : phase === 'done' ? stages.length : Math.max(0, starts.length - 1);

  async function check() {
    probedAt.current = Date.now();
    setHealth((await probe(endpoint)) ? 'live' : 'unavailable');
  }
  const onVisible = useEffectEvent(() => { if (document.visibilityState === 'visible' && Date.now() - probedAt.current > RECHECK_MS) void check(); });
  const onMount = useEffectEvent(() => void check());
  useEffect(() => {
    onMount();
    const listener = () => onVisible();
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  }, []);

  function edit(next: string) { setValue(next); setInvalid(''); }

  async function start() {
    if (busy.current || off) return;
    const text = value.trim();
    if (field?.required && !text) { setInvalid('Enter a Solana address first.'); box.current?.focus(); return; }
    if (field && text.length > field.maxChars) { setInvalid(`That is too long. Paste one ${field.required ? 'address' : 'transaction'}.`); box.current?.focus(); return; }
    busy.current = true;
    setInvalid(''); setView('run');
    setRun({ ...IDLE, phase: 'running', encrypt });
    try {
      const result = await payAndRun(endpoint, field && text ? { [field.field]: text } : {}, encrypt, (stage, made) => {
        const now = performance.now();
        if (stage === 'sign') setHealth('live');
        setRun((r) => ({ ...r, starts: [...r.starts, now], made: { ...r.made, ...made } }));
      });
      setRun((r) => ({ ...r, phase: 'done', end: performance.now(), paid: result, made: { ...r.made, receiptHash: result.receipt.hash, decrypted: 'decrypted' in result } }));
    } catch (caught) {
      const failure = asPaidError(caught);
      if (failure.code === 'no_terms') setHealth('unavailable');
      setRun((r) => ({ ...r, phase: 'failed', end: performance.now(), error: failure }));
      recheckTestNetwork();
    } finally { busy.current = false; }
  }

  async function sample() {
    if (sampling) return;
    if (field?.field === 'address') { edit(EXAMPLE_ADDRESS); box.current?.focus(); return; }
    setSampling(true); setInvalid('');
    try { edit(await sampleTransaction(endpoint)); setRun((r) => (r.phase === 'failed' ? IDLE : r)); box.current?.focus(); }
    catch (caught) { setInvalid(asPaidError(caught).message); }
    finally { setSampling(false); }
  }

  const status = running ? `${stages[at]!.label}, step ${at + 1} of ${stages.length}` : phase === 'done' ? `Done in ${duration(run.end - starts[0]!)}. The answer is below.` : '';
  const price = formatSol(lamports);
  return (
    <li className={css.card}>
      <div className={css.head}>
        <h2 className="subtitle" id={`${id}-name`}>{name}</h2>
        <span className={css.pill} data-health={off ? 'unavailable' : health}><span className="sr-only">Status: </span>{HEALTH[off ? 'unavailable' : health]}</span>
      </div>
      <dl className={css.facts}>
        <div><dt>Price</dt><dd><strong>{price}</strong> Test SOL</dd></div>
        <div><dt>Endpoint</dt><dd><code>{method} {path}</code></dd></div>
        <div><dt>Reads</dt><dd>{reads[endpoint.id].split(/(Read-only · No signature)/).map((part, i) => (i % 2 ? <span key={i} className={css.whole}>{part}</span> : part))}</dd></div>
      </dl>
      <p className={css.about}>{description}</p>

      <form className={css.form} aria-labelledby={`${id}-name`} onSubmit={(e) => { e.preventDefault(); void start(); }}>
        {field ? (
          <div className={css.field}>
            <div className={css.labels}>
              <label htmlFor={`${id}-input`}>{field.required ? 'Mainnet address' : 'Transaction (optional)'}</label>
              <button type="button" className={css.link} onClick={() => void sample()} aria-disabled={sampling}>{sampling ? 'Loading' : 'Use an example'}</button>
            </div>
            <textarea
              ref={box} id={`${id}-input`} className={`${page.input} ${css.input}`} rows={2} value={value} onChange={(e) => edit(e.target.value)}
              onKeyDown={(e) => { if (field.required && e.key === 'Enter') { e.preventDefault(); void start(); } }}
              placeholder={field.required ? 'Paste any Solana address' : 'Base64 or hex. Leave empty for the latest payment'}
              aria-invalid={Boolean(invalid)} aria-describedby={invalid ? `${id}-invalid` : undefined} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off" data-lenis-prevent
            />
            <div className={css.slot}>{invalid && <p id={`${id}-invalid`} className={css.invalid} role="alert">{invalid}</p>}</div>
          </div>
        ) : <p className={css.none}>No input needed.<br />Returns a reading from the last few seconds.</p>}
        <div className={css.actions}>
          {/* aria-disabled rather than disabled, so a keyboard keeps its place while it runs. */}
          <button className={`${page.button} ${css.pay}`} aria-disabled={running || off} onPointerEnter={warm} onFocus={warm}>{running ? 'Paying' : `Pay ${price} test SOL and run`}</button>
          <button type="button" className={page.button} data-quiet aria-expanded={view === 'code'} aria-controls={`${id}-panel`} onClick={() => setView((v) => (v === 'code' ? 'run' : 'code'))}>
            {view === 'code' ? 'Hide code' : 'Show SDK and curl code'}
          </button>
        </div>
      </form>

      <div id={`${id}-panel`} className={css.panel} data-tall={stages.length > STAGES.length || undefined} data-idle={(view === 'run' && phase === 'idle') || undefined}>
        {view === 'code' ? <Snippets endpoint={endpoint} value={value} encrypt={encrypt} /> : (
          <>
            <ol className={css.stages}>
              {stages.map((stage, i) => {
                const state = i < at ? 'done' : i > at ? 'idle' : running ? 'working' : 'failed';
                const from = starts[i], to = starts[i + 1] ?? run.end, made = stage.value(run.made);
                return (
                  <li key={stage.id} data-state={state}>
                    <span className={css.mark} role="img" aria-label={{ idle: 'Not started', working: 'Working', done: 'Done', failed: 'Failed' }[state]} />
                    <span>{stage.label}</span>
                    <span className={css.made} data-made={made ? '' : undefined}>{made ?? stage.makes}</span>
                    <span className={css.time} aria-hidden={state === 'working' || undefined}>{from === undefined || state === 'idle' ? '' : state === 'working' ? <Clock from={from} /> : duration(to - from)}</span>
                  </li>
                );
              })}
            </ol>
            {error && (
              <div className={css.error} role="alert">
                <p>{error.message}</p>
                {error.transaction && <p><a href={`/inspector?tx=${error.transaction}`} target="_blank" rel="noopener">Open the transaction</a></p>}
                {needsSample(error.code) && <button type="button" className={page.button} data-quiet onClick={() => void sample()} aria-disabled={sampling}>{sampling ? 'Loading' : 'Use an example transaction'}</button>}
              </div>
            )}
            {paid ? <Answer paid={paid} name={name} /> : !error && <p className={css.empty}>{running ? 'Waiting for the answer.' : 'The answer appears here as JSON.'}</p>}
          </>
        )}
      </div>
      <p className="sr-only" role="status">{status}</p>
    </li>
  );
}

/** Fetches the SDK as soon as someone reaches for the button. A failure here shows up in the run itself. */
const warm = () => { loadSdk().catch(() => {}); };

function asPaidError(caught: unknown): PaidError {
  if (caught instanceof PaidError) return caught;
  if (caught instanceof TypeError) return new PaidError('PQ402 couldn’t be reached. Check your connection and try again.', 'offline');
  return new PaidError(caught instanceof Error ? caught.message : 'The call stopped. Try again.', 'failed');
}

function Answer({ paid, name }: { paid: Paid; name: string }) {
  const sealed = 'decrypted' in paid;
  const [view, setView] = useState<'decrypted' | 'received'>(sealed ? 'decrypted' : 'received');
  const text = JSON.stringify(view === 'decrypted' ? paid.decrypted : paid.body, null, 2);
  const tab = (id: typeof view, label: string) => <button type="button" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>;
  let proof: string;
  // After the #, so the receipt isn't sent to a server. In a new tab, so this page keeps its wallet and answers.
  try { proof = `/verify#receipt=${encodeReceipt(paid.receipt)}`; } catch { proof = transactionPath(paid.transaction); }
  return (
    <div className={css.answer}>
      <div className={css.answerHead}><a href={proof} target="_blank" rel="noopener">Verify the receipt</a><Copy text={text} label="Copy JSON" /></div>
      {sealed && <div className={css.views}><div className={css.kinds} role="group" aria-label="Answer">{tab('received', 'Encrypted, as received')}{tab('decrypted', 'Decrypted here')}</div></div>}
      <pre key={view} tabIndex={0} role="region" aria-label={`${name}: ${sealed ? (view === 'decrypted' ? 'decrypted result' : 'encrypted answer') : 'JSON answer'}`} data-lenis-prevent><code>{text}</code></pre>
    </div>
  );
}

function Snippets({ endpoint, value, encrypt }: { endpoint: PaidEndpoint; value: string; encrypt: boolean }) {
  const [kind, setKind] = useState<'sdk' | 'curl'>('sdk');
  const typed = value.trim();
  const input = sampleInput(endpoint, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(typed) ? typed : undefined);
  const text = kind === 'sdk' ? sdkFor(endpoint, input, encrypt) : curlFor(endpoint, input);
  return (
    <div className={css.answer}>
      <div className={css.answerHead}>
        <div className={css.kinds} role="group" aria-label="Snippet">
          <button type="button" aria-pressed={kind === 'sdk'} onClick={() => setKind('sdk')}>SDK: pay and run</button>
          <button type="button" aria-pressed={kind === 'curl'} onClick={() => setKind('curl')}>curl: get the price</button>
        </div>
        <Copy text={text} what={kind === 'sdk' ? 'the SDK snippet' : 'the curl command'} />
      </div>
      <pre tabIndex={0} role="region" aria-label={kind === 'sdk' ? 'SDK snippet' : 'curl command'} data-code data-lenis-prevent><code>{text}</code></pre>
    </div>
  );
}

/** Real elapsed time. Writes to one text node per frame, without rendering. */
function Clock({ from }: { from: number }) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0;
    const tick = () => { if (el.current) el.current.textContent = duration(performance.now() - from); frame = requestAnimationFrame(tick); };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [from]);
  return <span ref={el} />;
}
