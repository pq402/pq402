'use client';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type Dispatch, type FormEvent, type KeyboardEvent, type ReactNode, type SetStateAction } from 'react';
import { createChatEngine } from '@/lib/agent-chat-client';
import { auditPreset, LOW_BUDGET, PRESETS } from '@/lib/agent-chat-presets';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { CHAT_LIMITS, MAINNET_TOOLS, TOOLS, type Budget, type ChatEngine, type ChatState, type Entry, type MainnetStage, type Payment, type Preset } from '@/lib/agent-chat-rules';
import { formatSol } from '@/lib/agent-policy-rules';
import { isEarlier, money, PaymentCard, PaymentLine, PaymentRail } from './AgentChatPayments';
import { useNetworkEnded } from '../site/ByNetwork';
import { AgentWallet } from './AgentWallet';
import { BuildThis } from './BuildThis';
import css from './AgentChat.module.css';

const PER_PAYMENT = [1_000_000, 2_000_000, 5_000_000];
const TOTAL = [10_000_000, 25_000_000, 50_000_000];
const BUSY: Record<NonNullable<ChatState['busy']>, string> = {
  signing: 'Signing your post-quantum budget, ML-DSA-65', funding: 'Getting test SOL for the agent', thinking: 'Working on an answer', paying: 'Paying',
};
/** The same moment of a Mainnet payment as on its card, next to the conversation. */
const STAGE: Record<MainnetStage, string> = {
  price: 'Asking for the price', authorizing: 'Signing your post-quantum authorization, ML-DSA-65', approving: 'Approve the payment in your wallet',
  settling: 'Waiting for Mainnet to finalize', receipt: 'Checking the post-quantum receipt, ML-DSA-65',
};
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Costs more than LOW_BUDGET allows, so the refusal is the server's own. */
const COSTLY = PRESETS.find((preset) => TOOLS[preset.name].lamports > LOW_BUDGET.maxPerRequest)!;
const OVER: Preset = { ...COSTLY, id: 'refused', label: `${COSTLY.label}, on a separate budget limited to ${formatSol(LOW_BUDGET.maxPerRequest)} test SOL per payment` };

/** A budget, an agent and its payments. `compact` is the panel on the home page. */
export function AgentChat({ compact }: { compact?: boolean }) {
  const [engine] = useState(createChatEngine);
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);
  useEffect(() => { engine.start(); }, [engine]);
  // Until Mainnet has answered, the code for it is the only one that can still work once test SOL is over.
  const ended = useNetworkEnded(), network = ended && state.mainnet === null ? 'mainnet' : state.network;
  return <AgentChatView state={state} engine={engine} compact={compact} build={(payment) => <BuildThis asset={state.asset} payment={payment} network={network} compact={compact} />} />;
}

