import type { Totals } from './types';

const NAME = 'rob-robbed';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Whether this vault was robbed, as every tab of this browser knows it: the vault's address, and the block up to which that is known. A new vault has
 * another address, so it starts open. Where the browser stores nothing, only this tab knows.
 */
export function robbery(vault: string, store: Store | null = browserStore()) {
  let here: number | null = null;
  const parse = (text: string | null): number | null => {
    try { const kept = JSON.parse(text ?? 'null') as { vault?: unknown; slot?: unknown } | null; return kept?.vault === vault ? (Number.isSafeInteger(kept.slot) ? kept.slot as number : 0) : null; } catch { return null; }
  };
  const read = (): number | null => {
    let kept: number | null = null;
    try { kept = parse(store?.getItem(NAME) ?? null); } catch { /* Storage can be closed at any time. */ }
    return kept === null ? here : Math.max(kept, here ?? 0);
  };
  /** Without a block, no count can take it back. */
  const found = (slot: number = Number.MAX_SAFE_INTEGER) => {
    here = Math.max(slot, read() ?? 0);
    try { store?.setItem(NAME, JSON.stringify({ vault, slot: here })); } catch { /* Then only this tab knows. */ }
  };
  return {
    /** The block, or null while nothing is known of a robbery. Read afresh each time, so another tab's news counts at once. */
    read, found,
    /**
     * What the server's count says. A robbery is taken back only by a count that has read everything up to that block or a later one, and has nothing left
     * to judge: for a minute or two after a robbery the server says "not robbed" simply because it doesn't know yet.
     */
    counted: ({ robbed, slot, settled }: Pick<Totals, 'robbed' | 'slot' | 'settled'>): 'back' | undefined => {
      if (robbed) { found(slot); return; }
      const known = read();
      if (known === null || !settled || slot < known) return;
      here = null;
      try { store?.removeItem(NAME); } catch { /* As above. */ }
      return 'back';
    },
    /** Another tab has written. Emptying the whole storage takes nothing back. */
    heard: ({ key, newValue }: Pick<StorageEvent, 'key' | 'newValue'>) => { if (key === NAME && newValue === null) here = null; },
  };
}
export type Robbery = ReturnType<typeof robbery>;
function browserStore(): Store | null { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } }
