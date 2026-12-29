import type { TxV2Signer } from '@pq402xyz/sdk';
import {
  CHAT_LIMITS, CHAT_PATH, isToolName, MAINNET_TOOLS, MAINNET_TOTAL, TOOLS,
  type Budget, type ChatCall, type ChatEngine, type ChatError, type ChatReply, type ChatRequest, type ChatResult, type ChatState, type ChatStatus, type ConnectedWallet, type Entry, type MainnetAsset, type Payment, type Preset, type Signed,
} from './agent-chat-rules';
import { describePayment, LOW_BUDGET, trimData } from './agent-chat-presets';
import { mainnetStatus, payOnMainnet, pendingPayments, resumePayment, type MainnetOutcome, type MainnetProof } from './agent-mainnet-client';
import { askPrice, ensureFunds, payWithCertificate, RunError, serverNow } from './agent-policy-client';
import { formatSol, RANGES, type Certificate, type Endpoint, type Session } from './agent-policy-rules';
import { fetchInTime } from './in-time';
import { loadSdk, newAgent } from './live-payment';
import { formatAmount, MAINNET } from './pay-client';
import { receiptSigned } from './quantum-proof';

export { auditPreset, LOW_BUDGET, PRESETS } from './agent-chat-presets';

/**
 * Browser side of the agent chat. On the test network the agent's key and the owner's signature are made in the tab. On Mainnet the
 * tab makes an ML-DSA-65 key for each authorization, and the visitor's wallet moves the money. No key leaves the tab.
 */
const LIFETIME_MS = 3_600_000;
const SCOPE = Object.values(TOOLS).map(({ endpoint }) => endpoint as Endpoint).sort();
const DEFAULT_BUDGET: Budget = { cap: 10_000_000, maxPerRequest: 5_000_000 };
const OFFLINE = 'PQ402 couldn’t be reached. Check your connection and try again.';
const UNCONFIRMED = 'The payment was sent, but its result isn’t known. It may still settle, so its amount stays counted and it won’t be sent again.';
const REPEATED = 'An earlier payment for the same thing is unconfirmed and may still settle, so the agent didn’t pay again.';
const BAD_RECEIPT = 'The receipt didn’t verify for this payment, so don’t rely on it as proof.';

const CONNECT = 'Connect a wallet to pay on Solana Mainnet. Nothing was signed or paid.';
const WALLET_CHANGED = 'The wallet changed, so the agent stopped here. Nothing more was paid.';
const EARLIER = 'An earlier payment for the same thing isn’t confirmed yet, so nothing new was signed or paid. Check that one first.';
const OPEN = 'This payment was sent, but its result isn’t known. It may have gone through. Check it before you pay again.';
const OPEN_BEFORE = 'An earlier payment from this browser was sent, but its result isn’t known. It may have gone through. Check it before you pay again.';
/** Mainnet can take a while to finalize. Until then the page asks again about the same payment. */
const ASK_EVERY_MS = 5_000;
const ASK_FOR_MS = 90_000;

const STILL_BUSY = 'The chat is still busy. Get the answer in a few seconds. Nothing is paid again.';
/** How often the same results are sent before the visitor has to ask for the answer. */
const BUSY_TRIES = 4;

/** The visitor started over. Whatever was running stops here and changes nothing. */
class Cancelled extends Error {}
/** Something to tell the visitor. */
class Notice extends Error {}
class NoWallet extends Notice { constructor() { super(CONNECT); } }
class ChatFailure extends Notice { constructor(readonly code: string, message: string, readonly retryAfterSeconds?: number) { super(message); } }
const isBusy = (caught: unknown): caught is ChatFailure => caught instanceof ChatFailure && caught.code === 'chat_busy';

type Holder = { agent: TxV2Signer; address: string; certificate: Certificate; budget: Signed; ends: number; funded: boolean };

/** The lowest limit that covers every tool. */
const lowestLimit = (asset: MainnetAsset) => Math.max(...Object.values(MAINNET_TOOLS).map(({ price }) => price[asset]));
const purchaseOf = ({ name, input }: Pick<ChatCall, 'name' | 'input'>) => `${name} ${input.address ?? ''}`;
const mainnetPayment = (call: ChatCall, asset: MainnetAsset, amount: number = MAINNET_TOOLS[call.name].price[asset]) =>
  ({ call, network: 'mainnet', asset, amount, lamports: asset === 'SOL' ? amount : 0, state: 'price' }) satisfies Payment;
