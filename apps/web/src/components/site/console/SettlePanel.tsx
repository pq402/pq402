'use client';
import type { PaymentStep } from '@/lib/live-payment';
import { budget, MESSAGE_BYTES } from '@/lib/budget';
import type { FeedItem } from '@/lib/feed';
import { Unbroken } from '../../ui';
import css from './console.module.css';
import { Box, Clock, CopyButton, duration, Head, n, short } from './parts';
import type { ProofRun } from '../../proof/use-proof-check';
import type { Payment, Run } from './use-live-run';

const { perSigner, signatures, total, limit, left } = budget('mldsa', 'v2');
/** A SOL transfer with two ML-DSA-44 signers. The version, header, blockhash and counts take the first 42 bytes. */
const LAYOUT = [
  [0, 'version 0x82, header, blockhash', 42],
  [42, 'addresses, limits, transfer', MESSAGE_BYTES - 42],
  [MESSAGE_BYTES, 'signer 1, ML-DSA-44', perSigner],
  [MESSAGE_BYTES + perSigner, 'signer 2, ML-DSA-44', perSigner],
  [total, 'free', left],
] as const;

/** What one settlement looks like on the wire. Without `bytes` it is the known size of a payment, not of one transaction. */
export function Wire({ bytes = total }: { bytes?: number }) {
  if (bytes !== total) return <Box name="TransactionV2 (0x82)" fact={`${n(bytes)} / ${n(limit)} B`}><p className={css.boxNote}>This transaction isn’t the usual size. The Transaction Inspector shows every byte.</p></Box>;
  return (
    <>
      <Box name="TransactionV2 (0x82)" fact={<><b>{n(total)}</b> / {n(limit)} B</>}>
        <table className={css.wire}>
          <caption className="sr-only">Byte layout: where each part starts, what it is and its size</caption>
          <tbody>{LAYOUT.map(([at, name, size], i) => <tr key={at} data-kind={i === 2 || i === 3 ? 'signer' : i === 4 ? 'free' : undefined}><td>{n(at)}</td><th scope="row">{name}</th><td>{n(size)}</td></tr>)}</tbody>
        </table>
      </Box>
      <p className={`${css.pair} ${css.under}`}><strong>Two signers, {n(signatures)} bytes</strong><span>0 Ed25519 signers</span></p>
    </>
  );
}

const inspector = (id: string) => `/inspector?tx=${id}`;

/** One settlement from the feed, or one made here. Only a payment made here has a receipt, because receipts name the payer. */
export function Settlement({ item, mine, when, ended, onReceipt }: { item: FeedItem; mine?: Payment; when: string; ended: boolean; onReceipt: () => void }) {
  const edgenet = item.mode === 'solana-edgenet-pq';
  if (!edgenet) return (
    <>
      <Head over={<code>{short(item.id)}</code>} aside={`Settled ${when}`} title="Mainnet Bridge payment" sub={`Solana Mainnet, ${item.asset}`} />
      <div className={css.panel}><p><Unbroken>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</Unbroken></p></div>
      <div className={css.panel}><p className={css.pair}><strong>Mainnet signature</strong><CopyButton text={item.id} what="the Mainnet signature" /></p><code className={css.id}>{item.id}</code></div>
      <a className={css.more} href={item.link} target="_blank" rel="noopener">Open in Solana Explorer<span className="sr-only"> (opens in a new tab)</span></a>
    </>
  );
  const bytes = mine?.bytes ?? item.bytes;
  return (
    <>
      <Head over={mine ? 'Your payment' : <code>{short(item.id)}</code>} aside={mine ? `Settled in ${duration(mine.ms)}` : `Settled ${when}`} title="Dual ML-DSA-44 payment" sub={`Solana test network, test ${item.asset}`} fact={mine ? 'Receipt valid' : 'Settled'} ok />
      {bytes ? <Wire bytes={bytes} /> : <Wire />}
      <div className={css.panel}>
        <p className={css.pair}><strong>BLAKE3 transaction ID</strong><CopyButton text={item.id} what="the transaction ID" /></p>
        <code className={css.id}>{item.id}</code>
        {mine
          ? <><p className={css.pair}><strong>ML-DSA-65 receipt</strong><button type="button" className={css.copy} onClick={onReceipt}>View receipt</button></p><code className={css.id}>{mine.receipt.hash}</code></>
          : <p className={css.quiet}><Unbroken>The payer holds the ML-DSA-65 receipt. The public feed leaves receipts out because they name the payer.</Unbroken></p>}
      </div>
      {ended ? <p className={css.quiet}>This payment settled while Solana’s test network was running. Its ID can’t be looked up any more.</p> : <a className={css.more} href={inspector(item.id)}>Open in the Transaction Inspector</a>}
    </>
  );
}

/** The payment on /proof. Server code reads the file for these facts, and `checks` are only names until the browser has run them. */
export type Saved = { file: string; day: string; settledAt: string; amount: string; transaction: string; bytes: number; checks: { id: string; name: string }[] };

