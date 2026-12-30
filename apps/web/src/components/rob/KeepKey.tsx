'use client';
import { useEffect, useRef, useState } from 'react';
import { ATTACKS, postOnX, shareText } from '@/content/rob-agent';
import type { AttackId, Cluster, Result } from '@/lib/rob-agent/types';
import site from '../site/site.module.css';
import css from './Rob.module.css';

/** One attack to share: a picture, drawn in this tab and never uploaded, and a prepared post. */
export function KeepKey({ attack, result, cluster, own = false, words }: { attack: AttackId; result: Result; cluster: Cluster; own?: boolean; /** Another text for the post. */ words?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [picture, setPicture] = useState<{ file: File; url: string } | 'failed' | null>(null);
  const [open, setOpen] = useState(false);
  const broken = result.outcome === 'refused';
  useEffect(() => {
    if (!open) return;
    let live = true, url = '';
    void import('./card').then(({ drawCard }) => drawCard({ attack, result, cluster })).then((blob) => {
      if (!live) return;
      url = URL.createObjectURL(blob);
      setPicture({ file: new File([blob], broken ? 'my-broken-key.png' : 'my-key.png', { type: 'image/png' }), url });
    }).catch(() => { if (live) setPicture('failed'); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); setPicture(null); };
  }, [open, attack, result, cluster, broken]);
  const ready = picture !== null && picture !== 'failed' ? picture : null, text = words ?? shareText(attack, result, cluster, own ? undefined : result.signature);
  return (
    <>
      <button type="button" className={`${site.button} ${site.accent} ${css.plain}`} onClick={() => { setOpen(true); dialog.current?.showModal(); }}>Share it</button>
      <dialog ref={dialog} className={css.dialog} aria-label={broken ? 'Your broken key' : 'Your key'} onClose={() => setOpen(false)} onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }} data-lenis-prevent>
        <div>
          <div className={css.picture}>
            {/* eslint-disable-next-line @next/next/no-img-element -- Made in this tab, so there is nothing to optimise. */}
            {ready ? <img src={ready.url} width={1200} height={630} alt={`${broken ? 'A key broken in two' : 'A key'}. ${ATTACKS[attack].card} ${result.refusal?.why ?? ''}`} /> : <p role="status">{picture === 'failed' ? 'This browser can’t draw the picture. The text still works.' : 'Drawing your key'}</p>}
          </div>
          <p className={css.small}>{broken && 'The teeth of this key are cut from your transaction’s signature. '}{cluster === 'local' ? 'This run was on your own computer, so the post has no link to the transaction.' : own ? 'You paid the fee yourself, so the post leaves the transaction out. It would show your test wallet.' : 'The post links to the transaction, which shows our fee wallet and nothing about you.'}</p>
          <div className={css.actions}>
            <a className={`${site.button} ${site.accent}`} href={postOnX(text)} target="_blank" rel="noopener">Post on X<span className="sr-only"> (opens a new tab)</span></a>
            {ready && <a className={`${site.button} ${site.outline} ${css.plain}`} href={ready.url} download={ready.file.name}>Save the picture</a>}
            <button type="button" className={css.link} onClick={() => dialog.current?.close()}>Close</button>
          </div>
        </div>
      </dialog>
    </>
  );
}