/** Ends early when the visitor starts over. */
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) return resolve();
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done);
});
/** How a Mainnet payment ended, for its card. */
function ended(outcome: MainnetOutcome): Partial<Payment> {
  const common = { stage: undefined, ...(outcome.signed.length && { signed: outcome.signed }) };
  if (outcome.kind === 'settled') return { ...common, state: 'settled', bought: outcome.bought, transaction: outcome.bought.transaction, reason: outcome.bought.receiptValid ? undefined : BAD_RECEIPT };
  // The proof of a refusal is an earlier payment's. A transaction that was never sent, or never landed, can't be looked up.
  const transaction = outcome.kind !== 'unknown' ? { transaction: undefined } : outcome.proof && { transaction: outcome.proof.transaction };
  return { ...common, state: outcome.kind, reason: outcome.reason, ...transaction };
}
/** The payer reports every ending itself. If it ever throws, the money may have moved. */
const lost = (proof?: MainnetProof) => (): MainnetOutcome => ({ kind: 'unknown', reason: OPEN, signed: [], ...(proof && { proof }) });

const isOpen = (outcome: MainnetOutcome) => outcome.kind === 'unknown' && outcome.proof !== undefined;

/** Where the agent is with one message. */
type Task = { turn: number; unsure: Set<string>; payments: Payment[] };
/** Results that the model hasn't answered. */
type Owed = Task & { results: ChatResult[] };
type Settings = Pick<ChatState, 'chat' | 'usedUp' | 'budget' | 'network' | 'mainnet' | 'wallet' | 'assets' | 'asset' | 'limit'>;
/** A sent payment without a known result. */
type Unresolved = { purchase: string; proof?: MainnetProof };
const fresh = ({ chat, usedUp, budget, network, mainnet, wallet, assets, asset, limit }: Settings): ChatState =>
  ({ chat, usedUp, unanswered: false, budget, network, mainnet, wallet, assets, asset, limit, session: null, certificate: null, agentAddress: null, entries: [], busy: null, messagesLeft: CHAT_LIMITS.messages });
const explain = (caught: unknown) => (caught instanceof TypeError ? OFFLINE : caught instanceof Error && caught.message ? caught.message : 'Something went wrong. Try again.');
const inRange = (value: number, { min, max }: { min: number; max: number }) => Number.isSafeInteger(value) && value >= min && value <= max;

/** Fields are read only after their types are known: the reply decides what gets paid. */
function readCalls(value: unknown): ChatCall[] {
  if (!Array.isArray(value) || value.length > CHAT_LIMITS.calls) throw new Notice('The agent’s answer couldn’t be read, so nothing was paid for it.');
  const seen = new Set<string>();
  return value.map((call: Partial<ChatCall> | null) => {
    const address = call?.input?.address;
    if (typeof call?.id !== 'string' || seen.has(call.id) || !isToolName(call.name) || (address !== undefined && typeof address !== 'string')) {
      throw new Notice('The agent’s answer couldn’t be read, so nothing was paid for it.');
    }
    seen.add(call.id);
    return { id: call.id, name: call.name, input: TOOLS[call.name].input ? { address } : {} };
  });
}

