'use client';
import { site } from '@/config/site';
import { reportPath, sharePost } from '@/content/check';
import type { Verdict } from '@/lib/exposure';
import { Copy } from '../Code';
import { icons } from '../social-icons';
import css from '../page.module.css';
import share from './ShareReport.module.css';

/** Two buttons for an existing `.actions` row. Only the link holds the address; the post's text never does. */
export function ShareReport({ address, verdict }: { address: string; verdict: Verdict }) {
  return (
    <>
      <a className={css.button} href={sharePost(address, verdict)} target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 16 16" aria-hidden><path d={icons.x} /></svg>Share on X</a>
      <span className={share.copy}><Copy key={address} text={`${site.url}${reportPath(address)}`} label="Copy share link" /></span>
    </>
  );
}
