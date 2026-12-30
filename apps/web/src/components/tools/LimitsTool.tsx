'use client';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { createLimitsAgent, MAX_PAID, type LimitsAgent, type LimitsState, type Row } from '@/lib/limits-client';
import { codeParts, codeText, DEFAULTS, ITEM, LAST_END, MAX_FREEZE, type RuleId, type Rules, type RuleValues } from '@/lib/limits-rules';
import { formatSol } from '@/lib/paid-endpoints';
import { pressGuard } from '@/lib/press-guard';
import { transactionPath } from '@/lib/receipt-link';
import { getLenis } from '@/lib/scroll';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { Copy } from '../Code';
import { Mark, type State } from './AgentTrace';
import { TestNetworkNotice } from './TestNetworkNotice';
import tool from './AgentTool.module.css';
import css from './Limits.module.css';
import { ByNetwork } from '../site/ByNetwork';

/** What the server renders. The end time needs this device's clock, so it comes after that. */
const FIRST: LimitsState = { rules: { ...DEFAULTS, ends: '' }, errors: {}, values: null, rows: [], status: null, script: null, notice: '', busy: null, stopping: false, end: null, problem: '' };

export function LimitsTool() {
  const [state, setState] = useState<LimitsState>(FIRST);
  const agent = useRef<LimitsAgent | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const network = useTestNetwork().state;
  useEffect(() => {
    agent.current = createLimitsAgent(setState);
    agent.current.load();
  }, []);
  const { end } = state;
  useEffect(() => { if (end === 'failed' || end === 'unknown') recheckTestNetwork(); }, [end]);

  return (
    <div className={tool.wrap}>
      <TestNetworkNotice>You can still set your rules here and copy the code. To test it without the network, use the <a href="/docs/local">local simulator</a>.</TestNetworkNotice>
      <LimitsView
        state={state} off={network !== 'up'} box={box}
        actions={{
          setRules: (rules) => agent.current?.setRules(rules), run: () => { reveal(box.current); void agent.current?.run(); }, stop: () => void agent.current?.stop(),
          resume: () => void agent.current?.resume(), retry: () => agent.current?.retry(), reset: () => agent.current?.reset(), warm: () => agent.current?.warm(),
        }}
      />
      <p className={tool.note}>Your rules run in the agent’s own program, and the blockchain doesn’t enforce them. Someone who takes the wallet key can ignore them. A day is any 24 hours. <ByNetwork up="Here that program is a script in this tab. It pays PQ402’s own API from a temporary wallet with free test SOL." ended={null} /></p>
    </div>
  );
}

/** Brings the whole tool into view when a run starts and part of it is out of sight. */
function reveal(box: HTMLElement | null) {
  const run = box?.querySelector<HTMLElement>('[data-run]');
  if (!box || !run) return;
  // On a phone the buttons stay in view above the run.
  const target = window.matchMedia('(max-width: 799px)').matches ? box.querySelector<HTMLElement>('[data-controls]')! : box;
  // Clear of the floating navigation, as links are.
  const clear = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
  if (target.getBoundingClientRect().top >= clear - 1 && run.getBoundingClientRect().bottom <= window.innerHeight) return;
  const lenis = getLenis();
  if (lenis) lenis.scrollTo(target); else target.scrollIntoView();
}

type Actions = { setRules(rules: Rules): void; run(): void; stop(): void; resume(): void; retry(): void; reset(): void; warm(): void };
const AMOUNTS: [RuleId, string][] = [['perPayment', 'One payment'], ['perSeller', 'One seller a day'], ['perDay', 'Everyone a day']];

