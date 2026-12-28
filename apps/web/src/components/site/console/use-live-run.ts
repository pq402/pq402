'use client';
import { useRef, useState } from 'react';
import { loadSdk, runLivePayment, type PaymentProgress, type PaymentResult, type PaymentStep } from '@/lib/live-payment';

/** A payment made on this page. `bytes` comes from Edgenet's own copy of the transaction, so it can arrive late or not at all. */
export type Payment = PaymentResult & { ms: number; bytes: number | null };
/** Times come from performance.now(), as each step reports that it is starting. */
export type Run = { phase: 'running' | 'failed'; from: number; steps: { id: PaymentStep; at: number }[]; end: number; made: PaymentProgress; error: string };

/** Fetches the SDK as soon as someone reaches for the button. A failure here shows up in the run itself. */
export const warm = () => { loadSdk().catch(() => {}); };

function explain(caught: unknown) {
  if (caught instanceof TypeError) return 'PQ402 could not be reached. Check your connection and try again.';
  const text = caught instanceof Error ? caught.message : 'Something went wrong';
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** One real Edgenet payment at a time. `run` is the one in progress, or the last one if it failed. */
export function useLiveRun(onSettled: (id: string) => void) {
  const [run, setRun] = useState<Run | null>(null);
  const [payments, setPayments] = useState<Payment[]>([]);
  const busy = useRef(false);

  async function start() {
    if (busy.current) return;
    busy.current = true;
    const from = performance.now();
    setRun({ phase: 'running', from, steps: [], end: 0, made: {}, error: '' });
    try {
      const paid = await runLivePayment((id, made) => {
        const at = performance.now();
        setRun((r) => r && { ...r, steps: [...r.steps, { id, at }], made: { ...r.made, ...made } });
      });
      if (paid.receipt.fields.transaction !== paid.transaction) throw new Error('The receipt names a different transaction');
      const ms = performance.now() - from;
      setPayments((all) => [{ ...paid, ms, bytes: null }, ...all]);
      setRun(null);
      onSettled(paid.transaction);
      void measure(paid.transaction);
    } catch (caught) {
      const end = performance.now();
      setRun((r) => r && { ...r, phase: 'failed', end, error: explain(caught) });
    } finally { busy.current = false; }
  }

  async function measure(id: string) {
    try {
      const { fetchTransaction } = await import('@/lib/inspect');
      const found = await fetchTransaction(id);
      if (found) setPayments((all) => all.map((p) => (p.transaction === id ? { ...p, bytes: found.wire.length } : p)));
    } catch { /* The payment settled. Its size is simply not shown. */ }
  }

  return { run, payments, start };
}
