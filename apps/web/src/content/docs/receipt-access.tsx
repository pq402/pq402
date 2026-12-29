import { Block, Card, Cards, Field, Fields, H2, H3, Note, Tab, Table, Tabs } from '@/components/docs/kit';
import * as code from '@/content/snippets';
import * as more from './samples/accept';

export default <>
  <p>Let a buyer come back to what they paid for, with no account and no second payment. The buyer sends their receipt and a proof signed with the key that paid. Your server checks both offline. It needs SDK 0.8.0 or later.</p>

  <H2 id="server">Protect a route</H2>
  <p>This route opens to anyone who has paid at least 0.001 test SOL for <code>/api/report</code>. The Next.js example also asks that the payment settled in the last 30 days. The route charges nothing.</p>
  <Tabs label="Routes that open by receipt" sync="framework">
    <Tab name="Next.js" title="app/api/download/route.ts" code={code.accessServer}><p>The receipt is in <code>context.receiptAccess</code>. Export the result as each method that the route has. Options are checked on the first request.</p></Tab>
    <Tab name="Hono" title="server.ts" code={more.accessHono}><p>The receipt is in <code>{'c.get("receiptAccess")'}</code>. A wrong option throws when the server starts.</p></Tab>
    <Tab name="Express" title="server.ts" code={more.accessExpress}><p>The receipt is in <code>res.locals.receiptAccess</code>. A wrong option throws when the server starts.</p></Tab>
  </Tabs>
  <p>Your handler gets the <code>receipt</code> and <code>payerProven</code>, which is <code>true</code> unless you set <code>allowBearer</code>.</p>

  <H2 id="buyer">Send the proof</H2>
  <p>The buyer keeps the receipt from the payment and signs a new proof for each request.</p>
  <Tabs label="Buyer proofs">
    <Tab name="Test network" title="download.ts" code={code.accessClient}><p><code>key</code> is the ML-DSA-44 wallet that paid.</p></Tab>
    <Tab name="Mainnet" title="download.ts" code={more.accessBridge}><p>A Mainnet wallet’s Ed25519 key isn’t used here. The buyer proves the payment with the ML-DSA-65 <code>authorizationKey</code> and the authorization that they paid with, so save both along with the receipt.</p></Tab>
  </Tabs>
  <p><code>createReceiptProof</code> makes no network call. It throws if the key isn’t the one that paid, or if the URL is neither HTTPS nor localhost. Pass <code>method</code> for anything other than GET.</p>
  <Note kind="warning" title="Keep the key"><p>A buyer who loses the key can’t prove that they paid. That includes a temporary wallet, which is gone when the program ends. Pay with a wallet that you keep.</p></Note>

  <H2 id="why-proof">Why a receipt alone isn’t enough</H2>
  <p>Receipts are public. PQ402 Pay has a page for each one, so anyone could copy it. The proof covers the method, the full URL, the receipt, the time and a random number. It works once, within a minute. It doesn’t cover the request’s body.</p>

  <H2 id="options">Options</H2>
  <p><code>origin</code>, <code>payTo</code>, <code>network</code>, <code>asset</code> and <code>minAmount</code> are required, so a missing setting can’t open the route.</p>
  <Fields>
    <Field name="origin" type="string" required>Your server’s public origin, as buyers see it. It is never taken from the <code>Host</code> header. Otherwise another site could pass on a proof that a buyer made for it.</Field>
    <Field name="basePath" type="string">The <code>basePath</code> of your <code>next.config</code>, such as <code>/shop</code>, or a prefix that your proxy takes off the path. Without it, every proof fails. Needs SDK 0.10.2 or later. See <a href="/docs/paywalls#base-path">Next.js with a basePath</a>.</Field>
    <Field name="payTo" type="string" required>Your address. PQ402 signs receipts for every seller, so this is what makes it a payment to you.</Field>
    <Field name="network" type="string" required><code>solana-edgenet-pq</code>, <code>solana-mainnet-bridge</code> or <code>local-sim</code>. Test SOL has no value.</Field>
    <Field name="asset" type="string" required><code>SOL</code> or <code>USDC</code>.</Field>
    <Field name="minAmount" type="bigint | number | string" required>The least that <code>payTo</code> has to have been paid, in the smallest unit. It has to be above zero. With a split payment, only your share counts.</Field>
    <Field name="resource" type="string | string[] | null">The exact URL that was paid for, or a list. The default is the requested URL with its query. <code>null</code> accepts a payment for anything you sell at <code>minAmount</code> or more.</Field>
    <Field name="maxAgeSeconds" type="number">How long ago the payment may have settled. Leave it out for lasting access.</Field>
    <Field name="order" type="object | string">A checkout order or its digest. The receipt has to be for that order.</Field>
    <Field name="trustedKeys" type="string | Uint8Array | array">The ML-DSA-65 keys that may have signed the receipt, or their fingerprints. The default is PQ402’s published key. Set it for a facilitator of your own or the local simulator.</Field>
    <Field name="proofMaxAgeSeconds" type="number">How old a proof may be, from 5 to 300. The default is 60.</Field>
    <Field name="nonceStore" type="PaymentStore">Remembers used proofs. The default is the memory of one process. See <a href="#servers">More than one server</a>.</Field>
    <Field name="allowBearer" type="boolean">Accepts a receipt without a proof. Anyone who finds the receipt then gets in, so use it only for what you would show to anyone. The default is <code>false</code>.</Field>
  </Fields>
  <p>For something bought through a <a href="/docs/checkout">checkout</a>, <code>resource</code> is the checkout’s endpoint: <code>https://pq402.com/api/v1/pay/&lt;id&gt;</code>.</p>

  <H2 id="servers">More than one server</H2>
  <p>Without a shared store, a proof works once on each server. Pass the same store to all of them. If it can’t be reached, nobody gets in.</p>
  <Block title="app/api/download/route.ts" code={more.accessStore} />

  <H2 id="statuses">Statuses</H2>
  <p>A refused request gets JSON with <code>error</code> and <code>message</code>.</p>
  <Table label="Answers of requireReceipt" head={['Status', 'error', 'What to do']} rows={[
    ['401', <code key="e">receipt_required</code>, 'Send the receipt and a proof.'],
    ['401', <code key="e">proof_required</code>, 'Send a proof with the receipt.'],
    ['401', <code key="e">invalid_receipt</code>, 'The receipt can’t be read. Send it unchanged.'],
    ['401', <code key="e">invalid_proof</code>, 'The proof isn’t for this method, URL and receipt. Check the origin and the query.'],
    ['401', <code key="e">proof_expired</code>, 'Make a new proof for each request, and check both clocks. A proof may be up to 30 seconds ahead.'],
    ['401', <code key="e">proof_replayed</code>, 'The proof was used before. Make a new one.'],
    ['403', <code key="e">receipt_not_accepted</code>, <><code>reason</code> says what doesn’t match, such as <code>insufficient_amount</code>, <code>resource_mismatch</code> or <code>receipt_too_old</code>.</>],
    ['403', <code key="e">not_the_payer</code>, 'Sign with the key that paid.'],
    ['403', <code key="e">payer_not_provable</code>, 'This receipt names no key that could prove who paid.'],
    ['400', <code key="e">invalid_request</code>, <>The path isn’t in its normalized form, for example <code>/a/../b</code>.</>],
    ['431', 'None', <>The headers are too large for the server, which refused them before <code>requireReceipt</code> ran. Node.js sends no JSON with it. Sellers: <a href="#pitfalls">allow room for headers</a>.</>],
    ['503', <code key="e">nonce_store_unavailable</code>, 'Used proofs can’t be checked now. Try again later with a new proof.'],
  ]} />

  <H2 id="pitfalls">Pitfalls</H2>
  <ul>
    <li><strong>Set <code>minAmount</code> to the price.</strong> On Mainnet and on the test network, whoever pays can choose the <code>resource</code> that the receipt names. A buyer can pay you a small amount and name another of your URLs.</li>
    <li><strong>Allow room for headers.</strong> The receipt and the proof take about 11 KB on the test network. On Mainnet they take about 13 KB, or 15 KB for a split payment with a review. Each character of the URL that was paid for adds about 1.3 bytes on the test network and 2.7 on Mainnet, and a facilitator of your own adds 2.6 KB for its key. Node.js accepts 16 KB in all. For every route that takes Mainnet receipts, and for any with cookies or your own facilitator, start it with <code>node --max-http-header-size=32768</code>. A proxy in front needs the same room.</li>
    <li><strong>Repeated visits.</strong> You can check the receipt once and then set your own session cookie.</li>
    <li><strong>Put CORS middleware first.</strong> For calls from another site, allow the headers <code>X-PQ402-RECEIPT</code> and <code>X-PQ402-RECEIPT-PROOF</code>. <code>OPTIONS</code> requests get an empty 204 answer and never reach your handler.</li>
    <li><strong>Refuse redirects.</strong> The buyer’s request should set <code>redirect: &quot;error&quot;</code>, so the proof goes only to your server.</li>
    <li><strong>Refunds.</strong> A receipt stays valid after you refund a buyer. Keep a list of refunded transactions, and check <code>receipt.fields.transaction</code> in your handler. Don’t compare <code>receipt.hash</code>: one payment can have two receipts, if the first was lost.</li>
  </ul>

  <H2 id="verify-only">Check a receipt without granting access</H2>
  <p>To check a payment and nothing more, use <code>verifyReceipt</code>. It works offline and takes a receipt as an object, JSON or header value. It doesn’t show who sent the receipt.</p>
  <Block title="check.ts" code={more.checkOnly} />
  <H3 id="verify-cli">From the command line</H3>
  <Block title="Terminal" lang="bash" code={'npx @pq402xyz/sdk verify receipt.json --network solana-edgenet-pq --asset SOL --pay-to YOUR_SOLANA_ADDRESS --min-amount 1000000'} />
  <p>Always give the network and the asset. Without them, a payment in test SOL can pass a check that you meant for real money.</p>
  <p>See <a href="/docs/receipts">Verify receipts</a> for each check and its result.</p>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/paywalls" title="Charge for the route">Put a price on the first visit.</Card>
    <Card href="/docs/receipts" title="Verify receipts">Check a signature in TypeScript, Rust or a terminal.</Card>
    <Card href="/docs/bridge" title="Mainnet Bridge Mode">See what the authorization signs.</Card>
  </Cards>
</>;
