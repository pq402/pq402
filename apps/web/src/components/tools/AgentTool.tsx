'use client';
import { useEffect, useId, useRef, useState } from 'react';
import type { TxV2Signer } from '@pq402xyz/sdk';
import { askPrice, ensureFunds, payWithCertificate, readBack, RunError, serverNow, testSol } from '@/lib/agent-policy-client';
import { ENDPOINTS, formatSol, RANGES, type Certificate, type Endpoint } from '@/lib/agent-policy-rules';
import { loadSdk, newAgent } from '@/lib/live-payment';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { Copy, Code } from '../Code';
import { TestNetworkNotice } from './TestNetworkNotice';
import { AgentTrace, IDLE_RUN, type Run } from './AgentTrace';
import css from './AgentTool.module.css';

const LIFETIMES = [{ label: '15m', ms: 900_000 }, { label: '1h', ms: 3_600_000 }, { label: '24h', ms: 86_400_000 }] as const;
/** The Mainnet lookups have fixed prices, so they can’t show a payment over the limit. */
const NAMES = (Object.keys(ENDPOINTS) as Endpoint[]).filter((name) => name.startsWith('edgenet/'));
const STEP = { maxPerRequest: 1_000_000, sessionCap: 5_000_000 };
const WITHIN = 2_000_000;

type Limits = { maxPerRequest: number; sessionCap: number; lifetimeMs: number; scope: Endpoint[] };
type Agent = { agent: TxV2Signer; address: string };
/** `ends` is on this computer’s clock. The certificate’s own times are on the server’s. */
type Signed = { certificate: Certificate; limits: Limits; ends: number };
const same = (a: Limits, b: Limits) => a.maxPerRequest === b.maxPerRequest && a.sessionCap === b.sessionCap && a.lifetimeMs === b.lifetimeMs && a.scope.join() === b.scope.join();
const short = (text: string, n = 8) => `${text.slice(0, n)}…${text.slice(-n)}`;
const explain = (caught: unknown) => (caught instanceof TypeError ? 'PQ402 couldn’t be reached. Check your connection and try again.' : caught instanceof Error ? caught.message : 'Something went wrong. Try again.');

export function AgentTool() {
  const id = useId();
  const [limits, setLimits] = useState<Limits>({ maxPerRequest: 5_000_000, sessionCap: 10_000_000, lifetimeMs: 3_600_000, scope: ['edgenet/blockhash', 'edgenet/epoch'] });
  const [target, setTarget] = useState<Endpoint>('edgenet/epoch');
  const [signed, setSigned] = useState<Signed | null>(null);
  const [agent, setAgent] = useState<Agent | null>(null);
  const [spent, setSpent] = useState(0);
  const [busy, setBusy] = useState<'' | 'sign' | 'fund' | 'run'>('');
  const [error, setError] = useState('');
  const [run, setRun] = useState<Run>(IDLE_RUN);
  const off = useTestNetwork().state !== 'up';
  const lock = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const trace = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const stale = signed !== null && !same(signed.limits, limits);
  const expired = useExpired(signed?.ends ?? null);
  const ready = signed !== null && !stale && !expired;
  const cap = signed?.limits.sessionCap ?? limits.sessionCap;
  const within = Math.min(WITHIN, limits.maxPerRequest);
  const over = limits.maxPerRequest * 2;

  // A session cap below the limit for one request would make that limit meaningless, so each slider moves the other when they meet.
  const setMax = (maxPerRequest: number) => setLimits((now) => ({ ...now, maxPerRequest, sessionCap: Math.max(now.sessionCap, Math.ceil(maxPerRequest / STEP.sessionCap) * STEP.sessionCap) }));
  const setCap = (sessionCap: number) => setLimits((now) => ({ ...now, sessionCap, maxPerRequest: Math.min(now.maxPerRequest, sessionCap) }));
  const toggle = (name: Endpoint) => setLimits((now) => {
    const scope = NAMES.filter((other) => (other === name) !== now.scope.includes(other));
    return scope.length ? { ...now, scope } : now;
  });

  async function sign() {
    if (lock.current || off) return;
    lock.current = true; setBusy('sign'); setError('');
    reveal(box.current, true);
    try {
      const [sdk, { issueCertificate }, now] = await Promise.all([loadSdk(), import('@/lib/agent-policy'), serverNow()]);
      const holder = agent ?? newAgent(sdk);
      const certificate = issueCertificate(holder.agent, limits, now);
      setAgent(holder); setSigned({ certificate, limits, ends: Date.now() + limits.lifetimeMs }); setSpent(0); setRun(IDLE_RUN);
      setBusy('fund');
      await ensureFunds(holder.address);
    } catch (caught) { setError(explain(caught)); recheckTestNetwork(); } finally { lock.current = false; setBusy(''); }
  }

  async function pay(kind: 'within' | 'over') {
    if (lock.current || off || !agent || !signed || !ready) return;
    lock.current = true; setBusy('run'); setError('');
    const order = { endpoint: target, amount: kind === 'within' ? within : over };
    const started = performance.now();
    setRun({ ...IDLE_RUN, ...order, phase: 'asking' });
    reveal(window.innerWidth < 800 ? trace.current : box.current, window.innerWidth >= 800);
    try {
      const funds = ensureFunds(agent.address);
      funds.catch(() => undefined);
      const required = await askPrice(order);
      const askMs = performance.now() - started;
      setRun((now) => ({ ...now, askMs }));
      const before = await funds;
      setRun((now) => ({ ...now, phase: 'paying', before }));
      const reply = await payWithCertificate(order, required, agent.agent, signed.certificate, undefined, (_, transaction) => setRun((now) => ({ ...now, transaction })));
      if (reply.session) setSpent(Number(reply.session.spent));
      setRun((now) => ({ ...now, phase: reply.outcome.kind, reply, checks: reply.checks }));
      const back = await readBack(agent.address, reply.outcome.transaction);
      setRun((now) => ({ ...now, back }));
    } catch (caught) {
      if (caught instanceof RunError && caught.session) setSpent(Number(caught.session.spent));
      setRun((now) => ({ ...now, phase: 'failed', error: explain(caught), checks: (caught instanceof RunError && caught.checks) || now.checks, transaction: caught instanceof RunError && caught.outcome === 'unknown' ? now.transaction : null }));
      recheckTestNetwork();
    } finally { lock.current = false; setBusy(''); }
  }

  const left = Math.max(0, cap - spent);
  const status = busy === 'sign' ? 'Creating the owner’s key and signing.' : busy === 'fund' ? 'Signed. Getting 1 test SOL for the agent.'
    : stale ? 'Limits changed. Sign again to use them.'
      : signed ? <>{expired ? 'Expired at' : 'Signed. Expires at'} <Clock at={signed.certificate.fields.expiresAt} />.{expired && ' Sign again to keep paying.'}</> : 'Not signed yet.';
  const blockedRun = !ready || off || busy !== '';

  return (
    <div className={css.wrap}>
      <TestNetworkNotice />
      <div ref={box} className={css.box}>
        <div className={css.controls}>
          <div className={css.head}><h2 className="subtitle">Set the agent’s budget</h2><span>Solana test network · Test SOL</span></div>

          <div className={css.two}>
            <Slider id={`${id}max`} label="Limit per payment" value={limits.maxPerRequest} range={RANGES.maxPerRequest} step={STEP.maxPerRequest} onChange={setMax} locked={busy !== ''} />
            <Slider id={`${id}cap`} label="Total budget" value={limits.sessionCap} range={RANGES.sessionCap} step={STEP.sessionCap} onChange={setCap} locked={busy !== ''} />
          </div>

          <div className={css.choicesRow}>
            <fieldset className={css.choices}>
              <legend>Expires after</legend>
              {LIFETIMES.map(({ label, ms }) => (
                <label key={label}><input type="radio" name={`${id}life`} checked={limits.lifetimeMs === ms} aria-disabled={busy !== ''} onChange={() => busy === '' && setLimits((now) => ({ ...now, lifetimeMs: ms }))} /><span>{label}</span></label>
              ))}
            </fieldset>
            <fieldset className={css.choices}>
              <legend>Allowed APIs</legend>
              {NAMES.map((name) => (
                <label key={name} title={ENDPOINTS[name].about}><input type="checkbox" checked={limits.scope.includes(name)} aria-disabled={busy !== ''} onChange={() => busy === '' && toggle(name)} /><span><Tick />{ENDPOINTS[name].label}</span></label>
              ))}
            </fieldset>
          </div>

          <div className={css.sign} data-stale={stale || expired || undefined}>
            <button type="button" className={css.button} data-quiet={ready || undefined} aria-disabled={busy !== '' || off} onClick={() => void sign()} onPointerEnter={warm} onFocus={warm}>
              {stale ? 'Sign new limits' : signed ? 'Sign again' : 'Sign the budget'}
            </button>
            <p id={`${id}status`} role="status" data-state={stale || expired ? 'stale' : signed ? 'signed' : 'none'}>{status}</p>
          </div>

          <dl className={css.keys} data-stale={stale || undefined}>
            <div><dt>Owner, ML-DSA-65</dt><dd>{signed ? short(signed.certificate.fields.ownerPublicKey) : <i />}</dd></div>
            <div><dt>Agent, ML-DSA-44</dt><dd>{agent ? short(agent.address) : <i />}</dd></div>
            <div>
              <dt>Certificate</dt><dd>{signed ? short(signed.certificate.id) : <i />}</dd>
              <dd className={css.keyActions}>{signed && <><button type="button" onClick={() => dialog.current?.showModal()}>View</button><Copy text={JSON.stringify(signed.certificate, null, 2)} what="certificate" /></>}</dd>
            </div>
          </dl>

          <div className={css.budget}>
            <p><span>Budget left</span><b>{signed ? `${formatSol(left)} of ${testSol(cap)}` : 'Starts when you sign'}</b></p>
            <div className={css.bar} role="meter" aria-label="Budget left" aria-valuemin={0} aria-valuemax={cap / 1e9} aria-valuenow={signed ? left / 1e9 : 0} aria-valuetext={signed ? `${formatSol(left)} of ${testSol(cap)} left` : 'Not signed yet'}>
              <span style={{ transform: `scaleX(${signed ? left / cap : 0})` }} />
            </div>
          </div>

          <div className={css.act}>
            <fieldset className={css.choices}>
              <legend>API to call</legend>
              {NAMES.map((name) => (
                <label key={name} title={ENDPOINTS[name].about}><input type="radio" name={`${id}target`} checked={target === name} aria-disabled={busy !== ''} onChange={() => busy === '' && setTarget(name)} /><span>{ENDPOINTS[name].label}{!limits.scope.includes(name) && <em>not allowed</em>}</span></label>
              ))}
            </fieldset>
            <div className={css.runs}>
              <button type="button" className={css.button} aria-disabled={blockedRun} aria-describedby={`${id}status`} onClick={() => void pay('within')}><span>Pay within the limit</span><b>{formatSol(within)}</b></button>
              <button type="button" className={css.button} data-over aria-disabled={blockedRun} aria-describedby={`${id}status`} onClick={() => void pay('over')}><span>Pay over the limit</span><b>{formatSol(over)}</b></button>
            </div>
          </div>
          {error && <p className={css.error} role="alert">{error}</p>}
        </div>
        <div ref={trace} className={css.trace}><AgentTrace run={run} ready={ready} /></div>
      </div>

      <p className={css.note}>
        PQ402’s facilitator enforces the budget. It checks the certificate signed by the owner before it co-signs, and a payment it refuses can’t settle through any other PQ402 endpoint. The limit isn’t enforced on-chain, so it doesn’t cover a new payment that the agent’s key signs and sends without the certificate.
        {' '}Both keys are created in this tab. The owner’s secret key signs one certificate and is then erased. Closing the tab erases the agent’s key.
      </p>

      <dialog ref={dialog} className={css.dialog} aria-labelledby={`${id}title`} data-lenis-prevent onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <div>
          <div className={css.dialogHead}><h2 id={`${id}title`} className="subtitle">Signed spending limit</h2><button type="button" className={css.button} data-quiet onClick={() => dialog.current?.close()}>Close</button></div>
          <p>The owner’s ML-DSA-65 signature covers every value in <code>fields</code>, as canonical JSON. Amounts are in lamports. The <code>id</code> is the BLAKE3 hash of the signed bytes.</p>
          {signed && <Code label="certificate.json" wrap>{JSON.stringify(signed.certificate, null, 2)}</Code>}
        </div>
      </dialog>
    </div>
  );
}

