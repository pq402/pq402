'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FacilitatorStatus } from '@pq402xyz/sdk';
import { Copy } from '../Code';
import css from '../page.module.css';

type Status = FacilitatorStatus & { replayProtection?: { store: 'redis' | 'memory'; ready: boolean } };
type Timing = { ok: boolean; ms: number };
type Snapshot = { at: Date; status: Status | null; timings: { label: string; what: string; result: Timing }[] };
const EVERY_MS = 20_000;

async function timed<T>(request: () => Promise<Response>): Promise<{ timing: Timing; body: T | null }> {
  const start = performance.now();
  try {
    const response = await request();
    const body = (await response.json()) as T;
    return { timing: { ok: response.ok, ms: Math.round(performance.now() - start) }, body };
  } catch { return { timing: { ok: false, ms: Math.round(performance.now() - start) }, body: null }; }
}

export function StatusTool() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(true);
  const running = useRef(false);

  const refresh = useCallback(async () => {
    if (running.current) return;
    running.current = true; setBusy(true);
    const [status, supported, rpc] = await Promise.all([
      timed<Status>(() => fetch('/api/v1/status', { cache: 'no-store' })),
      timed<unknown>(() => fetch('/api/v1/supported', { cache: 'no-store' })),
      timed<{ result?: string }>(() => fetch('https://edgenet.solana.com', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' })),
    ]);
    setSnap({
      at: new Date(), status: status.body?.facilitator ? status.body : null,
      timings: [
        { label: 'GET /api/v1/status', what: 'Facilitator, including its own calls to Edgenet', result: status.timing },
        { label: 'GET /api/v1/supported', what: 'Facilitator alone', result: supported.timing },
        { label: 'edgenet.solana.com', what: 'Solana’s Edgenet RPC, called directly', result: { ...rpc.timing, ok: rpc.timing.ok && rpc.body?.result === 'ok' } },
      ],
    });
    running.current = false; setBusy(false);
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, EVERY_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const s = snap?.status;
  const replay = s?.replayProtection;
  // Without a shared store the site still runs, but separate servers would not see each other's payments.
  const guarded = replay?.store === 'redis' && replay.ready;
  const healthy = Boolean(s?.ok && guarded && snap?.timings.every((t) => t.result.ok));
  const title = !snap ? 'Checking' : healthy ? 'Everything is answering' : 'Something needs attention';

  return (
    <div className={css.row}>
      <div className={css.side}>
        <h2 className="title"><span role="status">{title}</span></h2>
        <p>{snap ? `Checked at ${snap.at.toLocaleTimeString('en-GB')}, your time. Refreshes every 20 seconds while this tab is open.` : 'Asking the facilitator and Edgenet.'}</p>
        <button type="button" className={css.button} disabled={busy} onClick={() => void refresh()}>{busy ? 'Checking' : 'Check again'}</button>
      </div>
      <div className={css.main}>
        <dl className={css.rows}>
          <Item label="Edgenet" state={!snap ? undefined : s?.health === 'ok'} good="Healthy" bad="Not answering" detail={s?.slot ? `Slot ${s.slot.toLocaleString('en-US')}` : ''} />
          <Item label="Facilitator" state={!snap ? undefined : Boolean(s?.ok)} good="Ready to settle" bad="Not ready" detail="" />
          <Item label="Mainnet Bridge Mode" state={!snap ? undefined : Boolean(s?.modes?.includes('solana-mainnet-bridge'))} good="Checking payments" bad="Not taking payments" detail="Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt." />
          <Item label="Replay protection" state={!snap ? undefined : guarded} good="Redis is answering" bad={replay?.store === 'memory' ? 'No shared store' : 'Redis is not answering'} detail={guarded ? 'A test reservation was just written.' : replay?.store === 'memory' ? 'Payments are tracked on one server only.' : 'Settlement is refused until it returns.'} />
        </dl>
        {s && (
          <dl className={css.rows}>
            <div><dt>Edgenet version</dt><dd>{s.solanaCore ?? 'Unknown'}</dd></div>
            <div><dt>Facilitator address</dt><dd data-mono>{s.facilitator.address}</dd></div>
            <div><dt>Address type</dt><dd>ML-DSA-44, pays the network fee</dd></div>
            <div><dt>Balance</dt><dd>{s.facilitator.balanceLamports === null ? 'Unknown' : `${(Number(s.facilitator.balanceLamports) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 9 })} Edgenet SOL (test money, no value)`}</dd></div>
          </dl>
        )}
        {s && <div className={css.actions}><Copy text={s.facilitator.address} label="Copy address" /></div>}
        {snap && (
          <div className={css.tableWrap}>
            <table className={css.table}>
              <thead><tr><th scope="col">Response time from your browser</th><th scope="col" data-num>Result</th><th scope="col" data-num>Time</th></tr></thead>
              <tbody>{snap.timings.map((t) => <tr key={t.label}><td><code>{t.label}</code><br /><span className={css.note}>{t.what}</span></td><td data-num>{t.result.ok ? 'OK' : 'Failed'}</td><td data-num>{t.result.ms.toLocaleString('en-US')} ms</td></tr>)}</tbody>
            </table>
          </div>
        )}
        <p className={css.note}>These are live readings, not history. To test <code>/verify</code> and <code>/settle</code>, use the <a href="/playground">API playground</a>.</p>
      </div>
    </div>
  );
}

function Item({ label, state, good, bad, detail }: { label: string; state?: boolean; good: string; bad: string; detail: string }) {
  return <div data-state={state === undefined ? 'warn' : state ? 'pass' : 'fail'}><dt>{label}</dt><dd>{state === undefined ? 'Checking' : <><span className={css.state}>{state ? good : bad}.</span> {detail}</>}</dd></div>;
}
