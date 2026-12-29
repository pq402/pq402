'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { formatSol } from '@/lib/agent-policy-rules';
import { loadSdk } from '@/lib/live-payment';
import { MCP_PATH, toolName } from '@/lib/mcp-rules';
import { claimBack, GUARD_DEPOSITS, GUARD_LIMIT, idleRun, runSandbox, SANDBOX_CAP, STEPS, type Exchange, type GuardCase, type GuardRun, type Open, type SandboxRun, type SandboxStep, type Update } from '@/lib/sandbox-client';
import { recoverAbandoned } from '@/lib/sandbox-recovery';
import { SESSION_ENDPOINTS, type SessionEndpoint } from '@/lib/session-rules';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { Copy } from '../Code';
import { duration, Row, Step, type State } from './AgentTrace';
import { TestNetworkNotice } from './TestNetworkNotice';
import tool from './AgentTool.module.css';
import trace from './AgentTrace.module.css';
import css from './Sandbox.module.css';

const NAMES = Object.keys(SESSION_ENDPOINTS) as SessionEndpoint[];
const sol = (lamports: number | string) => `${formatSol(lamports)} test SOL`;
const ms = (value: number) => (value < 1000 ? `${value.toFixed(value < 100 ? 1 : 0)} ms` : duration(value));
const TITLES: Record<SandboxStep, [string, string]> = {
  list: ['Buyer lists the seller’s tools', 'tools/list on PQ402’s MCP server'],
  ask: ['Calls a tool and gets the price', 'tools/call without a payment returns x402 terms'],
  fund: ['Gets test SOL', 'A new ML-DSA-44 wallet, created in this tab'],
  open: ['Pays one deposit on the test network', 'One TransactionV2 opens the prepaid session'],
  call: ['Calls again with a voucher', 'An ML-DSA-65 signature and an ML-KEM-768 key'],
  decrypt: ['Decrypts the result here', 'The secret key stays in this tab'],
  close: ['Closes the session and gets a refund', 'Unspent test SOL returns on the test network'],
};
const CASES: Record<GuardCase, [string, string]> = {
  within: ['Within the limit', 'The deposit is within the limit. Qavvi’s hosted worker reviews it, then the wallet signs and the purchase continues.'],
  over: ['Over the limit', 'The buyer tries a larger deposit that the seller would accept. The policy check stops it before the wallet signs.'],
};
const DOING: Record<SandboxStep, string> = {
  list: 'Listing the tools.', ask: 'Asking for the price.', fund: 'Getting test SOL.', open: 'Settling the deposit on the test network.', call: 'Paying with a voucher.', decrypt: 'Decrypting the result.', close: 'Closing and waiting for the refund.',
};

