import { Block, Card, Cards, Field, Fields, H2, H3, Note, Table, Tab, Tabs } from '@/components/docs/kit';
import * as code from '@/content/snippets';
import * as more from './samples/accept';

export default <>
  <p>PQ402 Pay gives you a hosted page that takes a payment and a signed webhook that tells your server about it. People and AI agents pay the same URL. The money goes from the buyer’s wallet to yours in one transaction. PQ402 never holds it and charges no protocol fee in beta.</p>
  <Table label="Links and sessions compared" head={['', 'Checkout link', 'Checkout session']} rows={[
    ['Use it for', 'A product, a donation or an invoice you share', 'One order in your shop or app'],
    ['Payments', 'Any number', 'One'],
    ['Ends', 'When you pause it', 'After 30 minutes, or the time you set'],
    ['ID', <code key="l">pl_…</code>, <code key="s">cs_…</code>],
    ['Create it', <>In the browser at <a href="/pay">Checkout Links</a>, or in code</>, 'In code, on your server'],
  ]} />

  <H2 id="links">Create a link</H2>
  <p>You can make a link <a href="/pay">in your browser</a> without code. In code, one call returns the URL to share. You don’t have to sign up: your first link makes a merchant account and returns its <a href="#merchant-token">token</a>.</p>
  <Block title="create-link.mts" code={code.sellLink} />
  <p>The buyer opens the URL, checks the order and pays. On the test network the page can make a wallet with test SOL, which has no value. On Mainnet it takes SOL or USDC.</p>

  <H2 id="sessions">Create a session for one order</H2>
  <p>A session takes one payment. Create it on your server when the buyer is ready to pay, then send them to <code>url</code>.</p>
  <Block title="checkout.ts" code={code.sellSession} />
  <Note kind="warning" title="Set the price on your server"><p>Read the price from your own database. Never take it from the buyer’s browser, and never send the merchant token to one.</p></Note>
  <H3 id="order-id">One order, one payment</H3>
  <p>With an <code>orderId</code>, PQ402 keeps an order from being paid twice across sessions in your account:</p>
  <ul>
    <li>A new session for the same unpaid order replaces the old one. The old page answers <code>checkout_replaced</code>.</li>
    <li>While a payment for the order is on its way, a new session is refused with <code>order_processing</code>.</li>
    <li>Once the order is paid, a new session is refused with <code>order_already_paid</code>.</li>
  </ul>
  <p>If two payments for one order land anyway, both get a receipt. The webhook and the dashboard mark the second one <code>duplicate: true</code>. Don’t deliver for it, and send the money back.</p>
  <H3 id="idempotency">Safe retries</H3>
  <p>Pass an <code>idempotencyKey</code> of 1 to 128 visible ASCII characters. For 24 hours, the same key and the same input return the same session, so a request that timed out can be sent again. The same key with different input is refused with <code>idempotency_key_reused</code>. The key also returns a session that has expired since. Use a new key for each new attempt to pay, and repeat a key only when a request got no answer. The key needs a merchant token, and it works only for sessions.</p>
  <H3 id="expiry">Expiry and status</H3>
  <p>A session expires after 30 minutes. Set <code>expiresInSeconds</code> to anything from 300 to 86,400, which is 5 minutes to 24 hours. Separately, a price quoted to a buyer is good for 15 minutes. After that, the client asks for the terms again.</p>
  <Fields title="Session status">
    <Field name="open">It can be paid.</Field>
    <Field name="processing">A payment was sent and its outcome isn’t known yet.</Field>
    <Field name="paid">It is paid, and <code>receiptId</code> names the receipt.</Field>
    <Field name="expired">Nobody paid in time.</Field>
    <Field name="replaced">A newer session for the same order took its place.</Field>
  </Fields>
  <p><code>getCheckout(idOrUrl)</code> reads the status and everything else that is public. It never returns promo codes, the webhook URL, the order ID or buyer details.</p>

  <H2 id="options">Checkout options</H2>
  <p>Links and sessions share most of their fields. An unknown field is refused.</p>
  <Fields title="The offer">
    <Field name="mode" type="string" required><code>product</code>, <code>invoice</code> or <code>agent-credits</code>. An invoice needs an <code>invoiceNumber</code>. <a href="/docs/sessions#credits">Agent credits</a> sell prepaid calls to your own API and run only on the test network.</Field>
    <Field name="merchantName" type="string" required>Up to 60 characters. PQ402 doesn’t check who you are.</Field>
    <Field name="title" type="string" required>Up to 80 characters.</Field>
    <Field name="description" type="string">Up to 280 characters.</Field>
    <Field name="lineItems" type="array" required>
      1 to 20 lines. The subtotal can be at most 1,000,000 SOL or 1,000,000,000 USDC.
      <Fields>
        <Field name="description" type="string" required>Up to 100 characters.</Field>
        <Field name="quantity" type="number" required>A whole number from 1 to 1,000,000.</Field>
        <Field name="unitAmount" type="string" required>The price of one in the smallest unit, as a string: lamports for SOL, millionths for USDC. <code>&quot;2000000&quot;</code> is 0.002 SOL or 2 USDC.</Field>
      </Fields>
    </Field>
    <Field name="invoiceNumber" type="string">Up to 40 characters. Only for <code>invoice</code>, and required there.</Field>
    <Field name="promoCodes" type="array">Up to 20 <a href="#promo-codes">promo codes</a>.</Field>
    <Field name="creditLifetimeSeconds" type="number">Only for <code>agent-credits</code>. From one hour to 365 days. The default is 30 days.</Field>
  </Fields>
  <Fields title="The payment">
    <Field name="network" type="string" required><code>solana-edgenet-pq</code> for test SOL, or <code>solana-mainnet-bridge</code> for real money.</Field>
    <Field name="asset" type="string" required><code>SOL</code> or <code>USDC</code>. USDC works only on Mainnet.</Field>
    <Field name="payTo" type="string" required>Your wallet. On Mainnet it has to be an ordinary wallet. For USDC, it needs a USDC account that can already receive money.</Field>
    <Field name="splits" type="array">Two or three recipients. See <a href="#splits">Splits</a>.</Field>
    <Field name="requireQavviCapsule" type="boolean">Mainnet only. The payer’s authorization has to name a review made with the <a href="/docs/review">optional integration with @qavvi/capsules</a>. SDK versions before 0.8.0 can’t pay such a checkout, and neither can a buyer who scans the QR code.</Field>
  </Fields>
  <Fields title="The buyer and what happens next">
    <Field name="customerFields" type="object">Asks for <code>email</code>, <code>reference</code> or both. Each is <code>&quot;optional&quot;</code> or <code>&quot;required&quot;</code>.</Field>
    <Field name="fulfillment" type="object">What a payment opens for the buyer. See <a href="#delivery">Deliver instantly</a>.</Field>
    <Field name="webhookUrl" type="string">Where the signed <a href="/docs/webhooks">webhook</a> goes.</Field>
    <Field name="redirectUrl" type="string">Links only. The page to open after payment.</Field>
    <Field name="successUrl" type="string">Sessions only. The page to open after payment.</Field>
    <Field name="cancelUrl" type="string">Sessions only. The checkout’s way back to your site.</Field>
    <Field name="orderId" type="string">Sessions only. Your own order ID, up to 100 characters. It is private: only the merchant token and the webhook show it.</Field>
    <Field name="expiresInSeconds" type="number">Sessions only. From 300 to 86,400. The default is 1,800.</Field>
  </Fields>
  <p>Every URL has to be HTTPS on a public host and port 443, with no user name or password, and up to 500 characters. After a payment the hosted page counts down 8 seconds and opens your page. In an <a href="/docs/embed">embedded checkout</a>, or when the payment opened something for the buyer, it shows a link instead.</p>
  <Note kind="warning" title="A redirect isn’t proof of payment"><p>Anyone can open your success page. Deliver when your server has the signed webhook or has verified the receipt.</p></Note>
  <p>Apart from pausing a link and replacing what a payment opens, nothing about a checkout can change after you create it. To change a price or a recipient, create a new one.</p>

  <H2 id="splits">Splits</H2>
  <p>Divide each payment between two or three wallets. All of them are paid in one transaction, or none is. The link below also has promo codes, buyer details, instant delivery, a webhook and a page to open after payment.</p>
  <Block title="split-link.mts" code={more.linkOptions} />
  <ul>
    <li>Shares are basis points that add up to 10,000. 100 basis points is 1%.</li>
    <li>The first recipient has to be <code>payTo</code>, and every recipient has to be a different wallet.</li>
    <li>Each share is rounded down, and the first recipient gets what is left over.</li>
    <li>A share can’t be zero, even with your largest promo code.</li>
    <li>A wallet that doesn’t exist on-chain yet has to get at least 890,880 lamports from its first payment. If a share is below that, you get <code>share_too_small</code>.</li>
  </ul>

  <H2 id="promo-codes">Promo codes</H2>
  <p>Each code takes exactly one of <code>percentBps</code>, from 1 to 9,999, and <code>amountOff</code>, in the smallest unit. Codes have 3 to 32 letters, digits, hyphens or underscores, start with a letter or digit, and capitals don’t matter. A checkout can’t become free, and discounts are rounded down.</p>
  <p>The public page shows only that the checkout accepts codes. The receipt’s order has the subtotal, the discount and the total. Agent credits don’t take promo codes.</p>

  <H2 id="customer-details">Buyer details</H2>
  <p>You get the email address and reference in the webhook and in your dashboard. The public receipt has neither. It holds a salted hash. With the details and the salt you can show later what it stands for, and so can the buyer if the checkout has no <code>orderId</code>. If it has one, the hash covers the order ID too. PQ402 deletes the details and the salt 90 days after the payment, so copy both.</p>

  <H2 id="delivery">Deliver instantly</H2>
  <p>Add <code>fulfillment</code>, and the buyer gets a link, an invite, a license key or a text as soon as the payment settles. You don’t need a server for this.</p>
  <Fields>
    <Field name="kind" type="string" required><code>url</code> or <code>invite</code> for an HTTPS address, <code>license</code> for one line, <code>text</code> for several.</Field>
    <Field name="value" type="string" required>The secret. Up to 2,048 characters for an address and 4,000 for the others.</Field>
    <Field name="label" type="string">Up to 80 characters. It is public: the checkout shows it before anyone pays.</Field>
  </Fields>
  <p>PQ402 stores the value with AES-256-GCM. After payment, it is encrypted to an ML-KEM-768 key that the buyer made before paying, and only that key opens it. The API never returns the plain value, not even to you.</p>
  <ul>
    <li>Every buyer of a link gets the same value. For unique license keys, use sessions or deliver from your webhook.</li>
    <li>You can replace or remove the value later. Buyers who have paid keep theirs, and so does an order priced up to 15 minutes before the change.</li>
    <li>You can’t add <code>fulfillment</code> to a checkout that was created without it, or put it back after you removed it. Create a new checkout instead.</li>
    <li>If a buyer loses their key, only you can help them. PQ402 can’t open the value for them.</li>
  </ul>
  <Block title="replace.mts" code={more.replaceFulfillment} />

  <H2 id="pay">Pay a checkout in code</H2>
  <p>An agent or a script pays the same URL. The SDK checks the price, the order and the recipients before it signs, and verifies the receipt afterwards.</p>
  <Tabs label="Pay a checkout">
    <Tab name="Test network" title="buy.mts" code={code.buyCheckout}><p>Without a <code>signer</code>, the SDK makes a temporary wallet and funds it with test SOL. It refuses to pay more than 10,000,000 lamports (0.01 SOL) unless you set <code>maxLamports</code>.</p></Tab>
    <Tab name="Mainnet" title="buy-mainnet.mts" code={more.buyMainnet}><p>This spends real money. There is no default limit: without <code>maxUsdc</code> or <code>maxLamports</code> for the asset, the SDK refuses to pay. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</p></Tab>
  </Tabs>
  <ul>
    <li><strong>Lost answers.</strong> The SDK sends the identical payment again, so the order is paid once. If the outcome is still unclear, it throws a <code>CheckoutError</code> whose <code>paid</code> is <code>&quot;unknown&quot;</code>. Look up its <code>payment.transaction</code> before you pay again.</li>
    <li><strong>Instant delivery.</strong> <code>fulfillment</code> has the decrypted value and <code>unlockKey</code> opens it again with <code>getFulfillment</code>. Keep the key secret and save it. The value is the seller’s own text, so treat it as untrusted.</li>
    <li><strong>Crashes.</strong> <code>onSigned</code> runs with the signed payment before it is sent. Save what it gives you.</li>
    <li><strong>Promo codes and details.</strong> Pass <code>promoCode</code> and <code>customer</code>.</li>
  </ul>
  <p>For the HTTP requests behind this, see the <a href="/docs/api/pay">PQ402 Pay API</a>.</p>

  <H2 id="merchant-token">The merchant token</H2>
  <p>Your first link or session makes a merchant account and returns its <code>merchantToken</code>. It starts with <code>pqm_</code> and is shown once. PQ402 stores only its hash and can’t recover it. Pass the token to later calls, so that every checkout ends up in the same account.</p>
  <ul>
    <li><strong>It can</strong> read your payments and buyer details, create checkouts, pause links, replace what a payment opens, and send webhooks again.</li>
    <li><strong>It can’t</strong> move money or change where a checkout pays.</li>
  </ul>
  <p>Keep it on your server, and send it only in the <code>Authorization: Bearer</code> header, never in a URL.</p>
  <Block title="Pause a link" lang="bash" code={more.pauseLink} />
  <p>Send <code>&quot;active&quot;</code> to resume it. A paused link answers <code>link_paused</code>.</p>

  <H2 id="dashboard">The dashboard</H2>
  <p>Open the <a href="/pay/dashboard">Dashboard</a> with your merchant token to see links, sessions, payments and webhook deliveries. You can pause a link, send a webhook again and export CSV or JSON with the ML-DSA-65 proof of each payment.</p>
  <p>Without a token, anyone can enter a wallet address and see the checkout payments it received, with amount, payer and transaction, and the links that pay it. A split payment is listed only under its first recipient. Payments for invoices are listed too, but not the invoice itself, order IDs or buyer details. Anyone can create a link that pays any wallet, so a link in that view isn’t necessarily the owner’s.</p>

  <H2 id="receipts">Receipts and refunds</H2>
  <p>Every payment gets a receipt signed with ML-DSA-65. It names the hash of the exact order, so it proves each line, the total and the recipients. Its page, <code>/receipt/&lt;id&gt;</code>, is public and permanent. It doesn’t prove that the seller delivered, or who the seller is.</p>
  <p><strong>Payments are final.</strong> PQ402 can’t reverse or refund one. To refund a buyer, send the money back from your own wallet to the receipt’s <code>payer</code>.</p>

  <H2 id="limits">Limits</H2>
  <ul>
    <li>An account can have 1,000 links. Use sessions for single orders.</li>
    <li>You can create 600 checkouts an hour, and 20 new merchant accounts an hour from one address. Past that, you get <code>creation_limit</code> with <code>retryAfterSeconds</code>.</li>
    <li>After 20 wrong promo codes in an hour, an address can’t use codes on that checkout until the hour is over. It gets <code>rate_limited</code>, and can still pay without a code.</li>
    <li>A link that nobody has paid is deleted after 365 days without use. An unpaid session is deleted after 30 days. Receipts are kept.</li>
  </ul>
  <Note kind="warning" title="Real money"><p>PQ402 is in beta and hasn’t been independently audited. Start on the test network, then follow the <a href="/docs/go-live">go-live checklist</a>. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</p></Note>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/webhooks" title="Deliver orders">Verify the signed event and deliver each order once.</Card>
    <Card href="/docs/embed" title="Embed the checkout">Open it in a dialog on your own site.</Card>
    <Card href="/docs/bridge" title="Take SOL and USDC">See how Mainnet Bridge Mode settles.</Card>
    <Card href="/docs/api/pay" title="Read the API">Every PQ402 Pay endpoint, with its fields and errors.</Card>
  </Cards>
</>;
