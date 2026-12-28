import type { ReactNode } from 'react';
import { MAINNET_TOOLS, MAINNET_TOTAL, TOOLS, type ChatState, type Entry, type MainnetAsset, type MainnetStage, type Payment, type Signed } from '@/lib/agent-chat-rules';
import { formatSol } from '@/lib/agent-policy-rules';
import { encodeReceipt, transactionPath, VERIFY_PATH } from '@/lib/receipt-link';
import { Copy } from '../Code';
import { Mark } from './AgentTrace';
import { QuantumProof } from './QuantumProof';
import css from './AgentChat.module.css';

type State = 'idle' | 'working' | 'pass' | 'fail';
const WORDS: Record<State, string> = { idle: 'Not reached', working: 'Working', pass: 'Done', fail: 'Refused' };
const RESULT: Record<Payment['state'], string> = { price: 'Asking for the price', paying: 'Paying', settled: 'Paid', refused: 'Refused', failed: 'Stopped', unknown: 'Not confirmed' };

type Step = [State, string];
/** What a payment costs, in the asset it is paid in. */
export const priceOf = ({ call, lamports, network, asset = 'SOL', amount }: Pick<Payment, 'call' | 'lamports' | 'network' | 'asset' | 'amount'>) =>
  network === 'mainnet' ? money(amount ?? MAINNET_TOOLS[call.name].price[asset], asset) : `${formatSol(lamports)} test SOL`;
/** Exact, without trailing zeros: 0.02 USDC, 0.0002 SOL. */
export const money = (amount: number, asset: MainnetAsset) => {
  const places = asset === 'USDC' ? 6 : 9;
  return `${(amount / 10 ** places).toFixed(places).replace(/(\.\d\d+?)0+$/, '$1')} ${asset}`;
};

/**
 * Only what is known. On the test network the server checks the budget and settles in one request, so that is one step here.
 * A payment that stopped, was never confirmed or was turned down in the browser (it has no time) doesn't show steps it may not have reached.
 */
function stepsOf({ state, stage, network, ms, signed = [] }: Payment): Step[] | null {
  const has = (step: Signed['step']) => signed.some((one) => one.step === step);
  if (network === 'mainnet') {
    if (state !== 'price' && state !== 'paying') return null;
    const now = MAINNET_STAGES.indexOf(stage ?? 'price');
    const at = (n: number): State => (n < now ? 'pass' : n === now ? 'working' : 'idle');
    return [
      [at(0), now > 0 ? 'HTTP 402, price received' : 'HTTP 402, asking for the price'],
      [at(1), now > 1 ? 'Post-quantum authorization signed, ML-DSA-65' : 'Signing your post-quantum authorization, ML-DSA-65'],
      [at(2), `${now > 2 ? 'Approved' : 'Approve'} in your wallet. Solana settles this transfer with Ed25519.`],
      [at(3), now > 3 ? 'Finalized on Mainnet' : 'Waiting for Mainnet to finalize, typically 10 to 30 seconds'],
      [at(4), 'Checking the post-quantum receipt, ML-DSA-65'],
    ];
  }
  const refused = state === 'refused' && ms !== undefined;
  if (state !== 'price' && state !== 'paying' && !refused) return null;
  const asking = state === 'price', budget = has('budget') || !asking, payment = has('payment');
  return [
    [budget ? 'pass' : 'working', budget ? 'Post-quantum budget signed, ML-DSA-65' : 'Signing your post-quantum budget, ML-DSA-65'],
    [!asking ? 'pass' : budget ? 'working' : 'idle', asking ? 'HTTP 402, asking for the price' : 'HTTP 402, price received'],
    [payment ? 'pass' : state === 'paying' ? 'working' : 'idle', payment ? 'Post-quantum payment signed, ML-DSA-44' : 'Post-quantum payment signature, ML-DSA-44'],
    [refused ? 'fail' : payment ? 'working' : 'idle', refused ? 'Refused by the signed budget' : 'Checking the budget, then settling'],
    ['idle', refused ? 'Nothing was paid' : 'Post-quantum receipt, ML-DSA-65'],
  ];
}
const MAINNET_STAGES: MainnetStage[] = ['price', 'authorizing', 'approving', 'settling', 'receipt'];
/** Where a transaction can be read: here for the test network, on Solana Explorer for Mainnet. */
const transactionUrl = (id: string, network: Payment['network']) => (network === 'mainnet' ? `https://explorer.solana.com/tx/${encodeURIComponent(id)}` : transactionPath(id));
/** Null when a link can't be made, so one odd value never takes the page down. */
const link = (make: () => string) => { try { return make(); } catch { return null; } };

