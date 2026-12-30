import type { AgentPayment, PolicyBlock, PolicyStore, SpendingPolicy } from '@pq402xyz/sdk/agents';
import type { TxV2Signer } from '@pq402xyz/sdk';
import { fetchInTime, inTime } from './in-time';
import { BUDGET, defaultRules, ITEM, policyRules, readRules, type RuleId, type Rules, type RuleValues } from './limits-rules';
import { loadSdk, newAgent, requestFaucet } from './live-payment';
import { formatSol } from './paid-endpoints';
import { encodeReceipt, VERIFY_PATH } from './receipt-link';

/**
 * Browser side of /limits: an agent that pays PQ402's own paid API through `createPq402Fetch` with a spending policy.
 * The SDK decides what gets through. This file only starts purchases and writes down what the SDK reported.
 */
export type Row = {
  id: number; lamports: string;
  /** `paying` is saved before the payment leaves, so a reload can never lose one. */
  state: 'asking' | 'paying' | 'paid' | 'blocked' | 'unknown' | 'failed';
  /** The rule that refused it. */ rule?: PolicyBlock; text: string; transaction?: string; receipt?: string;
};
export type Limit = { used: string; limit: string };
/** `unavailable`: the policy's own state can't be read, so it refuses everything. */
export type Status = { state: 'active' | 'stopped' | 'frozen' | 'expired' | 'unavailable'; blocked: number; freezeAfter: number; day: Limit; seller: Limit };
export type End = 'bought' | 'failed' | 'unknown';
export type LimitsState = {
  rules: Rules; errors: Partial<Record<RuleId, string>>; rows: Row[]; status: Status | null;
  /** The last rules without an error. The policy and the code use these. */ values: RuleValues | null;
  /** The SDK's script didn't load, or is being loaded again after that. */ script: 'failed' | 'trying' | null;
  /** Something that was lost or couldn't be saved. */ notice: string;
  busy: 'funding' | 'buying' | null; stopping: boolean; /** How the last run ended, if no rule ended it. */ end: End | null; problem: string;
};

/** One run pays at most this often, whatever the rules allow. */
export const MAX_PAID = 3;
/** Every run is over by then. Blocked tries cost nothing, and a policy freezes after five at most. */
const MAX_TRIES = 8;
/** Long enough to read a result before the next one. */
const BETWEEN_MS = 1_500, AFTER_BLOCK_MS = 2_200;
const SAVED = 'pq402:limits', POLICY = 'pq402:limits:policy';
const KEEP = 24;

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;
/** For this tab only: two tabs that shared one policy could overspend. Without storage, the state lasts until a reload. */
function tabStorage(): Storage {
  try { sessionStorage.setItem(`${SAVED}:probe`, '1'); sessionStorage.removeItem(`${SAVED}:probe`); return sessionStorage; } catch {
    // It is full, but it may hold a stop. The policy then refuses, because it can't save.
    try { if (sessionStorage.getItem(POLICY) !== null) return sessionStorage; } catch { /* There is no storage. */ }
    const kept = new Map<string, string>();
    return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value), removeItem: (key) => void kept.delete(key) };
  }
}

const amount = (lamports: bigint | string) => `${formatSol(lamports)} test SOL`;
/** What each rule says when it refuses. The numbers are the person's own. */
export function blockText(rule: PolicyBlock, values: RuleValues): string {
  switch (rule) {
    case 'over_call_limit': return `At most ${amount(values.perPayment)} each.`;
    case 'over_seller_limit': return `At most ${amount(values.perSeller)} a day.`;
    case 'over_day_limit': return `At most ${amount(values.perDay)} a day.`;
    case 'over_budget': return `At most ${amount(BUDGET)} in all.`;
    case 'policy_expired': return 'The end time has passed.';
    case 'policy_stopped': return 'You stopped the agent.';
    case 'policy_frozen': return 'The policy is frozen.';
    case 'policy_unavailable': return 'Its state can’t be read or saved.';
  }
}
const BLOCKS: Record<PolicyBlock, true> = { over_call_limit: true, over_seller_limit: true, over_day_limit: true, over_budget: true, policy_expired: true, policy_stopped: true, policy_frozen: true, policy_unavailable: true };
const isBlock = (code: string): code is PolicyBlock => Object.hasOwn(BLOCKS, code);