export function LimitsView({ state, off, box, actions }: { state: LimitsState; off: boolean; box?: RefObject<HTMLDivElement | null>; actions: Actions }) {
  const id = useId();
  const { rules, errors, status, busy, stopping, script } = state;
  const held = status?.state === 'stopped' || status?.state === 'frozen';
  const invalid = Object.keys(errors).length > 0;
  const last = state.rows.at(-1), hit = last?.rule && status?.state !== 'stopped' ? FIELD_OF[last.rule] : undefined;
  const field = (name: RuleId) => ({
    id: id + name, value: rules[name], readOnly: Boolean(busy), 'aria-invalid': errors[name] ? true : undefined, 'aria-describedby': errors[name] ? `${id}${name}-error` : undefined,
    onChange: (event: { target: { value: string } }) => actions.setRules({ ...rules, [name]: event.target.value }),
  });
  const problem = (name: RuleId) => errors[name] && <p id={`${id}${name}-error`} className={css.wrong}>{errors[name]}</p>;
  const blockedNow = Boolean(busy) || (held ? false : script ? script === 'trying' : off || invalid || !status);
  const label = busy ? 'Agent is buying' : held ? 'Resume' : script ? 'Try again' : 'Let the agent buy';
  const [guard] = useState(() => pressGuard());
  useEffect(() => guard.shows(label), [guard, label]);
  const press = () => { if (guard.allows() && !blockedNow) (held ? actions.resume : script ? actions.retry : actions.run)(); };

  return (
    <div className={css.box} ref={box}>
      <div className={css.yours}>
        <section className={css.rules} aria-labelledby={`${id}rules`}>
          <h2 id={`${id}rules`} className="subtitle">Your rules</h2>
          <fieldset>
            <legend>Spend at most, in test SOL</legend>
            {AMOUNTS.map(([name, label]) => (
              <div key={name} className={css.field} data-hit={hit === name || undefined}><label htmlFor={id + name}>{label}</label><input {...field(name)} type="text" inputMode="decimal" autoComplete="off" spellCheck={false} />{problem(name)}</div>
            ))}
          </fieldset>
          <fieldset>
            <legend>Then stop</legend>
            <div className={css.field} data-wide data-hit={hit === 'ends' || undefined}><label htmlFor={`${id}ends`}>End time</label><input {...field('ends')} type="datetime-local" max={LAST_END} />{problem('ends')}</div>
            <div className={css.field}><label htmlFor={`${id}freezeAfter`}>Blocks before a freeze</label><input {...field('freezeAfter')} type="number" inputMode="numeric" min={1} max={MAX_FREEZE} step={1} />{problem('freezeAfter')}</div>
          </fieldset>
        </section>
        <section className={css.controls} aria-labelledby={`${id}controls`} data-controls>
          <h2 id={`${id}controls`} className="sr-only">Your controls</h2>
          <div>
            <button type="button" className={tool.button} aria-disabled={blockedNow} aria-describedby={`${id}who`} onPointerEnter={actions.warm} onFocus={actions.warm} onClick={press} onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }}>
              {label}
            </button>
            <button type="button" className={tool.button} data-over aria-disabled={held || stopping || !status} onClick={() => { if (!held && !stopping && status) actions.stop(); }}>Stop</button>
          </div>
          <p id={`${id}who`}>{held ? 'Only you can resume. The agent can’t.' : 'Stop works at any time.'}</p>
          {state.notice && <p role="alert" className={css.wrong}>{state.notice}</p>}
        </section>
      </div>
      <Run id={id} state={state} off={off} reset={actions.reset} />
      <CodePanel id={id} values={state.values} />
    </div>
  );
}

const MARKS: Record<Row['state'], State> = { asking: 'working', paying: 'working', paid: 'pass', blocked: 'fail', unknown: 'idle', failed: 'fail' };
const MARK_WORDS: Record<Row['state'], string> = { asking: 'Asking for the price', paying: 'Paying', paid: 'Paid', blocked: 'Blocked', unknown: 'Not confirmed', failed: 'Not paid' };
const RULES: Record<NonNullable<Row['rule']>, string> = {
  over_call_limit: 'your payment limit', over_seller_limit: 'your seller limit', over_day_limit: 'your daily limit', over_budget: 'the total budget', policy_expired: 'your end time', policy_stopped: 'your stop', policy_frozen: 'the freeze', policy_unavailable: 'the policy',
};
/** The field that a refusal came from, marked while that is the latest thing that happened. */
const FIELD_OF: Partial<Record<NonNullable<Row['rule']>, RuleId>> = { over_call_limit: 'perPayment', over_seller_limit: 'perSeller', over_day_limit: 'perDay', policy_expired: 'ends' };
const NAMES = { active: 'Active', stopped: 'Stopped', frozen: 'Frozen', expired: 'Ended', unavailable: 'Not readable' } as const;

