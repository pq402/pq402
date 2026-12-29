'use client';
import { useId, useRef, useState } from 'react';
import { formatSol } from '@/lib/agent-policy-rules';
import { loadSdk } from '@/lib/live-payment';
import {
  finishSession, IDLE_SESSION, median, SESSION_CAP, spendSession, startSession,
  type OpenSession, type SessionRun, type SessionStep,
} from '@/lib/session-client';
import { SESSION_ENDPOINTS, type SessionEndpoint } from '@/lib/session-rules';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { Code, Copy } from '../Code';
import { duration, Row, Step, type State } from './AgentTrace';
import { TestNetworkNotice } from './TestNetworkNotice';
import tool from './AgentTool.module.css';
import trace from './AgentTrace.module.css';
import css from './AgentSession.module.css';

const COUNTS = [12, 24, 48] as const;
const NAMES = Object.keys(SESSION_ENDPOINTS) as SessionEndpoint[];
const ORDER: SessionStep[] = ['fund', 'open', 'calls', 'refusals', 'close'];
const sol = (lamports: number | string) => `${formatSol(lamports)} test SOL`;
const ms = (value: number) => (value < 1000 ? `${value.toFixed(value < 100 ? 1 : 0)} ms` : duration(value));
const n = (value: number) => value.toLocaleString('en-US');
const explain = (caught: unknown, step: SessionRun['step']) => ((caught as { code?: string } | null)?.code === 'outcome_unknown' ? 'PQ402 didn’t confirm the last request. It can’t be charged twice. Close the session to refund the rest.' : (caught as { code?: string } | null)?.code === 'deposit_already_used' ? 'PQ402 can’t tell what this deposit was used for. To start again with a new one, reload the page.' : caught instanceof TypeError ? `PQ402 couldn’t be reached. Check your connection, then ${step === 'fund' ? 'try again' : 'close the session to refund the deposit'}.` : caught instanceof Error ? caught.message : 'The session stopped. Try again.');

