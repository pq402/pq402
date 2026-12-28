'use client';
import { useState } from 'react';
import { copyText } from '@/lib/clipboard';
import page from '../page.module.css';
import css from './Builder.module.css';

/** The only time that the token is shown. `onSaved` runs once the seller has it: copied here, copied by hand, or by their own word. */
export function TokenCard({ token, saved, onSaved }: { token: string; saved: boolean; onSaved: () => void }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  async function copy() {
    const done = await copyText(token);
    setCopied(done);
    if (done) onSaved();
  }
  return (
    <div className={css.secret}>
      <h3 className="subtitle">Save your merchant token</h3>
      <p className={page.note}>Save it now. PQ402 shows it once and can’t recover it.</p>
      <code data-token onCopy={() => { if (window.getSelection()?.toString().trim() === token) onSaved(); }}>{token}</code>
      <div className={page.actions}>
        <button type="button" className={page.button} onClick={() => void copy()}>Copy token</button>
        <button type="button" className={page.button} data-quiet aria-disabled={saved} onClick={onSaved}>{saved ? 'Saved' : 'I’ve saved it'}</button>
      </div>
      <p className={page.note} role="status">{copied === false && !saved ? 'Copying didn’t work. Select the token above and copy it by hand.' : copied ? 'Token copied. Paste it somewhere safe, such as a password manager.' : ''}</p>
      <p className={page.note}>It opens your <a href="/pay/dashboard" target="_blank" rel="noopener">dashboard</a>, where you track payments, pause links and retry webhooks. It can’t move money or change where payments go. Keep it out of web pages and public code.</p>
    </div>
  );
}