type ViewProps = { state: ChatState; engine: Omit<ChatEngine, 'getState' | 'subscribe' | 'start'>; compact?: boolean; build?: (payment?: Payment) => ReactNode };
export function AgentChatView({ state, engine, compact, build }: ViewProps) {
  const id = useId();
  const log = useRef<HTMLDivElement>(null);
  const { budget, certificate, entries, busy, network, mainnet, asset } = state;
  // Used up for today, it is the page without a model, which still has every task.
  const chat = state.chat && !state.usedUp;
  const real = network === 'mainnet', known = mainnet !== null;
  // A task on the test network waits until the network answers. Mainnet doesn't depend on it.
  const testNetwork = useTestNetwork().state, testUp = testNetwork === 'up';
  const paused = !testUp && known && !real;
  const still = busy !== null || paused;
  /** Nothing can pay here: test SOL is over, and Mainnet isn't chosen or isn't available. A run that had started still finishes. */
  const over = testNetwork === 'ended' && known && !real && busy === null;
  const bare = over && entries.length === 0;
  const Heading = compact ? 'h3' : 'h2';
  const newest = entries.filter((entry) => entry.kind === 'payment').at(-1);
  const locked = certificate !== null || busy !== null;
  // A payment brought back from before a reload is not a conversation yet.
  const started = locked || entries.some((entry) => entry.kind === 'user');
  // Until a payment starts, a visitor without a wallet can still pick the free try.
  const paidFor = entries.slice(entries.findIndex((entry) => entry.kind === 'user') + 1).some((entry) => entry.kind === 'payment') && entries.some((entry) => entry.kind === 'user');
  const stage = newest?.kind === 'payment' && newest.payment.state === 'paying' ? newest.payment.stage : undefined;

  // The newest entry comes into view: inside the log on wide screens, on the page on phones.
  // There a new payment goes to the top once, and then its answer does, with the payment right under it.
  const shown = useRef('');
  // Kept here, because the free try takes the message out of the box again.
  const [draft, setDraft] = useState('');
  useEffect(() => {
    const el = log.current, last = el?.lastElementChild;
    if (!el || !last || !entries.length) return;
    const inside = getComputedStyle(el).overflowY === 'auto';
    if (inside) el.scrollTop = el.scrollHeight;
    // Without a wallet nothing runs, so the way on has to be in sight, clear of the bar at the top.
    const newestEntry = entries.at(-1);
    if (newestEntry?.kind === 'notice' && newestEntry.free) {
      const { top, bottom } = last.getBoundingClientRect();
      if (top < 90 || bottom > innerHeight - 16) last.scrollIntoView({ block: 'center' });
      return;
    }
    if (inside) return;
    // The page moves only for a run, and not for a payment brought back when it loads.
    if (!busy) return;
    const at = newest ? entries.indexOf(newest) : -1;
    if (newest && !entries.slice(at).some((entry) => entry.kind === 'user')) {
      // The words that follow a payment go above it, so the page goes to them.
      const next = entries.slice(at + 1).find((entry) => entry.kind !== 'payment') ?? newest;
      if (shown.current !== next.id) el.querySelector(`[data-entry='${next.id}']`)?.scrollIntoView({ block: 'start' });
      shown.current = next.id;
    } else last.scrollIntoView({ block: 'nearest' });
  }, [entries, busy, newest]);

  // Something went wrong on the test network, so ask whether it still answers.
  const last = entries.at(-1);
  const trouble = !real && !busy && (last?.kind === 'notice' || (newest?.kind === 'payment' && ['failed', 'unknown'].includes(newest.payment.state))) ? newest?.id ?? last?.id : undefined;
  useEffect(() => { if (trouble) recheckTestNetwork(); }, [trouble]);

  const run = (preset: Preset) => { if (!still) void engine.run(preset); };
  async function tryFree() {
    const asked = entries.filter((entry) => entry.kind === 'user').at(-1)?.text;
    const mine = draft.trim() === asked;
    if (mine) setDraft('');
    if (!(await engine.tryFree()) && mine && asked) setDraft((now) => now || asked);
  }
  const overLimit = () => { if (!still) void engine.run(OVER, LOW_BUDGET); };

  return (
    <div className={css.box} data-compact={compact || undefined} data-opening={!known || state.chat === null || undefined} data-over={bare || undefined}>
      <div className={css.talk}>
        <div className={css.head}>
          <Heading>{over ? 'Agent payments' : chat ? <>Talk to your <b className={css.pixel}>agent</b></> : 'Pick a task'}</Heading>
          {known && !bare && <span className={css.tag}>{real ? 'Mainnet' : 'Test SOL'}</span>}
          {started && <button type="button" className={css.quiet} onClick={() => engine.reset()}>Start over</button>}
        </div>

        {(!bare || mainnet) && <AgentWallet available={mainnet} network={network} onNetwork={engine.setNetwork} wallet={state.wallet} onWallet={engine.setWallet}
          assets={state.assets} asset={asset} onAsset={engine.setAsset} limit={state.limit} onLimit={engine.setLimit} locked={real ? busy !== null || paidFor : started} />}
        {known && !real && !over && (locked
          ? <p className={css.signed}>{certificate ? 'Signed budget' : 'Budget'}: up to <b>{formatSol(budget.maxPerRequest)}</b> per payment, <b>{formatSol(budget.cap)}</b> test SOL in total.</p>
          : <BudgetForm id={id} budget={budget} onChange={engine.setBudget} />)}

        {/* Always in the page, so a screen reader hears the first entry too. */}
        <div ref={log} className={css.log} role="log" aria-label="Conversation" aria-live="polite" tabIndex={entries.length ? 0 : undefined} data-lenis-prevent>
          {bare ? <Over mainnet={mainnet === true} /> : entries.length === 0 && <p className={css.empty}>{real
            ? chat ? 'Ask about a wallet or about Solana right now. The agent buys the data it needs, and you approve each payment in your wallet.'
              : 'Each task buys live data over HTTP 402. You approve the payment in your wallet, and PQ402 signs a receipt.'
            : chat ? 'Ask about a wallet or about Solana right now. The agent buys the data it needs, inside your budget.'
            : 'Each task buys live data over HTTP 402, inside your budget, and brings back a signed receipt.'}</p>}
          {answerFirst(entries).map((entry) => <LogEntry key={entry.id} entry={entry} newest={entry.id === newest?.id} earlier={isEarlier(entries, entry.id)} build={build} busy={busy !== null} onResume={(paymentId) => void engine.resume(paymentId)}
            onFree={real && testUp && !busy && !state.wallet && entry === entries.at(-1) ? () => void tryFree() : undefined} />)}
        </div>
        <p className={css.busy} role="status">{busy && <><i aria-hidden />{busy === 'paying' && stage ? STAGE[stage] : BUSY[busy]}</>}</p>

        {!bare && <div className={css.ask}>
          {state.unanswered && <button type="button" className={`${css.send} ${css.get}`} aria-disabled={busy !== null} onClick={() => { if (!busy) void engine.getAnswer(); }}>Get the answer</button>}
          {over ? <Over mainnet={mainnet === true} /> : <><ul className={css.tasks} aria-label={chat ? 'Suggested tasks' : 'Tasks'}>
            {PRESETS.map((preset) => (
              <li key={preset.id}><button type="button" aria-disabled={still} onClick={() => run(preset)}><span>{preset.label}</span>{known && <b>{real ? money(MAINNET_TOOLS[preset.name].price[asset], asset) : formatSol(TOOLS[preset.name].lamports)}</b>}</button></li>
            ))}
            {known && !real && <li><button type="button" data-over aria-disabled={still} onClick={overLimit}><span>See a payment refused</span><b>{formatSol(LOW_BUDGET.maxPerRequest)} limit</b></button></li>}
          </ul>
          <AddressForm id={id} busy={still} onRun={run} />
          {chat && <Composer id={id} busy={still} waiting={state.unanswered} left={state.messagesLeft} text={draft} setText={setDraft} onSend={engine.send} />}
          {state.chat && state.usedUp && <p className={css.used} role="status">The chat is used up until midnight UTC. The tasks still work.</p>}
          </>}
          <p className={css.note}>{chat && 'Messages are processed by Anthropic’s Claude, so don’t share secrets. '}{real ? 'The authorization key stays in this tab. Your wallet holds the money.' : 'The agent’s keys stay in this tab.'}</p>
        </div>}
      </div>
      {!bare && <PaymentRail state={state} heading={Heading} build={build} onResume={(paymentId) => void engine.resume(paymentId)} />}
    </div>
  );
}

