'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FacilitatorStatus } from '@pq402xyz/sdk';
import { readTestNetwork } from '@/lib/test-network-client';
import type { TestNetworkState } from '@/lib/test-network-rules';
import { Copy } from '../Code';
import css from '../page.module.css';
import { TestNetworkNotice } from './TestNetworkNotice';
import kit from './Tool.module.css';
import own from './StatusTool.module.css';

type Status = FacilitatorStatus & { replayProtection?: { store: 'redis' | 'memory'; ready: boolean }; testNetwork?: TestNetworkState };
type Timing = { ok: boolean; ms: number };
type Snapshot = { at: Date; status: Status | null; timings: { label: string; what: string; result: Timing }[] };
const EVERY_MS = 20_000;
const REQUESTS = [
  { label: 'GET /api/v1/status', what: 'PQ402 and its reading of the test network, up to 10 seconds old' },
  { label: 'GET /api/v1/supported', what: 'PQ402 only' },
  { label: 'Test network RPC', what: 'Solana’s own server, called from your browser' },
];
const BRIDGE = 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.';
/** A server that never answers counts as not answering. */
const limit = () => AbortSignal.timeout(8_000);
const WAITING = 'Checking';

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
      timed<Status>(() => fetch('/api/v1/status', { cache: 'no-store', signal: limit() })),
      timed<unknown>(() => fetch('/api/v1/supported', { cache: 'no-store', signal: limit() })),
      timed<{ result?: string }>(() => fetch('https://edgenet.solana.com', { method: 'POST', signal: limit(), headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' })),
    ]);
    readTestNetwork(status.body);
    setSnap({
      at: new Date(), status: status.body?.facilitator ? status.body : null,
      timings: [status.timing, supported.timing, { ...rpc.timing, ok: rpc.timing.ok && rpc.body?.result === 'ok' }].map((result, i) => ({ ...REQUESTS[i]!, result })),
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
  const bridge = Boolean(s?.modes?.includes('solana-mainnet-bridge'));
  // Without an answer from /status nothing is known about these, so none of them is called down.
  const problems = s ? [
    ...(s.testNetwork === 'ended' ? ['The test network isn’t available'] : s.testNetwork === 'down' ? ['The test network isn’t answering']
      : [s.health !== 'ok' && 'The test network isn’t answering', !s.ok && 'Test network settlement isn’t ready']),
    !bridge && 'Mainnet Bridge Mode is off',
    !guarded && (replay?.store === 'memory' ? 'Replay protection covers one server' : 'Replay protection isn’t answering'),
  ].filter(Boolean) : [];
  const title = !snap ? 'Checking' : !s ? 'Status couldn’t be loaded' : problems.length > 1 ? 'Several services need attention'
    : problems[0] || (snap.timings.every((t) => t.result.ok) ? 'All systems operational' : 'A request from your browser failed');
  const ended = s?.testNetwork === 'ended';
  const known = (value: boolean) => (!snap ? undefined : s ? value : null);

  return (
    <div className={css.row}>
      <div className={css.side}>
        <h2 className="title"><span role="status">{title}</span></h2>
        <p>{snap ? `Checked at ${snap.at.toLocaleTimeString('en-GB')}, your time. Refreshes every 20 seconds while this tab is visible.` : 'Checking PQ402 and the test network.'}</p>
        <button type="button" className={css.button} disabled={busy} onClick={() => void refresh()}>{busy ? 'Checking' : 'Check again'}</button>
      </div>
      <div className={css.main}>
        <TestNetworkNotice />
        <dl className={own.services}>
          <Item label="Test network" state={known(s?.health === 'ok')} good="Operational" bad={ended ? 'Not available' : 'Not answering'} detail={s?.slot ? `Slot ${s.slot.toLocaleString('en-US')}` : ''} />
          <Item label="Test network settlement" state={known(Boolean(s?.ok))} good="Ready to settle" bad={ended ? 'Not available' : 'Not ready'} detail="" />
          <Item label="Mainnet Bridge Mode" state={known(bridge)} good="Accepting payments" bad="Off" detail={bridge ? BRIDGE : ''} waiting={BRIDGE} />
          <Item label="Replay protection" state={known(guarded)} good="Operational" bad={replay?.store === 'memory' ? 'One server' : 'Not answering'} detail={guarded ? 'Each payment can settle only once.' : replay?.store === 'memory' ? 'Payments are tracked on this server only.' : 'Payments are paused until it recovers.'} />
        </dl>
        {/* Laid out before the first answer, so nothing below moves and /status#feed stays on the feed. */}
        {(s || !snap) && (
          <>
            <dl className={`${css.rows} ${kit.sheet}`}>
              <div><dt>Test network version</dt><dd>{s ? s.solanaCore ?? 'Unknown' : WAITING}</dd></div>
              <div><dt>Facilitator address</dt><dd className={own.address}><code>{s ? s.facilitator.address : WAITING}</code><span style={s ? undefined : { visibility: 'hidden' }}><Copy text={s?.facilitator.address ?? ''} label="Copy address" /></span></dd></div>
              <div><dt>Address type</dt><dd>ML-DSA-44, pays the network fee</dd></div>
              <div><dt>Balance</dt><dd>{!s ? WAITING : s.facilitator.balanceLamports === null ? 'Unknown' : `${(Number(s.facilitator.balanceLamports) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 9 })} test SOL`}</dd></div>
            </dl>
          </>
        )}
        <div className={`${css.tableWrap} ${kit.framed}`}>
          <table className={css.table}>
            <thead><tr><th scope="col">Response time from your browser</th><th scope="col" data-num>Result</th><th scope="col" data-num>Time</th></tr></thead>
            <tbody>{REQUESTS.map(({ label, what }, i) => {
              const result = snap?.timings[i]?.result;
              return <tr key={label}><td><code>{label}</code><br /><span className={css.note}>{what}</span></td><td data-num>{result ? (result.ok ? 'OK' : 'Failed') : WAITING}</td><td data-num>{result ? `${result.ms.toLocaleString('en-US')} ms` : ''}</td></tr>;
            })}</tbody>
          </table>
        </div>
        <p className={css.note}>This page shows current readings. To call <code>/verify</code> and <code>/settle</code>, open the <a href="/playground">API Playground</a>.</p>
      </div>
    </div>
  );
}

/** `state` is undefined while the first answer is on its way, and null when it couldn't be loaded. */
function Item({ label, state, good, bad, detail, waiting = '' }: { label: string; state: boolean | null | undefined; good: string; bad: string; detail: string; waiting?: string }) {
  return <div data-state={state == null ? 'warn' : state ? 'pass' : 'fail'}><dt>{label}</dt><dd><b>{state === undefined ? WAITING : state === null ? 'Couldn’t be loaded' : state ? good : bad}</b><small>{state == null ? waiting : detail}</small></dd></div>;
}