const warm = () => { loadSdk().catch(() => {}); };

/** Brings the tool on screen once, when a run starts, so nothing scrolls during it. */
function reveal(el: HTMLElement | null, whole: boolean) {
  const at = el?.getBoundingClientRect();
  if (!el || !at || (at.top >= 0 && (whole ? at.bottom : at.top + 320) <= window.innerHeight)) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ block: whole && at.height < window.innerHeight ? 'center' : 'start', behavior: reduced ? 'auto' : 'smooth' });
}

function Slider({ id, label, value, range, step, onChange, locked }: { id: string; label: string; value: number; range: { min: number; max: number }; step: number; onChange: (value: number) => void; locked: boolean }) {
  return (
    <div className={css.slider}>
      <label htmlFor={id}>{label}</label><output htmlFor={id}>{testSol(value)}</output>
      <input id={id} type="range" min={range.min} max={range.max} step={step} value={value} aria-valuetext={testSol(value)} aria-disabled={locked}
        style={{ '--at': `${((value - range.min) / (range.max - range.min)) * 100}%` } as React.CSSProperties} onChange={(e) => { if (!locked) onChange(Number(e.target.value)); }} />
    </div>
  );
}

/** True once the time has passed. Checked again when the tab comes back, because a sleeping computer stops timers. */
function useExpired(ends: number | null): boolean {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const check = () => setExpired(ends !== null && Date.now() >= ends);
    check();
    if (ends === null) return;
    const timer = setTimeout(check, Math.max(0, ends - Date.now()) + 50);
    document.addEventListener('visibilitychange', check);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', check); };
  }, [ends]);
  return expired;
}

function Clock({ at }: { at: string }) {
  const [text, setText] = useState('');
  useEffect(() => {
    const date = new Date(at);
    const today = date.toDateString() === new Date().toDateString();
    setText(date.toLocaleString([], { hour: '2-digit', minute: '2-digit', ...(!today && { weekday: 'short' }) }));
  }, [at]);
  return <time dateTime={at}>{text}</time>;
}
const Tick = () => <svg viewBox="0 0 12 12" aria-hidden><path d="M1.5 6.5 4.5 9.5 10.5 2.5" /></svg>;
