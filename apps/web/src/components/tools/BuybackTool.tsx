'use client';
import { useRef, useState } from 'react';
import type { EventKind, ReserveEvent } from '@/lib/reserve';
import type { Buybacks } from '@/lib/transparency';
import { Copy } from '../Code';
import { DotArt } from '../dot-matrix';
import { coin, fire, pile } from '../dot-matrix/art/coin';
import css from '../page.module.css';
import own from './Ledger.module.css';
import { explorer, sol, units, useLive, utc } from './use-live';

const labels: Record<EventKind, string> = {
  sol_received: 'SOL received', bought: 'Bought back', burned: 'Burned',
  sol_sent: 'SOL sent', tokens_received: 'Tokens received', tokens_sent: 'Tokens sent or sold',
};
const FIRST = 8;

/** `reserve` is null until both the reserve wallet and the token are published. */
export function BuybackTool({ reserve }: { reserve: string | null }) {
  const { data, failed } = useLive<Buybacks>('/api/v1/buybacks', Boolean(reserve));
  if (!reserve) return (
    <section className={own.tracker} aria-labelledby="reserve">
      <div className={own.head}>
        <h2 id="reserve" className="headline">The reserve wallet isn’t published yet</h2>
        <p>Once it is, its address, purchases and burns will appear here.</p>
      </div>
      <Totals planned figures={['No figure yet', 'No figure yet', 'No figure yet']}>
        <h3>Reserve wallet</h3><p>Not published yet</p>
      </Totals>
    </section>
  );
  const live = data?.status === 'ok' && data.reserve === reserve ? data : null;
  // An answer for another wallet is as good as none.
  const unread = !live && (failed || data !== null);
  const blank = unread ? 'Not read' : 'Reading';
  const tokens = (value: string) => units(value, live!.decimals, 2);
  return (
    <section className={own.tracker} aria-labelledby="reserve">
      <div className={own.head}>
        <h2 id="reserve" className="headline">Reserve tracker</h2>
        <p role="status">
          {live ? <>{failed && 'The latest refresh failed, so these are the last figures we read. '}Finalized transactions only, read from Mainnet at {utc(live.updatedAt)}.</>
            : unread ? 'We couldn’t read Mainnet just now. This doesn’t mean the totals are zero. We’ll try again in a minute.'
            : 'Reading finalized transactions from Mainnet. This usually takes a moment.'}
        </p>
      </div>
      {live && !live.complete && <p className={`${css.error} ${own.partial}`} role="status">Still reading older transactions, so these totals are partial.</p>}
      <Totals ok={Boolean(live)} figures={live ? [sol(live.received), tokens(live.bought), tokens(live.burned)] : [blank, blank, blank]}>
        <h3>Reserve wallet</h3>
        <code>{reserve.slice(0, 22)}<wbr />{reserve.slice(22)}</code>
        <div className={css.actions}><Copy text={reserve} label="Copy address" /><a className={css.button} href={explorer('address', reserve)} target="_blank" rel="noopener">View on Solana Explorer<span className="sr-only"> (opens in a new tab)</span></a></div>
      </Totals>
      <div className={own.activity}>
        <h3 id="activity" className="title">Recent activity</h3>
        {live?.events.length ? <Activity events={live.events} tokens={tokens} />
          : <p className={own.none}>{live ? (live.complete ? 'No activity yet.' : 'Nothing found so far.') : unread ? 'Activity couldn’t be read. You can look the wallet up on Solana Explorer.' : 'Reading activity.'}</p>}
      </div>
    </section>
  );
}

/** One panel for every state: what came in, what was bought, what was burned, then the wallet itself. */
function Totals({ figures, planned, ok, children }: { figures: string[]; planned?: boolean; ok?: boolean; children: React.ReactNode }) {
  return (
    <div className={own.panel} data-planned={planned || undefined}>
      <ul className={own.totals} data-tracker>
        {(['Reserve SOL received', '$PQPAY bought back', '$PQPAY burned'] as const).map((name, i) => {
          const [amount, unit] = ok ? figures[i]!.split(' ') : [figures[i]!];
          return (
            <li key={name}>
              <div className={own.art}><DotArt rows={drawings[i]!} pitch={4} pulse /></div>
              <div className={own.total}>
                <h3>{name}</h3>
                <p className={own.figure} data-ok={ok || undefined} data-long={amount!.length > 10 || undefined}>{amount}{unit && <small> {unit}</small>}</p>
              </div>
            </li>
          );
        })}
      </ul>
      <div className={own.wallet}>{children}</div>
    </div>
  );
}

const day = (time: number | null) => (time ? new Date(time * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : 'Date unknown');

/** Explicit roles keep this a table for screen readers when phones lay each row out as two lines. */
function Activity({ events, tokens }: { events: ReserveEvent[]; tokens: (value: string) => string }) {
  const [all, setAll] = useState(false);
  const body = useRef<HTMLTableSectionElement>(null);
  function showAll() {
    setAll(true);
    // The button goes away, so focus moves to the first new row.
    requestAnimationFrame(() => body.current?.rows[FIRST]?.querySelector('a')?.focus({ preventScroll: true }));
  }
  return (
    <>
      <table className={own.table} role="table" aria-labelledby="activity">
        <thead role="rowgroup"><tr role="row">{['Activity', 'Amount', 'Date (UTC)', 'Transaction'].map((h) => <th key={h} role="columnheader" scope="col">{h}</th>)}</tr></thead>
        <tbody ref={body} role="rowgroup">
          {(all ? events : events.slice(0, FIRST)).map((e) => (
            <tr key={e.signature + e.kind} role="row">
              <td role="cell" data-kind={e.kind}>{labels[e.kind]}</td>
              <td role="cell">
                {e.tokens ? `${tokens(e.tokens)} $PQPAY` : e.lamports && sol(e.lamports)}
                {e.tokens && e.lamports && <small> {e.kind === 'bought' ? 'for' : 'and received'} {sol(e.lamports)}</small>}
              </td>
              <td role="cell">{day(e.time)}</td>
              <td role="cell"><a href={explorer('tx', e.signature)} target="_blank" rel="noopener" aria-label={`View transaction ${e.signature.slice(0, 8)} on Solana Explorer (opens in a new tab)`}>{e.signature.slice(0, 8)}…</a></td>
            </tr>
          ))}
        </tbody>
      </table>
      {!all && events.length > FIRST && <button type="button" className={`${css.button} ${own.more}`} data-quiet onClick={showAll}>Show all {events.length}</button>}
      <p className={css.note}>Shows the latest 25 entries. Deposits under 0.001 SOL count toward the total but aren’t listed.</p>
    </>
  );
}

/** SOL coming in, tokens bought, tokens burned. */
const drawings = [coin('D'), pile, fire('D')];
