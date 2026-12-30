import { Block, Card, Cards, H2, Note, Step, Steps, Tab, Table, Tabs } from '@/components/docs/kit';
import * as code from '@/content/snippets';
import * as samples from './samples/concepts';

export default <>
  <p>Work through this page before you accept real SOL or USDC. It takes you from a setup that works on the test network to a first small payment on Mainnet.</p>
  <Note kind="warning" title="Real money, beta software"><p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. PQ402 is in beta and hasn’t had an independent audit. Payments are final and PQ402 can’t reverse them, so start with small amounts.</p></Note>

  <H2 id="preflight">Run a preflight check</H2>
  <p>This script checks your wallet, its USDC account and the facilitator. It sends no payment. Set <code>PAY_TO</code> to your wallet and <code>MAINNET_RPC_URL</code> to your own Mainnet RPC server. Leave out the account check if you only take SOL.</p>
  <Block title="preflight.mts" code={samples.preflight} />

  <H2 id="test-first">1. Finish on the test network</H2>
  <ul>
    <li>Pay your own checkout or route on <a href="/docs/networks#edgenet">the test network</a>, not only in the simulator. The simulator has no minimum amounts and no waiting time. The test network is temporary. If it isn’t running, test a route in the <a href="/docs/local">local simulator</a> and make your first Mainnet payment a very small one.</li>
    <li>Send the same payment twice. A paywall has to refuse the second one with <code>transaction_replayed</code>. A checkout answers with the same receipt and charges nothing.</li>
    <li>Make your handler fail after a payment, and decide what the buyer sees. The payment stands, because the paywall settles before your code runs.</li>
    <li>If you use webhooks, send a test event after you create a link in <a href="/pay">Checkout Links</a>. Then give your handler the same payment event twice, and check that it delivers once.</li>
  </ul>

  <H2 id="wallet">2. Set up the receiving wallet</H2>
  <ul>
    <li><strong>Use an ordinary Mainnet wallet that you control.</strong> Money sent to an ML-DSA-44 address can’t be spent on Mainnet, so PQ402 refuses one as <code>payTo</code>.</li>
    <li><strong>For USDC, create its USDC account first.</strong> Sending the wallet any amount of USDC does that.</li>
    <li><strong>For SOL, make sure the account exists.</strong> A new account’s first payment has to cover Solana’s minimum balance.</li>
    <li><strong>Check the address twice.</strong> The money goes straight there, and nobody can redirect it later. A checkout’s recipient can’t be changed after it is created.</li>
    <li><strong>Protect its key.</strong> The receiving wallet uses Ed25519, like every Mainnet wallet. Your server needs only the address, never the key.</li>
  </ul>

  <H2 id="switch">3. Switch to Mainnet</H2>
  <Tabs label="Mainnet setup">
    <Tab name="Checkout link" title="create-link.mts" code={samples.mainnetLink} />
    <Tab name="API paywall" title="app/api/report/route.ts" code={code.bridgeCharge} />
  </Tabs>
  <ul>
    <li><strong>Check the units.</strong> SOL prices are in lamports: 1 SOL is 1,000,000,000. USDC prices are in millionths: 1 USDC is 1,000,000.</li>
    <li><strong>Remove test settings.</strong> Set <code>networks</code> to <code>solana-mainnet-bridge</code>, and <code>facilitatorUrl</code> to a facilitator that uses HTTPS.</li>
    <li><strong>Keep test and real routes apart.</strong> One paywall takes one network.</li>
    <li><strong>Set <code>origin</code> behind a proxy.</strong> The buyer signs the exact URL. If your server sees another address than the buyer, PQ402’s client refuses to pay. Another client’s payment is refused with <code>resource_mismatch</code> after the money has moved.</li>
    <li><strong>Export GET and POST.</strong> GET returns the price, and POST carries the payment.</li>
  </ul>

  <H2 id="delivery">4. Deliver each order once</H2>
  <ul>
    <li><strong>Deliver from your server.</strong> Use the signed webhook, or your paywall’s handler. A browser can forge the embed’s success event.</li>
    <li><strong>Verify the webhook’s signature</strong> with the key you saved in your settings, not with one that comes in the request.</li>
    <li><strong>Match the checkout ID to your own records.</strong> Anyone can create a checkout that names your webhook URL and any order ID.</li>
    <li><strong>Handle repeats.</strong> The same event can arrive again with the same ID. If <code>duplicate</code> is <code>true</code>, don’t deliver. Send that payment back.</li>
    <li><strong>Watch for missed webhooks.</strong> PQ402 sends each event once. If a delivery failed, resend it from the <a href="/pay/dashboard">Dashboard</a>. If a session got no event at all, <a href="/docs/webhooks#no-event">read its status</a>.</li>
  </ul>
  <p>See <a href="/docs/webhooks">Webhooks</a> for the code.</p>

  <H2 id="secrets">5. Protect your secrets</H2>
  <ul>
    <li>Keep the merchant token on your server. It can read payments and customer details, pause links and replace what a checkout delivers. It can’t move money or change the recipient.</li>
    <li>Save PQ402’s receipt key in your settings and compare it, instead of accepting any key. <code>verifyReceipt</code> has the hosted key built in.</li>
    <li>If you also pay on Mainnet, use a wallet that holds only what you are willing to spend. Set <code>maxLamports</code> and <code>maxUsdc</code>, and save the ML-DSA-65 authorization key.</li>
    <li>Never log seeds, keys, tokens or RPC URLs that contain a key.</li>
  </ul>

  <H2 id="capacity">6. Plan for load and downtime</H2>
  <p>A paywall calls the facilitator from your server, so your server’s IP address counts against these limits. Each request to the paywall reads <code>/status</code>, and each paid one also uses <code>/verify</code> and <code>/settle</code>. <a href="/docs/checkout">Checkout links</a> settle on pq402.com, so your server doesn’t make these calls. Limits are counted on each PQ402 server.</p>
  <Table label="Limits of the hosted facilitator" head={['Request', 'Limit a minute']} rows={[
    [<code key="g">GET /status</code>, '60 for each IP address. Cached for 10 seconds'],
    [<code key="v">POST /verify</code>, '60 for each IP address'],
    [<code key="s">POST /settle</code>, '30 for each IP address'],
    ['Bridge Mode checks through both', '120 for everyone together'],
  ]} />
  <ul>
    <li><strong>A 429 answer</strong> says when to retry. A Mainnet payment that was refused with <code>rate_limited</code> is still good.</li>
    <li><strong>If Mainnet can’t be checked,</strong> your paywall answers 503 with <code>mainnet_unavailable</code> and asks nobody for money. Buyers who already paid can send the same payment again within 24 hours.</li>
    <li><strong>Several servers</strong> that check <a href="/docs/receipt-access">access by receipt</a> need a shared <code>nonceStore</code>, such as <code>RedisRestPaymentStore</code>.</li>
    <li><strong>For your own facilitator,</strong> pass a <code>mainnetRpc</code> you trust and a <code>store</code> that survives a restart. Share the store between servers, or one payment could be used on each.</li>
  </ul>

  <H2 id="support">7. Prepare for support</H2>
  <ul>
    <li><strong>Refunds.</strong> You send the money back from your own wallet. Write down your refund policy where buyers see it.</li>
    <li><strong>Records.</strong> Save the receipt with each order. Its transaction ID is the Mainnet signature.</li>
    <li><strong>Interrupted payments.</strong> A buyer who paid and got no answer shouldn’t pay again. Point them to <a href="/docs/bridge#recover">recovering a payment</a>.</li>
    <li><strong>Customer details.</strong> PQ402 deletes them 90 days after the payment. The Dashboard’s exports include them, so treat those files as private.</li>
  </ul>

  <H2 id="first-payment">8. Make the first payment yourself</H2>
  <Steps>
    <Step title="Pay a small price"><p>Set a small price and pay it from a second wallet. Mainnet typically finalizes a transfer in 10 to 30 seconds, but that isn’t a promise.</p></Step>
    <Step title="Check the money"><p>Look up the transaction in a Solana explorer, and check that the money is in your wallet.</p></Step>
    <Step title="Check the receipt"><p>Paste it into the <a href="/verify">Receipt Verifier</a>.</p></Step>
    <Step title="Check the delivery"><p>Confirm that your server delivered once. Then set the real price on your paywall. A checkout’s price can’t change, so create a new link and pause the test one.</p></Step>
  </Steps>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/bridge" title="Mainnet Bridge Mode">Read how a real payment settles, and its limits.</Card>
    <Card href="/docs/webhooks" title="Webhooks">Verify events and deliver each order once.</Card>
    <Card href="/docs/errors" title="Errors">Find the cause of a refused payment.</Card>
    <Card href="/status" title="Service status">See whether settlement is available now.</Card>
  </Cards>
</>;