/** Stands in for the live run once the test network has ended. It is dated and called saved, and no check counts as passed before it ran here. */
export function SavedPayment({ saved, run, check }: { saved: Saved; run: ProofRun | null; check: () => void }) {
  const done = run?.checks, passed = done?.filter(({ ok }) => ok).length ?? 0, working = run !== null && !done && !run.error;
  const all = done !== undefined && passed === done.length;
  return (
    <>
      <Head over="Saved payment" aside={saved.day} title="Dual ML-DSA-44 payment" sub={`${saved.amount} test SOL, ${n(saved.bytes)} bytes`} fact={all ? 'Signatures valid' : undefined} ok />
      <Box name="payment.json" fact={done ? `${passed} of ${done.length} passed` : working ? 'checking' : 'not checked yet'}>
        <table className={css.wire}>
          <caption className="sr-only">Checks on this payment</caption>
          <tbody>
            {saved.checks.map(({ id, name }, i) => {
              const ok = done?.find((one) => one.id === id)?.ok;
              return <tr key={id} data-check={ok === undefined ? undefined : ok ? 'pass' : 'fail'}><td>{i + 1}</td><th scope="row">{name}</th><td>{ok === undefined ? 'waiting' : ok ? 'passed' : 'failed'}</td></tr>;
            })}
          </tbody>
        </table>
      </Box>
      <div className={css.panel}>
        <div role="status"><p><strong>{run?.error ?? (all ? 'Every check passed in this browser' : done ? 'This file doesn’t prove the payment' : working ? 'Checking the payment' : 'Check it in this browser')}</strong></p></div>
        <p className={css.quiet}><Unbroken>PQ402 paid its own API on Solana’s test network and saved the whole transaction. The network has ended, and the signatures can still be verified.</Unbroken></p>
        {run?.error && <button type="button" className={css.small} onClick={check}>Try again</button>}
        <p className={css.pair}><strong>BLAKE3 transaction ID</strong><CopyButton text={saved.transaction} what="the transaction ID" /></p>
        <code className={css.id}>{saved.transaction}</code>
      </div>
      <a className={css.more} href="/proof">See who signed what</a>
    </>
  );
}

/** Nothing to show yet: the layout every payment has, and an invitation to make one. */
export const NoSettlement = ({ reading, paused }: { reading: boolean; paused: boolean }) => (
  <>
    <Head over="Example layout" aside="No transaction selected" title="Dual ML-DSA-44 payment" sub="How a two-signer SOL transfer fits" />
    <Wire />
    <div className={css.panel}>
      <p><strong>{reading ? 'Reading the live feed' : paused ? 'No settlement to show' : 'Make the first one here'}</strong></p>
      {!paused && <p className={css.quiet}><Unbroken>Run live tx creates a wallet in this browser, funds it with test SOL and settles a real payment on Solana’s test network. Its BLAKE3 ID and ML-DSA-65 receipt appear here.</Unbroken></p>}
    </div>
  </>
);

/** `makes` describes a step until it has a real value to show in the same place. */
export const STEPS: { id: PaymentStep; label: string; makes: string; value: (r: Run['made']) => string | undefined }[] = [
  { id: 'key', label: 'Create an ML-DSA-44 wallet', makes: 'key stays in this browser', value: (r) => r.address && short(r.address) },
  { id: 'faucet', label: 'Fund it with test SOL', makes: 'test SOL faucet', value: (r) => r.faucetSignature && short(r.faucetSignature) },
  { id: 'challenge', label: 'Get the price', makes: 'HTTP 402', value: (r) => r.amount && `402, ${n(Number(r.amount))} lamports` },
  { id: 'settle', label: 'Settle the payment', makes: 'two ML-DSA-44 signers', value: (r) => r.transaction && short(r.transaction) },
  { id: 'proof', label: 'Verify the receipt', makes: 'ML-DSA-65, checked here', value: () => undefined },
];
const STATES = { idle: 'Not started', working: 'Working', done: 'Done', failed: 'Failed' };

/** The step in progress, or the one that failed. The SDK loads just before the first. */
export const stepOf = (run: Run) => Math.max(0, run.steps.length - 1);

export function LiveRun({ run, paused, retry }: { run: Run; paused: boolean; retry: () => void }) {
  const failed = run.phase === 'failed', at = stepOf(run);
  return (
    <>
      <Head over="Your payment" aside={failed ? `Stopped after ${duration(run.end - run.from)}` : <Clock from={run.from} />} title={failed ? 'This payment stopped' : 'Settling a real payment'} sub="Solana test network, test SOL" />
      <Box name="Live run" fact={failed ? `stopped at step ${at + 1}` : run.steps.length ? `step ${at + 1} of ${STEPS.length}` : 'loading the SDK'}>
        <ol className={css.steps}>
          {STEPS.map((step, i) => {
            const state = i < at ? 'done' : i > at ? 'idle' : failed ? 'failed' : 'working';
            const from = run.steps[i]?.at, to = run.steps[i + 1]?.at ?? run.end;
            return (
              <li key={step.id} data-state={state}>
                <i aria-hidden /><span className="sr-only">{STATES[state]}: </span>
                <span>{step.label}<small>{step.value(run.made) ?? step.makes}</small></span>
                <span>{from === undefined ? null : state === 'working' ? <Clock from={from} /> : duration(to - from)}</span>
              </li>
            );
          })}
        </ol>
      </Box>
      {failed
        ? <div className={css.panel} role="alert"><p><strong>{STEPS[at]!.label}: this step failed</strong></p><p>{run.error}</p>{!paused && <button type="button" className={css.small} onClick={retry}>Try again</button>}</div>
        : <div className={css.panel}><p className={css.quiet}>Each time is measured in this browser. The transaction ID and receipt appear when the network confirms the payment.</p></div>}
    </>
  );
}