export function SandboxTool() {
  const id = useId();
  const [endpoint, setEndpoint] = useState<SessionEndpoint>('edgenet/slot');
  const [run, setRun] = useState<SandboxRun>(() => idleRun('edgenet/slot'));
  const [guarding, setGuarding] = useState(false);
  const [scenario, setScenario] = useState<GuardCase>('within');
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [earlier, setEarlier] = useState('');
  const network = useTestNetwork().state;
  const off = network !== 'up';
  const lock = useRef(false);
  const stop = useRef(false);
  const open = useRef<Open | null>(null);
  const update: Update = (change) => setRun((now) => ({ ...now, ...(typeof change === 'function' ? change(now) : change) }));
  const keep = (next: Open | null) => { open.current = next; };

  useEffect(() => {
    let here = true;
    void recoverAbandoned().then((found) => {
      if (!here || !found.length) return;
      const back = found.reduce((sum, one) => sum + (one.outcome === 'refunded' ? Number(one.refunded) : 0), 0);
      const waiting = found.some((one) => one.outcome === 'later');
      setEarlier([back > 0 && `An earlier run on this device stopped early. Its session is now closed, and ${sol(back)} was refunded to its wallet.`, waiting && 'An earlier run on this device still has a deposit to refund. This page tries again on your next visit.'].filter(Boolean).join(' '));
    });
    return () => { here = false; };
  }, []);

  async function guarded(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; stop.current = false; setBusy(true); setStopping(false);
    try { await work(); } finally { lock.current = false; setBusy(false); setStopping(false); recheckTestNetwork(); }
  }
  const start = () => off ? undefined : guarded(async () => {
    setEarlier('');
    const guard = guarding ? scenario : null;
    setRun(idleRun(endpoint, guard));
    await runSandbox(endpoint, { update, keep, stopped: () => stop.current }, guard);
  });
  const again = () => guarded(async () => { if (open.current) await claimBack(open.current, { update, keep }); });

  const { step, failedAt, times, checks, deposit, refund, refunded, back, exchanges, guard } = run;
  const held = refund === 'later' && !busy;
  const blocked = step === 'blocked';
  const at = step === 'done' ? STEPS.length : step === 'idle' || step === 'blocked' ? -1 : STEPS.indexOf(step);
  const stateOf = (one: SandboxStep): State => (failedAt === one ? 'fail' : times[one] ? 'pass' : !failedAt && STEPS.indexOf(one) === at ? 'working' : 'idle');
  const price = SESSION_ENDPOINTS[run.endpoint].lamports;
  const refundLine = { none: deposit ? '' : 'Nothing was paid.', working: 'Refunding the deposit.', done: refunded ? `${sol(refunded.refunded)} was refunded to the wallet.` : '', later: deposit ? 'The deposit hasn’t been refunded yet. Claim it here now or on your next visit.' : 'PQ402 hasn’t confirmed the deposit. If it was paid, claim the refund here now or on your next visit.' }[refund];
  const status = stopping ? 'Stopping after this request.' : run.error ? (refund === 'working' ? 'Stopped. Refunding the deposit.' : 'Stopped.')
    : step === 'blocked' ? 'Blocked before signing. Nothing was paid.' : guard?.state === 'reviewing' && step === 'open' ? 'Reviewing the deposit.' : step === 'idle' ? 'Creates the buyer’s keys in this tab and settles a deposit on the test network.' : step === 'done' ? 'Done. The tool call is paid and the session is closed.' : DOING[step];

  return (
    <div className={tool.wrap}>
      <TestNetworkNotice>{held && (network === 'ended' ? 'PQ402 can’t refund this deposit without the network. Its record stays in this browser, and test SOL has no value.' : 'PQ402 still holds your deposit. Its record stays in this browser, so claim the refund here when the network answers.')}</TestNetworkNotice>
      {earlier && <p className={tool.error} role="status">{earlier}</p>}
      <div className={`${tool.box} ${css.clip}`}>
        <div className={tool.controls}>
          <div className={css.stay}>
            <div className={tool.head}><h2 className="subtitle">Buy a tool call</h2><span>Solana test network · Test SOL</span></div>
            <p className={css.text}>The buyer is a program in this tab. The seller is PQ402’s MCP server at <code>{MCP_PATH}</code>. Both are ordinary programs that follow the payment protocol on their own.</p>

            <div className={tool.act}>
              <fieldset className={tool.choices}>
                <legend>Tool and price, in test SOL</legend>
                {NAMES.map((name) => (
                  <label key={name}><input type="radio" name={`${id}tool`} checked={endpoint === name} aria-disabled={busy} onChange={() => { if (!busy) setEndpoint(name); }} /><span>{toolName(name)} <em>{formatSol(SESSION_ENDPOINTS[name].lamports)}</em></span></label>
                ))}
              </fieldset>
              <p className={css.about}>{SESSION_ENDPOINTS[endpoint].about}</p>
              <div className={css.guard}>
                <label><input type="checkbox" checked={guarding} aria-disabled={busy} aria-describedby={`${id}guard`} onChange={(e) => { if (!busy) setGuarding(e.target.checked); }} /><span>Review the deposit before signing</span></label>
                <p id={`${id}guard`}>{guarding ? `Optional integration with @qavvi/capsules, a separate project. The buyer may deposit at most ${sol(GUARD_LIMIT)}.` : 'Optional integration with @qavvi/capsules, a separate project. Turn it on to set a deposit limit for the buyer.'}</p>
                {guarding && (
                  <>
                    <fieldset className={tool.choices}>
                      <legend>Deposit to try, in test SOL</legend>
                      {(Object.keys(CASES) as GuardCase[]).map((name) => (
                        <label key={name}><input type="radio" name={`${id}case`} checked={scenario === name} aria-disabled={busy} onChange={() => { if (!busy) setScenario(name); }} /><span>{CASES[name][0]} <em>{formatSol(GUARD_DEPOSITS[name])}</em></span></label>
                      ))}
                    </fieldset>
                    <p>{CASES[scenario][1]}</p>
                  </>
                )}
              </div>
              <div className={tool.sign}>
                {busy && !run.error && step !== 'close' && step !== 'done' && !blocked
                  ? <button type="button" className={tool.button} data-quiet aria-disabled={stopping} aria-describedby={`${id}status`} onClick={() => { stop.current = true; setStopping(true); }}>{deposit || step === 'open' ? 'Stop and refund' : 'Stop'}</button>
                  : <button type="button" className={tool.button} aria-disabled={busy || (off && !held)} aria-describedby={`${id}status`} onClick={() => void (held ? again() : start())} onPointerEnter={warm} onFocus={warm}>{held ? 'Claim the refund' : step === 'idle' ? 'Run the purchase' : 'Run again'}</button>}
                <p id={`${id}status`} role="status">{status}</p>
              </div>
              {run.error && <p className={tool.error} role="alert">{run.error} {refundLine}</p>}
            </div>

            {guard && guard.state !== 'waiting' && <GuardResult guard={guard} />}

            <dl className={css.facts}>
              <div><dt>Decrypted result</dt><dd>{run.answer ? <Answer value={run.answer} /> : <i />}</dd></div>
              <div><dt>Price paid</dt><dd>{times.call ? sol(price) : <i />}</dd></div>
              <div><dt>Refunded</dt><dd>{refunded ? sol(refunded.refunded) : <i />}</dd></div>
            </dl>
            <div className={css.inspect}>
              {deposit
                ? <a className={tool.button} href={`/inspector?tx=${deposit.transaction}`} target="_blank" rel="noopener">Inspect the deposit<span className="sr-only"> (opens a new tab)</span></a>
                : <span className={tool.button} aria-disabled="true">Inspect the deposit</span>}
              <p>{deposit ? `Opens all ${deposit.bytes.toLocaleString('en-US')} bytes in the Transaction Inspector.` : 'Available when the deposit has settled.'}</p>
            </div>
          </div>
        </div>

        <div className={tool.trace}>
          <div className={trace.trace}>
            <div className={trace.head}><h2 className="subtitle">Live run</h2><span>Round trip</span></div>
            <ol className={trace.steps}>
              {STEPS.map((one, i) => {
                const time = times[one];
                return (
                  <Step key={one} n={i + 1} state={stateOf(one)} title={TITLES[one][0]} time={time ? ms(time.ms) : ''}>
                    <p>{TITLES[one][1]}</p>
                    {time && <p className={css.server}>{one === 'decrypt' ? 'Time in this tab, with no request' : time.serverMs === null ? 'Server time not reported' : `Server ${ms(time.serverMs)}`}</p>}
                    {checks[one] && <ul className={css.checks}>{checks[one].map((check) => <li key={check}>{check}</li>)}</ul>}
                  </Step>
                );
              })}
            </ol>
            <dl className={trace.rows}>
              <Row label="Buyer" extra={run.payer && <Copy text={run.payer} what="buyer address" />}>{run.payer && <code className={css.id}>{cut(run.payer)}</code>}</Row>
              <Row label="Seller" extra={run.seller && <Copy text={run.seller} what="seller address" />}>{run.seller && <code className={css.id}>{cut(run.seller)}</code>}</Row>
              <Row label="Deposit" extra={deposit && <Copy text={deposit.transaction} what="deposit transaction ID" />}>{deposit && <code className={css.id}>{cut(deposit.transaction)}</code>}</Row>
              <Row label="Refund" extra={refunded?.refundTransaction && <Copy text={refunded.refundTransaction} what="refund transaction ID" />}>{refunded?.refundTransaction && <code className={css.id}>{cut(refunded.refundTransaction)}</code>}</Row>
              <Row label="On the test network">{refunded && (!back ? (busy ? 'Reading from the test network' : 'Not read') : back.found === null ? 'Couldn’t be read' : back.found ? `Refund found. Wallet holds ${back.after === null ? 'an unknown balance' : sol(back.after)}` : 'Refund not found')}</Row>
            </dl>
          </div>
        </div>
      </div>

      <section aria-labelledby={`${id}wire`} className={css.wire}>
        <div className={tool.head}><h2 id={`${id}wire`} className="subtitle">Requests in this run</h2><span>{exchanges.length ? `${exchanges.length} so far, as sent` : 'As sent and received'}</span></div>
        {exchanges.length ? <ol>{exchanges.map((one) => <li key={one.n}><Request it={one} /></li>)}</ol> : <p className={css.empty}>Run the purchase to see each request here.</p>}
        {exchanges.length > 0 && <p className={css.hint}>Long values are shortened on screen. Copy gives you the full text.</p>}
      </section>

      <p className={tool.note}>
        The standard deposit is {sol(SANDBOX_CAP)}. PQ402 holds it until the session closes, and no on-chain program enforces the session. Vouchers are off-chain ML-DSA-65 claims settled against the deposit. The deposit and the refund are test network transactions, and the refund goes to the temporary wallet that paid.
        {' '}If a run stops early, this page closes the session and claims the refund. If you leave first, this browser keeps the session key and finishes the refund on your next visit.
      </p>
    </div>
  );
}

