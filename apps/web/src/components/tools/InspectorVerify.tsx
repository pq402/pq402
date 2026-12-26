'use client';
import { useMemo, useState } from 'react';
import type { CheckDone, Dissection } from '@/lib/inspect-dissect';
import type { InspectorLib, Source } from './InspectorTool';
import css from '../page.module.css';
import tool from './InspectorTool.module.css';

const STATES = { pass: 'Passed', fail: 'Failed', unsigned: 'Not signed', skipped: 'Not verified', computed: 'Computed' };
/** Browsers round their clocks, some to a whole millisecond. */
const time = (ms: number) => (ms < 0.1 ? 'under 0.1 ms' : `${ms.toFixed(1)} ms`);

export function InspectorVerify({ lib, found, source }: { lib: InspectorLib; found: Dissection; source: Source }) {
  const requested = source.from === 'edgenet' ? source.id : undefined;
  const planned = useMemo(() => lib.planChecks(found, requested), [lib, found, requested]);
  const [done, setDone] = useState<CheckDone[]>([]);
  const [busy, setBusy] = useState(false);

  async function verify() {
    setBusy(true); setDone([]);
    const results: CheckDone[] = [];
    for (const check of planned) {
      // Lets the browser paint each result before the next check starts.
      await new Promise((resolve) => setTimeout(resolve));
      results.push(lib.runCheck(check));
      setDone([...results]);
    }
    setBusy(false);
  }

  const finished = done.length === planned.length;
  const bad = done.filter(({ state }) => state === 'fail').length;
  const verdict = !finished ? '' : lib.allPassed(done) ? 'Every signature and address checks out.' : bad ? `${bad} check${bad === 1 ? '' : 's'} failed. Don’t rely on this transaction.` : 'Not every signer could be verified.';

  return (
    <section className={tool.verify} aria-label="Signature verification">
      <div className={css.actions}><button type="button" className={css.button} disabled={busy} onClick={() => void verify()}>Verify ML-DSA-44 signatures locally in browser</button></div>
      <p role="status" className={tool.verdict}>{busy ? 'Checking' : verdict || 'Not checked yet'}</p>
      <dl className={css.rows}>
        {planned.map(({ key, label }, i) => {
          const result = done[i];
          return (
            <div key={key} data-state={result?.state === 'pass' ? 'pass' : 'wait'}>
              <dt>{label}</dt>
              <dd>{result ? <><span className={css.state}>{STATES[result.state]}.</span> {result.detail} <span className={tool.time}>Measured here: {time(result.ms)}</span></> : 'Not checked yet'}</dd>
            </div>
          );
        })}
      </dl>
      <p className={css.note}>These checks run in this browser and need no server. A pass means the key in the transaction signed exactly this message, and the signer’s address comes from that key. It doesn’t prove that the transaction landed. The bytes came from {source.from === 'paste' ? 'your paste, so nothing here shows that Edgenet has seen them' : 'Edgenet’s RPC, which is also what says the transaction was confirmed'}.</p>
    </section>
  );
}
