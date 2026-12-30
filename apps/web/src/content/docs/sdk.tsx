import type { ReactNode } from 'react';
import { Block, Card, Cards, Field, Fields, H2, H3, Note, Tab, Table, Tabs } from '@/components/docs/kit';
import * as code from '@/content/snippets';
import { agentPolicy } from './samples/agents';
import * as sample from './samples/reference';

const sig = (text: string) => <Block title="Signature" lang="ts" code={text} />;
const names = (list: string) => list.split(' ').map((name, i) => <span key={name}>{i > 0 && ', '}<code>{name}</code></span>);
const table = (label: string, head: string[], rows: [string, ReactNode][]) => <Table label={label} head={head} rows={rows.map(([name, about]) => [<code key="n">{name}</code>, about])} />;
const reasons = (label: string, list: string) => <p>{label} {names(list)}.</p>;

export default <>
  <p>The TypeScript SDK pays for HTTP 402 resources, sells them, and checks receipts. This page lists everything that <code>@pq402xyz/sdk</code> 0.11.1 exports. For a guided start, see the <a href="/docs/quickstart">Quickstart</a>.</p>
  <Block title="Terminal" lang="bash" code={code.install} />
  <Block title="pay.mts" code={code.pay} />
  <p>It needs Node.js 20.19 or later. It ships as ES modules and CommonJS, with types. The main entry, <code>/agents</code> and <code>/x402</code> also run in browsers. Going by the features they use, that takes Chrome or Edge 103, Firefox 100 or Safari 16, and <code>payCheckout</code> needs Chrome or Edge 120, Firefox 115 or Safari 17. Only Chromium was tested. The package has no side effects, so bundlers can drop what you don’t use. Below version 1.0, a minor version can break existing code.</p>
  <Note kind="warning" title="Beta"><p>PQ402 is in beta and not independently audited. Test SOL has no value. Before you handle real SOL or USDC, read <a href="/docs/bridge">Mainnet Bridge Mode</a> and the <a href="/docs/go-live">Go-live checklist</a>.</p></Note>

  <H2 id="entry-points">Entry points</H2>
  {table('Entry points', ['Import', 'What it is for'], [
    ['@pq402xyz/sdk', 'Paying, checkouts, web-standard paywalls, receipts, sessions, encryption, webhooks, Bridge Mode, the facilitator and the wire format'],
    ['@pq402xyz/sdk/next', 'withPQ402, withPaywall and requireReceipt for Next.js App Router routes'],
    ['@pq402xyz/sdk/hono', 'pq402Middleware, paywall and requireReceipt as Hono middleware'],
    ['@pq402xyz/sdk/express', 'pq402Middleware, paywall and requireReceipt as Express middleware'],
    ['@pq402xyz/sdk/agents', 'A model tool and a fetch, both with an allowlist and a budget'],
    ['@pq402xyz/sdk/x402', 'Standard x402 payments on Solana, for buyers and sellers that don’t use PQ402. Needs a release after 0.11.1'],
    ['@pq402xyz/sdk/react', 'A checkout button and dialog. Needs React 18 or later'],
    ['@pq402xyz/sdk/qavvi', 'An optional integration with @qavvi/capsules, which you install yourself. It needs Node.js 22.13 or later'],
  ])}
  <p>The package also has the <a href="/docs/cli"><code>pq402</code> command</a>.</p>
  <H3 id="conventions">Conventions</H3>
  <ul>
    <li><strong>Amounts</strong> are whole numbers in the asset’s smallest unit. 1 SOL is 1,000,000,000 lamports, and 1 USDC is 1,000,000. Only the <code>price</code> of <code>withPQ402</code> and <code>pq402Middleware</code> can be a decimal string.</li>
    <li><strong>Addresses</strong> are base58 strings at the edges of the API and 32 bytes in the wire format functions.</li>
    <li><strong>Keys and signatures</strong> are <code>Uint8Array</code> in code and base64 in JSON.</li>
    <li><strong>Verify functions</strong> return a result with a <code>reason</code> for bad input, or <code>false</code> if they check a single signature. They throw only if you call them wrongly.</li>
    <li><strong>Every function of the main entry that uses the network</strong> takes your own <code>fetch</code> or RPC client. PQ402’s API needs HTTPS, except on localhost.</li>
  </ul>

  <H2 id="paying">Paying</H2>
  <p>These functions pay on the test network, or in the local simulator. For Mainnet, use <a href="#bridge">bridgeFetch</a>. For a program that a model controls, use the <a href="#agents">agent functions</a>, which also have a total budget.</p>

  <H3 id="create-pq402-client">createPq402Client</H3>
  <p>Makes a <code>fetch</code> that pays. When an answer is HTTP 402, it signs one payment and sends the request again.</p>
  {sig('function createPq402Client(options: Pq402ClientOptions): Pq402Client\n\ninterface Pq402Client {\n  fetch: typeof fetch;\n  keys: ClientKeys;\n}')}
  <Fields title="Options">
    <Field name="keys" type="{ agent: TxV2Signer }" required>The ML-DSA-44 wallet that pays. Make it with <a href="#wallets"><code>agentFromKeypair</code></a>.</Field>
    <Field name="maxLamports" type="bigint, default 10_000_000n">The most to pay for one request: 0.01 SOL by default. It caps each request, not the total.</Field>
    <Field name="preferredNetwork" type="string">Picks these terms if the server offers several networks. Otherwise the test network comes first, and then the first offer.</Field>
    <Field name="beforeEdgenetSign" type="(request: EdgenetSignRequest) => Promise<void> | void">Called with the exact transaction before it is signed. If it throws, nothing is signed or sent.</Field>
    <Field name="rpc" type="EdgenetRpc">Used only if the terms have no recent blockhash.</Field>
    <Field name="fetch" type="typeof fetch">Replaces the global <code>fetch</code>.</Field>
  </Fields>
  <p><strong>Returns</strong> the client. Its <code>fetch</code> returns the server’s answer, which can be a second 402 if the payment was refused. <a href="#more-exports"><code>refusalReason</code></a> reads why.</p>
  <p><strong>Throws</strong> <code>PaymentLimitError</code> if the price is over the limit, and an <code>Error</code> if the URL redirects, isn’t HTTPS, or asks for terms that the client can’t pay. All of these come before anything is signed.</p>
  <p>It also throws if the request with the payment fails, for example because the connection drops or your <code>signal</code> ends it. The payment may have gone through by then. The message names the transaction ID, <code>name</code> is that of the original error, such as <code>AbortError</code>, and <code>cause</code> is the error itself. If <code>signal</code> is aborted before the payment is signed, nothing is signed. Look the transaction up before you try again, because another call signs a new payment.</p>
  <Note kind="warning" title="The receipt isn’t checked here"><p>This client doesn’t check the receipt in the answer. Pass the <code>X-PQ402-RECEIPT</code> header to <a href="#verify-receipt"><code>verifyReceipt</code></a>, or pay with <a href="#prepare-payment"><code>preparePayment</code></a> and <a href="#send-payment"><code>sendPayment</code></a>, which check it. A payment is usually too large for a header, so it replaces the request’s body, and a <code>GET</code> is sent as <code>POST</code>.</p></Note>

  <Note kind="warning" title="On Deno"><p>If the connection drops after a payment was sent, Deno’s <code>fetch</code> can send the same request again by itself. It is the same transaction, so it can’t be charged twice. But <code>createPq402Client</code>, <code>pq402Fetch</code> and <code>sendPayment</code> then return a 402 with <code>transaction_replayed</code> instead of throwing. The first request probably paid, so don’t pay again: another call signs a new payment. Use <a href="#recover-receipt"><code>recoverReceipt</code></a> with the prepared payment, or look up its transaction.</p></Note>

  <H3 id="pq402-fetch">pq402Fetch</H3>
  <p>The same for a single request, without keeping a client.</p>
  {sig('function pq402Fetch(\n  input: RequestInfo | URL,\n  init: RequestInit | undefined,\n  options: Pq402ClientOptions,\n): Promise<Response>')}

  <H3 id="prepare-payment">preparePayment</H3>
  <p>Checks the terms of a 402 answer and signs one payment for them. Nothing is sent to the seller, so whatever can refuse a payment happens here. It also reads the facilitator’s own receipt key.</p>
  {sig('function preparePayment(\n  url: string | URL,\n  answer: Response,\n  options?: PreparePaymentOptions,\n): Promise<PreparedPayment>')}
  <Block title="buy.ts" code={sample.preparePayment} />
  <Fields title="Parameters">
    <Field name="url" type="string | URL" required>The address that you requested. HTTPS, or localhost.</Field>
    <Field name="answer" type="Response" required>Its 402 answer, unread. Terms in the body are read up to 64 KB.</Field>
  </Fields>
  <Fields title="Options">
    <Field name="signer" type="TxV2Signer">The wallet that pays. Without it, a temporary wallet is funded with free test SOL and forgotten.</Field>
    <Field name="maxLamports" type="bigint, default 10_000_000n">Refuses a higher price.</Field>
    <Field name="api" type="string, default PQ402_API_BASE">The API base of the facilitator to trust. For a simulated payment on localhost, the default is <code>/api/v1</code> on the server that asked.</Field>
    <Field name="beforeEdgenetSign" type="(request: EdgenetSignRequest) => Promise<void> | void">Called with the exact transaction before it is signed. If it throws, nothing is signed or sent.</Field>
    <Field name="onTemporaryWallet" type="(address: string, network: string) => void">Called before a temporary wallet is funded.</Field>
    <Field name="unlockKey" type="UnlockKey">For a checkout with instant access. <a href="#pay-checkout"><code>payCheckout</code></a> sets it.</Field>
    <Field name="fetch" type="typeof fetch">Replaces the global <code>fetch</code>.</Field>
  </Fields>
  <p><strong>Returns</strong> a <code>PreparedPayment</code> with <code>url</code>, <code>payload</code>, <code>terms</code>, <code>payer</code>, <code>transaction</code>, <code>receiptKey</code>, <code>api</code> and, for an order with instant access, <code>fulfillmentClaim</code>. The transaction ID is known before anything is sent, so save it.</p>
  <p><strong>Throws</strong> <code>PaymentLimitError</code> over the limit, and an <code>Error</code> if the terms are malformed, the network isn’t supported, or the seller doesn’t use the facilitator at <code>api</code>.</p>

  <H3 id="send-payment">sendPayment</H3>
  <p>Sends a prepared payment once and checks the receipt against the facilitator’s key and the payment’s terms.</p>
  {sig('function sendPayment(\n  payment: PreparedPayment,\n  options?: { method?: string; headers?: HeadersInit; fetch?: typeof fetch; signal?: AbortSignal; credentials?: RequestCredentials },\n): Promise<PaymentResponse>')}
  <Fields title="Options">
    <Field name="method" type="string, default GET">The method of the request. <code>GET</code> and <code>HEAD</code> are sent as <code>POST</code>, because the payment is the body.</Field>
    <Field name="headers" type="HeadersInit">Added to the request.</Field>
    <Field name="signal" type="AbortSignal">Ends the wait. It doesn’t take the payment back.</Field>
    <Field name="credentials" type="RequestCredentials">As in <code>fetch</code>. Use <code>include</code> if a server on another origin needs your cookies.</Field>
    <Field name="fetch" type="typeof fetch">Replaces the global <code>fetch</code>.</Field>
  </Fields>
  <p><strong>Returns</strong> <code>response</code>, <code>receipt</code> and <code>receiptProblem</code>, which says why the receipt doesn’t prove this payment, or is <code>null</code> if it does.</p>
  <p><strong>Throws</strong> if no answer starts within two minutes, or the request fails. Reading the body of <code>response</code> has no time limit, so set one with <code>signal</code> if you need it.</p>
  <Note kind="warning" title="After an error, look first"><p>If <code>sendPayment</code> throws, or <code>receiptProblem</code> is set, the payment may still have gone through. Ask for its receipt with <a href="#recover-receipt"><code>recoverReceipt</code></a>, or look up its transaction, before you pay again.</p></Note>

  <H3 id="recover-receipt">recoverReceipt</H3>
  <p>Asks the facilitator for the receipt of a payment whose answer was lost, and checks it like <code>sendPayment</code>. It never pays, and it doesn’t fetch what you bought. It works for 24 hours on the test network. On Mainnet it works for 7 days on pq402.com, and for 48 hours on your own facilitator. Receipts of PQ402 Pay checkouts and paid Mainnet APIs have no time limit. Needs SDK 0.10.0 or later.</p>
  {sig('function recoverReceipt(\n  payment: PreparedPayment,\n  options?: { api?: string; fetch?: typeof fetch; signal?: AbortSignal },\n): Promise<RecoveredReceipt>')}
  <Block title="recover.ts" code={sample.recoverLostReceipt} />
  <Fields title="Options">
    <Field name="api" type="string, default payment.api">The facilitator that settled the payment. The default is the one that you prepared the payment with. The seller can’t change it.</Field>
    <Field name="fetch" type="typeof fetch">Replaces the global <code>fetch</code>.</Field>
    <Field name="signal" type="AbortSignal">Ends the wait. Without it, the limit is one minute.</Field>
  </Fields>
  <p><strong>Returns</strong> <code>receipt</code>, or <code>null</code> with a <code>reason</code>. <code>reissued</code> is <code>true</code> if the facilitator had to look the payment up on the chain and sign another receipt. Its <code>hash</code> can then differ from the first one, so compare <code>fields.transaction</code>. The reasons are in <a href="/docs/errors#recover">Errors</a>. With <code>settlement_unknown</code>, ask again later and don’t pay again.</p>
  <p><strong>Throws</strong> if the facilitator can’t be reached. For a Mainnet payment, pass the <code>payment</code> of the <a href="#bridge-payment-error"><code>BridgePaymentError</code></a>.</p>

  <H3 id="payment-limit-error">PaymentLimitError</H3>
  <p>Thrown before anything is signed when a server asks for more than your limit. It has <code>amount</code> and <code>maxLamports</code> as <code>bigint</code>, and <code>unit</code>, which is <code>lamports</code> or, in Bridge Mode, <code>millionths of a USDC</code>. Both numbers are in that unit.</p>

  <H2 id="checkouts">Checkouts</H2>
  <p>Payment links and checkout sessions of PQ402 Pay. The guide is <a href="/docs/checkout">Checkout links and sessions</a>, and the limits of each field are in the <a href="/docs/api/pay">PQ402 Pay API</a>.</p>

  <H3 id="create-payment-link">createPaymentLink</H3>
  <p>Creates a reusable payment link. The money goes straight to <code>payTo</code>. PQ402 never holds it.</p>
  {sig('function createPaymentLink(\n  input: PaymentLinkInput,\n  options?: MerchantOptions,\n): Promise<CreatedCheckout & { link: PublicCheckout }>')}
  <Block title="sell.mts" code={code.sellLink} />
  <Fields title="Input">
    <Field name="mode" type={'"product" | "invoice" | "agent-credits"'} required>What you sell. <code>agent-credits</code> is prepaid credit for your own API, on the test network only.</Field>
    <Field name="merchantName" type="string" required>Your name, as buyers see it.</Field>
    <Field name="title" type="string" required>What the checkout is for.</Field>
    <Field name="network" type={'"solana-edgenet-pq" | "solana-mainnet-bridge"'} required>Where it is paid.</Field>
    <Field name="asset" type={'"SOL" | "USDC"'} required>What it is paid in.</Field>
    <Field name="payTo" type="string" required>Your own wallet.</Field>
    <Field name="lineItems" type="CheckoutLineItem[]" required>Each has <code>description</code>, <code>quantity</code> and <code>unitAmount</code>, a string in the asset’s smallest unit.</Field>
    <Field name="description" type="string">More about it.</Field>
    <Field name="splits" type="{ payTo: string; bps: number }[]">Two or three recipients. The shares add up to 10,000 basis points, and the first one is <code>payTo</code>.</Field>
    <Field name="invoiceNumber" type="string">Your own invoice number. Required if <code>mode</code> is <code>invoice</code>, and refused otherwise.</Field>
    <Field name="promoCodes" type="PromoCodeInput[]">Each has a <code>code</code>, and exactly one of <code>percentBps</code> and <code>amountOff</code>.</Field>
    <Field name="customerFields" type="CustomerFieldRules">Asks for <code>email</code> or <code>reference</code>, each <code>optional</code> or <code>required</code>.</Field>
    <Field name="fulfillment" type="FulfillmentInput">Instant access: a <code>url</code>, <code>invite</code>, <code>license</code> or <code>text</code> that only the buyer gets, once the payment has settled.</Field>
    <Field name="creditLifetimeSeconds" type="number, default 2,592,000"><code>agent-credits</code> only: how long the credit can be spent, from 3,600 to 31,536,000.</Field>
    <Field name="webhookUrl" type="string">An HTTPS address on a public host.</Field>
    <Field name="requireQavviCapsule" type="boolean">Mainnet only. The payer’s authorization has to name a review by the optional <code>@qavvi/capsules</code>. SDKs before 0.8.0 can’t pay such a checkout.</Field>
    <Field name="redirectUrl" type="string">Where the buyer can go after paying.</Field>
  </Fields>
  <Fields title="Options">
    <Field name="merchantToken" type="string">Adds the checkout to your merchant account. Without it a new account is made, and its token is in the answer.</Field>
    <Field name="api" type="string, default PQ402_API_BASE">The API base.</Field>
    <Field name="fetch" type="typeof fetch">Replaces the global <code>fetch</code>.</Field>
  </Fields>
  <p><strong>Returns</strong> <code>url</code>, the hosted page, <code>endpoint</code>, the HTTP 402 address for agents, <code>link</code>, and <code>merchantToken</code> if an account was made. The token is shown once, so store it as you would a password.</p>
  <p><strong>Throws</strong> <a href="#checkout-error"><code>CheckoutError</code></a> if the API refuses.</p>

  <H3 id="create-checkout-session">createCheckoutSession</H3>
  <p>Creates a checkout that can be paid once and expires. Call it on your server, with your price.</p>
  {sig('function createCheckoutSession(\n  input: CheckoutSessionInput,\n  options?: CreateSessionOptions,\n): Promise<CreatedCheckout & { session: PublicCheckout }>')}
  <Block title="checkout.ts" code={code.sellSession} />
  <p>The input has every field of <a href="#create-payment-link"><code>createPaymentLink</code></a> except <code>redirectUrl</code>, and these:</p>
  <Fields>
    <Field name="orderId" type="string">Your order. It can be paid once.</Field>
    <Field name="expiresInSeconds" type="number, default 1,800">From 300 to 86,400.</Field>
    <Field name="successUrl" type="string">Where the buyer goes after paying.</Field>
    <Field name="cancelUrl" type="string">Where the buyer goes to give up.</Field>
  </Fields>
  <p>The options also have <code>idempotencyKey</code>. The same key and input give the same session again for 24 hours. It needs <code>merchantToken</code>.</p>

  <H3 id="pay-checkout">payCheckout</H3>
  <p>Pays a payment link or checkout session once and checks the receipt. The price, the order and the recipients are checked before anything is sent. After a lost answer, or a refusal that starts but doesn’t end within two minutes, it sends the identical payment again, never a second one.</p>
  <p>If the receipt proves the purchase but the rest of the answer doesn’t arrive within two minutes, you get the purchase without extras such as <code>redirectUrl</code>. If the server stalls at every step, the call can take about seven minutes after signing, and a little more after a very long refusal or with agent credits. Opening an instant-access purchase can add one more.</p>
  {sig('function payCheckout(\n  checkout: string,\n  options?: PayCheckoutOptions,\n): Promise<PaidCheckout>')}
  <Block title="buy.mts" code={code.buyCheckout} />
  <p><code>checkout</code> is its ID, its page or its endpoint, on the same site as <code>api</code>. On the test network every option is optional. On Mainnet, <code>wallet</code>, <code>authorizationKey</code> and a limit for the asset are required.</p>
  <Fields title="Options">
    <Field name="promoCode" type="string">A code from the seller.</Field>
    <Field name="customer" type="{ email?: string; reference?: string }">What the seller asks for. Only the seller sees it. The public receipt holds a salted hash.</Field>
    <Field name="unlockKey" type="UnlockKey">For a checkout with instant access: opens what you buy. Without it a new one is made, and the result has it.</Field>
    <Field name="creditKey" type="MlDsaKeypair">For <code>agent-credits</code>: the ML-DSA-65 key that will sign the vouchers. Without it a new one is made.</Field>
    <Field name="onSigned" type="(payment, unlockKey?, credit?) => Promise<void> | void">Called with the signed payment before it is sent. Save all of them, and a crash can’t cost you what you paid for.</Field>
    <Field name="signer, maxLamports, onTemporaryWallet, beforeEdgenetSign, api, fetch">As in <a href="#prepare-payment"><code>preparePayment</code></a>. On Mainnet, <code>maxLamports</code> has no default.</Field>
    <Field name="wallet, authorizationKey, rpc, maxUsdc, computeUnitPrice, review, bindTransaction, beforeSign">As in <a href="#bridge-fetch"><code>bridgeFetch</code></a>, for Mainnet.</Field>
  </Fields>
  <p><strong>Returns</strong> <code>id</code>, <code>order</code>, <code>receipt</code> and <code>payment</code>, and where they apply <code>customerSalt</code>, <code>redirectUrl</code>, <code>credit</code>, <code>fulfillment</code>, <code>fulfillmentProblem</code> and <code>unlockKey</code>. <code>fulfillment</code> is the seller’s own text, which PQ402 hasn’t checked.</p>
  <p><strong>Throws</strong> <a href="#checkout-error"><code>CheckoutError</code></a> if the checkout refuses or the outcome is unknown, and <code>PaymentLimitError</code> over the limit.</p>

  <H3 id="get-checkout">getCheckout</H3>
  <p>Reads the public part of a link or session. Takes its ID, its page or its endpoint.</p>
  {sig('function getCheckout(checkout: string, options?: CheckoutApiOptions): Promise<PublicCheckout>')}

  <H3 id="set-fulfillment">setFulfillment</H3>
  <p>Replaces what a link or session gives the buyer, or removes it with <code>null</code>. Whoever has paid, or has an order that is still good for 15 minutes, keeps what they were sold. A checkout that was made without instant access can’t get it later.</p>
  {sig('function setFulfillment(\n  checkout: string,\n  fulfillment: FulfillmentInput | null,\n  options: MerchantOptions & { merchantToken: string },\n): Promise<PublicCheckout>')}

  <H3 id="get-fulfillment">getFulfillment</H3>
  <p>Opens a purchase again, with the unlock key from when it was paid. The receipt has to be PQ402’s own, or signed with <code>options.receiptKey</code>.</p>
  {sig('function getFulfillment(\n  purchase: { order: CheckoutOrder; receipt: SignedDeliveryReceipt },\n  unlockKey: UnlockKey,\n  options?: CheckoutApiOptions & { receiptKey?: Uint8Array | string },\n): Promise<Fulfillment>')}
  <p><strong>Throws</strong> <code>CheckoutError</code>, whose <code>code</code> can be an <code>UnlockProblem</code> such as <code>wrong_unlock_key</code>.</p>

  <H3 id="verify-checkout-receipt">verifyCheckoutReceipt</H3>
  <p>Checks offline that a receipt is genuine and is for exactly this order, amount and recipients. Without <code>publicKey</code>, only the key of PQ402’s hosted facilitator is accepted.</p>
  {sig('function verifyCheckoutReceipt(\n  input: { order: unknown; receipt: unknown },\n  publicKey?: Uint8Array | string,\n): { valid: true } | { valid: false; reason: CheckoutReceiptProblem }')}
  {reasons('The reason is one of', 'invalid_receipt facilitator_key_mismatch invalid_receipt_signature receipt_hash_mismatch invalid_order order_mismatch payment_mismatch')}
  <p>It shows that the facilitator saw this order paid. It doesn’t show that the seller delivered, or who the seller is. <strong>Throws</strong> if <code>publicKey</code> is a string that isn’t an ML-DSA-65 key.</p>

  <H3 id="checkout-error">CheckoutError</H3>
  <Fields>
    <Field name="code" type="string">The API’s <a href="/docs/errors">error code</a>, such as <code>checkout_expired</code>, or one of the client’s own: <code>invalid_answer</code>, <code>invalid_receipt</code>, <code>not_paid</code> and <code>outcome_unknown</code>.</Field>
    <Field name="status" type="number | null">The HTTP status, or <code>null</code> if there was no answer.</Field>
    <Field name="paid" type={'"no" | "unknown"'}>Whether money moved. If it is <code>unknown</code>, send <code>payment</code> again with <code>sendPayment</code>, or look up its transaction, before you pay anew.</Field>
    <Field name="payment" type="PreparedPayment | null">The signed payment, if there is one.</Field>
    <Field name="unlockKey" type="UnlockKey | null">For instant access, once a payment was signed. Keep it unless <code>paid</code> is <code>no</code>.</Field>
    <Field name="credit" type="{ open, key } | null">For <code>agent-credits</code>, once a payment was signed. Its <code>key</code> spends the credit, so keep it secret, and keep it unless <code>paid</code> is <code>no</code>.</Field>
  </Fields>
  <p><code>unlockKey</code> and <code>credit</code> aren’t enumerable, so loggers don’t save them. Read and save them by name.</p>

  <H2 id="paywalls">Paywalls</H2>
  <p>Charge for each request to a route. The guide is <a href="/docs/paywalls">API paywalls</a>. Use <code>withPQ402</code> or <code>pq402Middleware</code> for a new project. The other functions give you more control.</p>

  <H3 id="with-pq402">withPQ402 and pq402Middleware</H3>
  <p>A paid route in one call. Your handler runs once the payment has settled and its receipt has been checked against the facilitator’s key, your price, your address and the URL.</p>
  <Tabs label="Signature for each framework" sync="framework">
    <Tab name="Next.js" title="@pq402xyz/sdk/next" lang="ts" code={'function withPQ402<Context = RouteContext, Req extends Request = Request>(\n  options: PQ402Options,\n  handler: (request: Req, context: Context & { payment: VerifiedPayment }) => Promise<Response> | Response,\n): (request: Req, context: Context) => Promise<Response>'}><p>Export the result as both <code>GET</code>, which returns the price, and <code>POST</code>, which carries the payment. Options are checked on the first request, so <code>next build</code> works without the server’s settings.</p></Tab>
    <Tab name="Hono" title="@pq402xyz/sdk/hono" lang="ts" code={'function pq402Middleware(options: PQ402Options):\n  (c: HonoLikeContext, next: () => Promise<void>) => Promise<Response | void>'}><p>The payment is in <code>c.get(&quot;payment&quot;)</code>. Type it with <code>PQ402Variables</code>. Options are checked when the server starts. Put CORS middleware before this one.</p></Tab>
    <Tab name="Express" title="@pq402xyz/sdk/express" lang="ts" code={'function pq402Middleware(options: PQ402Options):\n  (req: ExpressRequest, res: ExpressResponse, next: (error?: unknown) => void) => Promise<void>'}><p>The payment is in <code>res.locals.payment</code>. It works with or without <code>express.json()</code>. Options are checked when the server starts. Put CORS middleware before this one.</p></Tab>
  </Tabs>
  <Fields title="Options">
    <Field name="price" type="string | bigint" required>What one request costs. A string is in whole SOL or USDC: <code>&quot;0.01&quot;</code>, <code>&quot;0.01 SOL&quot;</code> or <code>&quot;5 USDC&quot;</code>. A <code>bigint</code> is in the smallest unit. <code>&quot;5&quot;</code> alone is refused, because it could mean either, and so is a number, because floats round.</Field>
    <Field name="asset" type={'"SOL" | "USDC"'} required>USDC needs <code>network: &quot;solana-mainnet-bridge&quot;</code>.</Field>
    <Field name="recipient" type="string" required>The address that is paid directly. On Mainnet, an ordinary wallet.</Field>
    <Field name="network" type={'string, default "solana-edgenet-pq"'}>Or <code>solana-mainnet-bridge</code> for real money, or <code>local-sim</code>, which needs the <code>facilitatorUrl</code> of <code>pq402 dev</code>. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</Field>
    <Field name="facilitatorUrl" type="string, default PQ402_API_BASE">HTTPS, or HTTP on localhost.</Field>
    <Field name="receiptKey" type="string">The ML-DSA-65 key that has to have signed the receipts, in base64, or its fingerprint. PQ402’s is built in. Without it, a facilitator of your own is held to the key that its <code>/status</code> names at the time.</Field>
    <Field name="requireQavvi" type="boolean, default false">Mainnet only. Takes only payments whose authorization names a review by the optional integration with <code>@qavvi/capsules</code>. PQ402 doesn’t check Qavvi’s signature and never sees the review, so this isn’t a protection against the payer. Another client can ignore the terms and send the transfer anyway. It is refused after its money has reached you, and you may owe a refund.</Field>
    <Field name="description" type="string">What the buyer gets, in the terms.</Field>
    <Field name="mimeType" type="string, default application/json">The type of the answer, in the terms.</Field>
    <Field name="origin" type="string">Your server’s public origin, such as <code>https://example.com</code>. Set it behind a proxy that changes the address.</Field>
    <Field name="basePath" type="string">What Next.js or a proxy takes off the start of the path, such as <code>/shop</code>. Needs SDK 0.10.2 or later. See <a href="/docs/paywalls#base-path">Next.js with a basePath</a>.</Field>
    <Field name="fetch" type="typeof fetch">Used to call the facilitator.</Field>
  </Fields>
  <p>The handler gets a <code>VerifiedPayment</code> with <code>settle</code>, <code>requirements</code> and <code>receipt</code>. <strong>Throws</strong> <code>PQ402OptionsError</code> for an option that is wrong, unknown or <code>undefined</code>.</p>
  {reasons('Answers that aren’t about the payment itself have one of these in error:', 'facilitator_key_mismatch facilitator_unreachable handler_failed invalid_request mainnet_unavailable payment_body_unreadable payment_too_large qavvi_review_required qavvi_verdict_mismatch receipt_not_verified transaction_digest_required url_too_long')}

  <H3 id="pq402-options-error">PQ402OptionsError</H3>
  <p>The server is set up wrongly. A request never causes it. <code>option</code> names the option to fix. All three framework entry points export it.</p>

  <H3 id="with-paywall">withPaywall and paywall</H3>
  <p>The longer form, with a price in lamports, both assets at once, or your own facilitator. The payment’s <code>receipt</code> can be <code>null</code>, and isn’t checked again on your server.</p>
  <Tabs label="Example for each framework" sync="framework">
    <Tab name="Next.js" title="app/api/report/route.ts" code={code.tabNext} />
    <Tab name="Hono" title="server.ts" code={code.tabHono} />
    <Tab name="Express" title="server.ts" code={code.tabExpress} />
  </Tabs>
  <Fields title="PaywallOptions">
    <Field name="priceLamports" type="bigint | number | string">The price in lamports. Optional only with <code>priceUsdc</code>.</Field>
    <Field name="priceUsdc" type="bigint | number | string">The price in USDC’s smallest unit. Only for Bridge Mode. With both prices, the payer picks one.</Field>
    <Field name="payTo" type="string">Where the money goes. Required with <code>facilitatorUrl</code>, unless the environment variable <code>PQ402_PAY_TO</code> is set. Bridge Mode needs an ordinary Mainnet wallet here. The default is the <code>payTo</code> of your own facilitator.</Field>
    <Field name="facilitatorUrl" type="string">The API base of a facilitator, such as <code>PQ402_API_BASE</code>.</Field>
    <Field name="facilitator" type="Facilitator">Your own, in this process. Without this and <code>facilitatorUrl</code>, one is made with <a href="#create-facilitator"><code>createFacilitator()</code></a>.</Field>
    <Field name="networks" type={'string[], default ["solana-edgenet-pq"]'}>One network. They can’t be combined, or test money would open what others pay real money for. With <code>facilitator</code>, the default is that facilitator’s network. An empty list with <code>exact</code> leaves only the standard offer.</Field>
    <Field name="exact" type="ExactSeller">Also takes standard x402 payments. Comes from <a href="#standard-exact"><code>standardExact</code></a>. Off by default.</Field>
    <Field name="origin" type="string">Your server’s public origin, if a proxy changes the address.</Field>
    <Field name="basePath" type="string">What Next.js or a proxy takes off the start of the path, such as <code>/shop</code>. Needs SDK 0.10.2 or later. See <a href="/docs/paywalls#base-path">Next.js with a basePath</a>.</Field>
    <Field name="description" type={'string, default "PQ402 protected resource"'}>In the terms.</Field>
    <Field name="mimeType" type="string, default application/json">In the terms.</Field>
    <Field name="maxTimeoutSeconds" type="number, default 60">In the terms. The default is 300 in Bridge Mode.</Field>
    <Field name="rpc" type="EdgenetRpc">Where the recent blockhash in the terms comes from.</Field>
    <Field name="fetch" type="typeof fetch">Used to call the facilitator.</Field>
  </Fields>
  <p><strong>Throws</strong> an <code>Error</code> if the options don’t fit together. With Next.js that happens on the first request, and with Hono and Express when the server starts.</p>

  <H3 id="next-paywall">nextPaywall, withPq402Paywall and expressPaywall</H3>
  <p>The same paywall from the main entry. <code>withPq402Paywall</code> wraps any handler that takes a <code>Request</code> and returns a <code>Response</code>. <code>nextPaywall</code> is the same function under another name. <code>expressPaywall</code> wraps an Express handler, whose return value becomes the answer unless it has answered through <code>res</code> itself. Put <code>express.json()</code> before it, or it can’t see the payment in the body. For new Express code, use <a href="#with-paywall"><code>paywall</code></a>.</p>
  {sig('function withPq402Paywall(\n  handler: (request: Request, context: PaywallContext) => Promise<Response> | Response,\n  options: PaywallOptions,\n): (request: Request) => Promise<Response>\n\nfunction nextPaywall(handler, options: PaywallOptions): (request: Request) => Promise<Response>\n\nfunction expressPaywall(\n  handler: (req, res) => Promise<unknown> | unknown,\n  options: PaywallOptions,\n): (req, res, next: (error?: unknown) => void) => Promise<void>')}
  <p>The options are those of <a href="#with-paywall"><code>PaywallOptions</code></a> and are checked at once, so they throw when the module loads.</p>

  <H3 id="create-paywall">createPaywall</H3>
  <p>What the other paywalls are built on. Use it to write an adapter for another framework.</p>
  {sig('function createPaywall(options: PaywallOptions):\n  (request: Request, handler: (request: Request, context: PaywallContext) => Promise<Response> | Response) => Promise<Response>')}
  <p>An unpaid request gets HTTP 402 with the terms in the body and in the <code>PAYMENT-REQUIRED</code> header. A paid one runs the handler, and its answer carries <code>PAYMENT-RESPONSE</code>, <code>X-PQ402-RECEIPT</code> and <code>X-PQ402-TRANSACTION</code>. A URL longer than 2,048 characters gets HTTP 414 with <code>url_too_long</code>, before a price is shown or a payment is read. If Mainnet can’t be checked, the answer is HTTP 503 with <code>mainnet_unavailable</code>, and nobody is asked to pay. If the facilitator gives no clear answer when it settles, or when it checks a Mainnet payment, it is HTTP 502 with <code>facilitator_unreachable</code> and the buyer’s transaction in <code>X-PQ402-TRANSACTION</code>. The handler doesn’t run, and the buyer shouldn’t pay again.</p>

  <H2 id="receipts">Receipts</H2>
  <p>A receipt is a JSON object that the facilitator signs with ML-DSA-65. The guides are <a href="/docs/receipts">Verify receipts</a> and <a href="/docs/receipt-access">Access by receipt</a>.</p>

  <H3 id="verify-receipt">verifyReceipt</H3>
  <p>Checks a receipt offline: the signature, the hash, who signed it, and what you require of the payment. It takes untrusted input: an object, JSON or the base64 of the <code>X-PQ402-RECEIPT</code> header, alone or in an answer that has it as <code>receipt</code>.</p>
  {sig('function verifyReceipt(input: unknown, options?: VerifyReceiptOptions): ReceiptVerification')}
  <Block title="verify.ts" code={sample.verifyAnyReceipt} />
  <Fields title="Options">
    <Field name="trustedKeys" type="Uint8Array | string | (Uint8Array | string)[], default HOSTED_RECEIPT_KEY">Who may have signed: ML-DSA-65 public keys as bytes or base64, or their fingerprints. It replaces the default, which is the key of PQ402’s hosted facilitator.</Field>
    <Field name="payTo" type="string">This address has to be paid. With a split payment, <code>minAmount</code> and <code>amount</code> then count only its share.</Field>
    <Field name="minAmount" type="bigint | number | string">At least this much, in the asset’s smallest unit.</Field>
    <Field name="amount" type="bigint | number | string">Exactly this much.</Field>
    <Field name="network" type="string">Such as <code>solana-edgenet-pq</code>.</Field>
    <Field name="asset" type="string"><code>SOL</code> or <code>USDC</code>.</Field>
    <Field name="resource" type="string | string[]">The exact URL that was paid for, or a list. Set <code>payTo</code> and an amount too, because whoever paid chose the URL.</Field>
    <Field name="order" type="CheckoutOrder | string">A checkout order, whose recipients and total are then compared too. Or only its digest, together with <code>payTo</code> and an amount.</Field>
    <Field name="checkoutId" type="string">Needs the order next to the receipt, as PQ402 Pay returns it, and <code>payTo</code> and an amount.</Field>
    <Field name="maxAgeSeconds" type="number">The payment may have settled at most this long ago.</Field>
    <Field name="at" type="number, default now">The moment to check the age at, in milliseconds.</Field>
  </Fields>
  <p><strong>Returns</strong> <code>valid</code>, <code>signatureValid</code>, <code>signerTrusted</code> and <code>signer</code>, the key’s fingerprint. A valid result also has <code>receipt</code>, a copy of exactly what was checked, and <code>order</code> if there was one. Use that copy, not your input. An invalid one has a <code>reason</code>.</p>
  {reasons('The reason is one of', 'receipt_too_large invalid_receipt invalid_receipt_signature receipt_hash_mismatch facilitator_key_mismatch invalid_order order_mismatch order_required payment_mismatch network_mismatch asset_mismatch pay_to_mismatch insufficient_amount amount_mismatch resource_mismatch checkout_mismatch receipt_too_old receipt_in_future')}
  <p><strong>Throws</strong> only if the options are wrong. An unknown option is wrong, and so is one that is <code>undefined</code>, so a missing setting can’t switch a check off.</p>
  <Note kind="warning" title="Receipts are public"><p>A valid receipt doesn’t show who sent it. To let a payer in, use <a href="#require-receipt"><code>requireReceipt</code></a>.</p></Note>

  <H3 id="verify-delivery-receipt">verifyDeliveryReceipt</H3>
  <p>Checks only the signature and the hash of a receipt object. For most uses, <code>verifyReceipt</code> is safer.</p>
  {sig('function verifyDeliveryReceipt(\n  receipt: SignedDeliveryReceipt,\n  expectedPublicKey?: Uint8Array,\n): { valid: boolean; reason?: string }')}
  <p>Pass <code>expectedPublicKey</code>. Without it, a receipt signed with any key passes.</p>

  <H3 id="create-receipt-proof">createReceiptProof</H3>
  <p>Makes the two headers that open a route behind <code>requireReceipt</code>: your receipt, and a fresh signature by the key that paid. They are good for one request to this method and URL, for about a minute. It makes no network call.</p>
  {sig('function createReceiptProof(input: ReceiptProofInput): Record<string, string>')}
  <Block title="download.ts" code={code.accessClient} />
  <Fields title="Input">
    <Field name="receipt" type="SignedDeliveryReceipt" required>The receipt of your payment.</Field>
    <Field name="key" type="{ publicKey: Uint8Array; secretKey?: Uint8Array }" required>The key that paid. On the test network, your ML-DSA-44 wallet. On Mainnet, the ML-DSA-65 <code>authorizationKey</code>.</Field>
    <Field name="url" type="string | URL" required>The exact address that you are about to request. HTTPS, or localhost.</Field>
    <Field name="method" type="string, default GET">The method of that request.</Field>
    <Field name="authorization" type="{ fields: BridgeAuthorizationFields }">Mainnet only: the authorization that you paid with, <code>payment.payload.payload.authorization</code>.</Field>
  </Fields>
  <p><strong>Throws</strong> if the key isn’t the payer’s, can’t sign, or the URL isn’t secure.</p>

  <H3 id="require-receipt">requireReceipt</H3>
  <p>Opens a route only to the payer of a receipt, and charges nothing. The framework entry points each export it. It checks offline.</p>
  <Block title="route.ts" code={code.accessServer} />
  <Fields title="Options">
    <Field name="origin" type="string" required>This server’s public origin. A proof is made for one URL. If the address came from the <code>Host</code> header, another site could pass on a proof that was made for it.</Field>
    <Field name="basePath" type="string">What Next.js or a proxy takes off the start of the path, such as <code>/shop</code>. Needs SDK 0.10.2 or later. See <a href="/docs/paywalls#base-path">Next.js with a basePath</a>.</Field>
    <Field name="payTo" type="string" required>Your address. The hosted facilitator signs receipts for every seller, so without this any payment would do.</Field>
    <Field name="network" type="string" required>Such as <code>solana-edgenet-pq</code>.</Field>
    <Field name="asset" type="string" required><code>SOL</code> or <code>USDC</code>.</Field>
    <Field name="minAmount" type="bigint | number | string" required>What <code>payTo</code> has to have been paid. Must be above zero.</Field>
    <Field name="resource" type="string | string[] | null, default the requested URL">What the receipt has to be for. <code>null</code> accepts a payment for anything you sell at this price or above.</Field>
    <Field name="proofMaxAgeSeconds" type="number, default 60">From 5 to 300.</Field>
    <Field name="nonceStore" type="{ claim(id, ttlSeconds): Promise<boolean> }, default memory">Remembers used proofs. If more than one instance serves the route, share a store such as <a href="#stores"><code>RedisRestPaymentStore</code></a>. If it fails, nobody gets in.</Field>
    <Field name="allowBearer" type="boolean, default false">Accepts a receipt without proof that the sender paid. Receipts are public, so use this only for content that you would show to anyone.</Field>
    <Field name="trustedKeys, maxAgeSeconds, order">As in <a href="#verify-receipt"><code>verifyReceipt</code></a>.</Field>
  </Fields>
  <p>The handler gets a <code>ReceiptAccess</code> with <code>receipt</code> and <code>payerProven</code>: in <code>context.receiptAccess</code> for Next.js, <code>c.get(&quot;receiptAccess&quot;)</code> for Hono and <code>res.locals.receiptAccess</code> for Express. The proof doesn’t cover the request’s body.</p>
  {reasons('A refusal has one of these in error:', 'receipt_required proof_required invalid_receipt invalid_proof proof_expired proof_replayed receipt_not_accepted not_the_payer payer_not_provable invalid_request nonce_store_unavailable')}

  <H2 id="agents">Agents</H2>
  <p>From <code>@pq402xyz/sdk/agents</code>. The limits are set in your code, and nothing the model writes can change them. The guide is <a href="/docs/agents">Agent payments</a>.</p>

  <H3 id="create-pq402-tool">createPq402Tool</H3>
  <p>A tool that lets a model request paid URLs.</p>
  {sig('function createPq402Tool(options: Pq402ToolOptions): Pq402Tool')}
  <Block title="tool.ts" code={code.tabAgents} />
  <p>It takes every option of <a href="#create-pq402-fetch"><code>createPq402Fetch</code></a>, and these:</p>
  <Fields title="Options">
    <Field name="name" type={'string, default "pay_and_fetch"'}>Up to 64 letters, digits, <code>_</code> or <code>-</code>.</Field>
    <Field name="description" type="string">Added to the tool’s description, for example to say what the origins offer.</Field>
    <Field name="headers" type="Record<string, string>">Sent with every request to an allowed origin. The model can’t see or change them.</Field>
    <Field name="maxResponseBytes" type="number, default 65,536">The longest body to hand to the model. The rest is cut off.</Field>
    <Field name="timeoutMs" type="number, default 30,000">For the free first request, and again for reading the body. A payment is never given up on early.</Field>
  </Fields>
  <Fields title="Pq402Tool">
    <Field name="anthropic">The definition for Anthropic’s Messages API.</Field>
    <Field name="openai">The definition for OpenAI’s Responses API.</Field>
    <Field name="openaiChat">The definition for OpenAI’s Chat Completions API.</Field>
    <Field name="execute(input, options?)" type="Promise<Pq402ToolResult>">Takes the model’s arguments, as JSON text or an object, and an optional <code>signal</code>. It reports failures in the result and never throws.</Field>
    <Field name="budget()" type="BudgetLine[]">What was spent or reserved, and what is left.</Field>
    <Field name="policy()" type="Promise<PolicyStatus | null>">The status of the spending policy, or null without one. For your code, not for the model. From 0.11.0.</Field>
    <Field name="name" type="string">The tool’s name.</Field>
  </Fields>
  <p>A <code>Pq402ToolResult</code> has <code>ok</code>, <code>status</code>, <code>error</code>, <code>contentType</code>, <code>body</code>, <code>bodyTruncated</code>, <code>payment</code> and <code>budget</code>. The body, the content type and the payment’s details come from the server, so don’t trust them.</p>

  <H3 id="create-pq402-fetch">createPq402Fetch</H3>
  <p>A <code>fetch</code> that pays 402 answers by itself, only at the allowed origins and within a hard budget.</p>
  {sig('function createPq402Fetch(options: Pq402FetchOptions): Pq402AgentFetch')}
  <Block title="agent.mts" code={sample.agentFetch} />
  <Fields title="Options">
    <Field name="allowedOrigins" type="string[]" required>The only origins that may be requested, such as <code>https://api.example.com</code>. HTTPS, or HTTP to this computer. Redirects to any other origin are refused.</Field>
    <Field name="maxPerCall" type="bigint" required>The most to pay for one request, in lamports of test SOL.</Field>
    <Field name="budget" type="bigint" required>The most to pay in total, in lamports of test SOL, for as long as this object lives.</Field>
    <Field name="signer" type="TxV2Signer">The wallet that pays on the test network. Without it, each payment uses a temporary wallet with free test SOL.</Field>
    <Field name="allowedMethods" type={'("GET" | "HEAD" | "POST")[], default ["GET"]'}>Methods that may be requested.</Field>
    <Field name="api" type="string, default PQ402_API_BASE">The API base of the facilitator to trust.</Field>
    <Field name="onPayment" type="(payment: AgentPayment) => void">Called when a payment was sent, whatever became of it. Keep the receipt. After 0.11.1, <code>httpStatus</code> and <code>delivered</code> say <a href="/docs/agents#delivered">what the seller answered</a>, if it did.</Field>
    <Field name="beforeEdgenetSign" type="(request: EdgenetSignRequest) => Promise<void> | void">Called before a transaction on the test network is signed. If it throws, nothing is signed or sent.</Field>
    <Field name="mainnet" type="Pq402MainnetOptions">Allows payments with real money, which are refused without it. It has its own <code>maxPerCall</code> and <code>budget</code>, each with <code>lamports</code> and <code>usdc</code>, and the options of <a href="#bridge-fetch"><code>bridgeFetch</code></a>. An asset without both limits is refused. Network fees come on top. With <code>standardExact: true</code>, it also <a href="/docs/agents#standard-x402">pays standard x402 sellers</a> in USDC.</Field>
    <Field name="beforeExactSign" type="(request: ExactSignRequest) => Promise<void> | void">Called before the transaction of a standard x402 payment is signed. If it throws, nothing is signed or sent.</Field>
    <Field name="policy" type="SpendingPolicy">Rules from <a href="#create-spending-policy"><code>createSpendingPolicy</code></a>, on top of the limits above. From 0.11.0.</Field>
    <Field name="fetch" type="typeof fetch">Replaces the global <code>fetch</code>.</Field>
  </Fields>
  <p><strong>Returns</strong> a <code>fetch</code> with <code>budget()</code> and, from 0.11.0, <code>policy()</code>, which gives the status of the spending policy, or null without one. <strong>Throws</strong> <code>Pq402AgentError</code> for each refusal or failure. That includes an answer without a 2xx status to a payment that no valid receipt proves, which SDK 0.10.1 and earlier return.</p>
  <Note kind="warning" title="The budget is in memory"><p>A new object, or a restart, starts from zero. A payment whose outcome is unknown stays reserved.</p></Note>

  <H3 id="create-spending-policy">createSpendingPolicy</H3>
  <p>Daily limits, an end date, a stop and an automatic freeze for the two functions above. From 0.11.0. The rules, a store and what a policy doesn’t cover are in <a href="/docs/agents#spending-policy">Set a spending policy</a>.</p>
  {sig('function createSpendingPolicy(options: SpendingPolicyOptions): SpendingPolicy')}
  <Block title="tool.ts" code={agentPolicy} />
  <Fields title="Options">
    <Field name="test" type="SpendingRules">Rules for test SOL: <code>perDay</code>, <code>perSellerPerDay</code> and <code>sellers</code>.</Field>
    <Field name="mainnet" type="SpendingRules">The same for real money, in <code>lamports</code>, <code>usdc</code> or both.</Field>
    <Field name="expiresAt" type="string | Date">No payment is made from this time on.</Field>
    <Field name="freezeAfter" type="number">Freezes the policy after this many blocked payments in a row.</Field>
    <Field name="store" type="PolicyStore">Keeps the state after a restart.</Field>
    <Field name="onEvent" type="(event: PolicyEvent) => void">Called when a payment is blocked, and when the policy freezes, stops or resumes.</Field>
  </Fields>
  <Fields title="SpendingPolicy">
    <Field name="stop()" type="Promise<void>">Blocks every payment that hasn’t left, at once. If the store can’t save that, it rejects, and this process stays stopped.</Field>
    <Field name="resume()" type="Promise<void>">Ends a stop or a freeze. It restores no money. Never give it to a model.</Field>
    <Field name="status()" type="Promise<PolicyStatus>">The state, the blocked payments in a row, and what is used and left of each limit you set.</Field>
    <Field name="reserve(payment)" type="Promise<PolicyHold>">Checks a payment and holds its amount. The functions above call it, and <code>refused</code>, for you.</Field>
  </Fields>

  <H3 id="pq402-agent-error">Pq402AgentError</H3>
  <p>Its <code>message</code> never quotes a server. The original error is in <code>cause</code>, or the <code>Response</code> if the seller answered a payment without proving it. <code>paid</code> is <code>no</code>, <code>yes</code> or <code>unknown</code>, and <code>payment</code> is an <code>AgentPayment</code> or <code>null</code>. Request the same URL again only if <code>paid</code> is <code>no</code>.</p>
  {reasons('The code is one of', 'invalid_arguments invalid_url origin_not_allowed method_not_allowed redirect_refused request_failed body_not_supported unsupported_terms checkout_needs_more mainnet_not_enabled over_call_limit over_budget over_day_limit over_seller_limit policy_stopped policy_frozen policy_expired policy_unavailable review_failed payment_not_made payment_outcome_unknown paid_without_answer')}

  <H2 id="sessions">Sessions</H2>
  <p>One deposit, then a signed voucher for each call. Vouchers are off-chain ML-DSA-65 claims settled against the session deposit. PQ402’s facilitator holds the deposit and enforces the cap. Sessions use test SOL only. The guide is <a href="/docs/sessions">Sessions and credits</a>.</p>

  <H3 id="create-session-client">createSessionClient</H3>
  {sig('function createSessionClient(options: SessionClientOptions): SessionClient')}
  <Block title="session.mts" code={code.tabSessions} />
  <Fields title="Options">
    <Field name="wallet" type="TxV2Signer" required>The ML-DSA-44 wallet that pays the deposit. The refund goes back to its address.</Field>
    <Field name="sessionKey" type="MlDsaKeypair, default a new key">The ML-DSA-65 key that signs vouchers. A new one exists only in memory.</Field>
    <Field name="api" type="string, default PQ402_API_BASE">The server that holds the deposit.</Field>
    <Field name="receiptKey" type="string">The server’s ML-DSA-65 receipt key in base64. PQ402’s own is built in. For any other server, get it from a source you trust.</Field>
    <Field name="maxLamports" type="bigint, default 10_000_000n">Refuses a larger deposit.</Field>
    <Field name="beforeEdgenetSign" type="(request: EdgenetSignRequest) => Promise<void> | void">Called with the exact deposit transaction before the wallet signs it.</Field>
    <Field name="retryDelayMs" type="number, default 1,500">The pause before a request with an unknown outcome is repeated. It is repeated up to 3 times, and each repeat is identical.</Field>
    <Field name="rpc" type="EdgenetRpc">Used only if the terms have no recent blockhash.</Field>
    <Field name="fetch" type="typeof fetch">Replaces the global <code>fetch</code>.</Field>
  </Fields>
  <Fields title="SessionClient">
    <Field name="open({ cap, lifetimeMs? })" type="Promise<SessionOpenResult>">Pays the deposit once. <code>cap</code> is in lamports. <code>lifetimeMs</code> is 15 minutes by default, and at most what the server allows. After <code>outcome_unknown</code>, call it again with the same cap: it sends the same deposit. If the deposit may have been paid and <code>deposit_already_used</code> stays, look up the transaction in the message, and make a new client to give the deposit up.</Field>
    <Field name="call(endpoint, input?, options?)" type="Promise<SessionCallResult>">Signs the next voucher and makes one call. Calls run one after another, and never go above the cap. With <code>encrypt: true</code>, the answer is encrypted to a new ML-KEM-768 key and decrypted here.</Field>
    <Field name="close()" type="Promise<SessionCloseResult>">Ends the session and waits for the refund. Checks the server’s signed statement. Safe to call again.</Field>
    <Field name="state" type="SessionClientState | null">This client’s own count, not what the server says. <code>null</code> until the session is open.</Field>
    <Field name="sessionKey" type="MlDsaKeypair">The key that signs the vouchers.</Field>
  </Fields>

  <H3 id="session-error">SessionError</H3>
  <p><code>code</code> is the server’s refusal code, or one of the client’s own: <code>already_open</code>, <code>cap_exceeded</code>, <code>invalid_answer</code>, <code>not_open</code>, <code>outcome_unknown</code> and <code>unknown_endpoint</code>. <code>status</code> is the HTTP status or <code>null</code>.</p>

  <H3 id="verify-session-voucher">verifySessionVoucher</H3>
  <p>For your own server, when you sell <a href="/docs/sessions">prepaid credit</a>. Checks untrusted JSON: that this session’s key signed the voucher for exactly this call.</p>
  {sig('function verifySessionVoucher(\n  voucher: unknown,\n  expected: ExpectedSession & { endpoint: string; input?: unknown; kemPublicKey?: string },\n): SessionCheck')}
  <Fields title="Expected">
    <Field name="publicKey" type="string | Uint8Array" required>The session’s key from when it was opened, never one that comes with the message.</Field>
    <Field name="network, sessionId, facilitator" type="string" required>From the signed open. <a href="#more-exports"><code>sessionIdOf</code></a> computes the ID.</Field>
    <Field name="endpoint" type="string" required>The endpoint that was called.</Field>
    <Field name="input" type="unknown, default {}">The exact input of the call.</Field>
    <Field name="kemPublicKey" type="string">The key in the request that the answer will be encrypted to, in base64.</Field>
  </Fields>
  {reasons('The reason is one of', 'invalid_voucher network_mismatch session_mismatch facilitator_mismatch endpoint_mismatch request_mismatch invalid_signature')}

  <H3 id="apply-session-voucher">applySessionVoucher and newSessionLedger</H3>
  <p><code>newSessionLedger</code> starts the count of a session’s spending. <code>applySessionVoucher</code> decides whether a voucher is next in line. Both are pure: they store nothing.</p>
  {sig('function newSessionLedger(cap: string, expiresAt: string): SessionLedger\n\nfunction applySessionVoucher(\n  ledger: SessionLedger,\n  voucher: SessionVoucherFields,\n  price: bigint | number | string,\n  now?: number,\n): VoucherDecision')}
  <Block title="credits.ts" code={code.sellCredits} />
  <p>The <code>outcome</code> is <code>accept</code> with the new <code>ledger</code>, <code>repeat</code> for the last voucher again, which is already paid, or <code>refuse</code> with a <code>code</code>. Check the signature first. Write the new ledger only if the stored one is still the one you passed in. <strong>Throws</strong> if <code>price</code> isn’t positive.</p>
  {reasons('The code is one of', 'session_closed session_expired voucher_replayed nonce_not_increasing cap_exceeded amount_not_increasing amount_mismatch')}

  <H2 id="encryption">Encryption</H2>
  <p>Encrypts the body of a paid answer to the buyer with ML-KEM-768 and AES-256-GCM, bound to the receipt. The request, the payment and the receipt aren’t encrypted. The guide is <a href="/docs/encryption">Encrypted responses</a>.</p>

  <H3 id="generate-kem-keypair">generateKemKeypair</H3>
  <p>A new ML-KEM-768 key pair, best used for one request. A 64-byte <code>seed</code> gives the same pair every time.</p>
  {sig('function generateKemKeypair(seed?: Uint8Array): KemKeypair')}
  <p><strong>Returns</strong> <code>publicKey</code>, 1,184 bytes, and <code>secretKey</code>, 2,400 bytes. Send the public key in base64 in the <code>X-PQ402-KEM-Public-Key</code> header.</p>

  <H3 id="encrypt-paid-response">encryptPaidResponse</H3>
  {sig('function encryptPaidResponse(input: {\n  publicKey: Uint8Array;\n  receiptId: string;\n  body: Uint8Array | string;\n}): Promise<EncryptedResponse>')}
  <Block title="app/api/report/route.ts" code={sample.encryptResponse} />
  <Fields title="Input">
    <Field name="publicKey" type="Uint8Array" required>The buyer’s key, from <code>decodeKemPublicKey</code>.</Field>
    <Field name="receiptId" type="string" required>The signed receipt’s <code>hash</code>.</Field>
    <Field name="body" type="Uint8Array | string" required>Up to 16 MiB. Text is encrypted as UTF-8.</Field>
  </Fields>
  <p><strong>Returns</strong> an envelope with <code>v</code>, <code>receiptId</code>, <code>kemCiphertext</code>, <code>iv</code> and <code>ciphertext</code>.</p>

  <H3 id="decrypt-paid-response">decryptPaidResponse</H3>
  {sig('function decryptPaidResponse(input: {\n  secretKey: Uint8Array;\n  receiptId: string;\n  envelope: EncryptedResponse;\n}): Promise<Uint8Array>')}
  <Block title="read.mts" code={code.tabKem} />
  <p><code>receiptId</code> is the <code>hash</code> of the receipt that you checked, not the one the envelope names. An envelope that names another receipt gives <code>receipt_mismatch</code>. A wrong key or changed content gives <code>decryption_failed</code>. Anyone with the public key can make an envelope, so it doesn’t prove who encrypted the body.</p>

  <H3 id="decode-kem-public-key">decodeKemPublicKey</H3>
  <p>Reads the header’s value and checks it as FIPS 203 asks: the length, and every coefficient.</p>
  {sig('function decodeKemPublicKey(value: string): Uint8Array')}

  <H3 id="response-encryption-error">ResponseEncryptionError</H3>
  <p>All four functions throw it. Browsers have Web Crypto only on HTTPS pages and localhost, which is what <code>webcrypto_unavailable</code> means.</p>
  {reasons('The code is one of', 'invalid_kem_seed invalid_kem_public_key invalid_kem_secret_key invalid_receipt_id invalid_body body_too_large invalid_envelope receipt_mismatch decryption_failed webcrypto_unavailable')}

  <H2 id="webhooks">Webhooks</H2>
  <p>PQ402 Pay signs each event twice, with two sets of headers. Checking either one is enough. The guide is <a href="/docs/webhooks">Webhooks</a>.</p>

  <H3 id="verify-pq402-webhook">verifyPQ402Webhook</H3>
  <p>Checks the <code>X-PQ402-Signature</code> header, which covers the time and the exact body. The event’s ID is in the body.</p>
  {sig('function verifyPQ402Webhook(input: VerifyPQ402WebhookInput): Promise<PQ402WebhookVerification>')}
  <Block title="app/api/pq402/route.ts" code={sample.portableWebhook} />
  <Fields title="Input">
    <Field name="rawBody" type="string | Uint8Array" required>The raw request body, before any JSON parser.</Field>
    <Field name="signature" type="string | null | undefined" required>The <code>X-PQ402-Signature</code> header.</Field>
    <Field name="timestamp" type="string | number | null | undefined" required>The <code>X-PQ402-Timestamp</code> header.</Field>
    <Field name="publicKey" type="Uint8Array | string | (Uint8Array | string)[]" required>The sender’s ML-DSA-65 key as bytes or base64, from your configuration and never from the request. Several, while keys change.</Field>
    <Field name="maxAgeSec" type="number, default 300">The oldest signature to accept. A timestamp more than 60 seconds ahead is always refused.</Field>
    <Field name="maxBodyBytes" type="number, default 1,048,576">A longer body is refused.</Field>
    <Field name="seen" type="(eventId: string, timestamp: number) => boolean | Promise<boolean>">Whether this event was already received. Called only after the signature has passed. Record and check the ID in one atomic step. PQ402 may send an event again much later, so keep the IDs for good. Without it, a request can be replayed until it is too old.</Field>
    <Field name="now" type="() => number, default Date.now">The clock, in milliseconds.</Field>
  </Fields>
  <p><strong>Returns</strong> <code>{'{ valid: true, eventId, timestamp }'}</code> or <code>{'{ valid: false, reason }'}</code>. <strong>Throws</strong> only if you call it wrongly, for example with a malformed key or a parsed object as the body.</p>
  {reasons('The reason is one of', 'body_too_large missing_header invalid_header timestamp_too_old timestamp_in_future invalid_signature invalid_body duplicate_event duplicate_check_failed')}

  <H3 id="verify-settlement-webhook">verifySettlementWebhook</H3>
  <p>Checks the <code>PQ402-WEBHOOK-*</code> headers, which cover the event’s ID, the time and the body.</p>
  {sig('function verifySettlementWebhook(input: VerifySettlementWebhookInput): Promise<WebhookVerification>')}
  <Fields title="Input">
    <Field name="body" type="string | Uint8Array" required>The raw request body.</Field>
    <Field name="headers" type="Headers | Record<string, string | string[] | undefined>" required>The request’s headers.</Field>
    <Field name="toleranceSeconds" type="number, default 300">How far the timestamp may be from now, in either direction.</Field>
    <Field name="publicKey, maxBodyBytes, seen, now">As in <a href="#verify-pq402-webhook"><code>verifyPQ402Webhook</code></a>.</Field>
  </Fields>
  <p>The result and the reasons are the same, without <code>invalid_body</code>.</p>

  <H3 id="sign-webhook">signPQ402Webhook and signSettlementWebhook</H3>
  <p>Sign your own events. Add the returned <code>headers</code> to the request, and send exactly the body that you signed.</p>
  {sig('function signPQ402Webhook(input: {\n  rawBody: string | Uint8Array;\n  secretKey: Uint8Array;\n  timestamp?: number;\n}): SignedWebhook\n\nfunction signSettlementWebhook(input: {\n  body: string | Uint8Array;\n  secretKey: Uint8Array;\n  eventId?: string;\n  timestamp?: number;\n}): SignedWebhook')}
  <p><code>secretKey</code> is an ML-DSA-65 secret key. <code>timestamp</code> is in Unix seconds and defaults to now. For <code>signPQ402Webhook</code>, the body must be a JSON object with an <code>eventId</code>. For <code>signSettlementWebhook</code>, a random <code>eventId</code> is the default. An ID has 1 to 128 letters, digits or <code>._:-</code>. Keep it when you send an event again. Both <strong>throw</strong> on anything else.</p>

  <H2 id="bridge">Bridge Mode</H2>
  <p>Real SOL and USDC. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. It is in beta and not independently audited. The guide is <a href="/docs/bridge">Mainnet Bridge Mode</a>.</p>

  <H3 id="bridge-fetch">bridgeFetch</H3>
  <p>Requests a URL and, if it asks for a Bridge Mode payment, pays and requests it again. It pays at most once.</p>
  {sig('function bridgeFetch(\n  url: string | URL,\n  init: RequestInit | undefined,\n  options: BridgePaymentOptions,\n): Promise<BridgeResult>')}
  <Block title="bridge.mts" code={code.bridge} />
  <Fields title="Options">
    <Field name="wallet" type="MainnetWallet" required>The Mainnet wallet that pays, with an ordinary Ed25519 key.</Field>
    <Field name="authorizationKey" type="MlDsaKeypair" required>Your ML-DSA-65 key, which signs the authorization.</Field>
    <Field name="rpc" type="MainnetRpc">Your own Mainnet RPC server. Optional only for sellers that send the transfer themselves, which their terms say with <code>extra.submit: &quot;server&quot;</code>.</Field>
    <Field name="maxLamports" type="bigint">The most to pay in SOL. There is no default: without it, SOL is refused. Network fees come on top.</Field>
    <Field name="maxUsdc" type="bigint">The most to pay in USDC, in its smallest unit. There is no default: without it, USDC is refused.</Field>
    <Field name="computeUnitPrice" type="bigint, default 10_000n">The priority fee, in millionths of a lamport for each of 100,000 compute units. The default adds 1,000 lamports.</Field>
    <Field name="bindTransaction" type="boolean, default false">Puts the digest of the exact transaction into the authorization. The payment is then refused if any byte differs. Always on with <code>review</code>. It is off otherwise because some browser wallets add instructions of their own.</Field>
    <Field name="review" type="(request: BridgeReviewRequest) => Promise<BridgeReviewResult> | BridgeReviewResult">An <a href="#optional-review">optional review</a>, called before anything is signed. If it throws, nothing is signed.</Field>
    <Field name="beforeSign" type="(request: BridgeSignRequest) => Promise<void> | void">Called before the wallet is asked to sign, with what it would sign. If it throws, nothing is signed by the wallet or sent.</Field>
    <Field name="onSigned" type="(payment: PreparedBridgePayment) => Promise<void> | void">Called with the signed payment before it is broadcast. Save it, and a crash can’t cost you what you paid for.</Field>
    <Field name="api" type="string, default PQ402_API_BASE">The API base of the facilitator to trust.</Field>
    <Field name="unlockKey" type="UnlockKey">For a checkout with instant access. <code>payCheckout</code> sets it.</Field>
    <Field name="fetch" type="typeof fetch">Replaces the global <code>fetch</code>.</Field>
  </Fields>
  <p><strong>Returns</strong> <code>response</code>, <code>payment</code>, <code>receipt</code> and <code>receiptProblem</code>. <code>payment</code> is <code>null</code> if the server asked for none.</p>
  <p><strong>Throws</strong> <code>PaymentLimitError</code> over the limit, an <code>Error</code> for anything that is wrong before the payment is signed, and <code>BridgePaymentError</code> afterwards. If the seller sends the transfer itself, a refusal that doesn’t end within two minutes counts as no clear answer: the same payment is sent again, or the error’s <code>paid</code> says what is known. A paid request is a <code>POST</code> whose body is the payment, so <code>init</code> can’t have a body. Its <code>method</code>, <code>headers</code>, <code>credentials</code> and <code>signal</code> count for the paid request too.</p>
  <p>Aborting <code>init.signal</code> stops the payment until it is sent. Before the wallet signs, the error is the signal’s reason. After that, it is a <code>BridgePaymentError</code> whose <code>paid</code> is <code>no</code>. Once the payment is sent, aborting only ends the wait for the server’s answer.</p>
  <p>If this device’s clock and the facilitator’s differ, and this one is more than 5 minutes behind, it throws before anything is signed, because the authorization expires 10 minutes after it is made. A facilitator whose status has no <code>startedAt</code> and <code>uptimeSeconds</code> can’t be compared, and then the payment goes on.</p>

  <H3 id="prepare-bridge-payment">prepareBridgePayment and broadcastBridgePayment</H3>
  <p>The two halves of a Bridge payment, if you want to send the last request yourself with <a href="#send-payment"><code>sendPayment</code></a>. <code>prepareBridgePayment</code> checks the terms, signs the authorization and has the wallet sign. Nothing is sent. <code>broadcastBridgePayment</code> sends the transfer and waits up to three minutes until it is finalized. Sending it again is safe, because the same transaction can land only once. If the RPC server refuses it, an earlier call may still have sent it, so <code>broadcastBridgePayment</code> goes on looking. It says <code>no</code> only once the transfer has failed on Mainnet or can no longer land, which can take a minute or more. For an old saved payment, use an RPC server with the full history. One without it can’t find an old transfer, and may then say <code>no</code>.</p>
  {sig('function prepareBridgePayment(\n  url: string | URL,\n  answer: Response,\n  options: BridgePaymentOptions,\n): Promise<PreparedBridgePayment>\n\nfunction broadcastBridgePayment(payment: PreparedBridgePayment, rpc: MainnetRpc): Promise<void>')}
  <p>If the terms say <code>extra.submit: &quot;server&quot;</code>, the seller sends the transfer. Skip the broadcast.</p>

  <H3 id="bridge-payment-error">BridgePaymentError</H3>
  <p>Thrown once a payment is signed. <code>paid</code> is <code>yes</code>, <code>no</code> or <code>unknown</code>. Unless it is <code>no</code>, give <code>payment</code> to <code>sendPayment</code> instead of paying again.</p>

  <H3 id="mainnet-wallet">mainnetWalletFromSecretKey</H3>
  <p>A Mainnet wallet from its Ed25519 secret key: 32 bytes, or the 64 that Solana tools export. A browser wallet fits the same <code>MainnetWallet</code> shape: an <code>address</code>, and a <code>signTransaction</code> that signs without sending.</p>
  {sig('function mainnetWalletFromSecretKey(secretKey: Uint8Array): MainnetWallet')}
  <p><strong>Throws</strong> if the length is wrong, or the two halves of a 64-byte key don’t match.</p>

  <H3 id="mainnet-rpc">MainnetRpc</H3>
  <p>A Mainnet RPC client. It has every method of <a href="#edgenet-rpc"><code>EdgenetRpc</code></a>. The URL has no default, because whoever runs the server decides what counts as paid.</p>
  {sig('class MainnetRpc extends EdgenetRpc {\n  constructor(options: { url: string; fetch?: typeof fetch; timeoutMs?: number; pollMs?: number });\n}')}
  <Fields>
    <Field name="pollMs" type="number, default 2,000">How long to wait between looks at a transaction that isn’t final.</Field>
    <Field name="assertMainnet()" type="Promise<void>">Throws unless the server is on Mainnet.</Field>
    <Field name="isReady()" type="Promise<boolean>">Whether payments can be checked now. Cached for 15 seconds.</Field>
    <Field name="waitForFinalized(signature)">Waits a while for finality. <code>null</code> means not final yet, or unknown.</Field>
    <Field name="getFinalizedTransaction(signature)">The finalized transaction as JSON, or <code>null</code>.</Field>
    <Field name="getFinalizedBytes(signature)" type="Promise<Uint8Array | null>">The same transaction as the bytes that were signed.</Field>
    <Field name="getFinalizedBlockHeight()" type="Promise<number>">The highest finalized block.</Field>
  </Fields>

  <H2 id="optional-review">Optional payment review</H2>
  <p>From <code>@pq402xyz/sdk/qavvi</code>, an optional integration with <code>@qavvi/capsules</code>. It is off unless you use it. The guide is <a href="/docs/review">Optional payment review</a>.</p>
  <Block title="Terminal" lang="bash" code={code.qavviInstall} />

  <H3 id="create-qavvi-bridge-review">createQavviBridgeReview</H3>
  <p>A <code>review</code> option for <code>bridgeFetch</code> and <code>prepareBridgePayment</code>. PQ402 decodes and compares every instruction of the exact transaction. Qavvi reviews a stand-in with the same payer, recipient, amount and blockhash, and never sees the transaction that the wallet signs. The digest of the evidence and its verdict go into the authorization and the receipt.</p>
  {sig('function createQavviBridgeReview(options?: QavviBridgeGuardOptions):\n  (request: BridgeReviewRequest) => Promise<QavviTransactionReview>')}
  <Block title="reviewed.ts" code={code.qavvi} />
  <Fields title="Options">
    <Field name="onReview" type="(review: QavviTransactionReview) => Promise<void> | void">Called with a review that passed, before the wallet signs. If it throws, nothing more is signed or sent. Keep <code>evidence</code> private: it holds the payment in clear text, and <code>verifyQavviReviewBinding</code> needs it later.</Field>
  </Fields>
  <p>If a check or the review fails, or Qavvi can’t be reached, the payment is refused. The payment’s terms are sent encrypted to qavvi.xyz.</p>

  <H3 id="create-qavvi-edgenet-guard">createQavviEdgenetGuard</H3>
  <p>A <code>beforeEdgenetSign</code> hook for test payments. It refuses a payment above its limit, and has the rest reviewed before the wallet signs.</p>
  {sig('function createQavviEdgenetGuard(options: QavviEdgenetGuardOptions):\n  (request: EdgenetSignRequest) => Promise<void>')}
  <Fields title="Options">
    <Field name="maxLamports" type="bigint" required>The most that one payment may move. All recipients of a split payment count together.</Field>
    <Field name="onReview" type="(review: QavviEdgenetReview) => Promise<void> | void">Called with a review that passed. If it throws, nothing is signed or sent.</Field>
    <Field name="rpc" type="EdgenetRpc">Where the guard reads the genesis hash that goes into the policy.</Field>
  </Fields>
  <p><strong>Throws</strong> <code>QavviPolicyError</code> for a payment outside the policy, and an <code>Error</code> if the review can’t be made.</p>

  <H3 id="other-qavvi">Other exports of this entry point</H3>
  {table('Other exports of the qavvi entry point', ['Export', 'What it does'], [
    ['createQavviBridgeGuard', 'A beforeSign hook that makes the same checks but binds nothing, so the receipt won’t name the review'],
    ['QavviPolicyError', 'A payment outside the guard’s policy. Has code, reason, amount and maxLamports. Nothing was signed or sent'],
    ['requireQavvi', 'Loads the package, so that a program can refuse to start without it. Throws if something is missing'],
    ['reviewBridgeSolPaymentWithQavvi', 'Asks for a review of one SOL payment’s terms. Throws unless it passes'],
    ['reviewBridgeUsdcPaymentWithQavvi', 'The same for USDC. Both wallets must already have a USDC account'],
  ])}

  <H2 id="facilitator">Facilitator</H2>
  <p>Run your own instead of using pq402.com. It checks payments, pays the network fee, settles them on the test network and signs the receipts.</p>

  <H3 id="create-facilitator">createFacilitator</H3>
  {sig('function createFacilitator(options?: FacilitatorOptions): Facilitator')}
  <Block title="app/api/report/route.ts" code={sample.ownFacilitator} />
  <Fields title="Options">
    <Field name="keys" type="FacilitatorKeys, default loadFacilitatorKeys()">The ML-DSA-44 key that pays the fees, and the ML-DSA-65 key that signs receipts.</Field>
    <Field name="store" type="PaymentStore, default MemoryPaymentStore">Records used payments. Share one across instances. Bridge Mode needs a store that survives a restart.</Field>
    <Field name="payTo" type="string">Where payments go. The default is <code>PQ402_PAY_TO</code>, and then the facilitator’s own address.</Field>
    <Field name="rpc" type="EdgenetRpc">The chain. The default is a client for <code>rpcUrl</code>.</Field>
    <Field name="rpcUrl" type="string">The default is <code>PQ402_EDGENET_RPC_URL</code>, and then the test network’s public server.</Field>
    <Field name="network" type={'"solana-edgenet-pq" | "local-sim", default "solana-edgenet-pq"'}>What <code>rpc</code> is connected to. Only a simulator is <code>local-sim</code>.</Field>
    <Field name="mainnetRpc" type="MainnetRpc">Accepts Bridge Mode payments, checked through this server. Needs <code>store</code>.</Field>
    <Field name="exact" type="ExactSettler">Settles standard x402 payments too. Comes from <a href="#create-exact-facilitator"><code>createExactFacilitator</code></a>. Off by default.</Field>
    <Field name="autoAirdrop" type="boolean, default true">Asks the test network for test SOL when the fee payer runs low. The environment variable <code>PQ402_AUTO_AIRDROP</code> set to <code>false</code> or <code>0</code> turns it off.</Field>
    <Field name="apiBase" type="string, default PQ402_API_BASE">Where this facilitator’s API is served, as its status reports it.</Field>
    <Field name="now" type="() => Date">The clock.</Field>
  </Fields>
  <p><strong>Throws</strong> if <code>mainnetRpc</code> comes without a <code>store</code>, or a <code>local-sim</code> facilitator has no RPC server of its own or accepts real money.</p>

  <H3 id="facilitator-class">Facilitator</H3>
  <p>The class that <code>createFacilitator</code> returns.</p>
  <Fields>
    <Field name="verify(request)" type="Promise<VerifyResult>">Checks a payment and spends nothing. Bad input gives <code>isValid: false</code> with an <code>invalidReason</code>.</Field>
    <Field name="settle(request)" type="Promise<SettleResult>">Verifies, claims and settles a payment, and signs the receipt. If <code>success</code> is <code>false</code>, <code>errorReason</code> says why.</Field>
    <Field name="recoverReceipt(request)" type="Promise<RecoverResult>">Returns the receipt of a settled payment again, for the same request that <code>settle</code> got. It settles nothing, so never deliver again for it. To limit how often the store and the chain are asked, pass <code>{'{ admit }'}</code>, a function that returns <code>false</code> to answer <code>rate_limited</code>. It is called after the signatures and terms are checked. If <code>recovered</code> is <code>false</code>, <code>errorReason</code> says why.</Field>
    <Field name="getStatus()" type="Promise<FacilitatorStatus>">What <code>GET /status</code> answers.</Field>
    <Field name="getSupported()">What <code>GET /supported</code> answers. It doesn’t ask whether <code>exact</code> can settle now, so leave out that network while <code>exact.isReady()</code> gives false.</Field>
    <Field name="faucet(address, lamports?)">Sends free test SOL: 1 SOL by default.</Field>
    <Field name="keys, rpc, payTo, autoAirdrop, network, mainnetRpc, exact">The options in use, read-only.</Field>
  </Fields>

  <H3 id="load-facilitator-keys">loadFacilitatorKeys</H3>
  <p>Reads the keys from the environment: <code>PQ402_MLDSA44_SEED</code> or <code>PQ402_MLDSA44_SECRET_KEY</code>, and <code>PQ402_MLDSA65_SEED</code> or <code>PQ402_MLDSA65_SECRET_KEY</code>. All are base64, and a seed is 32 bytes.</p>
  {sig('function loadFacilitatorKeys(): FacilitatorKeys')}
  <p>If a key is missing, it makes a temporary one for this process, prints a warning and sets <code>ephemeral</code>. Receipts signed with a temporary key can’t be matched to a known key after a restart. <strong>Throws</strong> if a value has the wrong length.</p>

  <H3 id="stores">MemoryPaymentStore and RedisRestPaymentStore</H3>
  <p>Record which payments have been used. <code>MemoryPaymentStore</code> works for one process. <code>RedisRestPaymentStore</code> uses an Upstash-compatible Redis REST API, and its errors stop a settlement. So does a command that gets no answer within 10 seconds. Both also keep what <code>recoverReceipt</code> needs, for as long as the payment counts as used: a hash of the terms and the receipt’s signature, not the URL or the order. The <code>holder</code> ties a record to the claim it belongs to, and shows whose claim it is if the store’s answer is lost, so if you override <code>claim</code>, pass it on. Set Redis to <code>noeviction</code>: a claim that is evicted lets a payment be used again. A store of your own can leave recovery out. Then <code>recoverReceipt</code> answers <code>recovery_unavailable</code>.</p>
  {sig('interface PaymentStore {\n  claim(id: string, ttlSeconds: number): Promise<boolean>;\n  release(id: string): Promise<void>;\n}\n\ninterface SettlementStore extends PaymentStore {\n  claim(id: string, ttlSeconds: number, holder?: string): Promise<boolean>;\n  claimHolder(id: string): Promise<string | null>;\n  readRecord(id: string): Promise<string | null>;\n  replaceRecord(id: string, from: string | null, to: string | null, ttlSeconds: number): Promise<boolean>;\n}\n\nclass MemoryPaymentStore implements SettlementStore {\n  constructor(options?: { now?: () => number; maxRecords?: number });\n}\n\nclass RedisRestPaymentStore implements SettlementStore {\n  constructor(options: { url: string; token: string; prefix?: string; fetch?: typeof fetch });\n}')}
  <p><code>prefix</code> is <code>pq402:payment:</code> by default. If you write a store, <code>claim</code> must be atomic: when several callers race for the same ID, exactly one gets <code>true</code>.</p>

  <H2 id="standard-x402">Standard x402</H2>
  <p>From <code>@pq402xyz/sdk/x402</code>, for the <code>exact</code> scheme of x402 on Solana. These are ordinary Ed25519 payments, with no ML-DSA authorization and no PQ402 receipt. It needs a release after 0.11.1, and <a href="/docs/paywalls#standard-x402">it hasn’t been tested with real money</a>. The guides are <a href="/docs/paywalls#standard-x402">for sellers</a> and <a href="/docs/agents#standard-x402">for agents</a>.</p>

  <H3 id="standard-exact">standardExact</H3>
  <p>Makes the standard offer for the <code>exact</code> option of a paywall.</p>
  {sig('function standardExact(options: StandardExactOptions): ExactSeller')}
  <Fields title="Options">
    <Field name="network" type="ExactNetwork" required><code>NETWORK_SOLANA_MAINNET</code>, or <code>NETWORK_SOLANA_DEVNET</code>, next to a test network or alone with <code>networks: []</code>.</Field>
    <Field name="amount" type="bigint | number | string" required>The price in the token’s smallest unit. 1 USDC is 1,000,000.</Field>
    <Field name="payTo" type="string" required>The ordinary wallet to pay. It needs an account for the token already.</Field>
    <Field name="asset" type="string, default USDC">The token’s mint.</Field>
    <Field name="facilitatorUrl" type="string">Any x402 facilitator that settles <code>exact</code> on this network. Set this or <code>facilitator</code>.</Field>
    <Field name="facilitator" type="ExactSettler">One in this process.</Field>
    <Field name="maxTimeoutSeconds" type="number, default 60">In the terms.</Field>
    <Field name="pendingTimeoutMs" type="number, default 115,000">How long a request may take in all while it keeps asking a PQ402 facilitator about a payment that isn’t confirmed yet, or a facilitator that fails for a while. By then the payment has usually landed or expired, and PQ402’s buyers wait for 120 seconds. The time counts from the request’s arrival. It asks again only if a question as long as the longest so far still fits. A low value doesn’t shorten the first question, which can take the facilitator’s <code>confirmTimeoutMs</code> and 15 seconds more, 45 seconds by default. If your host ends requests earlier, lower both.</Field>
    <Field name="fetch" type="typeof fetch">Used to call the facilitator.</Field>
  </Fields>

  <H3 id="exact-fetch">exactFetch</H3>
  <p>A <code>fetch</code> that pays the 402 answer of a standard x402 server once. It follows no redirects.</p>
  {sig('function exactFetch(\n  input: string | URL,\n  init: RequestInit | undefined,\n  options: ExactPaymentOptions,\n): Promise<ExactResult>')}
  <Fields title="Options">
    <Field name="wallet" type="ExactWallet" required>The wallet that pays. <code>mainnetWalletFromSecretKey</code> makes one, for devnet too. It has to sign the transaction unchanged.</Field>
    <Field name="network" type="ExactNetwork" required>The network to pay on.</Field>
    <Field name="rpc" type="EdgenetRpc | string" required>Your own RPC server for that network, or its URL. In a browser it has to allow your page with CORS, and visitors can read a key in its URL.</Field>
    <Field name="maxAmount" type="bigint" required>The most to pay, in the token’s smallest unit.</Field>
    <Field name="asset" type="string, default USDC">The mint of the only token to pay with.</Field>
    <Field name="beforeSign" type="(request: ExactSignRequest) => Promise<void> | void">Called with the exact transaction before it is signed. If it throws, nothing is signed or sent.</Field>
    <Field name="signal" type="AbortSignal">Ends the waiting. <code>exactFetch</code> also obeys the one of <code>init</code>. In any case, it waits at most 30 seconds for the terms and 120 seconds for the answer to the payment.</Field>
    <Field name="fetch" type="typeof fetch">Replaces the global <code>fetch</code>.</Field>
  </Fields>
  <p><strong>Returns</strong> <code>response</code>, <code>payment</code>, <code>transaction</code> and <code>paid</code>, which is <code>yes</code> only if your RPC server shows exactly this payment as confirmed. <code>transaction</code> is the ID that the seller gave, if the fee payer signed this payment with it, and otherwise empty. That proves nothing: after <code>unknown</code>, look at the latest transactions of your wallet or send the same payment again, and don’t make a new one. The seller’s answer waits up to 10 seconds for your RPC server. If there are several offers, it takes the first one within <code>maxAmount</code>.</p>
  <p><code>paid</code> can be <code>unknown</code> even if the seller answers 402, because a seller’s refusal isn’t proof. Wait about three minutes, until the blockhash has expired. Then look at the latest transactions of your wallet. If the payment isn’t there, you can make a new one.</p>
  <p><strong>Throws</strong> a <code>PaymentLimitError</code> if the price is above <code>maxAmount</code>, and an <a href="#exact-payment-error"><code>ExactPaymentError</code></a> if the payment was sent and no answer came. After any other error, nothing was sent. Aborting either signal before that also ends the wait for the wallet, and a signature that comes later is never sent.</p>

  <H3 id="prepare-exact-payment">prepareExactPayment and sendExactPayment</H3>
  <p>The two steps of <code>exactFetch</code>. The first signs a payment for a 402 answer and sends nothing. The second sends it with the original request. The same payment can be sent again without paying twice, for example after <code>settlement_pending</code>. If <code>init.signal</code> was aborted before the call, <code>sendExactPayment</code> throws the reason and sends nothing.</p>
  <p>To survive a reload or a crash, call <code>prepareExactPayment</code> first. Save the payment with <code>JSON.stringify</code>, together with the request’s method, headers and body, and only then call <code>sendExactPayment</code>. Afterwards, don’t make a new payment. Send the saved payment again with the same ones. If the seller has served it already, you get the proof that you paid, but not the content again. <code>createPq402Fetch</code> and <code>createPq402Tool</code> give you no moment to save a standard payment before it is sent, so a reload loses track of it. Use <code>prepareExactPayment</code> if you need that. Whoever has the saved payment can have it settled until its blockhash expires, in a minute or two.</p>
  <p>In a browser, a seller on another origin has to <a href="/docs/paywalls#cors">allow your page with CORS</a>.</p>
  {sig('function prepareExactPayment(\n  url: string | URL,\n  answer: Response,\n  options: ExactPaymentOptions,\n): Promise<PreparedExactPayment>\n\nfunction sendExactPayment(\n  payment: PreparedExactPayment,\n  init: RequestInit,\n  options: Pick<ExactPaymentOptions, "rpc" | "fetch">,\n): Promise<{ response: Response; transaction: string; paid: "yes" | "unknown" }>')}

  <H3 id="exact-payment-error">ExactPaymentError</H3>
  <p>Thrown by <code>exactFetch</code> and <code>sendExactPayment</code> if a payment was sent and no answer came. <code>paid</code> is <code>unknown</code>, <code>payment</code> is the signed payment, and <code>cause</code> is the original error. Don’t make a new payment. Pass <code>payment</code> to <code>sendExactPayment</code>, with the same method and body: it is the same transaction, which Solana takes only once, so it can’t cost you twice. The seller may refuse it because it was used already, and then <code>paid</code> can still be <code>yes</code>. You can also look for it on the chain, among the latest transactions of <code>payment.payer</code>. If it isn’t there a few minutes later, its blockhash has expired and it can’t land any more.</p>

  <H3 id="create-exact-facilitator">createExactFacilitator</H3>
  <p>Settles standard payments straight to the seller. Its key pays the network fees, so read <a href="https://github.com/pq402/pq402/blob/main/docs/THREAT-MODEL.md#standard-x402-payments">the risks</a> first.</p>
  {sig('function createExactFacilitator(options: ExactFacilitatorOptions): ExactFacilitator')}
  <Block title="facilitator.ts" code={sample.exactFacilitator} />
  <Fields title="Options">
    <Field name="network" type="ExactNetwork" required>The network to settle on.</Field>
    <Field name="feePayer" type="Uint8Array" required>The Ed25519 secret key that pays the fees: 32 or 64 bytes. Keep little SOL on it, but at least 0.001 SOL (1,000,000 lamports). Below that, <code>isReady</code> says false, and <code>standardExact</code> makes no offer if the facilitator runs in the same process.</Field>
    <Field name="rpcUrl" type="string" required>Your own RPC server for this network.</Field>
    <Field name="store" type="SettlementStore">Records each payment before it is sent. Required on Mainnet, where every instance has to share it, and where <code>MemoryPaymentStore</code> is refused.</Field>
    <Field name="feeBudget" type="{ lamports: bigint; perSeconds?: number }">The most to spend on network fees in each window, a day by default, over all instances that share the store. Required on Mainnet.</Field>
    <Field name="payTo" type="string[]">The only wallets whose sales you pay the fees for. Without it, anyone can have you pay for theirs. It doesn’t limit the fees: that is what <code>feeBudget</code> is for.</Field>
    <Field name="assets" type="Record<string, bigint>">The token mints to accept, each with the smallest payment. Required on Mainnet. On devnet, the default is any amount of USDC.</Field>
    <Field name="maxComputeUnits" type="number, default 200,000">The most compute units of one payment. It can be at most 400,000.</Field>
    <Field name="maxComputeUnitPrice" type="number, default 50,000">The highest priority fee, in millionths of a lamport for each compute unit. It can be at most 5,000,000.</Field>
    <Field name="confirmTimeoutMs" type="number, default 30,000">How long to wait for a payment to be confirmed once it is sent. <code>settle</code> stops waiting 15 seconds after that at the latest, also for other requests. What it is just asking the RPC server or the store then comes on top. To limit that, pass a <code>fetch</code> with a timeout. Set the same value on all servers that share a store.</Field>
    <Field name="fetch" type="typeof fetch">Used to call the RPC server.</Field>
    <Field name="admit" type="() => boolean | Promise<boolean>">Called before a payment with a good signature and good terms makes the facilitator ask the RPC server. If it returns false or throws, the answer is <code>rate_limited</code>.</Field>
    <Field name="reserve" type="(payment: ExactReservation) => Promise<boolean | string>">Called for each new payment just before it is recorded and sent, with <code>id</code>, <code>payer</code>, <code>payTo</code>, <code>fee</code> and <code>at</code>, the time in milliseconds. If it returns false, the answer is <code>rate_limited</code>. A text that it returns is recorded with the payment.</Field>
    <Field name="release" type="(payment: ExactReservation) => Promise<unknown>">Takes back what <code>reserve</code> allowed, once: if nothing was sent, or when a request finds that the payment expired without landing. That request can reach another server, maybe with other settings. If <code>reserve</code> returned a text, it is in <code>note</code>.</Field>
  </Fields>
  <p><strong>Returns</strong> an <code>ExactFacilitator</code> with <code>verify</code>, <code>settle</code>, <code>supported</code>, <code>isReady</code> and the address <code>feePayer</code>. Pass it to <code>standardExact</code> as <code>facilitator</code> if it runs in the same process, or to <code>createFacilitator</code> as <code>exact</code>.</p>

  <H3 id="exact-facilitator-server">Run it as its own service</H3>
  <p>A paywall in another process asks for <code>/supported</code> and <code>/settle</code> over HTTP. x402’s own packages also use <code>/verify</code>. <code>supported</code> doesn’t check whether the facilitator can settle now, so the server asks <code>isReady</code> first.</p>
  <Block title="server.ts" code={sample.exactFacilitatorServer} />
  <p>Install it with <code>{code.honoInstall}</code> and start it with <code>npx tsx server.ts</code>. Hono 5 needs Node.js 22.12 or later. On Node.js 20, use <code>{code.honoInstallNode20}</code>.</p>
  <p>In the paywall, send the token along:</p>
  <Block title="exact.ts" code={sample.exactFacilitatorClient} />
  <p>Then pass <code>exact</code> to your paywall.</p>
  <Note kind="warning" title="Don’t leave these routes open"><p>Each payment that settles costs your fee payer SOL, and each check asks your RPC server. Give the token only to your own paywalls, and make it long and random, such as with <code>openssl rand -hex 32</code>. Keep the body limit, so that nobody can fill your server’s memory, and use HTTPS. With a wrong token, the paywall leaves the standard offer out.</p></Note>

  <H3 id="exact-offer">isExactOffer and constants</H3>
  <p><code>isExactOffer(offer, network, asset)</code> says whether this client can pay an entry of <code>accepts</code>. <code>NETWORK_SOLANA_MAINNET</code> and <code>NETWORK_SOLANA_DEVNET</code> are the CAIP-2 names of the networks, and <code>EXACT_USDC</code> has the USDC mint of each.</p>

  <H2 id="wallets">Wallets and wire format</H2>
  <p>A test network wallet is an ML-DSA-44 key pair that is made from a 32-byte seed. Save the seed, and you can always make the wallet again.</p>

  <H3 id="random-wallet-seed">randomWalletSeed</H3>
  <p>32 random bytes. The seed is a secret.</p>
  {sig('function randomWalletSeed(): Uint8Array')}

  <H3 id="derive-keypairs">deriveMlDsa44Keypair and deriveMlDsa65Keypair</H3>
  <p>Make a key pair from a 32-byte seed. ML-DSA-44 is for wallets, and follows the derivation of SIMD-0759. ML-DSA-65 is for Bridge authorizations, session keys and receipts.</p>
  {sig('function deriveMlDsa44Keypair(seed: Uint8Array): MlDsaKeypair & { xi: Uint8Array; seed: Uint8Array }\nfunction deriveMlDsa65Keypair(seed: Uint8Array): MlDsaKeypair')}
  <p>Both return <code>publicKey</code> and <code>secretKey</code>, and <strong>throw</strong> if the seed isn’t 32 bytes.</p>

  <H3 id="agent-from-keypair">agentFromKeypair</H3>
  <p>Turns an ML-DSA-44 key pair into a signer, with its Solana address.</p>
  {sig('function agentFromKeypair(keypair: MlDsaKeypair): TxV2Signer\n\ninterface TxV2Signer {\n  publicKey: Uint8Array;\n  secretKey?: Uint8Array;\n  bump: number;\n  address: Uint8Array;\n}')}
  <p>Use <code>base58Encode(signer.address)</code> for the address as text.</p>

  <H3 id="edgenet-rpc">EdgenetRpc</H3>
  <p>A small JSON-RPC client for the test network.</p>
  {sig('class EdgenetRpc {\n  constructor(options?: { url?: string; fetch?: typeof fetch; timeoutMs?: number });\n}')}
  <Fields>
    <Field name="url" type="string, default https://edgenet.solana.com">The server.</Field>
    <Field name="timeoutMs" type="number, default 20,000">How long one call may take.</Field>
    <Field name="confirm(id, attempts?, delayMs?)" type="Promise<SignatureStatus>">Waits until a transaction is confirmed: 40 looks, 500 ms apart, by default. A look that fails counts as one, and after 19 seconds the next failure ends it. Throws at once if the transaction failed on the chain.</Field>
    <Field name="getBalance(address)" type="Promise<bigint>">The balance in lamports.</Field>
    <Field name="getLatestBlockhash()">A recent <code>blockhash</code> and its <code>lastValidBlockHeight</code>.</Field>
    <Field name="getSignatureStatus(id)" type="Promise<SignatureStatus | null>">The status of a transaction, or <code>null</code> if the server doesn’t know it.</Field>
    <Field name="getTransaction(id), getSlot(), getHealth(), getVersion()">The RPC methods of the same names.</Field>
    <Field name="requestAirdrop(address, lamports)" type="Promise<string>">Asks for free test SOL.</Field>
    <Field name="sendTransaction(wire, skipPreflight?)" type="Promise<string>">Sends a serialized transaction.</Field>
    <Field name="call(method, params?)">Any other method.</Field>
  </Fields>
  <p><strong>Throws</strong> <code>RpcError</code>, with the <code>code</code> and <code>data</code> of the server’s error.</p>

  <H3 id="parse-transaction-v2">parseTransactionV2</H3>
  <p>Reads a serialized TransactionV2, and refuses malformed ones. It doesn’t check signatures: use <code>verifyTypedSignature</code>.</p>
  {sig('function parseTransactionV2(wire: Uint8Array): ParsedTransactionV2\nfunction verifyTypedSignature(parsed: ParsedTransactionV2, index: number): boolean')}
  <Block title="inspect.ts" code={sample.readTransaction} />
  <p>For every byte of the format, see <a href="https://github.com/pq402/pq402/blob/main/docs/WIRE-FORMAT.md">WIRE-FORMAT.md</a>.</p>

  <H2 id="react">React</H2>
  <p>From <code>@pq402xyz/sdk/react</code>. The guide is <a href="/docs/embed">Embed and React</a>.</p>

  <H3 id="checkout-button">Pq402CheckoutButton</H3>
  <p>A button that opens a checkout in a dialog. It is unstyled, takes every attribute of a button except <code>type</code>, and renders on a server.</p>
  {sig('function Pq402CheckoutButton(props: Pq402CheckoutButtonProps): ReactElement')}
  <Block title="buy-button.tsx" code={code.sellReact} />
  <Fields title="Props">
    <Field name="linkId" type="string" required>The ID of a payment link, <code>pl_…</code>, or of a checkout session, <code>cs_…</code>.</Field>
    <Field name="onSuccess" type="(receipt: CheckoutReceipt) => void">Called once, when the checkout reports a payment.</Field>
    <Field name="onClose" type="() => void">Called when the dialog closes.</Field>
    <Field name="origin" type="string, default https://pq402.com">Where the checkout is served.</Field>
    <Field name="onClick" type="(event) => void">Runs first. Call <code>preventDefault()</code> to keep the dialog closed.</Field>
    <Field name="children" type={'ReactNode, default "Pay"'}>The button’s content.</Field>
  </Fields>
  <Note kind="warning" title="onSuccess is for the interface only"><p>Whoever uses the browser can call it with anything. Deliver when your server gets the signed webhook, or after <a href="#verify-checkout-receipt"><code>verifyCheckoutReceipt</code></a> on your server.</p></Note>

  <H3 id="open-checkout">openCheckout</H3>
  <p>Opens the same dialog without the button. For browsers only.</p>
  {sig('function openCheckout(\n  id: string,\n  options?: CheckoutDialogOptions,\n  opener?: HTMLElement | null,\n): CheckoutDialog | null')}
  <Block title="open.ts" code={sample.openDialog} />
  <p><strong>Returns</strong> a dialog with <code>close()</code>, which asks first while a payment is being confirmed. It returns <code>null</code> if another checkout is open, or if the browser has no dialogs and goes to the checkout’s own page instead. The focus goes back to <code>opener</code> afterwards. <strong>Throws</strong> a <code>TypeError</code> if the ID or the origin is malformed.</p>

  <H2 id="more-exports">All other exports</H2>
  <p>Everything else that the main entry exports, in alphabetical order. These are the building blocks of the functions above.</p>
  {table('All other exports', ['Export', 'What it is'], [
    ['AIRDROP_LAMPORTS_DEFAULT', 'What the faucet sends by default: 1,000,000,000 lamports'],
    ['AIRDROP_LAMPORTS_MAX', 'The largest airdrop that the simulator accepts: 1,000,000,000,000 lamports'],
    ['ASSET_SOL', 'The asset name "SOL"'],
    ['ASSET_USDC', 'The asset name "USDC"'],
    ['assertWithinLimit', 'Throws if terms aren’t priced in lamports, or cost more than a limit'],
    ['attachSignature', 'Signs a serialized TransactionV2 as one of its signers, and returns it with that signature'],
    ['base58Decode', 'Bytes from base58. Throws on an invalid character'],
    ['base58Encode', 'Base58 from bytes'],
    ['base64ToBytes', 'Bytes from base64'],
    ['blake3Hash', 'The BLAKE3 hash of bytes'],
    ['BRIDGE_NOTICE', 'The sentence that goes with everything about Bridge Mode'],
    ['bridgeAuthorizationBytes', 'The exact bytes that a Bridge authorization’s signature covers'],
    ['bridgeMemo', 'The memo that ties a Mainnet transfer to one authorization'],
    ['buildBridgeTransaction', 'An unsigned Mainnet transaction for a Bridge payment: its transfers and the memo'],
    ['buildDualSignedPaymentMessage', 'The message of a payment on the test network, which the facilitator and the payer sign'],
    ['bytesToBase64', 'Base64 from bytes'],
    ['bytesToHex', 'Lowercase hex from bytes'],
    ['bytesToUtf8', 'Text from UTF-8 bytes'],
    ['callJson', 'Calls an API with a 60-second limit. Returns error statuses, and throws if the answer isn’t a JSON object'],
    ['canonicalJson', 'JSON with sorted keys, which signatures and hashes cover. Throws on a number that isn’t finite'],
    ['checkBridgeInstructions', 'Decodes a Bridge transaction and compares every byte with what the terms allow'],
    ['checkQavviVerdict', 'Checks offline that a review’s verdict fits the payment around it. Returns null if it does. Checks no signature'],
    ['checkSignedBridgeTransaction', 'Checks a signed Mainnet transaction, and its Ed25519 signature, before anyone sends it'],
    ['computeTransactionId', 'The BLAKE3 transaction ID of a TransactionV2, as hex. It doesn’t change when signatures are added'],
    ['concatBytes', 'Joins byte arrays'],
    ['createPaymentPayload', 'Builds and signs the x402 payload for terms on the test network. preparePayment also checks the facilitator'],
    ['createProgramAddress', 'A Solana program address from seeds. Throws if it is on the Ed25519 curve'],
    ['createUnlockKey', 'A new secret key for one purchase with instant access. Save it before you pay'],
    ['customerCommitment', 'The salted hash of a customer’s details, as an order holds it'],
    ['decodeHeaderJson', 'Reads a header that holds JSON in base64, such as PAYMENT-REQUIRED'],
    ['decodeReceiptKey', 'An ML-DSA-65 public key from base64, or null'],
    ['DEFAULT_MAX_LAMPORTS', 'The default limit for one payment: 10,000,000 lamports, or 0.01 SOL'],
    ['deliveryReceiptBytes', 'The exact bytes that a receipt’s signature covers'],
    ['digestBridgeTransaction', 'The digests of a Mainnet transaction with a PQ402 memo'],
    ['EDGENET_RPC_URL', 'https://edgenet.solana.com'],
    ['encodeHeaderJson', 'JSON in base64, for a header'],
    ['encodeMlDsaTypedSignature', 'An ML-DSA-44 signature with its scheme, bump and public key, as TransactionV2 holds it'],
    ['equalBytes', 'Compares two byte arrays. Arrays of the same length take the same number of steps'],
    ['estimateDualSignedPaymentSize', 'The size of a payment on the test network, in bytes'],
    ['exportKeyMaterial', 'The public parts of a facilitator’s keys: its address, bump and both public keys'],
    ['findSystemTransfer', 'The first System Program transfer in a parsed TransactionV2, or null'],
    ['findTypedSignerAddress', 'The Solana address and bump of an ML-DSA-44 public key'],
    ['fulfillmentCommitment', 'The salted hash of what a purchase gives the buyer, as an order holds it'],
    ['fulfillmentKeyHash', 'The hash of a buyer’s ML-KEM-768 key, as an order holds it'],
    ['generateMerchantToken', 'A new merchant token: pqm_ and 32 random bytes. It is a secret'],
    ['generateMlDsa44Keypair', 'A raw ML-DSA-44 key pair. For a wallet, use deriveMlDsa44Keypair'],
    ['generateMlDsa65Keypair', 'A new ML-DSA-65 key pair, or the one for a 32-byte seed'],
    ['hashTransactionMessage', 'The BLAKE3 hash that is a TransactionV2’s ID, from its message'],
    ['HEADER_PAYMENT_REQUIRED', 'PAYMENT-REQUIRED, the terms of a 402 answer'],
    ['HEADER_PAYMENT_RESPONSE', 'PAYMENT-RESPONSE, a short summary of the settlement'],
    ['HEADER_PAYMENT_SIGNATURE', 'PAYMENT-SIGNATURE, the payment, or "body" if the payment is in the body'],
    ['HEADER_PQ402_KEM_PUBLIC_KEY', 'X-PQ402-KEM-Public-Key, the buyer’s encryption key'],
    ['HEADER_PQ402_KEY_ID', 'X-PQ402-Key-Id, a hint that names the key of a webhook'],
    ['HEADER_PQ402_RECEIPT', 'X-PQ402-RECEIPT, the signed receipt'],
    ['HEADER_PQ402_RECEIPT_PROOF', 'X-PQ402-RECEIPT-PROOF, the proof that you paid for a receipt'],
    ['HEADER_PQ402_SIGNATURE', 'X-PQ402-Signature, the signature of a webhook'],
    ['HEADER_PQ402_TIMESTAMP', 'X-PQ402-Timestamp, when a webhook was signed, in Unix seconds'],
    ['HEADER_PQ402_TRANSACTION', 'X-PQ402-TRANSACTION, the transaction ID'],
    ['HEADER_WEBHOOK_ID', 'PQ402-WEBHOOK-ID, the event’s ID'],
    ['HEADER_WEBHOOK_SIGNATURE', 'PQ402-WEBHOOK-SIGNATURE, for verifySettlementWebhook'],
    ['HEADER_WEBHOOK_TIMESTAMP', 'PQ402-WEBHOOK-TIMESTAMP, in Unix seconds'],
    ['hexToBytes', 'Bytes from hex, with or without 0x. Throws if it is malformed'],
    ['HOSTED_RECEIPT_KEY', 'The fingerprint of pq402.com’s receipt key, so receipts can be checked offline'],
    ['inspectBridgeTransaction', 'Every instruction of a Bridge transaction, decoded. Throws on one that a PQ402 payment never has'],
    ['isCanonicalPaymentMessage', 'Whether a message is byte for byte the PQ402 payment that you expect'],
    ['isCheckoutOrder', 'Whether untrusted JSON is a complete order whose sums are right'],
    ['isFulfillmentUrl', 'Whether an address can be shown as a link: HTTPS, with no user name or password'],
    ['isLoopback', 'Whether a URL points to this computer'],
    ['isMainnetWallet', 'Whether an address is an ordinary Mainnet wallet'],
    ['isMerchantToken', 'Whether text has the format of a merchant token'],
    ['isOnCurve', 'Whether 32 bytes are a point on the Ed25519 curve'],
    ['isSecureUrl', 'Whether a URL is HTTPS, or plain HTTP to this computer'],
    ['KEM_ENVELOPE_VERSION', 'The version of an encrypted answer: "pq402-kem1"'],
    ['MAX_ENCRYPTED_BODY_BYTES', 'The largest body to encrypt: 16 MiB'],
    ['MAX_TX_V2_BYTES', 'The largest TransactionV2: 8,192 bytes'],
    ['ML_DSA44_PUBLIC_KEY_LEN', '1,312 bytes'],
    ['ML_DSA44_SECRET_KEY_LEN', '2,560 bytes'],
    ['ML_DSA44_SIGNATURE_LEN', '2,420 bytes'],
    ['ML_DSA44_TYPED_SIGNATURE_LEN', '3,734 bytes: scheme, bump, public key and signature'],
    ['ML_DSA65_PUBLIC_KEY_LEN', '1,952 bytes'],
    ['ML_DSA65_SECRET_KEY_LEN', '4,032 bytes'],
    ['ML_DSA65_SIGNATURE_LEN', '3,309 bytes'],
    ['ML_KEM768_CIPHERTEXT_LEN', '1,088 bytes'],
    ['ML_KEM768_PUBLIC_KEY_LEN', '1,184 bytes'],
    ['ML_KEM768_SECRET_KEY_LEN', '2,400 bytes'],
    ['mlDsa44PublicKeyFromSecret', 'The public key of an ML-DSA-44 secret key'],
    ['mlDsa65PublicKeyFromSecret', 'The public key of an ML-DSA-65 secret key'],
    ['NETWORK_EDGENET_PQ', 'The network name "solana-edgenet-pq"'],
    ['NETWORK_LOCAL_SIM', 'The network name "local-sim"'],
    ['NETWORK_MAINNET_BRIDGE', 'The network name "solana-mainnet-bridge"'],
    ['orderDigest', 'The hash of a checkout order, as a receipt names it. Throws if the order isn’t complete'],
    ['orderFromTerms', 'The digest of the order in payment terms. Throws if the order and the terms don’t agree'],
    ['PAY_TO_SPLITS', 'What payTo says in split terms: "extra.splits"'],
    ['paymentRecipients', 'Who payment terms pay. Throws on terms that contradict themselves'],
    ['PQ402_API_BASE', 'https://pq402.com/api/v1'],
    ['PQ402_ORIGIN', 'https://pq402.com'],
    ['qavviPolicyHash', 'The hash of the policy that an optional review has to have enforced, from the payment’s terms'],
    ['qavviReviewChallenge', 'The challenge that an optional review has to name, from the authorization’s fields'],
    ['qavviReviewDigest', 'The hash of an optional review’s evidence. Throws unless it is a plain JSON object'],
    ['randomBytes', 'Random bytes from the platform’s cryptographic generator'],
    ['readTerms', 'The terms of a 402 answer, from its header or its body'],
    ['RECEIPT_PROOF_CONTEXT', 'The ML-DSA context of a receipt proof'],
    ['receiptKeyFingerprint', 'The BLAKE3 hash of a receipt key, as hex'],
    ['receiptProofBytes', 'The exact bytes that a receipt proof’s signature covers'],
    ['refusalReason', 'Why a server refused a payment, from its second 402 answer'],
    ['requiredFeeLamports', 'The network fee: 5,000 lamports for each signature, and two signatures by default'],
    ['RpcError', 'An error from an RPC server, with code and data'],
    ['SCHEME_ED25519', 'The signature scheme number of Ed25519: 0'],
    ['SCHEME_EXACT', 'The payment scheme "exact"'],
    ['SCHEME_EXACT_SPLIT', 'The payment scheme "exact-split", for several recipients'],
    ['SCHEME_ML_DSA_44', 'The signature scheme number of ML-DSA-44: 1'],
    ['selectRequirement', 'Picks the terms for a network: the preferred one, then the test network, then the first. Picks only from what usableOffers returns, and throws if there is nothing to pick'],
    ['serializeMessageV2', 'The bytes of a TransactionV2 message'],
    ['serializeTransactionV2', 'A message with its signatures. Throws above 8,192 bytes'],
    ['sessionIdOf', 'The ID of a session: the hash of its signed opening'],
    ['sessionRequestHash', 'The hash that ties a voucher to a call’s exact input'],
    ['sessionStatementHash', 'The hash of a closing statement'],
    ['sessionVoucherHash', 'The hash of a voucher'],
    ['sha256Hash', 'The SHA-256 hash of bytes'],
    ['signBridgeAuthorization', 'Signs a Bridge authorization with ML-DSA-65'],
    ['signDeliveryReceipt', 'Signs a receipt with a facilitator’s ML-DSA-65 key'],
    ['signerFromKeypair', 'The same as agentFromKeypair'],
    ['signFulfillmentClaim', 'Signs which order a transaction on the test network is for'],
    ['signMlDsa44', 'An ML-DSA-44 signature, with an optional context'],
    ['signMlDsa65', 'An ML-DSA-65 signature, with an optional context'],
    ['signSessionClose', 'Signs the end of a session'],
    ['signSessionOpen', 'Signs the opening of a session'],
    ['signSessionStatement', 'Signs a facilitator’s final account of a session'],
    ['signSessionVoucher', 'Signs a voucher for one call'],
    ['signTransactionV2Message', 'Signs a message with every signer, and returns the whole transaction'],
    ['splitAmounts', 'What each recipient of a split gets. The first one gets the rounding'],
    ['SUBMIT_REVIEWED', 'The extra.submit value of terms that need an optional review: "client-reviewed"'],
    ['transactionIdBytes', 'A TransactionV2’s ID from its message, as bytes'],
    ['transactionIdHex', 'A TransactionV2’s ID from its message, as hex'],
    ['transactionIndexKey', 'The key that the test network’s block index uses for a transaction ID'],
    ['TX_VERSION_V2', 'The version byte of TransactionV2: 0x82'],
    ['typedSignerAddressAtBump', 'The address of an ML-DSA-44 public key for one bump'],
    ['unlockFulfillment', 'Decrypts what a buyer paid for, on the buyer’s device, after checking the receipt and the order'],
    ['unlockKeyPair', 'The ML-KEM-768 key pair of an unlock key. Throws unless the key is whole'],
    ['unsignedTypedSignatures', 'Placeholder signatures of zeros, for a transaction that isn’t signed yet'],
    ['usableOffers', 'Leaves out malformed offers, and offers with an asset transfer method, or with a payment flow other than authorization and upfront. Keeps the order. Throws if that leaves none of them. PQ402’s paywalls settle before your handler runs, which is upfront, but don’t declare it yet'],
    ['USDC_DECIMALS', '6'],
    ['USDC_MINT', 'The address of USDC’s mint on Mainnet'],
    ['usdcAccount', 'The account that holds a wallet’s USDC'],
    ['utf8ToBytes', 'UTF-8 bytes from text'],
    ['verifyBridgeAuthorization', 'Checks an authorization’s ML-DSA-65 signature, hash and expiry'],
    ['verifyFulfillmentClaim', 'Checks the signature that ties a transaction on the test network to an order'],
    ['verifyMlDsa44', 'Checks an ML-DSA-44 signature'],
    ['verifyMlDsa65', 'Checks an ML-DSA-65 signature'],
    ['verifyQavviReviewBinding', 'Checks an optional review’s evidence against the authorization, the receipt or both. Doesn’t check Qavvi’s signature'],
    ['verifySessionClose', 'Checks a session’s signed close'],
    ['verifySessionOpen', 'Checks a session’s signed opening'],
    ['verifySessionStatement', 'Checks a closing statement. Without the expected key it shows only that it is intact'],
    ['verifyTypedSignature', 'Checks one ML-DSA-44 signature of a parsed TransactionV2, and that its key fits the address'],
    ['webhookKeyId', 'The ID of a webhook key: the first 32 hex characters of its fingerprint'],
    ['X402_VERSION', 'The x402 version: 2'],
  ])}

  <H2 id="types">Types</H2>
  <p>Import them with <code>import type</code>. They come from the main entry, unless a path such as <code>/agents</code> names another one.</p>
  {table('Types', ['Type', 'What it describes'], [
    ['AgentErrorCode', 'The codes of Pq402AgentError (/agents)'],
    ['AgentPayment', 'One payment that an agent made: its terms, transaction, receipt and outcome (/agents)'],
    ['BridgeAuthorizationFields', 'What the ML-DSA-65 authorization of a Bridge payment says'],
    ['BridgeInspection', 'Everything that a Bridge transaction does, read from its bytes'],
    ['BridgeInstruction', 'One decoded instruction of a Bridge transaction'],
    ['BridgePaymentOptions', 'The options of bridgeFetch'],
    ['BridgeResult', 'What bridgeFetch returns'],
    ['BridgeReviewRequest', 'What the review option gets'],
    ['BridgeReviewResult', 'What the review option returns: evidence, and optionally a verdict'],
    ['BridgeShare', 'One recipient of a Mainnet transfer with several'],
    ['BridgeSignRequest', 'What the beforeSign option gets'],
    ['BridgeTransactionDigests', 'What digestBridgeTransaction returns, as lowercase hex'],
    ['BudgetLine', 'What an agent has spent, reserved and left on one network and asset (/agents)'],
    ['CheckoutApiOptions', 'The api and fetch options of the checkout functions'],
    ['CheckoutAsset', '"SOL" or "USDC"'],
    ['CheckoutDialog', 'What openCheckout returns: an object with close() (/react)'],
    ['CheckoutDialogOptions', 'The options of openCheckout (/react)'],
    ['CheckoutEvent', 'The body of a signed webhook'],
    ['CheckoutLineItem', 'One line of an order: description, quantity and unitAmount'],
    ['CheckoutMode', '"product", "invoice" or "agent-credits"'],
    ['CheckoutNetwork', 'The networks that a checkout can use'],
    ['CheckoutOrder', 'The exact order that was paid for. Its digest is in the receipt'],
    ['CheckoutReceipt', 'The public record of a paid checkout. /react has a type of the same name, for onSuccess'],
    ['CheckoutReceiptProblem', 'The reasons of verifyCheckoutReceipt'],
    ['CheckoutSessionInput', 'What createCheckoutSession takes'],
    ['CheckoutSessionStatus', 'The state of a session. "processing" means that a payment’s outcome isn’t known yet'],
    ['CheckoutTermsInput', 'The fields that links and sessions have in common'],
    ['ClientKeys', 'The keys option of createPq402Client'],
    ['CreatedCheckout', 'url, endpoint and, for a new account, merchantToken'],
    ['CreateSessionOptions', 'The options of createCheckoutSession'],
    ['CustomerDetails', 'What a customer enters: email and reference'],
    ['CustomerFieldRules', 'What a checkout asks the customer for'],
    ['DeliveryReceiptFields', 'What a receipt says about the payment'],
    ['EdgenetSignRequest', 'What the beforeEdgenetSign option gets'],
    ['EncryptedResponse', 'The envelope of an encrypted answer'],
    ['ExactFacilitatorOptions', 'The options of createExactFacilitator (/x402)'],
    ['ExactReservation', 'What reserve and release of a facilitator for standard payments get (/x402)'],
    ['ExactNetwork', 'The networks of standard payments (/x402)'],
    ['ExactPaymentOptions', 'The options of exactFetch and prepareExactPayment (/x402)'],
    ['ExactResult', 'What exactFetch returns (/x402)'],
    ['ExactSeller', 'What standardExact returns, for the exact option of a paywall'],
    ['ExactSettler', 'What a facilitator needs to settle standard payments'],
    ['ExactSignRequest', 'What beforeSign and beforeExactSign get for a standard payment (/x402)'],
    ['ExactWallet', 'A wallet that signs standard payments (/x402)'],
    ['ExpectedBridgeInstructions', 'What checkBridgeInstructions compares a transaction with'],
    ['ExpectedSession', 'The session that the session checks compare with'],
    ['ExpressRequest', 'The parts of Express’s request that the paywall uses (/express)'],
    ['ExpressResponse', 'The parts of Express’s response that the paywall uses (/express)'],
    ['FacilitatorKeys', 'The two key pairs of a facilitator, and whether they are temporary'],
    ['FacilitatorOptions', 'The options of createFacilitator'],
    ['FacilitatorRequest', 'The body of /verify and /settle'],
    ['FacilitatorStatus', 'What getStatus returns'],
    ['Fulfillment', 'What a buyer paid for, decrypted. The value is the seller’s own text'],
    ['FulfillmentClaimFields', 'What a test network wallet signs to tie its transaction to an order'],
    ['FulfillmentDocument', 'What is encrypted to the buyer'],
    ['FulfillmentInput', 'What a seller sets for instant access'],
    ['FulfillmentKind', '"url", "invite", "license" or "text"'],
    ['HonoLikeContext', 'The parts of Hono’s context that the paywall uses (/hono)'],
    ['HonoReceiptContext', 'The parts of Hono’s context that requireReceipt uses (/hono)'],
    ['KemKeypair', 'An ML-KEM-768 key pair'],
    ['MainnetSpending', 'A limit for lamports, for usdc or for both (/agents)'],
    ['MainnetWallet', 'An address, and a signTransaction that signs without sending'],
    ['MerchantOptions', 'CheckoutApiOptions with a merchantToken'],
    ['MerchantPayment', 'A payment as only the seller sees it'],
    ['MlDsaKeypair', 'An ML-DSA key pair: publicKey, secretKey and optionally its seed'],
    ['PaidCheckout', 'What payCheckout returns'],
    ['ParsedTransactionV2', 'What parseTransactionV2 returns'],
    ['PayCheckoutOptions', 'The options of payCheckout'],
    ['Payment', 'A settled payment, as a handler behind withPaywall or paywall gets it (/next, /hono, /express)'],
    ['PaymentLinkInput', 'What createPaymentLink takes'],
    ['PaymentLinkStatus', '"active" or "paused"'],
    ['PaymentPayload', 'The signed payment that a buyer sends'],
    ['PaymentRecipients', 'What paymentRecipients returns'],
    ['PaymentRequired', 'The terms of a 402 answer'],
    ['PaymentRequirements', 'One way to pay, from the accepts list of the terms'],
    ['PaymentResponse', 'What sendPayment returns'],
    ['PaymentShare', 'One recipient of a payment with several'],
    ['PaymentStore', 'A record of used payments: claim and release'],
    ['PaywallContext', 'What a handler behind a paywall gets: settle and requirements'],
    ['PaywallOptions', 'The options of every paywall except withPQ402 and pq402Middleware'],
    ['PaywallVariables', 'Types c.get("payment") behind paywall (/hono)'],
    ['PolicyBlock', 'Why a spending policy or another limit blocked a payment (/agents)'],
    ['PolicyEvent', 'What the onEvent option of a policy gets (/agents)'],
    ['PolicyHold', 'What reserve returns: confirm, release and sent (/agents)'],
    ['PolicyPayment', 'The seller, network, asset and amount that a policy checks (/agents)'],
    ['PolicyStatus', 'What status returns (/agents)'],
    ['PolicyStore', 'Keeps a policy’s state: read and write (/agents)'],
    ['PQ402ErrorCode', 'The errors of withPQ402 and pq402Middleware that aren’t about the payment (/next, /hono, /express)'],
    ['PQ402Options', 'The options of withPQ402 and pq402Middleware (/next, /hono, /express)'],
    ['PQ402Variables', 'Types c.get("payment") behind pq402Middleware (/hono)'],
    ['PQ402WebhookProblem', 'The reasons of verifyPQ402Webhook'],
    ['PQ402WebhookVerification', 'What verifyPQ402Webhook returns'],
    ['Pq402AgentFetch', 'What createPq402Fetch returns (/agents)'],
    ['Pq402CheckoutButtonProps', 'The props of Pq402CheckoutButton (/react)'],
    ['Pq402Client', 'What createPq402Client returns'],
    ['Pq402ClientOptions', 'The options of createPq402Client and pq402Fetch'],
    ['Pq402FetchOptions', 'The options of createPq402Fetch (/agents)'],
    ['Pq402MainnetOptions', 'The mainnet option of the agent functions (/agents)'],
    ['Pq402Tool', 'What createPq402Tool returns (/agents)'],
    ['Pq402ToolOptions', 'The options of createPq402Tool (/agents)'],
    ['Pq402ToolResult', 'What a tool call returns to the model (/agents)'],
    ['PreparedBridgePayment', 'A signed Bridge payment that hasn’t been sent'],
    ['PreparedExactPayment', 'A signed standard payment that isn’t sent yet (/x402)'],
    ['PreparedPayment', 'A signed payment that hasn’t been sent'],
    ['PreparePaymentOptions', 'The options of preparePayment'],
    ['PromoCodeInput', 'A promo code, with a percentage or an amount off'],
    ['PublicCheckout', 'What anyone with the ID of a checkout can read'],
    ['PublicFulfillment', 'What anyone can see of instant access'],
    ['QavviBridgeGuardOptions', 'The options of createQavviBridgeReview and createQavviBridgeGuard (/qavvi)'],
    ['QavviBridgeReview', 'A review of a Bridge payment’s terms that passed (/qavvi)'],
    ['QavviEdgenetGuardOptions', 'The options of createQavviEdgenetGuard (/qavvi)'],
    ['QavviEdgenetReview', 'A review of a test payment that passed (/qavvi)'],
    ['QavviPaymentTerms', 'The terms that qavviPolicyHash takes'],
    ['QavviReviewCheck', 'What verifyQavviReviewBinding returns'],
    ['QavviReviewProblem', 'The reasons of verifyQavviReviewBinding'],
    ['QavviSolPayment', 'What reviewBridgeSolPaymentWithQavvi takes (/qavvi)'],
    ['QavviTransactionReview', 'A review that passed, with what PQ402 read from the exact transaction (/qavvi)'],
    ['QavviUsdcPayment', 'What reviewBridgeUsdcPaymentWithQavvi takes (/qavvi)'],
    ['QavviVerdict', 'What an optional review said, as the payer’s client reported it'],
    ['QavviVerdictProblem', 'What checkQavviVerdict returns if a verdict doesn’t fit'],
    ['ReceiptAccess', 'What a handler behind requireReceipt gets (/next, /hono, /express)'],
    ['ReceiptProblem', 'The reasons of verifyReceipt'],
    ['ReceiptProofFields', 'What a payer signs to show that a receipt is theirs'],
    ['ReceiptProofInput', 'What createReceiptProof takes'],
    ['ReceiptVariables', 'Types c.get("receiptAccess") behind requireReceipt (/hono)'],
    ['ReceiptVerification', 'What verifyReceipt returns'],
    ['RecoveredReceipt', 'What recoverReceipt returns'],
    ['RecoverResult', 'What the facilitator’s recoverReceipt returns'],
    ['RedisRestStoreOptions', 'The options of RedisRestPaymentStore'],
    ['RequireReceiptOptions', 'The options of requireReceipt (/next, /hono, /express)'],
    ['ResourceInfo', 'What is paid for: url, description and mimeType'],
    ['ResponseEncryptionErrorCode', 'The codes of ResponseEncryptionError'],
    ['ReviewSponsorOptions', 'A facilitator’s settings for optional reviews'],
    ['RouteContext', 'What Next.js passes to a route handler (/next)'],
    ['SessionCallOptions', 'The options of a session’s call'],
    ['SessionCallResult', 'What a session’s call returns'],
    ['SessionCheck', 'What the session checks return: valid and reason'],
    ['SessionClient', 'What createSessionClient returns'],
    ['SessionClientOptions', 'The options of createSessionClient'],
    ['SessionCloseFields', 'What a signed close says'],
    ['SessionCloseResult', 'What a session’s close returns: the statement and the refund'],
    ['SessionLedger', 'What a server keeps about a session’s spending, as plain JSON'],
    ['SessionNetwork', 'The networks that sessions can use'],
    ['SessionOpenFields', 'What a signed opening says'],
    ['SessionOpenResult', 'What a session’s open returns'],
    ['SessionStatementFields', 'The facilitator’s final account of a session'],
    ['SessionTerms', 'What a server says about its sessions, in the terms'],
    ['SessionView', 'A session as the server reports it'],
    ['SessionVoucherFields', 'What a voucher says. Its amount is everything spent so far'],
    ['SettlementStore', 'A PaymentStore that also keeps settlement records'],
    ['SettleResult', 'What settle returns'],
    ['SignatureStatus', 'The status of a transaction on the test network'],
    ['SignedBridgeAuthorization', 'A Bridge authorization with its signature, public key and hash'],
    ['SignedDeliveryReceipt', 'A receipt: fields, signature, publicKey and hash'],
    ['SignedSessionClose', 'A signed close'],
    ['SignedSessionOpen', 'A signed opening'],
    ['SignedSessionStatement', 'A signed statement, with its public key'],
    ['SignedSessionVoucher', 'A signed voucher'],
    ['SignedWebhook', 'What the webhook signers return: eventId, timestamp and headers'],
    ['SignPQ402WebhookInput', 'What signPQ402Webhook takes'],
    ['SignSettlementWebhookInput', 'What signSettlementWebhook takes'],
    ['SpendingLimits', 'A daily limit of a policy, for lamports, for usdc or for both (/agents)'],
    ['SpendingPolicy', 'What createSpendingPolicy returns (/agents)'],
    ['SpendingPolicyOptions', 'The options of createSpendingPolicy (/agents)'],
    ['SpendingRules', 'The daily limits of a policy on one network (/agents)'],
    ['SplitPayment', 'A recipient of a split, with its amount'],
    ['SplitShare', 'A recipient of a split and its basis points'],
    ['StandardExactOptions', 'The options of standardExact (/x402)'],
    ['SupportedKind', 'One entry of kinds in getSupported'],
    ['TxV2Signer', 'An ML-DSA-44 key pair with its Solana address'],
    ['UnlockKey', 'The buyer’s secret for one purchase'],
    ['UnlockProblem', 'Why a purchase can’t be opened'],
    ['VerifiedPayment', 'A payment whose receipt was checked (/next, /hono, /express)'],
    ['VerifyPQ402WebhookInput', 'What verifyPQ402Webhook takes'],
    ['VerifyReceiptOptions', 'The options of verifyReceipt'],
    ['VerifyResult', 'What verify returns'],
    ['VerifySettlementWebhookInput', 'What verifySettlementWebhook takes'],
    ['VoucherDecision', 'What applySessionVoucher returns'],
    ['VoucherRefusal', 'The refusal codes of applySessionVoucher'],
    ['WebhookDelivery', 'One webhook delivery, as the seller’s dashboard reports it'],
    ['WebhookProblem', 'The reasons of verifySettlementWebhook'],
    ['WebhookVerification', 'What verifySettlementWebhook returns'],
  ])}

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/quickstart" title="Quickstart">Make a first payment on the test network.</Card>
    <Card href="/docs/paywalls" title="API paywalls">Charge for a route.</Card>
    <Card href="/docs/errors" title="Errors">Look up a code, and what to do next.</Card>
    <Card href="/docs/cli" title="Command line">Do the same from a terminal.</Card>
  </Cards>
</>;