/** What the guard found, and what each part of it is based on. */
function GuardResult({ guard: { state, ms: took, review, refused } }: { guard: GuardRun }) {
  const title = { waiting: '', reviewing: 'Reviewing the deposit', passed: 'Review passed', blocked: 'Blocked before signing', failed: 'The review didn’t finish' }[state];
  return (
    <section className={css.result} data-state={state} aria-label="Deposit review">
      <h3 role="status">{title}</h3>
      {review && (
        <dl>
          <div><dt>Review ID</dt><dd><code>{cut(review.reviewIds[0]!)}</code><Copy text={review.reviewIds[0]!} what="Qavvi review ID" /></dd></div>
          <div><dt>Transaction digest</dt><dd><code>{cut(review.transaction)}</code><Copy text={review.transaction} what="reviewed transaction digest" /></dd></div>
          <div><dt>Deposit and limit</dt><dd>{sol(review.amount)} of at most {sol(review.maxLamports)}</dd></div>
          <div><dt>Reviewed at</dt><dd><time dateTime={new Date(review.reviewedAt).toISOString()}>{new Date(review.reviewedAt).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC')}</time></dd></div>
          <div><dt>Time for the review</dt><dd>{took !== null && ms(took)}</dd></div>
        </dl>
      )}
      {review && <p>The digest is the BLAKE3 hash of the message the wallet signs. Qavvi’s worker reviews a stand-in with the same payer, recipient, amount and blockhash, and PQ402’s SDK compares the exact message. The review covers the deposit, which is the most the vouchers can spend.</p>}
      {refused && (
        <dl>
          <div><dt>Reason</dt><dd>{refused.reason}</dd></div>
          <div><dt>Deposit tried</dt><dd>{sol(refused.amount)}</dd></div>
          <div><dt>Limit</dt><dd>{sol(refused.maxLamports)}</dd></div>
          <div><dt>Wallet afterwards</dt><dd>{refused.balance === null ? 'Balance not read' : `${sol(refused.balance)}, read from the test network`}</dd></div>
          <div><dt>Time to refuse</dt><dd>{took !== null && ms(took)}</dd></div>
        </dl>
      )}
      {refused && <p>The policy check in @qavvi/capsules refused the deposit in your browser, before Qavvi’s worker was called. The wallet didn’t sign and no deposit was sent.</p>}
    </section>
  );
}

const warm = () => { loadSdk().catch(() => {}); };
const cut = (value: string) => `${value.slice(0, 12)}…${value.slice(-12)}`;

function Answer({ value }: { value: object }) {
  return <>{Object.entries(value).filter(([, one]) => typeof one !== 'object').slice(0, 4).map(([name, one]) => <span key={name}><span>{name}</span> <code>{typeof one === 'number' ? one.toLocaleString('en-US') : String(one)}</code></span>)}</>;
}

function Request({ it }: { it: Exchange }) {
  const head = `POST ${it.path}\n${Object.entries(it.headers).map(([name, value]) => `${name}: ${value}`).join('\n')}`;
  return (
    <details>
      <summary>
        <span>{it.label}</span><code>{it.path}</code>
        <b>{it.status === null ? (it.roundTripMs === null ? 'Waiting' : 'No answer') : `HTTP ${it.status}`}</b>
        <span data-num>{it.serverMs === null ? '' : `server ${ms(it.serverMs)}`}</span><span data-num>{it.roundTripMs === null ? '' : ms(it.roundTripMs)}</span>
      </summary>
      <div className={css.pair}>
        <Json label="Request" what={`request ${it.n}`} head={head} value={it.request} />
        <Json label="Response" what={`response ${it.n}`} head={it.status === null ? '' : `HTTP ${it.status}`} value={it.response} />
      </div>
    </details>
  );
}
function Json({ label, what, head, value }: { label: string; what: string; head: string; value: unknown }) {
  const text = (one: unknown) => [head, typeof one === 'string' ? one : JSON.stringify(one, null, 2)].filter(Boolean).join('\n\n');
  return (
    <div>
      <div className={css.jsonHead}><span>{label}</span><Copy text={text(value)} what={what} /></div>
      {/* Focusable so a keyboard can scroll it. */}
      <pre tabIndex={0} role="group" aria-label={`${label} ${what.split(' ')[1]}`} data-lenis-prevent><code>{value === null ? 'Waiting for the answer' : text(shorten(value))}</code></pre>
    </div>
  );
}
/** Cuts long strings for the screen. */
function shorten(value: unknown): unknown {
  if (typeof value === 'string') return value.length > 96 ? `${value.slice(0, 48)}… (${value.length.toLocaleString('en-US')} characters)` : value;
  if (Array.isArray(value)) return value.map(shorten);
  return typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, shorten(one)])) : value;
}
