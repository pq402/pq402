'use client';
import { useEffect } from 'react';

/** Sections that used to be on the homepage, and where they are now. The browser never sends the part after #, so this runs on the page. */
const moved: Record<string, string> = {
  '#demo': '/#product',
  '#roadmap': '/docs/roadmap',
  '#feed': '/status#feed',
  '#compare': '/docs/comparison',
  '#benchmarks': '/quantum#benchmarks',
  '#budget': '/quantum#txv2',
};

/** Forwards old bookmarks. Mount it on the homepage only. */
export function OldAnchors() {
  useEffect(() => {
    const forward = () => {
      const { hash } = window.location;
      if (Object.hasOwn(moved, hash) && !document.getElementById(hash.slice(1))) window.location.replace(moved[hash]!);
    };
    forward();
    window.addEventListener('hashchange', forward);
    return () => window.removeEventListener('hashchange', forward);
  }, []);
  return null;
}
