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
