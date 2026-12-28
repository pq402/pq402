'use client';
import { useEffect, useState } from 'react';
import { api, CheckoutError, receiptKey } from '@/lib/pay-client-flow';
import { loadSdk } from '@/lib/live-payment';
import { WEBHOOK_PROBLEMS } from '@/lib/pay-client';
import { curlSnippet, reactSnippet, scriptSnippet, sdkSnippet, webhookSnippet } from '@/lib/pay-client-snippets';
import { Code, Copy } from '../Code';
import { CodeTabs } from '../CodeTabs';
import type { Made } from './create-link';
import { guardLeaving } from './leave-guard';
import { TokenCard } from './TokenCard';
import page from '../page.module.css';
import css from './Builder.module.css';

const mayLeave = () => window.confirm('You haven’t saved your merchant token, and PQ402 can’t show it again. Go on without it?');

/** The finished link: its address, the code to embed it, the seller's token and a real webhook test. */
export function Created({ made: { link, webhook, newToken, account }, token, again }: { made: Made; token: string; again: () => void }) {
  const [saved, setSaved] = useState(false);
  // Only a new token can be lost. Whoever entered their own already has it.
  const unsaved = newToken !== null && !saved;
  useEffect(() => (unsaved ? guardLeaving(mayLeave) : undefined), [unsaved]);
  return (
    <div className={css.created}>
      <div>
        <h2 className="title">Your checkout link is live</h2>
        <div className={css.url}>
          <code>{link.url}</code>
          <div className={page.actions}>
            <a className={page.button} href={`/pay/${link.id}`} target="_blank" rel="noopener">Open checkout</a>
            <Copy text={link.url} label="Copy link" />
          </div>
        </div>
        {newToken ? (
          <TokenCard token={newToken} saved={saved} onSaved={() => setSaved(true)} />
        ) : account === 'empty' ? (
          <div className={css.secret} role="note">
            <h3 className="subtitle">This merchant token had no links before</h3>
            <p className={page.note}>PQ402 opened a new <a href="/pay/dashboard">dashboard</a> for it and added this link. If you expected your existing dashboard, check the token for a typo and create the link again.</p>
          </div>
        ) : account === 'existing' ? <p className={page.note}>Added to your <a href="/pay/dashboard">dashboard</a>.</p>
          : <p className={page.note}>Added to the <a href="/pay/dashboard">dashboard</a> of the token you entered. PQ402 couldn’t check whether it had links before, so open it to make sure it’s yours.</p>}
        <div className={page.actions}><button type="button" className={page.button} data-quiet onClick={() => { if (!unsaved || mayLeave()) again(); }}>Create another link</button></div>
      </div>
      <div>
        <CodeTabs label="Ways to use the link" tabs={[
          { id: 'use-script', name: 'Any website', file: 'index.html', code: scriptSnippet(link), notes: <p className={page.note}>The button opens the checkout in a dialog on your page.</p> },
          { id: 'use-react', name: 'React', file: 'PayButton.tsx', code: reactSnippet(link), notes: <p className={page.note}>The same dialog, as a component. Install @pq402xyz/sdk.</p> },
          { id: 'use-agent', name: 'AI agent', file: 'agent.ts', code: sdkSnippet(link), notes: <p className={page.note}>An agent pays the same link with one SDK call, without an account.</p> },
          { id: 'use-curl', name: 'curl', file: 'Terminal', code: curlSnippet(link), notes: <p className={page.note}>Returns HTTP 402 with the price and payment terms.</p> },
        ]} />
        {webhook && <WebhookTest link={link} token={token} />}
      </div>
    </div>
  );
}

type Test = { eventId: string; httpStatus: number | null; latencyMs: number | null; problem: string | null; request: { url: string; headers: Record<string, string>; body: string } };
type Result = Test & { signatures: Array<{ name: string; result: string }>; published: boolean };

/** Sends a real event to the seller's server, then checks both signatures that went with it in this browser. */
function WebhookTest({ link, token }: { link: Made['link']; token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  async function send() {
    if (busy) return;
    setBusy(true); setError(''); setResult(null);
    try {
      const test = await api<Test>('/pay/webhooks/test', { body: { checkoutId: link.id }, token });
      const sdk = await loadSdk();
      const { key, published } = await receiptKey(sdk);
      const { body, headers } = test.request;
      const checks = await Promise.all([
        sdk.verifyPQ402Webhook({ rawBody: body, signature: headers[sdk.HEADER_PQ402_SIGNATURE], timestamp: headers[sdk.HEADER_PQ402_TIMESTAMP], publicKey: key }),
        sdk.verifySettlementWebhook({ body, headers, publicKey: key }),
      ]);
      const names = [sdk.HEADER_PQ402_SIGNATURE, sdk.HEADER_WEBHOOK_SIGNATURE];
      setResult({ ...test, signatures: checks.map((checked, i) => ({ name: names[i]!, result: checked.valid ? 'Valid' : `Not valid: ${checked.reason}` })), published });
    } catch (caught) { setError(caught instanceof CheckoutError ? caught.message : 'The test didn’t finish. Your server may still have received the event. Try again.'); } finally { setBusy(false); }
  }
  const arrived = result && result.problem === null;
  return (
    <section className={css.test} aria-label="Webhook test">
      <h3 className="subtitle">Test your webhook</h3>
      <p className={page.note}>Send a signed webhook.test event to your server and see its answer here.</p>
      <div className={page.actions}><button type="button" className={page.button} aria-disabled={busy} onClick={() => void send()}>{busy ? 'Sending' : 'Send test webhook'}</button></div>
      {error && <p className={page.error} role="alert">{error}</p>}
      {result && (
        <>
          <dl className={page.rows} role="status">
            <div data-state={arrived ? 'pass' : 'fail'}><dt>Your server</dt><dd>{result.httpStatus === null ? 'No answer' : `HTTP ${result.httpStatus}`}{result.problem && `. ${WEBHOOK_PROBLEMS[result.problem] ?? 'PQ402 couldn’t send to this address. Check the URL.'}`}</dd></div>
            {result.latencyMs !== null && <div><dt>Time to answer</dt><dd>{result.latencyMs.toLocaleString('en-US')} ms, measured by PQ402</dd></div>}
            {result.signatures.map((signature) => <div key={signature.name} data-state={signature.result === 'Valid' ? 'pass' : 'fail'}><dt>{signature.name}</dt><dd>{signature.result}. Checked in this browser{result.published ? ' with PQ402’s published ML-DSA-65 key' : ' with the ML-DSA-65 key of this server'}.</dd></div>)}
          </dl>
          <Code label="Headers that were sent" wrap>{Object.entries(result.request.headers).map(([name, value]) => `${name}: ${value}`).join('\n')}</Code>
          <Code label="Body that was sent" wrap>{result.request.body}</Code>
        </>
      )}
      <h3 className="subtitle">Verify webhooks on your server</h3>
      <p className={page.note}>verifyPQ402Webhook needs @pq402xyz/sdk 0.9.0. With an older version, verifySettlementWebhook checks the PQ402-WEBHOOK headers of the same delivery.</p>
      <div className={page.actions}><Copy text={webhookSnippet(link)} label="Copy verification snippet" /></div>
      <Code label="app/api/pq402/route.ts">{webhookSnippet(link)}</Code>
    </section>
  );
}
