'use client';
import type { ReactNode } from 'react';
import type { Treasury } from '@/lib/transparency';
import { Copy } from '../Code';
import { DotArt } from '../dot-matrix';
import { vault } from '../dot-matrix/art/vault';
import own from './Balances.module.css';
import { sol, useLive, utc } from './use-live';

const names = { treasury: 'Treasury', reserve: 'Buyback reserve' };
const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

export function TreasuryTool({ treasury, reserve }: { treasury: string | null; reserve: string | null }) {
  const wallets = [{ name: 'treasury' as const, address: treasury }, { name: 'reserve' as const, address: reserve }].flatMap((w) => (w.address ? [{ ...w, address: w.address }] : []));
  const { data, failed } = useLive<Treasury>('/api/v1/treasury', wallets.length > 0);
  if (!wallets.length) return (
    <Panel>
      <h3>Treasury wallet</h3>
      <p className={own.figure}>Not published yet</p>
      <p className={own.status}>Once the treasury address is published, this panel will show it with its live SOL balance.</p>
      <Facts updated="Not yet" />
    </Panel>
  );
  const answer = data?.status === 'ok' ? data : null;
  // A balance counts only if it is for the very address on this page.
  const balance = (w: { name: string; address: string }) => answer?.wallets.find((x) => x.name === w.name && x.address === w.address)?.lamports;
  const live = wallets.every((w) => balance(w) !== undefined);
  const unread = !live && (failed || data !== null);
  return (
    <Panel>
      <h3>Live balances</h3>
      <ul className={own.wallets} aria-live="polite">
        {wallets.map((w) => {
          const lamports = balance(w);
          return (
            <li key={w.name}>
              <p>{names[w.name]}</p>
              <p className={own.figure} data-treasury={w.name} data-state={lamports !== undefined ? 'ok' : unread ? 'failed' : 'loading'}>{lamports !== undefined ? sol(lamports) : unread ? 'Unavailable' : 'Reading'}</p>
              <div className={own.wallet}>
                <code title={w.address}>{short(w.address)}</code>
                <Copy text={w.address} what={`${names[w.name].toLowerCase()} address`} />
                <a href={`https://solscan.io/account/${w.address}`} target="_blank" rel="noopener">Solscan<span className="sr-only">, {names[w.name].toLowerCase()} (opens in a new tab)</span></a>
              </div>
            </li>
          );
        })}
      </ul>
      <p className={own.status}>
        {live ? (failed ? 'The latest refresh failed, so these are the last balances we read.' : 'SOL only, not other tokens. Copy gives the full address.')
          : unread ? 'We couldn’t read Mainnet just now. This doesn’t mean the wallets are empty. We’ll try again in a minute, or you can look on Solscan.'
          : 'Asking Solana Mainnet. This usually takes a moment.'}
      </p>
      <Facts updated={live && answer ? utc(answer.updatedAt) : unread ? 'Not read' : 'Reading'} />
    </Panel>
  );
}

function Panel({ children }: { children: ReactNode }) {
  return <div className={own.panel}><div className={own.art}>{vault.map(({ rows, dark }, i) => <DotArt key={i} rows={rows} pitch={6} className={dark ? own.dim : ''} />)}</div><div className={own.info}>{children}</div></div>;
}

/** The same rows before and after launch. */
function Facts({ updated }: { updated: string }) {
  return (
    <dl className={own.facts}>
      <div><dt>Network</dt><dd>Solana Mainnet</dd></div>
      <div><dt>Balance read at</dt><dd>{updated}</dd></div>
      <div><dt>Quantum-safe</dt><dd data-no>No, Mainnet can’t do it yet</dd></div>
    </dl>
  );
}
