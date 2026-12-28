import { Card, Cards, H2, Note } from '@/components/docs/kit';
import { operation } from './openapi';

const bridge = 'and 120 a minute for all Bridge Mode checks together, on each server';
const forms = ['Test network', 'Mainnet Bridge Mode'];

export default <>
  <p>The facilitator checks a payment, settles it and signs the receipt. If you use the SDK’s <a href="/docs/paywalls">paywalls</a>, they call it for you. Call it yourself from a server that the SDK doesn’t cover.</p>
  <Note kind="warning" title="Serve the content only after /settle succeeds"><p><code>/verify</code> doesn’t take the payment. Always send your own <code>paymentRequirements</code>, never terms that came from the payer.</p></Note>
  {operation('POST', '/verify', { limit: bridge, variants: { 'answer.extra': forms } })}
  {operation('POST', '/settle', { limit: bridge, notes: <p>A payment that certainly wasn’t sent is released, so you can try it again. If it might have been sent, it stays claimed. The facilitator pays the network fee on the test network.</p> })}
  {operation('GET', '/status', { notes: <p>The answer is cached for 10 seconds. You can also read the same receipt key in <a href="/.well-known/pq402.json">pq402.json</a>.</p> })}
  {operation('GET', '/supported', { variants: { 'answer.kinds': forms } })}
  {operation('GET', '/feed', { notes: <p>The transaction ID is public, so anyone can look up the payer, recipient and amount on the network. See the feed on the <a href="/status#feed">status page</a>.</p> })}
  {operation('GET', '/discovery/resources', { variants: { 'answer.facilitator.kinds': forms } })}
  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/api#payment-required" title="Payment objects">Read what the terms, the payment and the receipt contain.</Card>
    <Card href="/docs/errors" title="Errors">See what each refusal means and what to do.</Card>
    <Card href="/playground" title="API Playground">Send live requests from your browser.</Card>
  </Cards>
</>;
