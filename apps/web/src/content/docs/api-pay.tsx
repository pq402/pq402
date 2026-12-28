import { Card, Cards, H2, Note } from '@/components/docs/kit';
import { objectFields, operation } from './openapi';

const creating = 'shared by the two endpoints that create checkouts';
const reading = 'shared by every PQ402 Pay endpoint with this limit';
const paying = 'shared by paying and making QR codes. All visitors together can make 600 Mainnet requests a minute, on each server';
const amount = 'In the asset’s smallest unit, as a string.';
const webhooks = 'shared by the two webhook endpoints';

export default <>
  <p>Create a checkout, send the buyer to its <code>url</code> or an agent to its <code>endpoint</code>, and deliver when the <a href="/docs/webhooks">signed webhook</a> arrives. The money goes straight from the buyer to your wallet, and PQ402 never holds it.</p>
  <Note kind="warning" title="Before you take real money"><p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. Mainnet Bridge Mode is in beta and not independently audited. Payments are final. Read the <a href="/docs/go-live">go-live checklist</a>.</p></Note>
  <p>Keep the merchant token on your server. It can read your payments, pause links, replace what a checkout delivers and send webhooks again. It can’t move money or change where it goes.</p>
  {operation('POST', '/pay/links', { limit: creating, notes: <p>There is no idempotency key for links. If you send this request twice, you get two links.</p> })}
  {operation('GET', '/pay/links/{id}', { limit: reading })}
  {operation('POST', '/pay/links/{id}', { limit: reading })}
  {operation('POST', '/checkout/sessions', { limit: creating })}
  {operation('GET', '/checkout/sessions/{id}', { limit: reading })}
  {operation('POST', '/checkout/sessions/{id}', { limit: reading })}
  {operation('GET', '/pay/{id}', { limit: paying })}
  {operation('POST', '/pay/{id}', { limit: paying, variants: { body: ['ask for the terms', 'pay'] }, notes: <p>The SDK’s <code>payCheckout</code> does all of this, including the retries. See <a href="/docs/checkout#pay">Pay a checkout</a>.</p> })}
  {operation('POST', '/pay/{id}/qr', { limit: paying })}
  {operation('GET', '/pay/qr/{attemptId}', { limit: reading })}
  {operation('POST', '/pay/qr/{attemptId}', { limit: reading })}
  {operation('GET', '/pay/qr/{attemptId}/status', { limit: reading })}
  {operation('GET', '/pay/receipts/{receiptId}', { limit: reading })}
  {operation('GET', '/pay/receipts/{receiptId}/fulfillment', { limit: reading })}
  {operation('GET', '/pay/dashboard', { limit: reading, variants: { answer: ['with a merchant token', 'with a wallet'] }, fields: { 'answer.payments.amount': amount, 'answer.links.subtotal': amount } })}
  {operation('POST', '/pay/webhooks/test', { limit: webhooks })}
  {operation('POST', '/pay/webhooks/retry', { limit: webhooks })}
  <H2 id="checkout-object">The checkout object</H2>
  <p>What the API returns for a link or a session. It leaves out private settings, such as the webhook’s address and the promo codes.</p>
  {objectFields('PublicCheckout')}
  <H2 id="order-object">The order object</H2>
  <p>The exact order that a payment is for. The receipt names its digest, so nobody can change the order later. Amounts are in the asset’s smallest unit: lamports for SOL, millionths for USDC.</p>
  {objectFields('CheckoutOrder')}
  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/checkout" title="Checkout guide">Create links and sessions with the SDK.</Card>
    <Card href="/docs/webhooks" title="Webhooks">Verify the event and deliver each order once.</Card>
    <Card href="/docs/errors" title="Errors">See every PQ402 Pay code and what to do.</Card>
  </Cards>
</>;