export function createChatEngine(): ChatEngine {
  let state = fresh({ chat: null, usedUp: false, budget: DEFAULT_BUDGET, network: 'test', mainnet: null, wallet: null, assets: [], asset: 'SOL', limit: lowestLimit('SOL') });
  let holder: Holder | null = null;
  let conversation: string | undefined;
  let owed: Owed | null = null;
  let serial = 0;
  let run = new AbortController();
  /** The run in progress. `busy` alone can be null for a moment between two steps. */
  let working: AbortSignal | null = null;
  /** The address that this Mainnet conversation pays from, once it has begun. */
  let payer: string | null = null;
  /** The visitor picked a network, so the default no longer applies. */
  let chosen = false;
  /** What the visitor asked for without a wallet. It can run again with test SOL. */
  let wanted: (() => Promise<boolean>) | null = null;
  /** A wallet given during a run. Undefined when there is none. */
  let nextWallet: ConnectedWallet | null | undefined;
  /** Stops the Mainnet payment in progress if it hasn't been sent. Afterwards it does nothing, because the payment has to be followed. */
  let stopUnsent = () => {};
  /** By entry. They outlive the conversation, because the money may have moved. */
  const unresolved = new Map<string, Unresolved>();
  /** What this conversation has spent or may have spent on Mainnet, by entry. */
  const spending = new Map<string, number>();
  const listeners = new Set<() => void>();

  const set = (change: Partial<ChatState>) => { state = { ...state, ...change }; for (const listener of [...listeners]) listener(); };
  const add = (entry: Entry) => set({ entries: [...state.entries, entry] });
  const paymentAt = (id: string) => { const entry = state.entries.find((one) => one.id === id); return entry?.kind === 'payment' ? entry.payment : undefined; };
  const update = (id: string, change: Partial<Payment>) =>
    set({ entries: state.entries.map((entry) => (entry.id === id && entry.kind === 'payment' ? { ...entry, payment: { ...entry.payment, ...change } } : entry)) });
  const nextId = () => `e${(serial += 1)}`;
  const notice = (text: string, free = false) => add({ id: nextId(), kind: 'notice', text, ...(free && { free }) });
  const during = async <T>(signal: AbortSignal, work: Promise<T>): Promise<T> => {
    const done = await work.catch((error: unknown) => { if (signal.aborted) throw new Cancelled(); throw error; });
    if (signal.aborted) throw new Cancelled();
    return done;
  };

  /** Keys and a signed budget, once for each conversation. */
  async function prepare(signal: AbortSignal): Promise<Holder> {
    if (holder && Date.now() >= holder.ends) throw new Notice('The agent’s budget has expired. Start over to sign a new one.');
    if (!holder) {
      set({ busy: 'signing' });
      const [sdk, { issueBudget }, now] = await during(signal, Promise.all([loadSdk(), import('./agent-policy'), serverNow()]));
      const { agent, address } = newAgent(sdk);
      const { maxPerRequest, cap: sessionCap } = state.budget;
      const { certificate, signed } = issueBudget(agent, { maxPerRequest, sessionCap, lifetimeMs: LIFETIME_MS, scope: SCOPE }, now);
      holder = { agent, address, certificate, budget: signed, ends: Date.now() + LIFETIME_MS, funded: false };
      set({ certificate, agentAddress: address });
    }
    if (!holder.funded) {
      set({ busy: 'funding' });
      const mine = holder;
      await during(signal, ensureFunds(mine.address));
      mine.funded = true;
    }
    return holder;
  }

  /** The owner's signature. Every payment under the certificate carries the same entry. */
  const budgetSigned = (own = holder): Pick<Payment, 'signed'> => (own ? { signed: [own.budget] } : {});

  /** A second budget for the same agent, for one payment. The conversation's own budget and what is left of it stay as they are. */
  async function lend(budget: Budget, signal: AbortSignal): Promise<Holder> {
    const mine = await prepare(signal);
    set({ busy: 'signing' });
    const [{ issueBudget }, now] = await during(signal, Promise.all([import('./agent-policy'), serverNow()]));
    const { certificate, signed } = issueBudget(mine.agent, { maxPerRequest: budget.maxPerRequest, sessionCap: budget.cap, lifetimeMs: LIFETIME_MS, scope: SCOPE }, now);
    return { ...mine, certificate, budget: signed };
  }
  /** One paid call, from the price to the receipt. It pays at most once and never throws for a payment that went wrong. */
  async function pay(call: ChatCall, signal: AbortSignal, own?: Holder): Promise<Payment> {
    const { endpoint, lamports } = TOOLS[call.name];
    const id = nextId();
    let payment: Payment = { call, lamports, state: 'price', ...budgetSigned(own) };
    const put = (change: Partial<Payment>) => {
      payment = { ...payment, ...change };
      set({ entries: state.entries.map((entry) => (entry.id === id ? { id, kind: 'payment', payment } : entry)) });
    };
    const sign = (signed: Signed, transaction: string) => put({ signed: [...(payment.signed ?? []), signed], transaction });
    set({ busy: 'paying', entries: [...state.entries, { id, kind: 'payment', payment }] });
    const order = { endpoint, amount: lamports, ...(call.input.address !== undefined && { input: { address: call.input.address } }) };
    const started = performance.now();
    const tally = (session: Session | undefined) => { if (!own) count(session); };

    let sdk: Awaited<ReturnType<typeof loadSdk>>, mine: Holder, required: Awaited<ReturnType<typeof askPrice>>;
    try {
      mine = own ?? await prepare(signal);
      set({ busy: 'paying' });
      sdk = await during(signal, loadSdk());
      required = await during(signal, askPrice(order));
      const terms = required.accepts?.find(({ network }) => network === sdk.NETWORK_EDGENET_PQ);
      if (!terms || terms.amount !== String(lamports)) {
        put({ state: 'refused', reason: `The API didn’t ask for the listed ${formatSol(lamports)} test SOL, so the agent signed nothing.` });
        return payment;
      }
    } catch (caught) {
      if (caught instanceof Cancelled) throw caught;
      put({ state: 'failed', reason: `${explain(caught)}${caught instanceof TypeError ? ' Nothing was paid.' : ''}` });
      return payment;
    }

    put({ state: 'paying' });
    try {
      const { outcome, session } = await during(signal, payWithCertificate(order, required, mine.agent, mine.certificate, signal, sign));
      tally(session);
      const ms = performance.now() - started;
      // This payment was new, so something on the way sent it twice, and the first one may have settled.
      if (outcome.kind === 'blocked' && outcome.code === 'payment_already_used') put({ state: 'unknown', reason: UNCONFIRMED, ms });
      else if (outcome.kind === 'blocked') put({ state: 'refused', reason: outcome.message, ms });
      else put({ state: 'settled', bought: outcome, ms, signed: [...(payment.signed ?? []), receiptSigned(sdk, outcome.receipt)], ...(!outcome.receiptValid && { reason: BAD_RECEIPT }) });
    } catch (caught) {
      if (caught instanceof Cancelled) throw caught;
      const ms = performance.now() - started;
      if (caught instanceof RunError && caught.outcome === 'not_paid') { tally(caught.session); put({ state: 'failed', reason: explain(caught), ms }); }
      else {
        const session = caught instanceof RunError ? caught.session : undefined;
        if (session) tally(session);
        else if (!own) {
          // The server didn't say, so the page counts it.
          const cap = Number(state.session?.cap ?? state.budget.cap), spent = Math.min(cap, Number(state.session?.spent ?? 0) + lamports);
          set({ session: { cap: String(cap), spent: String(spent), remaining: String(cap - spent) } });
        }
        put({ state: 'unknown', reason: UNCONFIRMED, ms });
      }
    }
    return payment;
  }
  /** Shows a payment that this page doesn't know yet, such as one from another tab or an earlier visit. It isn't part of the conversation, so it counts toward no total. */
  function restore(proof: MainnetProof) {
    if (state.entries.some((entry) => entry.kind === 'payment' && entry.payment.transaction === proof.transaction)) return;
    const id = nextId();
    const call: ChatCall = { id, name: proof.tool, input: proof.address === undefined ? {} : { address: proof.address } };
    unresolved.set(id, { purchase: purchaseOf(call), proof });
    add({ id, kind: 'payment', payment: { ...mainnetPayment(call, proof.asset, proof.amount), state: 'unknown', reason: OPEN_BEFORE, transaction: proof.transaction } });
  }
  /** Sends a sent payment once more, unchanged. It can land only once, so this never pays again. An answer counts whenever it comes, even after a reset. */
  async function claim(id: string, item: Unresolved & { proof: MainnetProof }): Promise<MainnetOutcome> {
    const open = () => unresolved.get(id) === item;
    const outcome = await resumePayment(item.proof, (stage) => { if (open() && paymentAt(id)?.state === 'paying') update(id, { stage }); }).catch(lost(item.proof));
    // Without a proof there is nothing left to ask for, even if the result isn't known.
    if (!isOpen(outcome) && open()) {
      unresolved.delete(id);
      if (outcome.kind === 'failed' || outcome.kind === 'refused') spending.delete(id);
      update(id, ended(outcome));
    }
    return outcome;
  }

  const walletChanged = () => nextWallet !== undefined && nextWallet?.address !== state.wallet?.address;

  /** One paid call with real money, approved in the visitor's wallet. It makes at most one payment, and none for what an unresolved one may have bought. */
  async function payReal(call: ChatCall, signal: AbortSignal): Promise<Payment> {
    const { asset, limit, wallet } = state;
    if (walletChanged()) throw new Notice(WALLET_CHANGED);
    if (!wallet) throw new NoWallet();
    const id = nextId(), purchase = purchaseOf(call), first = mainnetPayment(call, asset), { amount } = first;
    const total = limit * MAINNET_TOTAL, spent = [...spending.values()].reduce((sum, one) => sum + one, 0);
    const words = (value: number) => formatAmount(String(value), asset, MAINNET);
    const reason = [...unresolved.values()].some((item) => item.purchase === purchase) ? EARLIER
      // A price above the limit for one payment is the payer's to refuse, in its own words.
      : amount <= limit && spent + amount > total ? `The agent has used ${words(spent)} of the ${words(total)} that this conversation may spend, so nothing was signed or paid. Raise the limit or start over to go on.`
      : null;
    let payment: Payment = reason ? { ...first, state: 'refused', reason } : { ...first, stage: 'price' };
    set({ busy: 'paying' });
    add({ id, kind: 'payment', payment });
    if (reason) return payment;
    const put = (change: Partial<Payment>) => { payment = { ...payment, ...change }; if (!signal.aborted) update(id, change); };

    const started = performance.now();
    const elapsed = () => performance.now() - started;
    const stop = new AbortController();
    let sent = false;
    signal.addEventListener('abort', () => stop.abort(), { once: true });
    stopUnsent = () => { if (!sent) stop.abort(); };
    let key: ReturnType<Awaited<ReturnType<typeof loadSdk>>['generateMlDsa65Keypair']>;
    try { key = (await during(signal, loadSdk())).generateMlDsa65Keypair(); } catch (caught) {
      if (caught instanceof Cancelled) throw caught;
      put({ state: 'failed', stage: undefined, reason: `${explain(caught)} Nothing was paid.` });
      return payment;
    }
    // Not wrapped in `during`: once a payment is sent, its outcome counts even after a reset.
    const outcome = await payOnMainnet({
      tool: call.name, ...(call.input.address !== undefined && { address: call.input.address }), asset, limit, wallet, authorizationKey: key, signal: stop.signal,
      onStage: (stage) => { sent ||= stage === 'settling'; put({ stage, state: stage === 'price' ? 'price' : 'paying' }); },
      onSigned: (signed) => put({ signed: [...(payment.signed ?? []), signed] }),
      onTransaction: (transaction) => put({ transaction }),
    }).catch(lost());
    stopUnsent = () => {};
    // It signs one authorization and nothing else.
    key.secretKey.fill(0);

    const proof = outcome.kind === 'settled' ? undefined : outcome.proof;
    const item: Unresolved = { purchase, ...(proof && { proof }) };
    const moved = outcome.kind === 'settled' || outcome.kind === 'unknown';
    if (outcome.kind === 'unknown') unresolved.set(id, item);
    if (signal.aborted) {
      if (moved) add({ id, kind: 'payment', payment: { ...payment, ...ended(outcome), ms: elapsed() } });
      throw new Cancelled();
    }
    if (moved) spending.set(id, amount);
    if (outcome.kind !== 'unknown' || !proof) {
      put({ ...ended(outcome), ms: elapsed() });
      if (outcome.kind === 'refused' && proof) restore(proof);
      return payment;
    }

    // Slow is not failed. The card stays at this stage while the page asks about the same payment.
    const same = { purchase, proof }, until = Date.now() + ASK_FOR_MS;
    unresolved.set(id, same);
    put({ ...ended(outcome), state: 'paying', stage: 'settling', reason: undefined });
    for (let last: MainnetOutcome = outcome; ;) {
      await pause(Math.min(ASK_EVERY_MS, until - Date.now()), signal);
      const left = until - Date.now();
      const answer = signal.aborted || left <= 0 ? null : await Promise.race([claim(id, same), pause(left, signal).then(() => null)]);
      // Reset has kept the payment as unknown, with its proof.
      if (signal.aborted) throw new Cancelled();
      if (answer) last = answer;
      if (!answer || !isOpen(last)) { put({ ...ended(last), ms: elapsed() }); return payment; }
      put({ stage: 'settling' });
    }
  }

  /** Before anything is asked or paid: a wallet on Mainnet, a signed and funded budget on the test network. */
  async function ready(signal: AbortSignal) {
    if (state.network === 'test') return void (await prepare(signal));
    if (!state.wallet) throw new NoWallet();
    payer = state.wallet.address;
  }

  /** Stops the run, if there is one, and empties the conversation. */
  function renew(change: Partial<Settings> = {}) {
    run.abort(); run = new AbortController(); working = null;
    holder = null; conversation = undefined; payer = null; owed = null; wanted = null;
    spending.clear();
    // The limit that shows a refusal lasts for that one run. Kept, it would refuse the next task too.
    const { cap, maxPerRequest } = state.budget;
    const budget = cap === LOW_BUDGET.cap && maxPerRequest === LOW_BUDGET.maxPerRequest ? DEFAULT_BUDGET : state.budget;
    const wallet = nextWallet === undefined ? state.wallet : nextWallet;
    nextWallet = undefined;
    const entries = state.entries.flatMap((entry): Entry[] => {
      const item = unresolved.get(entry.id);
      if (!item || entry.kind !== 'payment') return [];
      return [{ ...entry, payment: { ...entry.payment, state: 'unknown', stage: undefined, reason: entry.payment.reason ?? OPEN, transaction: item.proof?.transaction } }];
    });
    set({ ...fresh({ ...state, budget, wallet, ...change }), entries });
  }
  function changeWallet(wallet: ConnectedWallet | null) {
    if (wallet && payer && wallet.address !== payer) renew({ wallet }); else set({ wallet });
  }

  function changeAsset(asset: MainnetAsset) {
    const change = { asset, limit: lowestLimit(asset) };
    // The server keeps one asset for a conversation.
    if (payer) renew(change); else set(change);
  }

  function decline(call: ChatCall): Payment {
    const payment: Payment = { call, lamports: TOOLS[call.name].lamports, state: 'refused', reason: REPEATED, ...budgetSigned() };
    add({ id: nextId(), kind: 'payment', payment });
    return payment;
  }
  function count(session: Session | undefined) {
    if (!session) return;
    set({ session });
  }
  async function ask(body: ChatRequest, signal: AbortSignal): Promise<{ text: string; calls: ChatCall[] }> {
    set({ busy: 'thinking' });
    const response = await during(signal, fetchInTime(CHAT_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }));
    const reply = (await during(signal, response.json().catch(() => null))) as ChatReply | ChatError | null;
    if (!response.ok || !reply?.ok) {
      const failed = reply && !reply.ok ? reply : null;
      throw new ChatFailure(failed?.error ?? 'service_unavailable', failed?.message || `The agent couldn’t answer (HTTP ${response.status}). Try again.`, failed?.retryAfterSeconds);
    }
    const calls = readCalls(reply.calls);
    if (typeof reply.conversation !== 'string') throw new Notice('The agent’s answer couldn’t be read.');
    conversation = reply.conversation;
    if (Number.isSafeInteger(reply.messagesLeft)) set({ messagesLeft: Math.max(0, reply.messagesLeft) });
    const text = typeof reply.text === 'string' ? reply.text.trim() : '';
    if (text) add({ id: nextId(), kind: 'agent', text, by: 'model' });
    return { text, calls };
  }

  const toResult = ({ call, state: outcome, lamports, bought, reason, network, asset, amount }: Payment): ChatResult => {
    // The server takes a reason of up to 500 characters.
    const base = { id: call.id, lamports, ...(reason && { reason: reason.slice(0, 500) }), ...(network === 'mainnet' && { asset, amount }) };
    if (outcome === 'settled' && bought) return { ...base, status: 'paid', transaction: bought.transaction, data: trimData(call.name, bought.data, CHAT_LIMITS.result) };
    return { ...base, status: outcome === 'refused' || outcome === 'unknown' ? outcome : 'failed' };
  };

  /** One thing at a time. A second click while something runs does nothing. */
  async function work(task: (signal: AbortSignal) => Promise<void>) {
    if (working) return;
    if (payer && state.wallet && state.wallet.address !== payer) renew();
    const { signal } = run;
    working = signal;
    try { await task(signal); } catch (caught) {
      if (signal.aborted) return;
      if (caught instanceof ChatFailure) {
        if (caught.code === 'chat_unavailable') set({ chat: false });
        if (caught.code === 'daily_limit') set({ usedUp: true });
        if (caught.code === 'conversation_over') set({ messagesLeft: 0 });
        if (caught.code === 'conversation_not_found') { conversation = undefined; set({ messagesLeft: CHAT_LIMITS.messages }); }
      }
      notice(explain(caught), caught instanceof NoWallet);
    } finally {
      if (!signal.aborted) {
        working = null;
        set({ busy: null });
        // What this run paid for stays on the page. The next task starts the new conversation.
        if (nextWallet !== undefined) { set({ wallet: nextWallet }); nextWallet = undefined; }
      }
    }
  }

  /** Hands over what was bought and gets the model's answer. The server keeps its place while it is busy, so the same results can go again. */
  async function deliver(item: Owed, signal: AbortSignal) {
    for (let tries = 1; ; tries += 1) {
      try {
        const answer = await ask({ conversation: conversation!, results: item.results }, signal);
        owed = null;
        set({ unanswered: false });
        return answer;
      } catch (caught) {
        if (caught instanceof Cancelled) throw caught;
        if (!isBusy(caught)) { owed = null; set({ unanswered: false }); throw caught; }
        if (tries >= BUSY_TRIES) { owed = item; set({ unanswered: true }); throw new Notice(STILL_BUSY); }
        await pause((caught.retryAfterSeconds ?? 5) * 1000, signal);
        if (signal.aborted) throw new Cancelled();
      }
    }
  }
  /** Buys what the model asks for until it has answered. Without a reply it starts by handing over the results in `task`. */
  async function converse(reply: { text: string; calls: ChatCall[] } | null, task: Task | Owed, signal: AbortSignal) {
    // `unsure`: what a payment without a known result may have bought. The model can't buy it again until the visitor writes again.
    const { unsure, payments } = task;
    let { turn } = task;
    try {
      let now = reply;
      if (!now && 'results' in task) { now = await deliver(task, signal); turn += 1; }
      for (; now?.calls.length; turn += 1) {
        if (turn >= CHAT_LIMITS.turns) throw new Notice('The agent stopped here: one message can take only so many steps. Nothing more was paid.');
        const results: ChatResult[] = [];
        for (const call of now.calls) {
          const purchase = purchaseOf(call);
          const payment = state.network === 'mainnet' ? await payReal(call, signal) : unsure.has(purchase) ? decline(call) : await pay(call, signal);
          if (payment.state === 'unknown') unsure.add(purchase);
          payments.push(payment);
          results.push(toResult(payment));
        }
        now = await deliver({ results, turn, unsure, payments }, signal);
      }
      if (!now?.text) throw new Notice('The agent finished without an answer. Ask again in other words.');
    } catch (caught) {
      // The visitor paid for the data, so it is shown even when the model can't talk about it.
      if (!signal.aborted && !owed) for (const payment of payments) if (payment.state === 'settled') add({ id: nextId(), kind: 'agent', by: 'data', text: describePayment(payment) });
      throw caught;
    }
  }

  const engine: ChatEngine = {
    getState: () => state,
    subscribe(listener) { listeners.add(listener); return () => void listeners.delete(listener); },
    start() {
      fetchInTime(CHAT_PATH, { cache: 'no-store' })
        .then(async (response) => (response.ok ? ((await response.json()) as Partial<ChatStatus>) : {}))
        .then(({ available, usedUp }) => set({ chat: available === true, usedUp: usedUp === true }), () => set({ chat: false }));
      pendingPayments().forEach(restore);
      void mainnetStatus().catch(() => ({ available: false, assets: [] })).then(({ available: mainnet, assets }: { available: boolean; assets: MainnetAsset[] }) => {
        set({ mainnet, assets });
        if (working) return;
        if (!mainnet && state.network === 'mainnet') renew({ network: 'test' });
        const [first] = assets;
        if (first && !assets.includes(state.asset)) changeAsset(first);
        // Not after a test conversation has begun: its budget is signed already.
        if (mainnet && !chosen && !holder) set({ network: 'mainnet' });
      });
    },
    setBudget(budget) {
      if (working || holder) return;
      if (!inRange(budget.maxPerRequest, RANGES.maxPerRequest) || !inRange(budget.cap, RANGES.sessionCap) || budget.maxPerRequest > budget.cap) return;
      set({ budget: { cap: budget.cap, maxPerRequest: budget.maxPerRequest } });
    },
    async send(message) {
      const text = message.trim();
      if (!text || state.chat !== true || state.usedUp || state.messagesLeft < 1) return true;
      if (owed) return false;
      let taken = true;
      await work(async (signal) => {
        if (text.length > CHAT_LIMITS.text) throw new Notice(`Keep it under ${CHAT_LIMITS.text} characters.`);
        const id = nextId();
        add({ id, kind: 'user', text });
        wanted = () => engine.send(text);
        // Nothing was asked, so the message goes back to the visitor.
        await ready(signal).catch((caught: unknown) => { if (caught instanceof NoWallet) taken = false; throw caught; });
        const first = await ask({ ...(conversation && { conversation }), text, ...(state.network === 'mainnet' && { network: 'mainnet', asset: state.asset }) }, signal).catch((caught: unknown) => {
          // Nothing has been bought for this message yet, so it goes back to the visitor.
          if (isBusy(caught)) { taken = false; set({ entries: state.entries.filter((entry) => entry.id !== id) }); }
          throw caught;
        });
        await converse(first, { turn: 1, unsure: new Set(), payments: [] }, signal);
      });
      return taken;
    },
    getAnswer() {
      const item = owed;
      if (!item) return Promise.resolve();
      return work(async (signal) => { if (owed === item) await converse(null, item, signal); });
    },
    run(preset: Preset, budget?: Budget) {
      return work(async (signal) => {
        add({ id: nextId(), kind: 'user', text: preset.input.address && !preset.label.includes(preset.input.address) ? `${preset.label}: ${preset.input.address}` : preset.label });
        wanted = () => engine.run(preset, budget).then(() => true);
        await ready(signal);
        const call: ChatCall = { id: nextId(), name: preset.name, input: preset.input };
        const payment = state.network === 'mainnet' ? await payReal(call, signal) : await pay(call, signal, budget && await lend(budget, signal));
        add({ id: nextId(), kind: 'agent', by: 'preset', text: describePayment(payment) });
      });
    },
    async tryFree() {
      const again = wanted;
      if (working || !again || state.network === 'test') return false;
      chosen = true;
      renew({ network: 'test' });
      return again();
    },
    reset() {
      renew();
    },
    setNetwork(network) {
      if (working || (network === 'mainnet' && state.mainnet !== true)) return;
      chosen = true;
      if (network !== state.network) renew({ network });
    },
    setWallet(wallet) {
      if (!working) return changeWallet(wallet);
      nextWallet = wallet;
      if (walletChanged()) stopUnsent();
    },
    setAsset(asset) {
      if (working || asset === state.asset || !state.assets.includes(asset)) return;
      changeAsset(asset);
    },
    setLimit(limit) {
      if (working || limit < 1 || !Number.isSafeInteger(limit) || !Number.isSafeInteger(limit * MAINNET_TOTAL)) return;
      set({ limit });
    },
    resume(id) {
      const item = unresolved.get(id);
      if (!item?.proof) return Promise.resolve();
      const sent = { ...item, proof: item.proof };
      return work(async (signal) => {
        unresolved.set(id, sent);
        set({ busy: 'paying' });
        update(id, { state: 'paying', stage: 'settling', reason: undefined });
        const outcome = await claim(id, sent);
        if (signal.aborted) return;
        if (outcome.kind === 'unknown') update(id, ended(outcome));
        const payment = paymentAt(id);
        // What an earlier conversation or another tab bought is never worded as this one's result.
        if (outcome.kind === 'settled' && payment) add({ id: nextId(), kind: 'agent', by: 'preset', text: `${spending.has(id) ? '' : 'From an earlier payment: '}${describePayment(payment)}` });
      });
    },
  };
  return engine;
}
