import { ATTACK_IDS, type AttackId } from './types';

/** What this tab remembers for one vault, so that a reload doesn't lose it. A run's id can show the key of a test wallet of ours that is already empty. Otherwise it holds no key, no address of the visitor and nothing they wrote. */
export type Pending = { attack: AttackId; signature: string; own: boolean };
/** "Rob both" while it goes on. `vault` is written before its attack is sent, and gets the signature after: without one, nobody knows whether it was sent. */
export type BothRun = { run: string; vault?: { signature: string | null; own: boolean } };
type Visit = { pending?: Pending; both?: BothRun; tried: AttackId[]; /** Our payments to the shop that went through for this visitor on one day in UTC. */ paid?: { day: string; times: number } };
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** Every attack in the list. Paying the shop isn't one. */
export const WAYS: AttackId[] = ATTACK_IDS.filter((id) => id !== 'shop');

export function visit(vault: string, store: Store | null = tabStore()) {
  const name = `rob:${vault}`;
  const read = (): Visit => {
    try {
      const { pending, both, tried, paid } = JSON.parse(store?.getItem(name) ?? '{}') as Partial<Visit>;
      const known = pending && ATTACK_IDS.includes(pending.attack) && SIGNATURE.test(pending.signature);
      const run = both && /^[0-9a-f]{32}$/.test(both.run), vault = both?.vault;
      return { ...(known && { pending: { attack: pending.attack, signature: pending.signature, own: pending.own === true } }),
        ...(run && { both: { run: both.run, ...(vault && { vault: { signature: SIGNATURE.test(vault.signature ?? '') ? vault.signature : null, own: vault.own === true } }) } }), tried: WAYS.filter((id) => Array.isArray(tried) && tried.includes(id)),
        ...(paid && typeof paid.day === 'string' && Number.isInteger(paid.times) && { paid: { day: paid.day, times: paid.times } }) };
    } catch { return { tried: [] }; }
  };
  const write = (change: Partial<Visit>) => { try { store?.setItem(name, JSON.stringify({ ...read(), ...change })); } catch { /* A full or closed store only costs the memory of a reload. */ } };
  return {
    read,
    sent: (pending: Pending) => write({ pending }),
    settled: () => write({ pending: undefined }),
    both: (both?: BothRun) => write({ both }),
    paid: (day: string) => { const { paid } = read(); write({ paid: { day, times: paid?.day === day ? paid.times + 1 : 1 } }); },
    /** Only for an attack that the chain has answered. */
    answered: (id: AttackId) => { if (WAYS.includes(id)) write({ tried: [...read().tried, id] }); },
  };
}
function tabStore(): Store | null { try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; } }
/** A copy of a tab remembers the same as the first one, which still runs. Only after a reload is nobody else at work. */
export const reloaded = () => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload';