type RailProps = { state: ChatState; heading: 'h2' | 'h3'; build?: (payment?: Payment) => ReactNode; onResume: (paymentId: string) => void };
/** The budget or the limit, and every payment, newest first. */
export function PaymentRail({ state, heading: Heading, build, onResume }: RailProps) {
  const { budget, session, certificate, entries, asset, limit } = state;
  const real = state.network === 'mainnet', busy = state.busy !== null;
  const payments = entries.flatMap((entry) => (entry.kind === 'payment' ? [entry] : [])).reverse();
  const cap = Number(session?.cap ?? budget.cap), left = Number(session?.remaining ?? budget.cap);
  const words = certificate ? `${formatSol(left)} of ${formatSol(cap)} test SOL` : 'Signed with your first task';
  return (
    <div className={css.rail}>
      <div className={css.head}><Heading>Payments</Heading>{state.mainnet !== null && <span className={css.tag}>{real ? 'Solana Mainnet' : 'Solana test network'}</span>}</div>
      <div className={css.left}>
        {real ? <p><span>Limit</span><b>{money(limit, asset)} per payment, {money(limit * MAINNET_TOTAL, asset)} in total</b></p> : <>
          <p><span>Budget left</span><b>{words}</b></p>
          <div role="meter" aria-label="Budget left" aria-valuemin={0} aria-valuemax={cap / 1e9} aria-valuenow={certificate ? left / 1e9 : 0} aria-valuetext={words}><span style={{ transform: `scaleX(${certificate && cap ? left / cap : 0})` }} /></div>
        </>}
      </div>
      <div className={css.payments} data-empty={!payments.length || undefined} data-lenis-prevent tabIndex={payments.length ? 0 : undefined} role="group" aria-label="Payments, newest first">
        {payments.length === 0 && <>
          <p className={css.none}>{real
            ? 'Your first payment puts two post-quantum signatures here: yours on the authorization and PQ402’s on the receipt.'
            : 'Your first payment puts three post-quantum signatures here: yours on the budget, the agent’s on the payment and PQ402’s on the receipt.'}</p>
          {build?.()}
        </>}
        {payments.map(({ id, payment }, i) => <PaymentCard key={id} payment={payment} newest={i === 0} build={i === 0 && build?.(payment)} busy={busy} earlier={isEarlier(entries, id)} onResume={() => onResume(id)} />)}
      </div>
    </div>
  );
}

/** The payment in the conversation on wide screens, where the rail has the rest. */
export const PaymentLine = ({ payment }: { payment: Payment }) => (
  <p className={css.line} data-state={payment.state}><b>{RESULT[payment.state]}</b> {TOOLS[payment.call.name].label}, {priceOf(payment)}</p>
);

/** Brought back by the page: it comes before anything the visitor asked for here, or it was never timed. */
export function isEarlier(entries: Entry[], id: string): boolean {
  const at = entries.findIndex((entry) => entry.id === id), entry = entries[at];
  if (entry?.kind !== 'payment' || entry.payment.network !== 'mainnet') return false;
  return !entries.slice(0, at).some(({ kind }) => kind === 'user') || (entry.payment.state === 'unknown' && entry.payment.ms === undefined);
}
type CardProps = { payment: Payment; newest?: boolean; build?: ReactNode; busy?: boolean; earlier?: boolean; onResume?: () => void };
/** The newest payment is open, like any without a known result, and the ones before it are closed. `build` goes under its signatures. */
export function PaymentCard({ payment, newest = true, build, busy, earlier, onResume }: CardProps) {
  const { call, network, state, bought, reason, signed } = payment;
  const steps = stepsOf(payment);
  const done = state === 'settled' ? bought : undefined;
  // One that was sent to Mainnet can be looked up before its result is known.
  const id = done?.transaction ?? (network === 'mainnet' && (state === 'paying' || state === 'unknown') ? payment.transaction : undefined);
  const transaction = id && link(() => transactionUrl(id, network));
  const receipt = done && link(() => `${VERIFY_PATH}#receipt=${encodeReceipt(done.receipt)}`);
  const result = earlier ? `Earlier payment, ${RESULT[state].toLowerCase()}` : RESULT[state];
  return (
    <article className={css.card} data-state={state} aria-label={`${TOOLS[call.name].label}: ${result}`}>
      <details open={newest || state === 'unknown'}>
        <summary><strong>{TOOLS[call.name].label}</strong><small>{result}</small><span>{priceOf(payment)}</span></summary>
        <div className={css.inside}>
          {steps && <ol className={css.stages}>{steps.map(([mark, words], i) => <li key={i} data-mark={mark}><Mark state={mark} label={WORDS[mark]} /><span>{whole(words)}</span></li>)}</ol>}
          {!steps && !reason && state !== 'settled' && <p className={css.stopped}>{RESULT[state]}</p>}
          {reason && <p className={css.reason}>{reason}</p>}
          {id && (
            <dl>
              <div><dt>Transaction</dt><dd><a href={transaction ?? VERIFY_PATH} target="_blank" rel="noopener"><code>{id.slice(0, 8)}…{id.slice(-8)}</code><NewTab /></a></dd><dd><Copy text={id} what="transaction ID" /></dd></div>
              {done && <div><dt>Receipt</dt><dd>{done.receiptValid ? whole('Post-quantum, ML-DSA-65 signature valid') : 'Not valid for this payment'}</dd><dd>{receipt && <a className={css.verify} href={receipt} target="_blank" rel="noopener">Verify<NewTab /></a>}</dd></div>}
            </dl>
          )}
          {state === 'unknown' && network === 'mainnet' && onResume && <button type="button" className={css.again} aria-disabled={busy} onClick={() => { if (!busy) onResume(); }}>Check again</button>}
          {signed && <QuantumProof signed={signed} network={network} />}
          {build}
        </div>
      </details>
    </article>
  );
}

/** The name of an algorithm never breaks at its hyphens. */
const whole = (text: string) => text.split(/(ML-DSA-\d\d)/).map((part, i) => (i % 2 ? <span key={i} className={css.whole}>{part}</span> : part));
const NewTab = () => <span className="sr-only"> (opens a new tab)</span>;
