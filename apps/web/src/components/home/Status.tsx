'use client';
import { useLive } from '../tools/use-live';
import { hero } from './content';
import css from './Hero.module.css';

type Status = { ok: boolean; health: string };

/** Says "Live" only when the API has just said so. Until then, and without JavaScript, it states the facts alone. */
export function StatusPill() {
  const { data, failed } = useLive<Status>('/api/v1/status', true);
  const state = data ? (data.ok && data.health === 'ok' ? 'live' : 'down') : failed ? 'down' : 'idle';
  return (
    <a href="/status" className={css.status} data-state={state}>
      <i aria-hidden /><span role="status">{hero.status[state]}</span><span>· {hero.status.facts}</span>
    </a>
  );
}
