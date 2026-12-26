'use client';
import { useState } from 'react';
import { api, CheckoutError, receiptKey } from '@/lib/pay-client-flow';
import { loadSdk } from '@/lib/live-payment';
import { WEBHOOK_PROBLEMS } from '@/lib/pay-client';
import { curlSnippet, reactSnippet, scriptSnippet, sdkSnippet } from '@/lib/pay-client-snippets';
import { Code, Copy } from '../Code';
import { CodeTabs } from '../CodeTabs';
import type { Made } from './Builder';
import page from '../page.module.css';
import css from './Builder.module.css';

/** The finished link: its address, the code to embed it, the seller's token and a real webhook test. */
export function Created({ made: { link, webhook, newToken }, token, again }: { made: Made; token: string; again: () => void }) {
  return (
    <div className={css.created}>
      <div>
        <h2 className="title">Your link is live</h2>
        <div className={css.url}>
          <code>{link.url}</code>
          <div className={page.actions}>
            <a className={page.button} href={`/pay/${link.id}`} target="_blank" rel="noopener">Open the checkout</a>
            <Copy text={link.url} label="Copy link" />
          </div>
        </div>
        {newToken ? (
          <div className={css.secret}>
            <h3 className="subtitle">Save your merchant token</h3>
            <p className={page.note}>It is shown once. PQ402 keeps only its hash, so nobody can recover it for you.</p>
            <code data-token>{newToken}</code>
            <div className={page.actions}><Copy text={newToken} label="Copy token" /></div>
            <p className={page.note}>With it you can read payments and customer details, pause links, and retry webhooks on the <a href="/pay/dashboard">dashboard</a>. It can’t move money or change where payments go. Keep it out of web pages and public code.</p>
          </div>
        ) : <p className={page.note}>Added to the merchant account of the token you gave. See it on the <a href="/pay/dashboard">dashboard</a>.</p>}
        <div className={page.actions}><button type="button" className={page.button} data-quiet onClick={again}>Create another link</button></div>
      </div>
      <div>
        <CodeTabs label="Ways to use the link" tabs={[
          { id: 'use-script', name: 'Any website', file: 'index.html', code: scriptSnippet(link), notes: <p className={page.note}>The button opens the checkout in a dialog on your page.</p> },
          { id: 'use-react', name: 'React', file: 'PayButton.tsx', code: reactSnippet(link), notes: <p className={page.note}>The same dialog, as a component. Install @pq402xyz/sdk.</p> },
          { id: 'use-agent', name: 'AI agent', file: 'agent.ts', code: sdkSnippet(link), notes: <p className={page.note}>An agent pays the same link. It needs no page and no account.</p> },
          { id: 'use-curl', name: 'curl', file: 'Terminal', code: curlSnippet(link), notes: <p className={page.note}>Answers with HTTP 402 and the payment terms.</p> },
        ]} />
        {webhook && <WebhookTest checkoutId={link.id} token={token} />}
      </div>
    </div>
  );
}

type Test = { eventId: string; httpStatus: number | null; latencyMs: number | null; problem: string | null; request: { url: string; headers: Record<string, string>; body: string } };
type Result = Test & { signature: string; published: boolean };

/** Sends a real event to the seller's server, then checks the signature that went with it in this browser. */
function WebhookTest({ checkoutId, token }: { checkoutId: string; token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  async function send() {
    if (busy) return;
    setBusy(true); setError(''); setResult(null);
    try {
      const test = await api<Test>('/pay/webhooks/test', { body: { checkoutId }, token });
      const sdk = await loadSdk();
      const { key, published } = await receiptKey(sdk);
      const checked = await sdk.verifySettlementWebhook({ body: test.request.body, headers: test.request.headers, publicKey: key });
      setResult({ ...test, signature: checked.valid ? 'Valid' : `Not valid: ${checked.reason}`, published });
    } catch (caught) { setError(caught instanceof CheckoutError ? caught.message : 'The test couldn’t be finished. Try again.'); } finally { setBusy(false); }
  }
  const arrived = result && result.problem === null;
  return (
    <section className={css.test} aria-label="Webhook test">
      <h3 className="subtitle">Test your webhook</h3>
      <p className={page.note}>PQ402 sends a signed event of the type webhook.test to your server now.</p>
      <div className={page.actions}><button type="button" className={page.button} aria-disabled={busy} onClick={() => void send()}>{busy ? 'Sending' : 'Send test ML-DSA-65 webhook'}</button></div>
      {error && <p className={page.error} role="alert">{error}</p>}
      {result && (
        <>
          <dl className={page.rows} role="status">
            <div data-state={arrived ? 'pass' : 'fail'}><dt>Your server</dt><dd>{result.httpStatus === null ? 'No answer' : `HTTP ${result.httpStatus}`}{result.problem && `. ${WEBHOOK_PROBLEMS[result.problem] ?? 'The address was refused.'}`}</dd></div>
            {result.latencyMs !== null && <div><dt>Time to answer</dt><dd>{result.latencyMs.toLocaleString('en-US')} ms, measured by PQ402</dd></div>}
            <div data-state={result.signature === 'Valid' ? 'pass' : 'fail'}><dt>Signature</dt><dd>{result.signature}. Checked in this browser{result.published ? ' with PQ402’s published ML-DSA-65 key' : ' with the ML-DSA-65 key of this server'}.</dd></div>
          </dl>
          <Code label="Headers that were sent" wrap>{Object.entries(result.request.headers).map(([name, value]) => `${name}: ${value}`).join('\n')}</Code>
          <Code label="Body that was sent" wrap>{result.request.body}</Code>
        </>
      )}
    </section>
  );
}