/** What this tab saved. Anything else would break the page, on every reload. */
const RULE_IDS: RuleId[] = ['perPayment', 'perSeller', 'perDay', 'ends', 'freezeAfter'];
const STATES: Record<Row['state'], true> = { asking: true, paying: true, paid: true, blocked: true, unknown: true, failed: true };
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isRules = (value: unknown): value is Rules => isObject(value) && RULE_IDS.every((id) => typeof value[id] === 'string');
function isRow(value: unknown): value is Row {
  if (!isObject(value)) return false;
  const { id, lamports, state, rule, text, transaction, receipt } = value;
  return Number.isSafeInteger(id) && typeof lamports === 'string' && /^\d{1,20}$/.test(lamports) && typeof state === 'string' && Object.hasOwn(STATES, state) && typeof text === 'string'
    && (state === 'blocked' ? typeof rule === 'string' && isBlock(rule) : rule === undefined)
    && (transaction === undefined || typeof transaction === 'string') && (receipt === undefined || (typeof receipt === 'string' && receipt.startsWith(`${VERIFY_PATH}#`)));
}

const NOT_LOADED = 'Part of this page didn’t load. Nothing was paid. Try again.';
const loaded = <T>(script: Promise<T>): Promise<T> => inTime(script).catch(() => { throw new Error(NOT_LOADED); });

const COUNTED = 'It stays counted.';
const FAILED: Record<string, string> = {
  request_failed: 'PQ402 didn’t answer. Nothing was paid.',
  payment_not_made: 'The payment couldn’t be made. Nothing was paid.',
  unsupported_terms: 'The API can’t take test payments right now. Nothing was paid.',
};

