'use client';
import { useMemo, useState } from 'react';
import type { CheckDone, Dissection } from '@/lib/inspect-dissect';
import type { InspectorLib, Source } from './InspectorTool';
import css from '../page.module.css';
import kit from './Tool.module.css';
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
  const verdict = !finished ? '' : lib.allPassed(done) ? 'All signatures and addresses are valid.' : bad ? `${bad} check${bad === 1 ? '' : 's'} failed. Don’t rely on this transaction.` : 'Some signers weren’t verified. See the results below.';

  return (
    <section className={tool.verify} aria-label="Signature verification">
      <div className={css.actions}><button type="button" className={css.button} disabled={busy} onClick={() => void verify()}>Verify the signatures</button></div>
      <p role="status" className={tool.verdict}>{busy ? 'Verifying' : verdict || 'Not verified yet'}</p>
      <dl className={`${css.rows} ${kit.sheet}`}>
        {planned.map(({ key, label }, i) => {
          const result = done[i];
          return (
            <div key={key} data-state={result?.state === 'pass' ? 'pass' : 'wait'}>
              <dt>{label}</dt>
              <dd>{result ? <><span className={css.state}>{STATES[result.state]}.</span> {result.detail} <span className={tool.time}>Time: {time(result.ms)}</span></> : 'Not verified yet'}</dd>
            </div>
          );
        })}
      </dl>
      <p className={css.note}>Verification runs in this browser. A pass means that the key in the transaction signed this message and that the signer’s address belongs to that key. {source.from === 'paste' ? 'To confirm that a transaction settled, look it up by its ID.' : 'The test network’s RPC supplied these bytes and the confirmation.'}</p>
    </section>
  );
}