function Run({ id, state, off, reset }: { id: string; state: LimitsState; off: boolean; reset(): void }) {
  const { rows, status, busy, script } = state;
  const list = useRef<HTMLOListElement>(null);
  const last = rows.at(-1);
  useEffect(() => { const el = list.current; if (el) el.scrollTop = el.scrollHeight; }, [last?.id, last?.state]);
  const { title, text, tone } = verdict(state, off);
  // The button goes away with the purchases, so the focus moves to their list, where a second press does nothing.
  const startOver = () => { if (busy) return; list.current?.focus({ preventScroll: true }); reset(); };
  return (
    <section className={css.run} aria-labelledby={`${id}run`} data-run data-state={status?.state ?? 'active'}>
      <div className={css.head}><h2 id={`${id}run`} className="subtitle">The agent</h2><span>Solana test network · Test SOL</span></div>
      <dl className={css.meters}>
        <Meter label="This seller today" limit={status?.seller} />
        <Meter label="Everyone today" limit={status?.day} />
        <div><dt>Blocked in a row</dt><dd>{status ? `${status.blocked} of ${status.freezeAfter}` : <i />}</dd><Pips filled={status?.blocked ?? 0} of={status?.freezeAfter ?? 3} /></div>
      </dl>
      {/* Focusable so a keyboard can scroll it. */}
      <ol ref={list} className={css.rows} tabIndex={0} aria-label="Purchases" data-lenis-prevent={rows.length > 4 || undefined}>
        {rows.map((row) => <Purchase key={row.id} row={row} />)}
        {rows.length === 0 && [1, 2, 3, 4].map((n) => <li key={n} aria-hidden data-empty><b /><i /></li>)}
      </ol>
      <div className={css.verdict} role="status" data-tone={tone}><strong>{title}</strong><span>{text}</span></div>
      <p className={css.foot}><span>Policy: {status ? NAMES[status.state] : script === 'failed' ? 'Not loaded' : 'Loading'}</span>{(rows.length > 0 || status?.state === 'unavailable') && <button type="button" aria-disabled={Boolean(busy)} onClick={startOver}>Start over</button>}</p>
    </section>
  );
}

function Meter({ label, limit }: { label: string; limit?: { used: string; limit: string } }) {
  // A share for the bar only. The amounts in the text are exact.
  const share = !limit ? 0 : BigInt(limit.limit) === 0n ? 1 : Math.min(1, Number(limit.used) / Number(limit.limit));
  return <div><dt>{label}</dt><dd>{limit ? `${formatSol(limit.used)} of ${formatSol(limit.limit)}` : <i />}</dd><span className={css.bar} aria-hidden><span style={{ transform: `scaleX(${share})` }} /></span></div>;
}
const Pips = ({ filled, of }: { filled: number; of: number }) => <span className={css.pips} aria-hidden>{Array.from({ length: of }, (_, i) => <span key={i} data-on={i < filled || undefined} />)}</span>;

function Purchase({ row }: { row: Row }) {
  const away = <span className="sr-only"> of purchase {row.id} (opens a new tab)</span>;
  return (
    <li data-state={row.state}>
      <Mark state={MARKS[row.state]} label={MARK_WORDS[row.state]} />
      <div>
        <p><strong>{ITEM.name}</strong><span>{formatSol(row.lamports)}</span></p>
        <p>{row.rule ? <><b>Blocked by {RULES[row.rule]}.</b> {row.text}</> : row.text || (row.state === 'paying' ? 'Your rules allow it. Settling the payment.' : 'Asking for the price.')}</p>
        {row.transaction && <p className={css.links}><a href={transactionPath(row.transaction)} target="_blank" rel="noopener">Transaction{away}</a>{row.receipt && <a href={row.receipt} target="_blank" rel="noopener">Receipt{away}</a>}</p>}
      </div>
    </li>
  );
}