export function AgentSession() {
  const id = useId();
  const [count, setCount] = useState<number>(24);
  const [run, setRun] = useState<SessionRun>(IDLE_SESSION);
  const [busy, setBusy] = useState(false);
  const network = useTestNetwork().state;
  const off = network !== 'up';
  const lock = useRef(false);
  const open = useRef<OpenSession | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const update = (change: Partial<SessionRun>) => setRun((now) => ({ ...now, ...change }));

  async function guarded(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try { await work(); } catch (caught) {
      setRun((now) => (now.step === 'done' ? now : { ...now, error: explain(caught, now.step), failedAt: now.step as SessionStep }));
      recheckTestNetwork();
    } finally { lock.current = false; setBusy(false); }
  }
  const start = () => off ? undefined : guarded(async () => {
    open.current = null;
    setRun({ ...IDLE_SESSION, planned: count });
    const session = await startSession(update, (kept) => { open.current = kept; });
    await spendSession(session, count, update);
    await finishSession(session, update);
    open.current = null;
  });
  /** After a failure the deposit may still be held, so the only next step is to get it back. */
  const recover = () => guarded(async () => {
    const session = open.current!;
    update({ error: '', failedAt: null, step: session.client.state ? 'close' : 'open' });
    if (!session.client.state) update({ opened: await session.client.open({ cap: SESSION_CAP }) });
    await finishSession(session, update);
    open.current = null;
  });

  const { step, deposit, opened, calls, overCap, replay, closed, back, failedAt } = run;
  const stuck = failedAt !== null && failedAt !== 'fund' && !busy;
  const at = step === 'done' ? ORDER.length : step === 'idle' ? -1 : ORDER.indexOf(step);
  const stateOf = (one: SessionStep): State => {
    if (failedAt === one) return 'fail';
    const i = ORDER.indexOf(one);
    return i < at ? (one === 'refusals' && !(overCap && replay) ? 'idle' : 'pass') : i === at ? 'working' : 'idle';
  };
  const roundTrip = median(calls.map((call) => call.roundTripMs));
  const server = median(calls.map((call) => call.serverMs));
  const times = opened && roundTrip ? opened.roundTripMs / roundTrip : 0;
  // Most of a call can be the way there and back, so it is compared with this run's own deposit.
  const speed = times > 1 ? `In this session, the median call was ${times.toFixed(1)} times faster than the on-chain deposit.` : '';
  const spent = calls.at(-1)?.spent ?? '0';
  const longest = Math.max(opened?.roundTripMs ?? 0, ...calls.map((call) => call.roundTripMs));
  const status = run.error ? 'Stopped.' : step === 'idle' ? 'Creates a temporary wallet in this tab and settles a deposit on the test network.'
    : { fund: 'Creating a wallet and getting test SOL.', open: 'Settling the deposit on the test network.', calls: `${calls.length} of ${run.planned} calls paid.`, refusals: 'Sending two invalid vouchers, which PQ402 refuses.', close: 'Closing and waiting for the refund.', done: `Closed. ${run.calls.length} calls paid from one deposit.` }[step];

  return (
    <div className={tool.wrap}>
      <TestNetworkNotice>{stuck && (network === 'ended' ? 'PQ402 can’t refund this deposit without the network. Test SOL has no value.' : 'PQ402 still holds your deposit. Keep this tab open, because only it can close the session, and claim the refund when the network answers.')}</TestNetworkNotice>
      <div className={tool.box}>
        <div className={tool.controls}>
          <div className={tool.head}><h2 className="subtitle">Fund once, pay by the call</h2><span>Solana test network · Test SOL</span></div>
          <p className={css.text}>The agent deposits {sol(SESSION_CAP)} on-chain and can’t spend more than that in the session. Each call carries an off-chain voucher, signed with ML-DSA-65 for the total spent so far. Closing the session refunds the rest.</p>

          <div className={tool.act}>
            <fieldset className={tool.choices}>
              <legend>Number of calls</legend>
              {COUNTS.map((value) => (
                <label key={value}><input type="radio" name={`${id}count`} checked={count === value} aria-disabled={busy} onChange={() => { if (!busy) setCount(value); }} /><span>{value}</span></label>
              ))}
            </fieldset>
            <div className={tool.sign}>
              <button type="button" className={tool.button} aria-disabled={busy || (off && !stuck)} aria-describedby={`${id}status`} onClick={() => void (stuck ? recover() : start())} onPointerEnter={warm} onFocus={warm}>
                {stuck ? 'Close and refund' : step === 'done' || failedAt ? 'Run another session' : 'Open a session'}
              </button>
              <p id={`${id}status`} role="status">{status}</p>
            </div>
            {run.error && <p className={tool.error} role="alert">{run.error}</p>}
          </div>

          <dl className={css.versus}>
            <div>
              <dt>One call, paid off-chain</dt>
              <dd><strong>{roundTrip === null ? <i /> : ms(roundTrip)}</strong><span>{roundTrip === null ? 'Median round trip' : `Median round trip of ${calls.length} calls, from this tab`}</span></dd>
              <dd><b>{server === null ? <i /> : ms(server)}</b><span>on the server, median</span></dd>
              <dd><b>{calls.length ? `${n(calls.at(-1)!.bytes)} B` : <i />}</b><span>voucher size, as JSON</span></dd>
            </div>
            <div>
              <dt>One settlement, on-chain</dt>
              <dd><strong>{opened ? ms(opened.roundTripMs) : <i />}</strong><span>{opened ? 'Round trip of this session’s deposit, from this tab' : 'Round trip of the deposit'}</span></dd>
              <dd><b>{opened ? `${n(opened.depositBytes)} B` : <i />}</b><span>TransactionV2, two ML-DSA-44 signatures</span></dd>
            </div>
          </dl>
          <p className={css.fast} aria-live="polite">{step === 'done' && speed}</p>
        </div>

        <div className={tool.trace}>
          <div className={trace.trace}>
            <div className={trace.head}><h2 className="subtitle">Session</h2><span>{opened ? `Session ${opened.session.id.slice(0, 8)}` : 'Not open'}</span></div>
            <ol className={trace.steps}>
              <Step n={1} state={stateOf('fund')} title="Temporary wallet" time={run.fundMs === null ? '' : duration(run.fundMs)}><p>{run.payer ? `${run.payer.slice(0, 10)}… gets test SOL from the faucet` : 'An ML-DSA-44 key, created in this tab'}</p></Step>
              <Step n={2} state={stateOf('open')} title="Deposit settled on the test network" time={opened ? duration(opened.roundTripMs) : ''}><p>{opened ? `${sol(opened.session.cap)}, held by the facilitator` : 'One TransactionV2 funds the whole session'}</p></Step>
              <Step n={3} state={stateOf('calls')} title="Calls paid with vouchers" time={calls.length ? `${calls.length} of ${run.planned}` : ''}>
                <p>{calls.length ? `${sol(spent)} spent of ${sol(SESSION_CAP)}` : 'Each voucher replaces the one before it'}</p>
                <div className={css.bar} role="meter" aria-label="Session deposit spent" aria-valuemin={0} aria-valuemax={SESSION_CAP / 1e9} aria-valuenow={Number(spent) / 1e9} aria-valuetext={`${formatSol(spent)} of ${sol(SESSION_CAP)}`}><span style={{ transform: `scaleX(${Number(spent) / SESSION_CAP})` }} /></div>
              </Step>
              <Step n={4} state={stateOf('refusals')} title="Invalid vouchers refused" time={overCap && replay ? '2 of 2' : ''}>
                <ul className={css.refused}>
                  <li><span>Above the cap</span><code>{overCap ? `HTTP ${overCap.status} ${overCap.code}` : <i />}</code></li>
                  <li><span>Already used</span><code>{replay ? `HTTP ${replay.status} ${replay.code}` : <i />}</code></li>
                </ul>
              </Step>
              <Step n={5} state={stateOf('close')} title="Closed and refunded" time={closed ? duration(closed.roundTripMs) : ''}><p>{closed ? `${sol(closed.refunded)} sent back to the wallet` : 'Unspent test SOL returns to the wallet that paid'}</p></Step>
            </ol>
            <dl className={trace.rows}>
              <Row label="Deposit" extra={deposit && <Copy text={deposit} what="deposit transaction ID" />}>{deposit && <Tx id={deposit} />}</Row>
              <Row label="Refund" extra={closed?.refundTransaction && <Copy text={closed.refundTransaction} what="refund transaction ID" />}>{closed?.refundTransaction && <Tx id={closed.refundTransaction} />}</Row>
              <Row label="On the test network">{closed && (closed.refundTransaction === null ? 'No refund was due' : !back ? 'Reading from the test network' : back.found === null ? 'Couldn’t be read' : back.found ? `Refund found. Wallet holds ${back.after === null ? 'an unknown balance' : sol(back.after)}` : 'Refund not found')}</Row>
              <Row label="ML-DSA-65 statement" extra={closed && <button type="button" className={css.view} onClick={() => dialog.current?.showModal()}>View</button>}>{closed && `Signature valid. ${closed.statement.fields.calls} calls, ${sol(closed.statement.fields.spent)} spent`}</Row>
            </dl>
          </div>
        </div>
      </div>

      <section aria-labelledby={`${id}calls`} className={css.calls}>
        <div className={tool.head}><h2 id={`${id}calls`} className="subtitle">Calls in this session</h2><span>Measured in this tab</span></div>
        {/* Focusable so a keyboard can scroll it. */}
        <div className={css.scroll} tabIndex={0} role="group" aria-labelledby={`${id}calls`} data-lenis-prevent>
          <table>
            <thead><tr><th scope="col">Payment</th><th scope="col">Bought</th><th scope="col" data-num>Paid so far</th><th scope="col" data-num>Server</th><th scope="col" data-num>Round trip</th><th scope="col" aria-hidden className={css.barCell} /></tr></thead>
            <tbody>
              {opened && <tr data-chain><th scope="row">Deposit, on-chain</th><td>{n(opened.depositBytes)} B TransactionV2</td><td data-num>{formatSol(0)}</td><td data-num>–</td><td data-num>{ms(opened.roundTripMs)}</td><td aria-hidden className={css.barCell}><span style={{ width: `${(opened.roundTripMs / longest) * 100}%` }} /></td></tr>}
              {calls.map((call) => (
                <tr key={call.n}><th scope="row">Voucher {call.n}</th><td><code>{call.endpoint}</code> {call.answer}</td><td data-num>{formatSol(call.spent)}</td><td data-num>{ms(call.serverMs)}</td><td data-num>{ms(call.roundTripMs)}</td><td aria-hidden className={css.barCell}><span style={{ width: `${(call.roundTripMs / longest) * 100}%` }} /></td></tr>
              ))}
              {!opened && <tr><td colSpan={6} className={css.empty}>{busy ? 'Settling the deposit first.' : 'Open a session to see its calls here.'}</td></tr>}
            </tbody>
          </table>
        </div>
        <p className={css.prices}><span>Price of one call, in test SOL:</span>{NAMES.map((name) => <span key={name}><code>{name}</code> {formatSol(SESSION_ENDPOINTS[name].lamports)}</span>)}</p>
      </section>

      <p className={tool.note}>
        Vouchers are off-chain ML-DSA-65 claims, settled against the session deposit. PQ402 holds the deposit, enforces the cap and pays the refund; no on-chain program enforces the session. The deposit and the refund are test network transactions.
        {' '}Keep this tab open until the session closes. It holds the only key that can close the session, so leaving early forfeits the refund.
      </p>

      <dialog ref={dialog} className={tool.dialog} aria-labelledby={`${id}title`} data-lenis-prevent onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <div>
          <div className={tool.dialogHead}><h2 id={`${id}title`} className="subtitle">Closing statement</h2><button type="button" className={tool.button} data-quiet onClick={() => dialog.current?.close()}>Close</button></div>
          <p>The facilitator’s ML-DSA-65 receipt key signed every value in <code>fields</code>, as canonical JSON. Amounts are in lamports. <code>finalVoucherHash</code> is the BLAKE3 hash of the last voucher it accepted.</p>
          {closed && <Code label="closing-statement.json" wrap>{JSON.stringify(closed.statement, null, 2)}</Code>}
        </div>
      </dialog>
    </div>
  );
}

const warm = () => { loadSdk().catch(() => {}); };
const Tx = ({ id }: { id: string }) => <a className={css.tx} href={`/inspector?tx=${id}`} target="_blank" rel="noopener">{id.slice(0, 12)}…{id.slice(-12)}<span className="sr-only"> (opens the inspector in a new tab)</span></a>;
