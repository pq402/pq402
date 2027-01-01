import { Block, Card, Cards, Field, Fields, H2, H3, Note, Table } from '@/components/docs/kit';
import { API, endpointTable, objectFields } from './openapi';

const forms = ['Test network', 'Mainnet Bridge Mode'];

export default <>
  <p>The PQ402 API is JSON over HTTPS. It verifies and settles x402 payments, runs checkouts and sessions, and reads a few public facts about Solana. You don’t need an API key.</p>
  <Block title="Check that the API is up" lang="bash" code={`curl ${API}/status`} />
  <p>To send requests from your browser, open the <a href="/playground">API Playground</a>.</p>

  <H2 id="base-url">Base URL</H2>
  <Block title="Base URL" lang="text" code={API} />

  <H2 id="endpoints">Endpoints</H2>
  <p>The last column is the number of requests one IP address can send. Some endpoints share a limit, and each endpoint’s section says which.</p>
  {endpointTable({
    'GET /supported': 'Accepted schemes, networks and signers',
    'GET /mcp': 'Refused with 405: there is no stream',
    'DELETE /mcp': 'Refused with 405: there is no MCP session',
    'GET /mcp/check': 'Refused with 405: there is no stream',
    'DELETE /mcp/check': 'Refused with 405: there is no MCP session',
    'POST /check': 'Check whether a Mainnet address exposes its key',
  })}

  <H2 id="authentication">Authentication</H2>
  <p>Most endpoints are open. Those that manage your checkouts take a merchant token, a secret that starts with <code>pqm_</code>. If you create your first <a href="/docs/api/pay#create-payment-link">link</a> or <a href="/docs/api/pay#create-checkout-session">session</a> without one, the answer has a new token in <code>merchantToken</code>. It is shown once, so save it. You can also make one with the SDK’s <code>generateMerchantToken()</code>, and its account starts with the first checkout you create.</p>
  <Block title="With a merchant token" lang="bash" code={`curl ${API}/pay/dashboard \\\n  -H "Authorization: Bearer $PQ402_MERCHANT_TOKEN"`} />
  <p>Keep it on your server. It can read your payments, pause links, replace what a checkout delivers and send webhooks again. It can’t move money or change where it goes.</p>

  <H2 id="conventions">Requests and answers</H2>
  <ul>
    <li>Send JSON with <code>Content-Type: application/json</code>. The scan badge answers with SVG, and everything else with JSON.</li>
    <li>Amounts are strings in the asset’s smallest unit. <code>"1000000"</code> is 0.001 SOL in lamports, or 1 USDC.</li>
    <li>Keys, signatures and transactions are standard base64. Hashes are 64 hex characters.</li>
    <li>A refusal has a code in <code>error</code>, and often a <code>message</code>. A failed payment returns a reason in <code>errorReason</code> or <code>invalidReason</code>. See <a href="/docs/errors">Errors</a>.</li>
    <li>Where an answer has <code>charged</code>, <code>false</code> means that the request cost nothing. <code>"unknown"</code> means that the server can’t tell: send the identical request again.</li>
    <li>An unknown path answers 404, and a wrong method 405.</li>
  </ul>

  <H2 id="verify-settle-body">The body of verify and settle</H2>
  <p><a href="/docs/api/facilitator#verify-payment"><code>/verify</code></a> and <a href="/docs/api/facilitator#settle-payment"><code>/settle</code></a> take the same body. So does <a href="/docs/api/facilitator#recover-receipt"><code>/settle/recover</code></a>.</p>
  <Fields>
    <Field name="x402Version" type="2" required>The version of x402.</Field>
    <Field name="paymentPayload" type="Payment object" required>What the payer sent you. See <a href="#payment">Payment</a>.</Field>
    <Field name="paymentRequirements" type="Offer object" required>Your own terms for this resource, never terms from the payer. See <a href="#offer">Offer</a>.</Field>
  </Fields>

  <H2 id="rate-limits">Rate limits</H2>
  <p>Limits apply per IP address, on each server, over a sliding window of a minute. Above the limit you get 429, and <code>Retry-After</code> says how many seconds to wait.</p>
  <ul>
    <li>A request that answers 402 counts too, so a paid call uses two.</li>
    <li>Mainnet Bridge Mode checks, wallet checks and repository scans also have a limit for all visitors together.</li>
  </ul>

  <H2 id="idempotency">Sending a request again</H2>
  <Table label="What happens when you send the same request twice" head={['Request', 'Sent again']} rows={[
    [<code key="r">POST /settle</code>, <>The payment settles once. The second answer is <code>transaction_replayed</code>. If you lost the first one, <code>/settle/recover</code> returns its receipt.</>],
    [<><code>POST /pay/&lt;id&gt;</code> with a payment</>, 'The identical request can’t pay twice.'],
    ['An open, a voucher or a close of a session', 'The same message never counts twice.'],
    [<code key="r">POST /checkout/sessions</code>, <>With a merchant token and the same <code>Idempotency-Key</code>, you get the first session back for 24 hours. Without them, you get a new session.</>],
    [<code key="r">POST /pay/links</code>, 'You get a new link. There is no idempotency key.'],
  ]} />

  <H2 id="cors">Browsers and CORS</H2>
  <p>Any website can call the API, except <code>/mcp</code>, which refuses browsers on other sites. Scripts can read these answer headers: <code>PAYMENT-REQUIRED</code>, <code>PAYMENT-RESPONSE</code>, <code>PAYMENT-SIGNATURE</code>, <code>X-PQ402-RECEIPT</code>, <code>X-PQ402-TRANSACTION</code> and <code>Retry-After</code>.</p>
  <Note kind="warning" title="Keep the token out of the browser"><p>Never put a merchant token in a page. Anyone who opens the page can read it.</p></Note>

  <H2 id="versioning">Versions</H2>
  <p>The API’s version is in the path: <code>/api/v1</code>. The payment protocol has its own, <code>x402Version</code>, which is <code>2</code>. PQ402 is in beta.</p>

  <H2 id="machine-readable">Machine-readable files</H2>
  <Table label="Machine-readable files" head={['File', 'What it has']} rows={[
    [<a key="f" href="/openapi.json"><code>/openapi.json</code></a>, 'Every endpoint and schema, as OpenAPI 3.1. This reference is made from it.'],
    [<a key="f" href="/llms.txt"><code>/llms.txt</code></a>, 'A short guide for AI agents, with links.'],
    [<a key="f" href="/.well-known/pq402.json"><code>/.well-known/pq402.json</code></a>, 'The facilitator’s networks and its receipt key.'],
  ]} />

  <H2 id="payment-objects">Payment objects</H2>
  <p>Several endpoints share these objects.</p>
  <H3 id="payment-required">Payment terms</H3>
  <p>The body of a 402 answer. The <code>PAYMENT-REQUIRED</code> header has the same JSON in base64.</p>
  {objectFields('PaymentRequired')}
  <H3 id="offer">Offer</H3>
  <p>One way to pay, from <code>accepts</code>.</p>
  {objectFields('PaymentRequirements', { request: true, fields: { 'PaymentRequirements.amount': 'In the asset’s smallest unit, as a string: lamports for SOL, millionths for USDC.' } })}
  <H3 id="payment">Payment</H3>
  <p>What the payer sends, as JSON in a body or as base64 in the <code>PAYMENT-SIGNATURE</code> header. Send it in the body when you can: a post-quantum payment can be longer than a server allows for headers.</p>
  {objectFields('PaymentPayload', { request: true, variants: { 'PaymentPayload.payload': [...forms, 'Standard x402'] } })}
  <H3 id="bridge-authorization">Bridge authorization</H3>
  <p>Only Mainnet Bridge Mode payments have one. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. Bridge Mode is in beta and not independently audited.</p>
  {objectFields('BridgeAuthorization', { request: true, fields: { 'BridgeAuthorization.fields.amount': 'In the asset’s smallest unit, as a string: lamports for SOL, millionths for USDC.' } })}
  <H3 id="receipt">Receipt</H3>
  <p>The facilitator signs it with ML-DSA-65 after the payment is confirmed. It proves that the payment was seen, not that the seller delivered. See <a href="/docs/receipts">Receipts</a>.</p>
  {objectFields('Receipt')}
  <H3 id="encrypted-answer">Encrypted answer</H3>
  <p>What a paid API returns when you send an ML-KEM-768 key. See <a href="/docs/encryption">Encrypted responses</a>.</p>
  {objectFields('EncryptedResponse')}

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/api/facilitator" title="Facilitator">Verify and settle payments.</Card>
    <Card href="/docs/api/pay" title="PQ402 Pay">Create checkouts and read their payments.</Card>
    <Card href="/docs/errors" title="Errors">Look up a code and what to do.</Card>
  </Cards>
</>;
