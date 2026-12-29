import type { PaymentPayload, SignedSessionOpen, SignedSessionStatement } from '@pq402xyz/sdk';
import { fetchInTime } from './in-time';
import { loadSdk } from './live-payment';

/**
 * How the sandbox gives a deposit back when a run doesn't reach its end. Before the deposit is sent, everything needed to finish and
 * close its session is saved on this device: the exact request and the session key. So a failed run, a reload or a closed tab
 * can't strand it. The key can only spend the deposit on calls or send the rest back to the wallet that paid.
 */
export type Saved = { v: 1; id: string; at: number; body: { open: SignedSessionOpen; paymentPayload: PaymentPayload }; seed: string; /** The most this run can spend, in lamports. */ price: string };
export type Refunded = { statement: SignedSessionStatement; refunded: string; refundTransaction: string | null };
/** `nothing`: the deposit was never paid. `later`: not finished yet, and trying again is safe. */
export type Recovery = ({ outcome: 'refunded' } & Refunded) | { outcome: 'nothing' } | { outcome: 'later'; message: string };
export type Send = (path: string, body: object) => Promise<{ status: number; body: Record<string, unknown> }>;

const PREFIX = 'pq402:sandbox:';
/** The server keeps an unclaimed balance for 7 days after the session expires, which is within the hour. */
const KEEP_MS = 8 * 24 * 60 * 60_000;

/** False when this browser keeps nothing, as in some private windows. The run still refunds by itself while the tab is open. */
export function save(run: Saved): boolean {
  try { localStorage.setItem(PREFIX + run.id, JSON.stringify(run)); return true; } catch { return false; }
}
export function forget(id: string): void {
  try { localStorage.removeItem(PREFIX + id); } catch { /* Nothing was kept. */ }
}
export function savedRuns(now = Date.now()): Saved[] {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((key) => key.startsWith(PREFIX));
    return keys.flatMap((key) => {
      let run: Partial<Saved> | null = null;
      try { run = JSON.parse(localStorage.getItem(key)!) as Partial<Saved>; } catch { /* Not ours. */ }
      if (run?.v === 1 && run.id === key.slice(PREFIX.length) && typeof run.seed === 'string' && typeof run.price === 'string' && run.body?.open?.fields && now - Number(run.at) < KEEP_MS) return [run as Saved];
      localStorage.removeItem(key);
      return [];
    });
  } catch { return []; }
}

/** Marks a run as alive in this tab until `release`, or until the tab is gone. Another tab then leaves it alone. */
export async function hold(id: string): Promise<() => void> {
  if (!navigator.locks) return () => {};
  return new Promise((resolve) => {
    void navigator.locks.request(PREFIX + id, { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(() => {}); return undefined; }
      return new Promise<void>((release) => resolve(release));
    }).catch(() => resolve(() => {}));
  });
}
/** Runs `work` unless another tab holds this run. Without the Locks API, only an old one counts as abandoned. */
async function ifAbandoned<T>(run: Saved, work: () => Promise<T>): Promise<T | null> {
  if (!navigator.locks) return Date.now() - run.at > 5 * 60_000 ? work() : null;
  return navigator.locks.request(PREFIX + run.id, { ifAvailable: true }, (lock) => (lock ? work() : null)) as Promise<T | null>;
}

export async function closeMessage({ id, body, seed }: Saved) {
  const sdk = await loadSdk();
  const { network, facilitator } = body.open.fields;
  return { close: sdk.signSessionClose({ network, sessionId: id, facilitator }, sdk.deriveMlDsa65Keypair(sdk.base64ToBytes(seed))) };
}

/**
 * Closes the session. If the server doesn't know it, the deposit may be paid but not recorded: the identical open request
 * finishes that, and can't pay twice. Then it closes again.
 */
export async function recover(run: Saved, send: Send, pauseMs = 1500): Promise<Recovery> {
  const later = (message: unknown): Recovery => ({ outcome: 'later', message: typeof message === 'string' ? message : 'PQ402 did not answer.' });
  const attempt = async (path: string, body: object) => {
    for (let i = 0; ; i += 1) {
      const answer = await send(path, body).catch(() => null);
      if (answer && answer.status < 500) return answer;
      if (i >= 3) return answer;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  };
  const close = await closeMessage(run);
  let closed = await attempt('/sessions/close', close);
  if (closed?.status === 404 && closed.body.error === 'session_not_found') {
    const opened = await attempt('/sessions/open', run.body);
    if (opened?.status !== 200) {
      // These say for certain that this deposit was never paid. One that was "already used" was paid, so its record stays.
      if (opened && opened.status !== 429 && opened.body.charged === false && opened.body.error !== 'deposit_already_used') { forget(run.id); return { outcome: 'nothing' }; }
      return later(opened?.body.message);
    }
    closed = await attempt('/sessions/close', close);
  }
  if (closed?.status !== 200) return later(closed?.body.message);
  const statement = closed.body.statement as SignedSessionStatement;
  const problem = await statementProblem(run, statement);
  if (problem) return later(`The closing statement is wrong: ${problem}.`);
  forget(run.id);
  return { outcome: 'refunded', statement, refunded: statement.fields.refunded, refundTransaction: statement.fields.refundTransaction };
}

/** The same checks as the SDK's client, for a run whose client is gone. */
async function statementProblem({ id, body, price }: Saved, statement: SignedSessionStatement): Promise<string | null> {
  const sdk = await loadSdk();
  const receiptKey = sdk.decodeReceiptKey(body.paymentPayload.accepted.extra?.receiptPublicKey);
  if (!receiptKey || !sdk.verifySessionStatement(statement, receiptKey).valid) return 'its signature is not valid';
  const { fields } = statement, opened = body.open.fields;
  if (fields.sessionId !== id || fields.cap !== opened.cap || fields.depositTransaction !== opened.depositTransaction) return 'it is for another session';
  if (BigInt(fields.spent) > BigInt(price)) return 'it charges for more than this run signed';
  return BigInt(fields.refunded) === BigInt(fields.cap) - BigInt(fields.spent) && fields.refundTransaction !== null ? null : 'the refund is not what was left';
}

let sweeping: Promise<Recovery[]> | null = null;
/** Finishes the runs that an earlier visit left behind. One pass for each page load. */
export function recoverAbandoned(): Promise<Recovery[]> {
  return (sweeping ??= (async () => {
    const found: Recovery[] = [];
    for (const run of savedRuns()) {
      const result = await ifAbandoned(run, () => recover(run, post)).catch((): Recovery => ({ outcome: 'later', message: 'PQ402 did not answer.' }));
      if (result) found.push(result);
    }
    return found;
  })().finally(() => { sweeping = null; }));
}
const post: Send = async (path, body) => {
  const response = await fetchInTime(`/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};
