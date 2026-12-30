'use client';
import { useId, useState } from 'react';
import { fetchInTime } from '@/lib/in-time';
import { buildSignedPayment } from '@/lib/live-payment';
import { endpoints, toCurl, type EndpointName } from '@/lib/playground';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { Code } from '../Code';
import css from '../page.module.css';
import kit from './Tool.module.css';
import { TestNetworkNotice } from './TestNetworkNotice';
import { useNetworkEnded } from '../site/ByNetwork';

type Name = EndpointName;
type Reply = { status: number; ms: number; body: string };

export function PlaygroundTool() {
  const id = useId();
  const [name, setName] = useState<Name>('status');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState<'' | 'send' | 'build'>('');
  const [error, setError] = useState('');
  const [reply, setReply] = useState<Reply | null>(null);
  const { method, about } = endpoints[name];
  const post = method === 'POST';
  const off = useTestNetwork().state !== 'up', ended = useNetworkEnded();

  async function build() {
    if (off) return;
    setBusy('build'); setError(''); setReply(null);
    try { setBody(JSON.stringify(await buildSignedPayment(), null, 2)); }
    catch (e) { setError(e instanceof Error ? e.message : 'The payment couldn’t be built. Try again.'); recheckTestNetwork(); }
    finally { setBusy(''); }
  }
  async function send() {
    if (post) { try { JSON.parse(body); } catch { setError(body.trim() ? ended ? 'The request body isn’t valid JSON.' : 'The request body isn’t valid JSON. Fix it, or build a new payment.' : ended ? 'Paste a signed payment first.' : 'Build a signed payment first, or paste one.'); return; } }
    setBusy('send'); setError(''); setReply(null);
    try {
      const start = performance.now();
      const response = await fetchInTime(`/api/v1/${name}`, post ? { method, headers: { 'content-type': 'application/json' }, body } : { cache: 'no-store' });
      const text = await response.text();
      const ms = Math.round(performance.now() - start);
      let pretty = text;
      try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch { /* Shown as it came. */ }
      setReply({ status: response.status, ms, body: pretty });
    } catch { setError(name === 'settle' ? 'The connection dropped, and the payment may have settled. Check your connection, then send the same payment again: it can only settle once.' : 'PQ402 couldn’t be reached. Check your connection and try again.'); }
    finally { setBusy(''); }
  }

  return (
    <div className={css.row}>
      <div className={`${css.side} ${kit.panel}`}>
        <h2 className="subtitle">Send a request</h2>
        <fieldset className={`${css.choices} ${kit.pairs}`} disabled={Boolean(busy)}>
          <legend>Endpoint</legend>
          {(Object.keys(endpoints) as Name[]).map((key) => (
            <label key={key}><input type="radio" name="endpoint" checked={name === key} onChange={() => { setName(key); setReply(null); setError(''); }} /><span>{endpoints[key].method} /{key}</span></label>
          ))}
        </fieldset>
        <p>{about}</p>
        {post && (
          <div className={css.field}>
            <label htmlFor={id}>Request body</label>
            <textarea id={id} className={css.input} value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder={ended ? 'Paste a signed payment' : 'Build a signed payment to fill this in'} data-lenis-prevent />
          </div>
        )}
        <div className={`${css.actions} ${kit.actions}`}>
          <button type="button" className={css.button} disabled={Boolean(busy)} onClick={() => void send()}>{busy === 'send' ? 'Sending' : 'Send request'}</button>
          {post && !ended && <button type="button" className={css.button} data-quiet disabled={Boolean(busy) || off} onClick={() => void build()}>{busy === 'build' ? 'Building' : 'Build a signed payment'}</button>}
        </div>
        {post && !ended && <p className={css.note}>Build a payment to create a temporary key in this tab, fund it with test SOL and sign. Send it within about a minute, before its blockhash expires.</p>}
      </div>
      <div className={css.main}>
        <TestNetworkNotice brief>You can still call <code>/supported</code>, and <code>/verify</code> with a payment that is already signed.</TestNetworkNotice>
        <Code label="curl" wrap={post}>{toCurl(name, body)}</Code>
        <div aria-live="polite">
          {error && <p className={css.error} role="alert">{error}</p>}
          {reply && <Code label={`Response: ${reply.status}, ${reply.ms.toLocaleString('en-US')} ms`} wrap>{reply.body}</Code>}
          {!reply && !error && <p className={kit.waiting}>{busy === 'send' ? 'Waiting for the response.' : 'The response appears here.'}</p>}
        </div>
      </div>
    </div>
  );
}