export type LimitsAgent = ReturnType<typeof createLimitsAgent>;
export function createLimitsAgent(onChange: (state: LimitsState) => void) {
  const storage = tabStorage(), origin = location.origin;
  /** The typed form of `state.values`, for the next load. */
  let usable = defaultRules();
  let state: LimitsState = { rules: usable, errors: {}, values: readRules(usable).values, rows: [], status: null, script: null, notice: '', busy: null, stopping: false, end: null, problem: '' };
  let policy: Promise<SpendingPolicy> | null = null;
  /** The policy couldn't save its state since the run began. */
  let unsaved = false;
  let wallet: Promise<TxV2Signer> | null = null;
  let hurry = () => {};

  const save = () => { try { storage.setItem(SAVED, JSON.stringify({ rules: state.rules, usable, rows: state.rows })); } catch { /* The policy keeps its own state, and refuses if it can't. */ } };
  const set = (change: Partial<LimitsState>) => { state = { ...state, ...change }; if (change.rows || change.rules) save(); onChange(state); };
  const put = (id: number, change: Partial<Row>) => set({ rows: state.rows.map((row) => (row.id === id ? { ...row, ...change } : row)) });
  const add = (): number => {
    const id = (state.rows.at(-1)?.id ?? 0) + 1;
    set({ rows: [...state.rows, { id, lamports: String(ITEM.lamports), state: 'asking' as const, text: '' }].slice(-KEEP) });
    return id;
  };

  const store: PolicyStore = { read: async () => storage.getItem(POLICY), write: async (text) => { try { storage.setItem(POLICY, text); } catch (error) { unsaved = true; throw error; } } };
  /** Other rules make another policy over the same store, so what was spent, a stop and a freeze all stay. */
  function makePolicy() {
    const next = state.values!;
    // A stop whose write failed lives only in the old object.
    const stopped = state.status?.state === 'stopped';
    const making = loaded(import('@pq402xyz/sdk/agents')).then(async ({ createSpendingPolicy }) => {
      const made = createSpendingPolicy({ ...policyRules(next), store });
      if (stopped) await made.stop().catch(() => {});
      return made;
    });
    policy = making;
    making.catch(() => { if (policy === making) { policy = null; set({ status: null, script: 'failed' }); } });
  }

  async function readStatus(): Promise<Status['state'] | null> {
    const from = policy, using = state.values!, spending = await from?.catch(() => null);
    // `makePolicy` says it when the script didn't load.
    if (!spending) return null;
    let status: Status;
    try {
      const { state: now, blocked, limits } = await spending.status();
      const of = (seller: string | null, limit: bigint): Limit => ({ used: limits.find((one) => one.network === 'test' && one.seller === seller)?.used ?? '0', limit: String(limit) });
      status = { state: now, blocked, freezeAfter: using.freezeAfter, day: of(null, using.perDay), seller: of(origin, using.perSeller) };
    } catch {
      const none = (limit: bigint): Limit => ({ used: '0', limit: String(limit) });
      status = { state: 'unavailable', blocked: 0, freezeAfter: using.freezeAfter, day: none(using.perDay), seller: none(using.perSeller) };
    }
    // The rules changed while this was read.
    if (from === policy) set({ status, script: null });
    return status.state;
  }

  function setRules(rules: Rules) {
    if (state.busy) return;
    const read = readRules(rules);
    if (read.values) usable = rules;
    set({ rules, errors: read.errors, values: read.values ?? state.values, notice: '' });
    if (!read.values) return;
    makePolicy();
    void readStatus();
  }
  /** After the SDK's script didn't load. */
  function retry() {
    if (state.script !== 'failed') return;
    set({ script: 'trying' });
    makePolicy();
    void readStatus();
  }

  /** Made and funded once for each visit. Its key never leaves the tab. */
  const getWallet = () => (wallet ??= (async () => {
    const { agent, address } = newAgent(await loaded(loadSdk()));
    await requestFaucet(address);
    return agent;
  })().catch((error: unknown) => { wallet = null; throw error; }));

  /** Whether the test network has the transaction. Null if it can't be read. */
  async function landed(transaction: string): Promise<boolean | null> {
    const { EdgenetRpc, transactionIndexKey } = await loadSdk(), rpc = new EdgenetRpc({ fetch: fetchInTime as typeof fetch });
    return Promise.all([transaction, transactionIndexKey(transaction)].map((id) => rpc.getSignatureStatus(id))).then((found) => found.some((one) => one && !one.err), () => null);
  }
  /** For a payment that left without an answer. It is looked up, and never sent again. */
  async function lookUp({ id, transaction }: { id: number; transaction?: string }) {
    if (!transaction) return;
    for (let i = 0; i < 8; i += 1) {
      if (i) await new Promise((resolve) => setTimeout(resolve, 2_500));
      if (!state.rows.some((row) => row.id === id && row.state === 'unknown')) return;
      if (await landed(transaction).catch(() => null)) { put(id, { state: 'paid', text: 'Found on the test network. Its receipt didn’t arrive here.' }); return; }
    }
    put(id, { text: `The test network doesn’t show it yet. ${COUNTED}` });
  }

  async function buy(signer: TxV2Signer, rules: RuleValues, spending: SpendingPolicy): Promise<Row['state']> {
    const id = add();
    const done = (now: Row['state'], change: Partial<Row>) => { put(id, { state: now, ...change }); return now; };
    const [sdk, { createPq402Fetch, Pq402AgentError }] = await Promise.all([loadSdk(), inTime(import('@pq402xyz/sdk/agents'))]);
    let payment: AgentPayment | null = null, sent: string | undefined;
    const pay = createPq402Fetch({
      allowedOrigins: [origin], allowedMethods: ['POST'], maxPerCall: rules.perPayment, budget: BUDGET, policy: spending,
      signer, api: `${origin}/api/v1`, onPayment: (made) => { payment = made; },
      fetch: (input, init) => {
        const transaction = paymentIn(init?.body);
        // The policy has let it pass, and this is the request that carries it.
        if (transaction) put(id, { state: 'paying', transaction: (sent = sdk.computeTransactionId(sdk.base64ToBytes(transaction))) });
        return fetchInTime(input, init);
      },
    });
    const read = (): AgentPayment | null => payment;
    try {
      const response = await pay(origin + ITEM.path, { method: 'POST' });
      const made = read();
      if (!made) return done('failed', { text: response.status === 429 ? 'Too many requests. Wait a minute, then try again. Nothing was paid.' : 'The API can’t take payments right now. Nothing was paid.' });
      if (made.paid !== 'yes' || !made.receipt) return done('unknown', { transaction: made.transaction, text: `The answer came without a valid receipt. ${COUNTED}` });
      const answer = (await response.json().catch(() => null)) as { result?: { mainnet?: { slot?: unknown } } } | null, slot = answer?.result?.mainnet?.slot;
      return done('paid', { transaction: made.transaction, receipt: `${VERIFY_PATH}#receipt=${encodeReceipt(made.receipt)}`, text: typeof slot === 'number' ? `Bought: Mainnet is at slot ${slot.toLocaleString('en-US')}.` : 'Bought.' });
    } catch (error) {
      const code = error instanceof Pq402AgentError ? error.code : '';
      if (isBlock(code)) return done('blocked', { rule: code, text: blockText(code, rules), transaction: undefined });
      if (!sent) return done('failed', { text: FAILED[code] ?? 'Something went wrong before the payment left. Nothing was paid.' });
      const { cause } = error as { cause?: unknown };
      const refusal = cause instanceof Response ? ((await cause.json().catch(() => null)) as { charged?: unknown } | null) : null;
      // The seller here is this site, which says so only before it settles.
      if (refusal?.charged === false) return done('failed', { transaction: undefined, text: 'The API couldn’t answer, so PQ402 didn’t take the payment. The amount stays counted.' });
      done('unknown', { transaction: sent, text: `PQ402 didn’t confirm it. Checking the test network. ${COUNTED}` });
      void lookUp({ id, transaction: sent });
      return 'unknown';
    }
  }

  /** One press of the button. It ends at a freeze, a stop, the end time, a problem, or after three purchases. */
  async function run() {
    if (state.busy || !state.values || !policy || Object.keys(state.errors).length) return;
    const rules = state.values;
    unsaved = false;
    set({ busy: 'funding', end: null, problem: '', notice: '', stopping: false });
    try {
      const spending = await policy, signer = await getWallet();
      let paid = 0, pause = BETWEEN_MS;
      set({ busy: 'buying' });
      for (let tries = 0; tries < MAX_TRIES; tries += 1) {
        if (tries) await new Promise<void>((resolve) => { const timer = setTimeout(resolve, pause); hurry = () => { clearTimeout(timer); resolve(); }; });
        if (state.stopping || state.status?.state === 'stopped') break;
        const result = await buy(signer, rules, spending);
        const now = await readStatus();
        if (result === 'failed' || result === 'unknown') { set({ end: result }); break; }
        if (now !== 'active') break;
        // Every other try would end the same way.
        if (result === 'blocked' && unsaved) { set({ end: 'failed', problem: 'What the agent spends can’t be saved in this tab, so this payment was blocked. Open this page in a new tab to go on.' }); break; }
        pause = result === 'blocked' ? AFTER_BLOCK_MS : BETWEEN_MS;
        if (result === 'paid' && (paid += 1) === MAX_PAID) { set({ end: 'bought' }); break; }
      }
    } catch (error) {
      set({ end: 'failed', problem: error instanceof TypeError || !(error instanceof Error) ? 'PQ402 couldn’t be reached. Nothing was paid.' : error.message });
    } finally {
      hurry = () => {};
      await readStatus();
      set({ busy: null, stopping: false });
    }
  }

  /** Works at any time. The policy refuses from this moment on, also a payment that is being prepared. */
  async function stop() {
    const spending = policy;
    if (!spending) return;
    set({ stopping: true });
    hurry();
    // It stays stopped even if that can't be saved.
    await spending.then((one) => one.stop()).catch(() => set({ notice: 'The stop couldn’t be saved, so a reload ends it.' }));
    await readStatus();
    if (!state.busy) set({ stopping: false });
  }
  async function resume() {
    if (state.busy || !policy) return;
    set({ end: null, problem: '', notice: '' });
    await policy.then((one) => one.resume()).catch(() => set({ notice: 'That couldn’t be saved, so the agent still pays nothing. Open this page in a new tab to go on.' }));
    await readStatus();
  }
  /** Forgets the purchases and the totals, and starts with the same rules. */
  function reset() {
    if (state.busy) return;
    storage.removeItem(POLICY);
    set({ rows: [], status: null, end: null, problem: '', notice: '' });
    makePolicy();
    void readStatus();
  }

  /** What an earlier load of this tab left behind. The policy keeps its own state, so a stop, a freeze and what was spent stay when this is damaged. */
  function readSaved() {
    const text = storage.getItem(SAVED);
    if (text === null) return { rows: [], notice: '' };
    let saved: unknown;
    try { saved = JSON.parse(text); } catch { /* It is damaged. */ }
    const { rules, usable: before, rows } = isObject(saved) ? saved : {};
    const good = Array.isArray(rows) ? rows.filter(isRow) : [];
    const lost = [
      !isRules(rules) && 'Your saved rules were damaged, so these are the usual ones.',
      !(Array.isArray(rows) && good.length === rows.length) && 'Some saved purchases were damaged, so they aren’t listed.',
    ];
    return { rules: isRules(rules) ? rules : undefined, usable: isRules(before) ? before : undefined, rows: good, notice: lost.filter(Boolean).join(' ') };
  }
  function load() {
    const saved = readSaved(), rules = saved.rules ?? state.rules, { errors } = readRules(rules);
    // While a rule has an error, the policy goes on with the last ones that had none.
    usable = [rules, saved.usable, usable].find((one) => one && readRules(one).values)!;
    const rows = saved.rows.map((row): Row =>
      row.state === 'asking' ? { ...row, state: 'failed', text: 'The page was reloaded before the payment left. Nothing was paid, but its amount may stay counted.' }
        : row.state === 'paying' ? { ...row, state: 'unknown', text: `The page was reloaded after the payment left. Checking the test network. ${COUNTED}` } : row);
    set({ rules, errors, values: readRules(usable).values, rows, notice: saved.notice });
    makePolicy();
    void readStatus();
    for (const row of rows) if (row.state === 'unknown') void lookUp(row);
  }

  return { load, setRules, retry, run, stop, resume, reset, warm: () => { loadSdk().catch(() => {}); } };
}

/** The transaction in a request that pays. Undefined for every other request. */
function paymentIn(body: unknown): string | undefined {
  if (typeof body !== 'string') return undefined;
  try { return (JSON.parse(body) as { paymentPayload?: { payload?: { transaction?: string } } }).paymentPayload?.payload?.transaction; } catch { return undefined; }
}
