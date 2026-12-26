'use client';
import type { MouseEvent } from 'react';
import type { Feed } from '@/lib/feed';
import { useLive } from './use-live';
import css from '../page.module.css';
import tool from './InspectorTool.module.css';

const ROWS = 8;
const cut = (id: string) => `${id.slice(0, 8)}…${id.slice(-8)}`;

/** Recent settlements from /api/v1/feed. Nothing is asked for while a transaction is open, so checking one makes no requests. */
export function InspectorFeed({ open, paused, current }: { open: (id: string) => void; paused: boolean; current?: string }) {
  const { data, failed } = useLive<Feed>('/api/v1/feed', !paused, 15_000);
  const unread = data ? !data.available : failed;
  const items = data?.available ? data.items.slice(0, ROWS) : [];
  const click = (event: MouseEvent, id: string) => {
    // A new tab or window still opens the link itself.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open(id);
  };
  return (
    <section className={tool.feed} aria-label="Recent live settlements">
      <h2>Recent live settlements</h2>
      {items.length ? (
        <ul>
          {items.map((item) => {
            const edgenet = item.mode === 'solana-edgenet-pq';
            const when = <time dateTime={item.settledAt}>{`${item.settledAt.slice(0, 16).replace('T', ' ')} UTC`}</time>;
            return (
              <li key={item.id}>
                {edgenet
                  ? <a href={item.link} aria-current={item.id === current || undefined} onClick={(e) => click(e, item.id)}><code>{cut(item.id)}</code><span>{item.bytes!.toLocaleString('en-US')} B</span><small>Solana Edgenet · Test SOL</small>{when}</a>
                  : <a href={item.link} target="_blank" rel="noopener"><code>{cut(item.id)}</code><span>Explorer<span className="sr-only"> (opens in a new tab)</span></span><small>Mainnet Bridge: an Ed25519 transfer, not a TransactionV2</small>{when}</a>}
              </li>
            );
          })}
        </ul>
      ) : <p className={css.note}>{unread ? 'The feed can’t be read right now. You can still paste an ID or raw bytes.' : data ? 'No settlements yet.' : 'Reading the feed.'}</p>}
      {items.length > 0 && failed && <p className={css.note}>The last refresh failed, so this list may be old.</p>}
    </section>
  );
}