/** The one line that says what is going on. Screen readers hear it as it changes. `off` is a test network that is gone, so no run can start. */
export function verdict({ status, script, busy, stopping, rows, end, problem, errors }: LimitsState, off = false): { title: string; text: string; tone: 'quiet' | 'paid' | 'blocked' | 'held' } {
  const last = rows.at(-1);
  if (busy === 'funding' && !stopping) return { title: 'Getting test SOL', text: 'The agent has a new wallet, so it needs some first.', tone: 'quiet' };
  if (busy && last?.state === 'paying') return { title: `Paying ${formatSol(last.lamports)} test SOL`, text: stopping ? 'This payment had already left. Nothing comes after it.' : 'Your rules allow it.', tone: 'quiet' };
  if (stopping && busy) return { title: 'Stopping', text: 'Nothing new leaves.', tone: 'held' };
  if (status?.state === 'stopped') return { title: 'You stopped the agent', text: 'Nothing leaves until you resume.', tone: 'held' };
  if (status?.state === 'frozen') return { title: `Frozen after ${status.blocked} blocked ${status.blocked === 1 ? 'payment' : 'payments'}`, text: 'Nothing leaves until you resume. What was spent today still counts.', tone: 'held' };
  if (status?.state === 'unavailable') return { title: 'The saved rules can’t be read', text: 'The agent pays nothing. Start over clears them, and also a stop or a freeze.', tone: 'held' };
  if (busy && last?.state === 'blocked') return { title: `Blocked by ${RULES[last.rule!]}`, text: `${last.text} Nothing was paid.`, tone: 'blocked' };
  if (busy && last?.state === 'paid') return { title: `Paid ${formatSol(last.lamports)} test SOL`, text: 'It was within your rules.', tone: 'paid' };
  if (busy) return { title: 'Asking for the price', text: 'The agent wants a new snapshot of Solana.', tone: 'quiet' };
  if (script === 'trying') return { title: 'Loading', text: 'One moment.', tone: 'quiet' };
  if (script) return { title: 'Part of this page didn’t load', text: 'The agent can’t start. Try again.', tone: 'blocked' };
  if (status?.state === 'expired') return { title: 'The end time has passed', text: 'The agent can’t pay any more. Choose a later time to go on.', tone: 'held' };
  if (Object.keys(errors).length) return { title: 'Check your rules', text: 'One of them needs another value.', tone: 'quiet' };
  if (end === 'unknown') return last?.state === 'paid' ? { title: 'The payment went through', text: last.text, tone: 'paid' } : { title: 'The payment isn’t confirmed', text: 'The agent doesn’t pay again until you say so.', tone: 'blocked' };
  // Before the endings that ask for another try.
  if (off) return { title: 'The agent can’t buy right now', text: 'It pays on the Solana test network, which isn’t available.', tone: 'quiet' };
  if (end === 'failed') return { title: 'The purchase didn’t work', text: problem || last?.text || '', tone: 'blocked' };
  if (end === 'bought') return { title: `${MAX_PAID} purchases, all within your rules`, text: 'Lower a limit and let the agent buy again.', tone: 'paid' };
  const spent = status && [status.seller, status.day].some(({ used, limit }) => BigInt(used) > 0n && BigInt(used) + ITEM.lamports > BigInt(limit));
  if (spent) return { title: 'Today’s limit is used up', text: 'Raise it, or the next payment is blocked.', tone: 'quiet' };
  return { title: 'Ready', text: `The agent buys Solana snapshots at ${formatSol(ITEM.lamports)} test SOL each.`, tone: 'quiet' };
}

function CodePanel({ id, values }: { id: string; values: RuleValues | null }) {
  const parts = values && codeParts(values);
  return (
    <section className={css.code} aria-labelledby={`${id}code`}>
      <div className={css.head}><h2 id={`${id}code`} className="subtitle">The same rules in code</h2>{parts && <Copy text={codeText(parts)} what="the code" />}</div>
      <pre tabIndex={0} role="group" aria-label="Code" data-lenis-prevent><code>{parts?.map((part, i) => (typeof part === 'string' ? part : <mark key={i}>{part.text}</mark>))}</code></pre>
    </section>
  );
}
