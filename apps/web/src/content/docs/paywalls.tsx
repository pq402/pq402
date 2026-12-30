import { Block, Card, Cards, Field, Fields, H2, H3, Note, Tab, Table, Tabs } from '@/components/docs/kit';
import { dropInExpress, dropInHono, dropInNext, expressApp, honoApp } from '@/content/drop-in';
import * as code from '@/content/snippets';
import * as more from './samples/accept';

/** The three lines in a whole file, with the imports first. */
const inApp = (app: string, lines: string, end: string) => { const [use, ...rest] = lines.split('\n'), [framework, make] = app.split('\n'); return [framework, use, '', make, ...rest, '', end].join('\n'); };

export default <>
  <p>Put a price on a route with three lines of code. A request without a payment gets an HTTP 402 with your terms. A paid request reaches your handler once the payment has settled and its receipt is verified. The buyer needs no account or API key.</p>
  <Block title="Terminal" lang="bash" code={code.install} />

  <H2 id="drop-in">Charge for a route</H2>
  <p>You need an address to be paid at. This makes a wallet for the test network and prints its address, which you use as <code>recipient</code>:</p>
  <Block title="Terminal" lang="bash" code={code.keygen} />
  <p>The wallet’s seed is saved in <code>pq402-key.json</code>. Keep that file private and out of version control. The address of an ordinary Solana wallet works on the test network too. On Mainnet you need an ordinary one, because a wallet from <code>keygen</code> can’t spend there.</p>
  <Tabs label="Three-line paywalls" sync="framework">
    <Tab name="Next.js" title="app/api/report/route.ts" code={dropInNext}><p>The payment and its verified receipt are in <code>context.payment</code>, the handler’s second argument.</p></Tab>
    <Tab name="Hono" title="server.ts" code={`import { serve } from "@hono/node-server";\n${inApp(honoApp, dropInHono, 'serve({ fetch: app.fetch, port: 3000 });')}`}><p>Install it with <code>{code.honoInstall}</code> and start it with <code>npx tsx server.ts</code>. Hono 5 needs Node.js 22.12 or later. On Node.js 20, use <code>{code.honoInstallNode20}</code>. The payment and its verified receipt are in <code>{'c.get("payment")'}</code>. Create the app with <code>{'new Hono<{ Variables: PQ402Variables }>()'}</code> to give it a type.</p></Tab>
    <Tab name="Express" title="server.ts" code={inApp(expressApp, dropInExpress, 'app.listen(3000);')}><p>Install it with <code>{code.expressInstall}</code> and start it with <code>npx tsx server.ts</code>. The payment and its verified receipt are in <code>res.locals.payment</code>. It works with or without <code>express.json()</code>.</p></Tab>
  </Tabs>
  <p>These lines run on the test network with test SOL, which has no value. They need SDK 0.9.0 or later. Start your server and pay for the route from your terminal. The CLI makes a temporary wallet with test SOL. The test network is temporary, so if it isn’t running, <a href="/docs/local#paywall">test the route in the local simulator</a>.</p>
  <Block title="Terminal" lang="bash" code="npx @pq402xyz/sdk pay http://localhost:3000/api/report" />
  <p>Use your own port and path. In the Hono and Express examples, the path is <code>/report</code>.</p>
  <H3 id="mainnet">Take real money</H3>
  <p>Set <code>network</code> to accept SOL or USDC through <a href="/docs/bridge">Mainnet Bridge Mode</a>. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. PQ402 is in beta and hasn’t been independently audited.</p>
  <Block title="app/api/report/route.ts" code={more.paywallMainnet} />

  <H2 id="options">Options</H2>
  <p><code>withPQ402</code> and both versions of <code>pq402Middleware</code> take the same options. An unknown option, or one that is <code>undefined</code>, throws a <code>PQ402OptionsError</code>, so a missing setting can’t go unnoticed. Hono and Express throw when the server starts. Next.js throws on the first request, so <code>next build</code> works without your settings.</p>
  <Fields>
    <Field name="price" type="string | bigint" required>What one request costs. A string is in whole SOL or USDC: <code>&quot;0.01&quot;</code>, <code>&quot;0.01 SOL&quot;</code> or <code>&quot;5 USDC&quot;</code>. A bigint is in the smallest unit: <code>1_000_000n</code> is 0.001 SOL or 1 USDC. Numbers are refused, because floats round. So is <code>&quot;5&quot;</code>, because it could mean either unit.</Field>
    <Field name="asset" type="string" required><code>SOL</code> or <code>USDC</code>. USDC works only on Mainnet.</Field>
    <Field name="recipient" type="string" required>The address that is paid directly. On Mainnet it has to be an ordinary wallet.</Field>
    <Field name="network" type="string"><code>solana-edgenet-pq</code> by default. <code>solana-mainnet-bridge</code> takes real money. <code>local-sim</code> is for the <a href="/docs/local">local simulator</a> and needs <code>facilitatorUrl</code>.</Field>
    <Field name="origin" type="string">Your server’s public origin, such as <code>https://shop.example</code>. Set it <a href="#origin">behind a proxy</a>.</Field>
    <Field name="basePath" type="string">The <code>basePath</code> of your <code>next.config</code>, such as <code>/shop</code>. Needs SDK 0.10.2 or later. See <a href="#base-path">Next.js with a basePath</a>.</Field>
    <Field name="description" type="string">Tells buyers what they pay for. The default is <code>PQ402 protected resource</code>.</Field>
    <Field name="mimeType" type="string">The type of the paid answer, for the terms. The default is <code>application/json</code>.</Field>
    <Field name="facilitatorUrl" type="string">The facilitator’s API. The default is <code>https://pq402.com/api/v1</code>. It has to be HTTPS, or HTTP on localhost.</Field>
    <Field name="receiptKey" type="string">The ML-DSA-65 key that has to sign receipts, in base64, or its fingerprint. For the hosted API it is built in. Set it for a facilitator of your own. Without it, the key that its <code>/status</code> names at the time is accepted.</Field>
    <Field name="requireQavvi" type="boolean">Mainnet only, and off by default. Takes only payments that name a review made with the <a href="/docs/review">optional integration with @qavvi/capsules</a>.</Field>
    <Field name="fetch" type="function">Replaces <code>fetch</code> for calls to the facilitator.</Field>
  </Fields>
  <Note kind="warning" title="What requireQavvi can’t do"><p>PQ402 doesn’t check Qavvi’s signature and never sees the review, so a payer can claim one that never happened. PQ402’s client signs nothing without a review. Another client can ignore the terms and send the transfer anyway. Its request is then refused after the money has reached you, and you may owe a refund.</p></Note>

  <H2 id="payment">What your handler gets</H2>
  <Fields>
    <Field name="payment.settle" type="object">The result of the settlement: <code>payer</code>, <code>transaction</code>, <code>network</code> and <code>amount</code>.</Field>
    <Field name="payment.requirements" type="object">The terms that the buyer paid.</Field>
    <Field name="payment.receipt" type="object">The receipt, signed with ML-DSA-65. The three-line versions check its signature, signer, price, recipient and URL before your handler runs.</Field>
  </Fields>
  <p>The buyer gets the receipt too, in <code>X-PQ402-RECEIPT</code>, along with <code>PAYMENT-RESPONSE</code> and <code>X-PQ402-TRANSACTION</code>. The versions in <code>/next</code>, <code>/hono</code> and <code>/express</code> send paid answers with <code>Cache-Control: private, no-store</code> unless your handler sets its own. With <code>nextPaywall</code>, <code>withPq402Paywall</code> and <code>expressPaywall</code>, set that header yourself.</p>

  <H2 id="full-control">Set every detail yourself</H2>
  <p>The longer versions take prices in the smallest unit. On Mainnet, one route can offer a SOL and a USDC price together. They pass on the facilitator’s receipt without checking it first.</p>
  <Tabs label="Paywalls with every option" sync="framework">
    <Tab name="Next.js" title="app/api/report/route.ts" code={code.tabNext}><p>Export both methods. GET returns the price, and POST carries the payment. If your handler throws, the buyer gets a 500 that still has the receipt.</p></Tab>
    <Tab name="Hono" title="server.ts" code={code.tabHono}><p>Install it with <code>{code.honoInstall}</code> and start it with <code>npx tsx server.ts</code>. Hono 5 needs Node.js 22.12 or later. On Node.js 20, use <code>{code.honoInstallNode20}</code>. If your handler throws, Hono’s error response still has the receipt.</p></Tab>
    <Tab name="Express" title="server.ts" code={code.tabExpress}><p>Install it with <code>{code.expressInstall}</code> and start it with <code>npx tsx server.ts</code>. Works with or without <code>express.json()</code>. If your handler fails, Express’s error response still has the receipt.</p></Tab>
  </Tabs>
  <p>In Express, put the paywall on the route itself, as here. <code>app.use(&quot;/report&quot;, …)</code> also matches paths below it, so buyers would pay for <code>/report/typo</code> and then get a 404.</p>
  <Fields title="PaywallOptions">
    <Field name="priceLamports" type="bigint | number | string">The price in lamports. Required, unless you set <code>priceUsdc</code>.</Field>
    <Field name="priceUsdc" type="bigint | number | string">The price in millionths of a USDC. Mainnet only. With both prices, the buyer picks one.</Field>
    <Field name="payTo" type="string">Where the money goes. Required with <code>facilitatorUrl</code>, unless the environment variable <code>PQ402_PAY_TO</code> is set. On Mainnet it has to be an ordinary wallet.</Field>
    <Field name="facilitatorUrl" type="string">The facilitator’s API. Pass <code>PQ402_API_BASE</code> for the hosted one.</Field>
    <Field name="facilitator" type="Facilitator">A facilitator in your own process, from <code>createFacilitator</code>. If you set neither this nor <code>facilitatorUrl</code>, the paywall creates one, so always set one of them.</Field>
    <Field name="networks" type="array">One network, the test network by default. A route can’t combine networks, or test money would buy what others pay real money for. An empty list with <code>exact</code> leaves only the standard offer.</Field>
    <Field name="origin" type="string">Your server’s public origin: only a scheme and a host.</Field>
    <Field name="basePath" type="string">As in the options above.</Field>
    <Field name="description, mimeType" type="string">As in the options above.</Field>
    <Field name="maxTimeoutSeconds" type="number">The time limit in the terms. The default is 60, and 300 on Mainnet.</Field>
    <Field name="exact" type="ExactSeller">Also takes <a href="#standard-x402">standard x402 payments</a>. Off by default.</Field>
    <Field name="rpc" type="EdgenetRpc">The RPC server on the test network that the terms take their blockhash from.</Field>
    <Field name="fetch" type="function">Replaces <code>fetch</code> for calls to the facilitator.</Field>
  </Fields>
  <H3 id="next-paywall">nextPaywall</H3>
  <p><code>nextPaywall</code>, in the main entry, takes the handler first and passes it <code>{'{ settle, requirements }'}</code>. It checks its options when the module loads, so <code>next build</code> fails if a setting is missing. This one offers two Mainnet prices:</p>
  <Block title="app/api/report/route.ts" code={code.bridgeCharge} />
  <H3 id="other-servers">Any other server</H3>
  <p>For a server built on <code>Request</code> and <code>Response</code>, use <code>withPq402Paywall</code>. <code>nextPaywall</code> is the same function under another name.</p>
  <Block title="server.ts" code={more.paywallStandard} />
  <p>To run it on Node.js, install it with <code>{more.standardInstall}</code> and start it with <code>npx tsx server.ts</code>. On Node.js 20, use <code>{more.standardInstallNode20}</code>.</p>
  <p>These two don’t answer <code>OPTIONS</code> themselves. Handle preflight requests before you call them. If your handler throws, the error reaches your server without the receipt, so catch it and answer with a <code>Response</code>.</p>
  <p><code>expressPaywall</code>, also in the main entry, sends what your handler returns: a <code>Response</code>, or a value as JSON. The handler can also answer through <code>res</code> before it returns. It needs <code>express.json()</code> before it. For new Express code, use <code>paywall</code> or <code>pq402Middleware</code>.</p>

  <H2 id="standard-x402">Take standard x402 payments</H2>
  <p>With the <code>exact</code> option, standard x402 clients with an ordinary Solana wallet can pay your route in USDC, also ones that don’t know PQ402. It is off by default, and it needs a release after 0.11.1.</p>
  <Block title="app/api/report/route.ts" code={more.paywallExact} />
  <Note kind="warning" title="Not tested with real money"><p>Standard x402 payments have been tested only on an offline Solana chain. No payment with real money or on devnet has been made with this code yet, and it has had no independent audit. Start with small amounts.</p></Note>
  <Note kind="warning" title="Ordinary Ed25519 payments"><p>A standard payment has no ML-DSA authorization and no PQ402 receipt. Nothing about it is post-quantum. Your handler gets <code>settle</code> with the payer and the transaction, and <code>payment.receipt</code> is null. <code>withPQ402</code> and <code>pq402Middleware</code> don’t take this option, because they promise a receipt.</p></Note>
  <ul>
    <li><strong>The facilitator is your choice.</strong> Use any x402 facilitator that settles <code>exact</code> on Solana, or <a href="/docs/sdk#create-exact-facilitator">run your own</a>. pq402.com settles standard payments only if its <a href="https://pq402.com/api/v1/supported">/supported</a> lists <code>solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp</code>, and this is off by default. You trust the facilitator to say truthfully that a payment settled. The money goes straight to your wallet.</li>
    <li><strong>If your facilitator doesn’t list the network</strong>, the paywall leaves the standard offer out and logs nothing. A route with only that offer then answers 503 <code>facilitator_unreachable</code>.</li>
    <li><strong>Your wallet needs a USDC account already.</strong> A payment doesn’t create one.</li>
    <li><strong>Real and test money stay apart.</strong> Next to PQ402’s own offers, a standard Mainnet offer needs <code>solana-mainnet-bridge</code>, and a devnet offer needs a test network. With <code>networks: []</code>, either works alone.</li>
    <li><strong>To try it without real money</strong>, use <code>NETWORK_SOLANA_DEVNET</code> with <code>networks: []</code>, a facilitator for devnet, and <a href="/docs/sdk#exact-fetch"><code>exactFetch</code></a>. <code>createPq402Fetch</code> and <code>createPq402Tool</code> pay standard sellers only on Mainnet.</li>
    <li><strong>Some payments aren’t supported:</strong> smart wallets, splits, address lookup tables and transactions of version 1. The amount has to be exactly the price.</li>
    <li><strong>Browser wallets can add checks of their own.</strong> The ones that Phantom and Solflare were seen to add are accepted if you use <code>createExactFacilitator</code>. See <a href="https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#guards-that-wallets-add">which ones</a>.</li>
    <li><strong>If the facilitator is down</strong>, the standard offer is left out, and PQ402’s own offers stay. If the facilitator is only slow, the standard offer stays for up to 10 minutes, and a route with other offers waits at most 2 seconds for it. The reverse isn’t true: if PQ402’s facilitator can’t be reached or Mainnet can’t be checked, a route with <code>solana-mainnet-bridge</code> answers 503 <code>mainnet_unavailable</code> and makes no offer, not even the standard one. For sales that don’t depend on it, use a route with <code>networks: []</code>.</li>
    <li><strong>If you change the price, the wallet or the facilitator</strong>, a buyer who signed a payment for the old terms can get a 502. The paywall asks for a new payment only once it knows that the old one wasn’t sent. A buyer who sent nothing yet can load the page again without the payment and gets the new price.</li>
    <li><strong>If a buyer makes many payments at once</strong> and the balance doesn’t cover them all, some get a 503 with <code>other_payments_open</code>. Those were never sent, and the buyer can send the same ones again. The same goes for a payment whose wallet added a check of the balance, until no other payment from that account is open.</li>
    <li><strong>With several server processes</strong>, a facilitator’s lost answer can leave a buyer who paid with a 409. It names the transaction, so you can check it and help.</li>
  </ul>
  <H3 id="standard-only">Only the standard offer</H3>
  <p>Directories and tools that allow only network names like <code>solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp</code>, which follow the CAIP-2 standard, refuse a whole 402 that also lists a PQ402 network. For them, give a route the standard offer alone:</p>
  <Block title="app/api/report/route.ts" code={more.paywallExactOnly} />

  <H2 id="post">Payments arrive by POST</H2>
  <p>A signed payment is about 20 KB as a base64 header, more than Node.js accepts by default. The buyer’s client asks with GET, gets the 402 and then sends the payment as the JSON body of a POST to the same URL.</p>
  <ul>
    <li><strong>Accept both methods.</strong> With only GET, buyers see your price and can’t pay it.</li>
    <li><strong>Take input from the URL.</strong> The payment takes the place of the request’s own body, so put parameters in the path or the query. The query is part of the URL that the receipt names.</li>
    <li><strong>Keep the URL within 2,048 characters.</strong> It counts percent-encoded and with your public origin, so one Chinese character takes nine, and a backslash counts twice. A longer one gets a 414 before any price is shown. The paid answer repeats the URL in its headers, and Node.js reads only 16 KB of them, which your own headers and cookies share.</li>
    <li><strong>Leave the body unread.</strong> In Hono and Express, middleware that reads the raw stream before the paywall causes <code>payment_body_unreadable</code>. JSON parsers are fine. Express accepts payments of up to 100 KB.</li>
    <li><strong>HEAD and OPTIONS don’t charge</strong> in <code>withPQ402</code>, <code>withPaywall</code>, <code>pq402Middleware</code> and <code>paywall</code>.</li>
  </ul>

  <H2 id="cors">Browsers and CORS</H2>
  <p>Put CORS middleware before the paywall. Otherwise preflight requests and 402 answers go out without its headers, and browsers hide the price. Allow <code>PAYMENT-SIGNATURE</code> and <code>Content-Type</code>, and expose <code>PAYMENT-REQUIRED</code>, <code>PAYMENT-RESPONSE</code> and any other headers that the buyer’s code reads, on every answer.</p>
  <ul>
    <li><strong>If <code>PAYMENT-SIGNATURE</code> isn’t allowed</strong>, the browser never sends a standard payment, and the buyer’s code can’t tell that from a lost answer.</li>
    <li><strong>If <code>PAYMENT-RESPONSE</code> isn’t exposed</strong>, a standard payment that went through has the outcome <code>unknown</code>.</li>
    <li><strong><code>nextPaywall</code>, <code>withPq402Paywall</code> and <code>expressPaywall</code> answer a preflight with 402</strong>, which a browser takes as a refusal. Answer <code>OPTIONS</code> before you call them.</li>
  </ul>
  <Block title="server.ts" code={more.paywallCors} />
  <p>Install it with <code>{code.honoInstall}</code> and start it with <code>npx tsx server.ts</code>. Hono 5 needs Node.js 22.12 or later. On Node.js 20, use <code>{code.honoInstallNode20}</code>.</p>

  <H2 id="origin">Behind a proxy</H2>
  <p>The terms and the receipt name the URL that was paid for. By default it comes from the request. Behind a proxy, your server may see <code>http://localhost:3000/report</code> while buyers call <code>https://shop.example/report</code>. Set <code>origin</code> to the public one:</p>
  <ul>
    <li>Give only a scheme and a host, with no path or slash at the end.</li>
    <li>On Mainnet, the buyer’s authorization has to name this exact URL. With a wrong origin, PQ402’s client refuses before it signs, so nobody can pay. A payment from another client is refused with <code>resource_mismatch</code> after the money has moved.</li>
    <li>If the proxy also changes the path, the URL still won’t match. Keep the path the same. If the proxy only takes a prefix off, set <code>basePath</code> to that prefix.</li>
  </ul>
  <H3 id="base-path">Next.js with a basePath</H3>
  <p>If <code>next.config</code> has a <code>basePath</code>, Next.js takes it out of the URL that your route sees. Set the same value in the paywall, and in <a href="/docs/receipt-access"><code>requireReceipt</code></a>. Otherwise the terms name a URL without it. Then PQ402’s client refuses to pay on Mainnet, and access by receipt fails. On the test network the payment works, but its receipt names the wrong URL. The option needs SDK 0.10.2 or later: 0.10.1 throws on it.</p>
  <Block title="app/api/report/route.ts" code={more.paywallBasePath} />

  <H2 id="servers">More than one server</H2>
  <p>With the hosted facilitator you don’t need to do anything. It keeps track of used payments, so one payment buys one request on any of your servers.</p>
  <p>If you run your own facilitator on more than one server, give each the same <code>RedisRestPaymentStore</code>. The default store is in memory, so without a shared one, a payment could be used once on each server. Set Redis to <code>noeviction</code>, because a claim that is evicted lets a payment be used again. If the store can’t be reached, or doesn’t answer within 10 seconds, the payment is refused with <code>payment_store_unavailable</code>. If only the answer to a claim is lost, the facilitator reads the claim back and goes on if it is its own. On Mainnet the money has already moved by then, so the buyer should send the same payment again and not pay twice. If the repeat on Mainnet gets <code>transaction_replayed</code>, the claim had been made, but it came late or couldn’t be read back. The buyer should then get the receipt with <a href="/docs/sdk#recover-receipt"><code>recoverReceipt</code></a> and contact you. The store works with any Redis REST endpoint compatible with Upstash.</p>
  <Block title="app/api/report/route.ts" code={more.paywallOwnFacilitator} />
  <p>Set both seeds. Without them, each process makes new keys, and the receipts of one can’t be checked with the key of another. For Mainnet, <code>createFacilitator</code> also needs a <code>mainnetRpc</code>, and it then requires a <code>store</code>.</p>

  <H2 id="by-hand">Run without a wrapper</H2>
  <p>Without an adapter for your framework, try <a href="#other-servers"><code>withPq402Paywall</code></a> first. It writes the terms, settles the payment and sends the receipt. <code>createPaywall</code> is the same with the handler passed on each call. Your server only has to turn its request into a <code>Request</code>:</p>
  <Tabs label="Paywalls for other Node.js servers">
    <Tab name="Fastify" title="server.ts" code={more.paywallFastify}><p>Install it with <code>{more.fastifyInstall}</code> and start it with <code>npx tsx server.ts</code>. Fastify 5 can return a <code>Response</code>. Keep <code>exposeHeadRoute: false</code>, because this paywall charges for a <code>HEAD</code> request that carries a payment.</p></Tab>
    <Tab name="node:http" title="server.ts" code={more.paywallNode}><p>Install it with <code>{more.standardInstall}</code> and start it with <code>npx tsx server.ts</code>. On Node.js 20, use <code>{more.standardInstallNode20}</code>.</p></Tab>
  </Tabs>
  <p>Set <code>origin</code> to your own address. While you test on your computer, that is <code>http://localhost:3000</code>.</p>
  <H3 id="terms-by-hand">Write the terms yourself</H3>
  <p>If you can’t use the wrapper, answer 402 with your terms as JSON, and send the same JSON in <code>PAYMENT-REQUIRED</code>, encoded with <code>encodeHeaderJson</code>. Buyers can’t pay without the values in <code>extra</code>. The fee payer’s address, key and bump and the receipt key come from the facilitator’s <code>/status</code>, and the blockhash from the network’s RPC server. This one is for the test network:</p>
  <Block title="payment-terms.ts" code={more.paywallTerms} />
  <H3 id="settle-by-hand">Settle the payment yourself</H3>
  <p>PQ402’s clients send a POST with <code>PAYMENT-SIGNATURE: body</code>, and the payment is <code>paymentPayload</code> in its JSON body. A payment of up to 6,000 characters comes in that header instead, and <code>decodeHeaderJson</code> reads it. Pass it to <code>takePayment</code> with the offer from your own terms. This one is for the test network too:</p>
  <Block title="take-payment.ts" code={more.paywallByHand} />
  <p>What to answer depends on <code>result</code>. Only a refusal gets a 402, because a 402 asks the buyer to pay:</p>
  <Fields title="result">
    <Field name="paid">The payment settled, and its receipt names the buyer’s transaction. Serve the content with <code>headers</code>.</Field>
    <Field name="refused">The facilitator said no, or the payment can’t be read. Answer 402 with your terms, and put <code>reason</code> in <code>error</code>. After <code>settlement_failed</code> the payment may still land, so also send <code>transaction</code> in <code>X-PQ402-TRANSACTION</code> if there is one.</Field>
    <Field name="unproven">The facilitator says that the payment settled, but the receipt doesn’t prove it. Don’t serve the content. Answer 502 with the error <code>receipt_not_verified</code>, send <code>X-PQ402-TRANSACTION</code>, and tell the buyer not to pay again.</Field>
    <Field name="unclear">There was no clear answer, so the payment may have settled. Answer 502 with the error <code>facilitator_unreachable</code> and the same header, and tell the buyer to look the transaction up before paying again.</Field>
  </Fields>
  <p>Send all three headers with the content. Without <code>X-PQ402-RECEIPT</code>, <code>pq402 pay</code> reports that the receipt is missing and exits with code 5, although the payment went through.</p>
  <p><code>verifyReceipt</code> trusts only the key of the hosted facilitator by default. With the <a href="/docs/local">simulator</a> or a facilitator of your own, pass the <code>receiptPublicKey</code> from its <code>/status</code> as <code>trustedKeys</code>. Otherwise the payment settles and the result is <code>unproven</code>, with the reason <code>facilitator_key_mismatch</code>. Read that key once when your server starts, not from the answer you are checking. For the simulator, also set <code>network</code> to <code>local-sim</code> and pass the <code>rpcUrl</code> from its <code>/status</code> to <code>EdgenetRpc</code>.</p>
  <Note kind="warning" title="Verify doesn’t take the payment"><p><code>/verify</code> only checks it. If you serve after <code>/verify</code>, you haven’t been paid, and the same payment can be shown to you again.</p></Note>
  <p>The <a href="/docs/api/facilitator">Facilitator API</a> has the format of the terms, the payment and both answers.</p>

  <H2 id="errors">What buyers can get</H2>
  <Table label="Paywall answers" head={['Status', 'error', 'Meaning']} rows={[
    ['402', 'The facilitator’s reason', <>The payment was missing or refused. See <a href="/docs/errors">Errors</a>.</>],
    ['400', <code key="e">invalid_request</code>, 'Express: the address or method is invalid.'],
    ['403', <><code key="e">qavvi_review_required</code>, <code>transaction_digest_required</code>, <code>qavvi_verdict_mismatch</code></>, <>With <code>requireQavvi</code>: the review is missing or doesn’t fit the payment.</>],
    ['413', <code key="e">payment_too_large</code>, 'Express: the body is over 100 KB. The paywall read no payment.'],
    ['414', <code key="e">url_too_long</code>, 'The URL is longer than 2,048 characters. The paywall read no payment.'],
    ['500', <code key="e">handler_failed</code>, 'Your handler threw after the payment settled. /next answers with this, and so do nextPaywall, withPq402Paywall and createPaywall for a standard x402 payment. Hono and Express send their own error page. With /next, Hono and Express, X-PQ402-RECEIPT has the receipt of a PQ402 payment. A standard payment has none, and its transaction is in PAYMENT-RESPONSE.'],
    ['500', <code key="e">payment_body_unreadable</code>, 'Hono and Express: something read the body first. The paywall read no payment.'],
    ['502', <code key="e">facilitator_unreachable</code>, 'The facilitator gave no clear answer, or none in time. A payment may have settled, so the buyer should look it up before paying again. If it was being settled, or was on Mainnet, X-PQ402-TRANSACTION has its ID.'],
    ['502', <code key="e">facilitator_key_mismatch</code>, 'The facilitator names another receipt key than the one you expect. This request took no payment.'],
    ['502', <code key="e">receipt_not_verified</code>, 'The payment was taken, but the facilitator’s answer names another transaction, or its receipt doesn’t prove the payment. The buyer shouldn’t pay again.'],
    ['503', <code key="e">mainnet_unavailable</code>, 'Mainnet can’t be checked now. A payment that was already sent stays valid, so the buyer can send the same one again.'],
  ]} />
  <p><code>facilitator_key_mismatch</code> and the 403 answers come only from the three-line versions. <code>receipt_not_verified</code> can come from all of them, but only the three-line versions check the receipt. If <code>/settle</code>, or <code>/verify</code> on Mainnet, gives no clear answer, every paywall sends <code>facilitator_unreachable</code>. For any other call, only <code>/next</code>, <code>/hono</code> and <code>/express</code> do, and the versions in the main entry throw an error or go on without the facilitator’s status.</p>
  <p>A paywall waits up to 90 seconds for each answer from a remote facilitator. If your host stops requests sooner, the buyer gets the host’s error, without the transaction ID. If you pass your own <code>fetch</code>, it has to respect <code>signal</code>, or there is no limit.</p>
  <p>An error from <code>/settle</code>, or from <code>/verify</code> on Mainnet, isn’t passed to your framework, such as to <code>next(error)</code> in Express. To see it, wrap <code>fetch</code>, or <code>settle</code> and <code>verify</code> of a facilitator in your own process.</p>

  <H2 id="refusals">See why a payment was refused</H2>
  <p>The buyer gets only a code. The facilitator’s <code>errorMessage</code> says more, such as <code>Insufficient funds</code>, and it goes to your server. The hosted facilitator uses fixed messages. Another one may pass on longer text. PQ402 doesn’t log it. To see it, pass a <code>fetch</code> that reads the answer from <code>/settle</code>. Every paywall takes one:</p>
  <Block title="app/api/report/route.ts" code={more.paywallRefusals} />
  <ul>
    <li><strong>Log the answer, never the request.</strong> The request holds the whole signed payment. Take care with the reason too: it comes from the facilitator that you chose, and can name the payer.</li>
    <li><strong>No clear answer means an unknown result.</strong> The sample logs that too. The buyer gets <code>facilitator_unreachable</code>, and the payment may have settled. On Mainnet, log <code>/verify</code> the same way.</li>
    <li><strong>The message is for people.</strong> Its text can change, so don’t decide with it whether a buyer should pay again.</li>
    <li><strong>With a facilitator in your own process</strong>, extend <code>Facilitator</code> and read the result of <code>super.settle</code> in your own <code>settle</code>. Log what it throws too, and throw it again.</li>
    <li><strong><code>pq402 dev</code></strong> prints the reason of every refused payment by itself.</li>
  </ul>

  <H2 id="limits">Limits and pitfalls</H2>
  <ul>
    <li><strong>Small prices on a new address.</strong> On the test network, an address that has never held SOL can’t receive less than 890,880 lamports. A smaller payment is refused with <code>settlement_failed</code>. Set a higher price or fund the address first.</li>
    <li><strong>The payment settles before your handler runs.</strong> Check the input before the paywall, so that nobody pays for a request you can’t serve.</li>
    <li><strong>One payment buys one request.</strong> Sent again, it gets <code>transaction_replayed</code>. If a lost answer would matter, save your result under the transaction ID. To let buyers come back, use <a href="/docs/receipt-access">access by receipt</a>.</li>
    <li><strong>The hosted facilitator has rate limits.</strong> Each paid request makes one <code>/verify</code> and one <code>/settle</code> call from your server’s IP address. The limits are 60 and 30 a minute. Every request to the paywall also reads <code>/status</code>, which allows 60 a minute. Beyond them, buyers get a 402 with <code>rate_limited</code>. For many small calls, use <a href="/docs/sessions">sessions or credits</a>, or run your own facilitator.</li>
    <li><strong>Cloudflare Workers’ free plan allows 10 ms of CPU time per request.</strong> The three-line versions check the receipt after the payment has settled. In our local tests with Node.js, the first paid request in a new process used more than 10 ms, and later ones usually less. Cloudflare tolerates an occasional overrun, but stops a Worker that keeps going over. The buyer could then have paid without getting an answer. Workers Paid allows 30 seconds by default. See <a href="https://developers.cloudflare.com/workers/platform/limits/">Cloudflare’s limits</a>.</li>
  </ul>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/receipt-access" title="Let buyers come back">Open a route to anyone who has paid before.</Card>
    <Card href="/docs/local" title="Test offline">Run your paywall against a simulated ledger.</Card>
    <Card href="/docs/bridge" title="Take SOL and USDC">Understand how Mainnet payments settle.</Card>
    <Card href="/docs/agents" title="Pay from an agent">Give a model one tool that pays for your API.</Card>
  </Cards>
</>;
