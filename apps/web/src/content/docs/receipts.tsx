import { Block, Card, Cards, Field, Fields, H2, H3, Note, Tab, Table, Tabs } from '@/components/docs/kit';
import * as sample from '@/content/docs/samples/agents';
import { CRATE } from '@/content/site-map';
import * as code from '@/content/snippets';

export default <>
  <p>Every settled PQ402 payment gets a receipt signed with ML-DSA-65. <a href="/docs/paywalls#standard-x402">Standard x402 payments</a> don’t. Anyone can check a receipt offline, in your code, in a terminal or in the <a href="/verify">Receipt Verifier</a>. A valid receipt shows that the facilitator saw this payment confirmed.</p>
  <Tabs label="Language" sync="lang">
    <Tab name="TypeScript" title="receipt.ts" code={sample.receiptCheck}><p>This accepts a receipt from the <a href="/docs/quickstart">demo payment</a>. For your own sales, use the <a href="#requirements">seller’s version</a>. <code>verifyReceipt</code> has PQ402’s published key built in and needs SDK 0.8.0 or later. It takes untrusted input and throws only if your options are wrong.</p></Tab>
    <Tab name="Rust" title="src/lib.rs" code={sample.receiptRust}>
      <Block title="Cargo.toml" lang="text" code={sample.receiptCargo} />
      <p><a href={CRATE}>pq402-wire</a> checks the bytes, the hash and the signature. You build the signed bytes from the receipt’s fields and pass the key yourself. It needs Rust 1.88 or later. Leave serde_json’s <code>preserve_order</code> feature off, because the keys have to be sorted. The crate also verifies PQ402 transactions. Use the TypeScript SDK to sign and pay.</p>
    </Tab>
    <Tab name="Command line" title="Terminal" lang="bash" code={sample.receiptCli}><p>The exit code is 0 for a valid receipt from the trusted key, 1 if it is invalid or something doesn’t match, 2 for wrong usage, and 3 for a valid signature by an unknown signer.</p></Tab>
  </Tabs>
  <p>In your browser, paste a receipt into the <a href="/verify">Receipt Verifier</a> or open its file. Once the page has loaded, both are checked without a request. You can also paste a pq402.com receipt link or a transaction ID, which the page looks up first.</p>

  <H2 id="key">Pin the key</H2>
  <p>A receipt carries its own public key, so a valid signature alone only shows that somebody signed it. Anyone can sign a receipt with their own key. Always compare the signer with a key you already trust.</p>
  <ul>
    <li><strong>For pq402.com,</strong> <code>verifyReceipt</code>, <code>pq402 verify</code> and the Receipt Verifier have the published key built in. Its BLAKE3 fingerprint is <code>HOSTED_RECEIPT_KEY</code> in the SDK.</li>
    <li><strong>For your own facilitator,</strong> pass its key as <code>trustedKeys</code>, or with <code>--key</code>. A facilitator publishes it as <code>receiptPublicKey</code> in <code>/status</code>. Read it once and save it in your settings.</li>
  </ul>
  <p>If you read the key from the live service, you trust HTTPS and pq402.com at that moment:</p>
  <Block title="receipt-live-key.ts" code={code.verifyReceipt} />
  <Note kind="warning" title="Always pass a key to verifyDeliveryReceipt"><p>This lower-level function accepts any signer if you leave the key out. It then shows only that the receipt matches the key inside it. Prefer <code>verifyReceipt</code>.</p></Note>

  <H2 id="requirements">Require what was paid</H2>
  <p>A genuine receipt can be for another seller, another amount or test SOL. Tell the verifier what you expect. The <code>pq402 verify</code> command has an option for each.</p>
  <p>If you sell, always require your own address with <code>payTo</code>. The URL doesn’t show that you were paid, because the buyer chooses it. Somebody can pay their own address, name your URL and get a genuine receipt.</p>
  <Block title="sale.ts" code={sample.receiptSale} />
  <Fields>
    <Field name="payTo" type="string">This address was paid. With a split payment, the amounts below count only its share. <code>--pay-to</code></Field>
    <Field name="minAmount, amount" type="bigint | number | string">At least, or exactly, this much in the asset’s smallest unit. <code>--min-amount</code>, <code>--amount</code></Field>
    <Field name="network, asset" type="string"><code>solana-edgenet-pq</code> or <code>solana-mainnet-bridge</code>, and <code>SOL</code> or <code>USDC</code>. Without a network, a payment in test SOL can pass. <code>--network</code>, <code>--asset</code></Field>
    <Field name="resource" type="string | string[]">The exact URL that was paid for. Set <code>payTo</code> and an amount too, because whoever paid chose the URL. <code>--resource</code></Field>
    <Field name="order, checkoutId" type="string">A checkout’s order or ID. An order digest and an ID also need <code>payTo</code> and an amount. The ID needs the order next to the receipt. <code>--order</code>, <code>--checkout</code></Field>
    <Field name="maxAgeSeconds" type="number">Settled at most this long ago. <code>--max-age</code></Field>
    <Field name="trustedKeys" type="string | Uint8Array | array">Who may have signed, as keys or fingerprints. Replaces PQ402’s key. <code>--key</code></Field>
  </Fields>
  <p>An option that is <code>undefined</code> throws, so a missing setting can’t switch a check off. A refused receipt has a <code>reason</code>, such as <code>pay_to_mismatch</code>. See <a href="/docs/errors">Errors</a>.</p>

  <H2 id="fields">What a receipt contains</H2>
  <Block title="receipt.json" code={sample.receiptJson} />
  <Fields title="Signed fields">
    <Field name="mode, network" type="string">Where the payment settled. <code>local-sim</code> means a <a href="/docs/local">simulated payment</a>.</Field>
    <Field name="transaction" type="string">The BLAKE3 transaction ID on the test network, or the transaction’s signature on Mainnet.</Field>
    <Field name="payer, payTo" type="string">Who paid and who was paid. With a split, <code>payTo</code> is the first recipient.</Field>
    <Field name="amount, asset" type="string">The amount in the asset’s smallest unit, and <code>SOL</code> or <code>USDC</code>. On the test network it is the price, and on Mainnet what the transfer sent. With a split, the total.</Field>
    <Field name="resource" type="string">The URL that was paid for.</Field>
    <Field name="settledAt" type="string">When the facilitator recorded the payment, in UTC.</Field>
  </Fields>
  <Fields title="Only on some receipts">
    <Field name="splits" type="object[]">Every recipient, with their share.</Field>
    <Field name="order" type="string">The digest of the checkout order that was paid for. With the order document, it proves each line.</Field>
    <Field name="authorizationHash" type="string">Mainnet Bridge Mode: the hash of the buyer’s ML-DSA-65 authorization.</Field>
    <Field name="transactionDigest, messageSha256, messageBlake3" type="string">Mainnet Bridge Mode: digests of the exact transaction, if the authorization names it.</Field>
    <Field name="qavviCapsuleReview, qavviVerdict" type="string, object">What an <a href="/docs/review">optional review</a> said, as the payer’s client reported it. PQ402 doesn’t check Qavvi’s own signature.</Field>
  </Fields>
  <p><code>signature</code> covers a fixed prefix and the fields as JSON, with sorted keys and no spaces. <code>hash</code> is BLAKE3 of the same bytes and serves as the receipt’s ID. The <a href="https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#the-receipt">protocol document</a> defines both exactly.</p>

  <H2 id="proves">What a receipt proves</H2>
  <Table label="What a receipt proves" head={['Question', 'Answer']} rows={[
    ['Did this facilitator see the payment confirmed?', 'Yes, if the key is the one you trust'],
    ['Was the receipt changed afterwards?', 'No. Any change breaks the signature'],
    ['Did the seller deliver?', 'Not covered'],
    ['How much was sent?', 'On Mainnet, exactly the amount. On the test network, at least the amount: it is the price, and a payer may send more'],
    ['Was it for this URL?', 'On the test network, only by the word of whoever settled the payment'],
    ['Is the person who shows it the payer?', 'Not covered. Receipts are public'],
  ]} />
  <Note kind="warning" title="A receipt isn’t a login"><p>Anyone can copy a receipt. To let a buyer back in, ask for a proof signed with the key that paid. <a href="/docs/receipt-access">Access by receipt</a> does this.</p></Note>
  <H3 id="mainnet">Receipts for Mainnet payments</H3>
  <p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. The receipt can’t be forged later, even by someone who can break Ed25519, but it doesn’t make the wallets quantum-safe. Bridge Mode is in beta and hasn’t been independently audited.</p>
  <H3 id="edgenet">After the test network resets</H3>
  <p>The test network is temporary, and transactions disappear when Solana resets or ends it. A receipt can still be verified afterwards, but its transaction can’t be looked up.</p>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/verify" title="Receipt Verifier">Check a receipt in your browser.</Card>
    <Card href="/docs/receipt-access" title="Access by receipt">Let a buyer return to what they paid for.</Card>
    <Card href="/docs/webhooks" title="Webhooks">Get each receipt on your server when a payment settles.</Card>
    <Card href="/docs/cli" title="Command line">Every option of pq402 verify.</Card>
  </Cards>
</>;
