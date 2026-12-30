'use client';
import { useState } from 'react';
import type { ProofRecord } from '@/content/proof';
import { loadSdk } from '@/lib/live-payment';
import type { ProofCheck as Check } from './check-payment.mjs';

export type ProofRun = { flip: boolean; checks?: Check[]; error?: string };

/** Loads the saved payment and checks it in this browser. /proof and the home page both use it. */
export function useProofCheck(file: string) {
  const [run, setRun] = useState<ProofRun | null>(null);
  const working = run !== null && !run.checks && !run.error;

  async function start(flip = false) {
    if (working) return;
    setRun({ flip });
    try {
      const [sdk, { checkPayment, changeOneByte }, answer] = await Promise.all([loadSdk(), import('./check-payment.mjs'), fetch(file)]);
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      const record = (await answer.json()) as ProofRecord;
      setRun({ flip, checks: checkPayment(flip ? changeOneByte(record, sdk) : record, sdk) });
    } catch { setRun({ flip, error: 'The payment file didn’t load. Check your connection and try again.' }); }
  }
  return { run, working, start };
}
