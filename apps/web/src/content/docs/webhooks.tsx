import { Block, Card, Cards, Field, Fields, H2, H3, Note, Step, Steps, Tab, Table, Tabs } from '@/components/docs/kit';
import * as code from '@/content/snippets';
import * as more from './samples/accept';

export default <>
  <p>PQ402 tells your server about each settled checkout payment with a POST request signed with ML-DSA-65. Verify the signature, match the checkout to your own records and deliver once. You can sign webhooks between your own servers in the same way.</p>

  <H2 id="receive">Receive a checkout webhook</H2>
  <Steps>
    <Step title="Save PQ402’s key"><p>Copy <code>keys.webhook.publicKey</code> from <a href="https://pq402.com/.well-known/pq402.json">pq402.json</a> into your server’s settings as <code>PQ402_RECEIPT_KEY</code>. It is the same key that signs receipts, <code>receiptPublicKey</code> in <a href="https://pq402.com/api/v1/status">/status</a>. Copy it once. A key that arrives with a webhook proves nothing.</p></Step>
    <Step title="Add a route">
      <p>Read the body as raw text or bytes. JSON that was parsed and encoded again may differ, and the signature then fails.</p>
      <Tabs label="Webhook receivers" sync="framework">
        <Tab name="Next.js" title="app/api/pq402/route.ts" code={code.sellWebhook} />
        <Tab name="Hono" title="server.ts" code={more.webhookHono} />
        <Tab name="Express" title="server.ts" code={more.webhookExpress}><p>Put this route before <code>app.use(express.json())</code>, which would parse the body first.</p></Tab>
      </Tabs>
    </Step>
    <Step title="Name it in your checkout"><p>Set <code>webhookUrl</code> when you <a href="/docs/checkout">create the link or session</a>. It can’t be changed later. It has to be HTTPS on a public host and port 443, so for a server on your own computer, use a tunnel.</p></Step>
    <Step title="Send a test"><p>This sends a signed <code>webhook.test</code> event, and the answer shows your server’s status. <code>ok</code> only means that PQ402 tried, so check that <code>problem</code> is <code>null</code>. <a href="/pay">Checkout Links</a> has the same test after you create a link.</p><Block title="Terminal" lang="bash" code={more.webhookTest} /></Step>
  </Steps>

  <H2 id="match">Match the checkout to your records</H2>
  <Note kind="warning" title="A valid signature isn’t an order"><p>The signature proves that PQ402 sent the event. Anyone can create a checkout that names your webhook URL, any order ID and a price of their own, and PQ402 signs that event too. Deliver only for a <code>checkoutId</code> that you created and saved.</p></Note>
  <p>Save <code>session.id</code> or <code>link.id</code> when you create the checkout, and look it up when the event arrives. Don’t look up an order by <code>orderId</code> alone.</p>

  <H2 id="deliver-once">Deliver once</H2>
  <p>The same event can arrive more than once, always with the same <code>eventId</code>.</p>
  <ul>
    <li><strong>For a session,</strong> mark the order as paid and deliver in one database transaction. Skip an order that is already marked.</li>
    <li><strong>For a link,</strong> many buyers pay the same <code>checkoutId</code>. Save each <code>eventId</code> under a unique index, and skip one that you have.</li>
    <li><strong>If <code>data.duplicate</code> is true,</strong> don’t deliver. The order was already paid, a newer session had replaced this one, or the same QR code was paid twice. Send the money back to <code>data.receipt.fields.payer</code>.</li>
  </ul>
  <Block title="Events of a link: route.ts" lang="ts" code={more.webhookLink} />
  <p>Answer a repeated event with a 2xx status too. Record the event together with the work it causes. If you record it first and your server then fails, a later delivery is skipped and the order is never delivered.</p>

  <H2 id="events">Event types</H2>
  <Fields>
    <Field name="payment.settled">A payment for one of your checkouts has settled, and its receipt is signed.</Field>
    <Field name="webhook.test">You asked for a test. <code>data</code> has only <code>checkoutId</code>.</Field>
  </Fields>
  <p>Ignore types that you don’t know, and answer them with a 2xx status.</p>
  <Block title="payment.settled" lang="json" code={more.webhookEvent} />
  <Fields title="Event fields">
    <Field name="id, eventId" type="string">The event’s ID. It stays the same when the event is sent again.</Field>
    <Field name="type" type="string"><code>payment.settled</code> or <code>webhook.test</code>.</Field>
    <Field name="createdAt, timestamp" type="string">When the payment settled. When the event was signed is in the headers.</Field>
    <Field name="checkoutId" type="string">The link or session that was paid.</Field>
    <Field name="network" type="string"><code>solana-edgenet-pq</code> or <code>solana-mainnet-bridge</code>. Test SOL has no value, so don’t deliver real goods for it.</Field>
    <Field name="txId" type="string">The transaction’s ID.</Field>
    <Field name="amount, asset" type="string">What was paid, in the smallest unit. With splits, this is the total.</Field>
    <Field name="payer, recipient" type="string">Wallet addresses. With splits, <code>recipient</code> is the first of them, and <code>splits</code> lists all.</Field>
    <Field name="receipt" type="object">The signed receipt. Its <code>hash</code> is the receipt ID.</Field>
    <Field name="qavviVerdict" type="object">Only if the receipt has one. It comes from the payer’s optional review. PQ402 checked that it fits the payment, not the review itself.</Field>
    <Field name="data.orderId" type="string | null">Your own order ID.</Field>
    <Field name="data.duplicate" type="boolean">Don’t deliver if it is true.</Field>
    <Field name="data.customer" type="object | null">The email address and reference that you asked for, with the salt of their hash. With a promo code or an <code>orderId</code>, it can hold only the salt.</Field>
    <Field name="data.order" type="object">The exact order: line items, subtotal, discount and total. The receipt names its hash.</Field>
    <Field name="data.credit" type="object | null">Only for <a href="/docs/sessions#credits">agent credits</a>: the buyer’s signed session.</Field>
  </Fields>
  <p>The SDK exports the type as <code>CheckoutEvent</code>. The fields outside <code>data</code>, apart from <code>id</code>, <code>type</code> and <code>createdAt</code>, are there from 0.9.0. They repeat what <code>data</code> says.</p>

  <H2 id="delivery">Delivery and retries</H2>
  <p>PQ402 sends each event once by itself. Answer with a 2xx status within 5 seconds, and do slow work afterwards. Redirects aren’t followed.</p>
  <p>If a delivery fails, there is no automatic retry. Send it again from the <a href="/pay/dashboard">Dashboard</a> or with the API. The payment ID is the receipt’s ID. A failed webhook doesn’t undo the payment.</p>
  <Block title="Terminal" lang="bash" code={more.webhookRetry} />
  <p>The dashboard shows the last status, the number of attempts and a <code>problem</code>:</p>
  <Table label="Webhook delivery problems" head={['problem', 'Meaning']} rows={[
    [<code key="p">http_status</code>, 'Your server answered, but not with a 2xx status.'],
    [<code key="p">timeout</code>, 'No complete answer within 5 seconds.'],
    [<code key="p">connection_failed</code>, 'PQ402 couldn’t connect.'],
    [<code key="p">certificate_invalid</code>, 'Your TLS certificate wasn’t accepted.'],
    [<code key="p">redirect_not_followed</code>, 'Your server answered with a redirect. Use the final URL.'],
    [<code key="p">host_not_found</code>, 'The host name didn’t resolve.'],
    [<code key="p">host_not_public</code>, 'The host resolves to a private address.'],
  ]} />
  <H3 id="no-event">If no event arrives</H3>
  <p>If the buyer leaves before the payment is final, its event can wait until PQ402 Pay is used again. When a session has had no event for a few minutes, read it with <a href="/docs/sdk#get-checkout"><code>getCheckout</code></a>. Reading a session also lets PQ402 finish a few waiting payments, the oldest first, and send their events. It happens after the answer, so if the status isn’t <code>paid</code> yet, read it again a little later. Reading a link doesn’t do this.</p>
  <Note title="Allow large headers"><p>Each event has two ML-DSA-65 signatures, about 9 KB of headers together. Node.js accepts 16 KB by default. If your server or proxy accepts only 8 KB in total, raise that limit.</p></Note>

  <H2 id="verification">Verify the signature</H2>
  <p>Checkout events carry two sets of headers over the same body. Either one is enough.</p>
  <Table label="Webhook headers" head={['Header', 'Value', 'Checked by']} rows={[
    [<code key="h">PQ402-WEBHOOK-ID</code>, 'The event’s ID', <code key="f">verifySettlementWebhook</code>],
    [<code key="h">PQ402-WEBHOOK-TIMESTAMP</code>, 'Unix seconds', <code key="f">verifySettlementWebhook</code>],
    [<code key="h">PQ402-WEBHOOK-SIGNATURE</code>, <><code>v1=</code> and a base64 signature</>, <code key="f">verifySettlementWebhook</code>],
    [<code key="h">X-PQ402-Signature</code>, <><code>v1=</code> and a base64 signature</>, <code key="f">verifyPQ402Webhook</code>],
    [<code key="h">X-PQ402-Timestamp</code>, 'Unix seconds', <code key="f">verifyPQ402Webhook</code>],
    [<code key="h">X-PQ402-Key-Id</code>, 'A hint for choosing among the keys you saved', 'Not needed'],
  ]} />
  <p><code>verifySettlementWebhook</code> takes the request’s headers. <code>verifyPQ402Webhook</code>, from SDK 0.9.0, takes the signature and the time, and reads the event’s ID from the signed body. Both return <code>{'{ valid: true, eventId, timestamp }'}</code> or <code>{'{ valid: false, reason }'}</code>. They throw only if you call them wrongly, for example with a malformed key.</p>
  <Fields title="Options of verifySettlementWebhook">
    <Field name="body" type="string | Uint8Array" required>The raw request body.</Field>
    <Field name="headers" type="Headers | object" required>The request’s headers.</Field>
    <Field name="publicKey" type="string | Uint8Array | array" required>The sender’s ML-DSA-65 key, in base64 or bytes, from your settings. Pass several while keys change.</Field>
    <Field name="toleranceSeconds" type="number">How far the timestamp may be from now, in either direction. The default is 300.</Field>
    <Field name="maxBodyBytes" type="number">The default is 1,048,576.</Field>
    <Field name="seen" type="(eventId, timestamp) => boolean">Return true for an event you already have, and it is refused with <code>duplicate_event</code>. It runs only after the signature has passed.</Field>
  </Fields>
  <p><code>verifyPQ402Webhook</code> has the same <code>publicKey</code>, <code>maxBodyBytes</code> and <code>seen</code>. Its other options are <code>rawBody</code>, <code>signature</code>, <code>timestamp</code> and <code>maxAgeSec</code>, which is 300 by default. A timestamp more than 60 seconds ahead of your clock is always refused.</p>
  <H3 id="timestamp-window">The timestamp window</H3>
  <p>Within the window, a copied request still verifies. That is why the event’s ID has to be checked too, with <code>seen</code> or in your own database. An event that is sent again gets a new timestamp and signature, so a late retry verifies as well. Keep your server’s clock in sync.</p>
  <Note title="Use seen with care for orders"><p><code>seen</code> records the ID before your handler does its work. If the work then fails, sending the event again gets <code>duplicate_event</code>. For orders, record the event in the same transaction as the delivery, as described in <a href="#deliver-once">Deliver once</a>.</p></Note>
  <H3 id="reasons">Reasons</H3>
  <Table label="Verification failures" head={['reason', 'What to check']} rows={[
    [<code key="r">missing_header</code>, 'A signature header is absent. A proxy may have removed it.'],
    [<code key="r">invalid_header</code>, 'A header is malformed.'],
    [<><code key="r">timestamp_too_old</code>, <code>timestamp_in_future</code></>, 'The time is outside the window. Check your clock.'],
    [<code key="r">invalid_signature</code>, 'The body was changed or parsed first, or the key is wrong.'],
    [<code key="r">body_too_large</code>, <>The body is over <code>maxBodyBytes</code>.</>],
    [<code key="r">invalid_body</code>, <><code>verifyPQ402Webhook</code> only: the signed body has no valid <code>eventId</code>.</>],
    [<code key="r">duplicate_event</code>, <><code>seen</code> already had this event.</>],
    [<code key="r">duplicate_check_failed</code>, <><code>seen</code> threw an error.</>],
  ]} />
  <p>To verify in another language, use the exact bytes in <a href="https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#one-signature-over-the-body">PROTOCOL.md</a>.</p>

  <H2 id="your-own">Sign webhooks between your own servers</H2>
  <p>The same functions work without PQ402 Pay. Use them when one of your servers tells another about a payment.</p>
  <Steps>
    <Step title="Make a key pair"><p>Run this once. Give the secret key to the sender and the public key to the receiver.</p><Block title="keys.ts" code={more.webhookKeys} /></Step>
    <Step title="Sign what you send"><p>Send the same string that you signed.</p><Block title="notify.ts" code={code.webhookSend} /></Step>
    <Step title="Verify what you receive"><Block title="app/api/webhook/route.ts" code={code.tabWebhooks} /></Step>
  </Steps>
  <p><code>signSettlementWebhook</code> makes a random <code>eventId</code> unless you pass one of 1 to 128 letters, digits or <code>._:-</code>. When you send an event again, sign it with the same <code>eventId</code>. Receivers should keep used IDs for good, because an event can be sent again much later with a new signature. For the single-signature format, use <code>signPQ402Webhook</code> with a JSON body that has an <code>eventId</code>.</p>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/checkout" title="Create a checkout">Set the webhook URL and your order ID.</Card>
    <Card href="/docs/receipts" title="Verify receipts">Check the receipt inside the event on its own.</Card>
    <Card href="/docs/api/pay" title="Read the API">See the test and retry endpoints.</Card>
    <Card href="/docs/go-live" title="Go live">Check your setup before you take real money.</Card>
  </Cards>
</>;
