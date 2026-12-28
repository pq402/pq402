'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

/** Loads one of our read-only figures, then refreshes it while the page is visible. A failed refresh never shows as zero. */
export function useLive<T>(path: string, active: boolean, everyMs = 60_000): { data: T | null; failed: boolean; refresh: () => Promise<void> } {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const loadedAt = useRef(-Infinity);
  /** Counts requests, so a slow answer never replaces a newer one. */
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const response = await fetch(path);
      if (!response.ok) throw new Error();
      const body = (await response.json()) as T;
      if (mine !== latest.current) return;
      loadedAt.current = performance.now();
      setData(body); setFailed(false);
    } catch { if (mine === latest.current) setFailed(true); }
  }, [path]);
  useEffect(() => {
    if (!active) return;
    // Nothing is asked for while the tab is hidden. Coming back to it loads whatever is overdue.
    const due = () => { if (!document.hidden && performance.now() - loadedAt.current >= everyMs) void refresh(); };
    due();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, everyMs);
    document.addEventListener('visibilitychange', due);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', due); };
  }, [refresh, active, everyMs]);
  // Answers that arrive after the page is gone are dropped.
  useEffect(() => () => { latest.current++; }, []);
  return { data, failed, refresh };
}

/** Exact: works on whole base units, never floating point, and rounds down. */
export function units(value: string, decimals: number, places: number): string {
  const base = 10n ** BigInt(decimals), n = BigInt(value);
  const fraction = String(n % base).padStart(decimals, '0').slice(0, places).replace(/0+$/, '');
  const whole = (n / base).toLocaleString('en-US');
  return n > 0n && n / base === 0n && !fraction ? `<0.${'0'.repeat(places - 1)}1` : fraction ? `${whole}.${fraction}` : whole;
}
export const sol = (lamports: string | number) => `${units(String(lamports), 9, 4)} SOL`;
export const utc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
export const explorer = (kind: 'tx' | 'address', id: string) => `https://explorer.solana.com/${kind}/${id}`;