/** In place of the budget and the tasks when nothing can pay for them. */
function Over({ mainnet }: { mainnet: boolean }) {
  return (
    <div className={css.over}>
      <p>{mainnet ? 'Payments with test SOL have ended. To give the agent a task, pay from your own wallet on Mainnet.' : 'The agent can’t pay for a task right now. Test SOL has ended, and payments from a Mainnet wallet aren’t available at the moment.'}</p>
      <p><a href="/proof">Check a saved payment</a><a href="/docs/agents">Build your own agent</a></p>
    </div>
  );
}

const BY = { model: 'Agent', preset: 'Preset task, no AI', data: 'Purchased data, no AI' };
/** In each turn the words come before the payments they rest on, which are long on a phone. */
export function answerFirst(entries: Entry[]): Entry[] {
  const turns: Entry[][] = [[]];
  for (const entry of entries) { if (entry.kind === 'user') turns.push([]); turns.at(-1)!.push(entry); }
  return turns.flatMap((turn) => [...turn.filter(({ kind }) => kind !== 'payment'), ...turn.filter(({ kind }) => kind === 'payment')]);
}
type LogEntryProps = { entry: Entry; newest: boolean; earlier: boolean; build?: (payment?: Payment) => ReactNode; busy: boolean; onResume: (paymentId: string) => void; onFree?: () => void };
function LogEntry({ entry, newest, earlier, build, busy, onResume, onFree }: LogEntryProps) {
  if (entry.kind === 'payment') return <div className={css.paid} data-entry={entry.id}><PaymentLine payment={entry.payment} /><PaymentCard payment={entry.payment} newest={newest} build={newest && build?.(entry.payment)} busy={busy} earlier={earlier} onResume={() => onResume(entry.id)} /></div>;
  if (entry.kind === 'notice') return (
    <div className={css.notice} data-entry={entry.id}>
      <p>{entry.text}</p>
      {entry.free && onFree && <button type="button" className={css.send} onClick={onFree}>Try it free with test SOL</button>}
    </div>
  );
  if (entry.kind === 'user') return <div className={css.user}><p><span className="sr-only">You: </span>{entry.text}</p></div>;
  return <div className={css.agent} data-entry={entry.id}><small>{BY[entry.by]}</small><p>{entry.text}</p></div>;
}

function BudgetForm({ id, budget, onChange }: { id: string; budget: Budget; onChange: (budget: Budget) => void }) {
  return (
    <div className={css.budget}>
      <Choice name={`${id}max`} legend="Limit per payment, test SOL" value={budget.maxPerRequest} options={PER_PAYMENT} onChange={(maxPerRequest) => onChange({ ...budget, maxPerRequest })} />
      <Choice name={`${id}cap`} legend="Total budget, test SOL" value={budget.cap} options={TOTAL} onChange={(cap) => onChange({ ...budget, cap })} />
    </div>
  );
}

function Choice({ name, legend, value, options, onChange }: { name: string; legend: string; value: number; options: number[]; onChange: (value: number) => void }) {
  const all = options.includes(value) ? options : [...options, value].sort((a, b) => a - b);
  return (
    <fieldset>
      <legend>{legend}</legend>
      {all.map((option) => (
        <label key={option}><input type="radio" name={name} checked={option === value} onChange={() => onChange(option)} /><span>{formatSol(option)}<span className="sr-only"> test SOL</span></span></label>
      ))}
    </fieldset>
  );
}

function AddressForm({ id, busy, onRun }: { id: string; busy: boolean; onRun: (preset: Preset) => void }) {
  const [address, setAddress] = useState('');
  const [wrong, setWrong] = useState(false);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const value = address.trim();
    if (!ADDRESS.test(value)) { setWrong(true); return; }
    onRun(auditPreset(value));
  }
  return (
    <form className={css.address} onSubmit={submit} noValidate>
      <label htmlFor={`${id}address`}>Audit any Solana wallet</label>
      <input id={`${id}address`} value={address} placeholder="Wallet address" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={60}
        aria-invalid={wrong || undefined} aria-describedby={wrong ? `${id}wrong` : undefined} onChange={(e) => { setAddress(e.target.value); setWrong(false); }} />
      <button type="submit" className={css.quiet} aria-disabled={busy}>Audit</button>
      {wrong && <p id={`${id}wrong`} role="alert">Enter a Solana address, 32 to 44 characters.</p>}
    </form>
  );
}

function Composer({ id, busy, waiting, left, text, setText, onSend }: { id: string; busy: boolean; waiting: boolean; left: number; text: string; setText: Dispatch<SetStateAction<string>>; onSend: (text: string) => Promise<boolean> }) {
  const off = busy || waiting || left <= 0;
  async function send() {
    const value = text.trim();
    if (off || !value) return;
    setText('');
    // Back in the box, unless the visitor has started on something else.
    if (!(await onSend(value))) setText((now) => now || value);
  }
  function key(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  }
  return (
    <form className={css.composer} onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <label htmlFor={`${id}text`} className="sr-only">Message to the agent</label>
      <textarea id={`${id}text`} rows={1} value={text} maxLength={CHAT_LIMITS.text} placeholder={left > 0 ? 'Ask the agent' : 'Start over to ask more'} aria-describedby={`${id}left`} onChange={(e) => setText(e.target.value)} onKeyDown={key} />
      <button type="submit" className={css.send} aria-disabled={off || !text.trim()}>Send</button>
      <small id={`${id}left`}>{waiting ? 'Get the answer first, then ask more.' : left > 0 ? `${left} ${left === 1 ? 'message' : 'messages'} left` : 'No messages left in this conversation. Start over for a new one.'}</small>
    </form>
  );
}
