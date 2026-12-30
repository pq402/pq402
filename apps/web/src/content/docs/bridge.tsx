import { Block, Card, Cards, Field, Fields, H2, H3, Note, Step, Steps, Table } from '@/components/docs/kit';
import * as code from '@/content/snippets';
import * as samples from './samples/concepts';

const payload = `{
  "mode": "solana-mainnet-bridge",
  "transaction": "<base58 signature of the Mainnet transaction>",
  "authorization": {
    "fields": {
      "network": "solana-mainnet-bridge",
      "payerPublicKey": "<base64, 1,952 bytes>",
      "payTo": "<seller’s Mainnet wallet>",
      "amount": "250000",
      "asset": "USDC",
      "resource": "https://example.com/report",
      "nonce": "<base64, 16 random bytes>",
      "expiresAt": "2026-12-24T22:00:00.000Z"
    },
    "signature": "<base64, 3,309 bytes>",
    "publicKey": "<base64, the same key>",
    "hash": "<64 hex characters>"
  }
}`;

export default <>
  <p>Accept SOL or USDC on Mainnet with the same HTTP 402 flow and signed receipts as on the test network. Needs SDK 0.5.0 or later.</p>
  <Note title="What is post-quantum here"><p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. Bridge Mode doesn’t make a Mainnet wallet or transfer quantum-safe. Once Mainnet accepts ML-DSA-44 transactions, a native payment can replace the Ed25519 transfer.</p></Note>
  <Note kind="warning" title="Payments are final"><p>Start with small amounts. Bridge Mode is beta software and hasn’t had an independent audit.</p></Note>

  <H2 id="charge">Charge on Mainnet</H2>
  <p>Set <code>networks</code> to <code>solana-mainnet-bridge</code> and give a price in USDC, SOL or both. The buyer picks one.</p>
  <Block title="app/api/report/route.ts" code={code.bridgeCharge} />
  <Fields title="Options">
    <Field name="payTo" type="string" required>Your wallet. It must be an address that Mainnet can spend from, or the paywall won’t start. For USDC, it needs a USDC account already.</Field>
    <Field name="priceUsdc" type="bigint | number | string">The price in millionths of a USDC. 1 USDC is 1,000,000.</Field>
    <Field name="priceLamports" type="bigint | number | string">The price in lamports. Set at least one of the two prices.</Field>
    <Field name="facilitatorUrl" type="string">The facilitator that checks payments, over HTTPS. Use <code>PQ402_API_BASE</code> for the hosted one, or pass a <code>facilitator</code> of your own that has a <code>mainnetRpc</code>.</Field>
    <Field name="origin" type="string">Your public address, such as <code>https://example.com</code>. Set it behind a proxy, because the authorization names the exact URL.</Field>
  </Fields>
  <p>Use a separate paywall for Mainnet and for a test network. To sell without code, create a <a href="/docs/checkout">checkout link</a> and choose Mainnet.</p>

  <H2 id="pay">Pay on Mainnet with a limit</H2>
  <p>The SDK pays on Mainnet only when you call <code>bridgeFetch</code> or <code>prepareBridgePayment</code>, or <code>payCheckout</code> with a Mainnet wallet. Set a limit for each asset you want to spend. An asset without a limit is refused.</p>
  <Block title="pay-mainnet.mts" code={code.bridge} />
  <Fields title="bridgeFetch options">
    <Field name="wallet" type="MainnetWallet" required>The Mainnet wallet that pays. <code>mainnetWalletFromSecretKey</code> makes one from an Ed25519 key. For a browser or hardware wallet, pass your own <code>{'{ address, signTransaction }'}</code>.</Field>
    <Field name="authorizationKey" type="MlDsaKeypair" required>Your ML-DSA-65 key. It signs what the payment is for and can’t move money. Keep it: you need it for <a href="/docs/receipt-access">access by receipt</a>.</Field>
    <Field name="rpc" type="MainnetRpc">Your own Mainnet RPC server. Optional only when the seller sends the transfer, as a PQ402 checkout does.</Field>
    <Field name="maxUsdc" type="bigint">The most to pay in USDC, in millionths. No default.</Field>
    <Field name="maxLamports" type="bigint">The most to pay in SOL, in lamports. No default. Network fees come on top.</Field>
    <Field name="computeUnitPrice" type="bigint">The priority fee, in millionths of a lamport for each of 100,000 compute units. The default is 10,000, which adds 1,000 lamports.</Field>
    <Field name="bindTransaction" type="boolean">Ties the authorization to the <a href="#bind">exact transaction</a>. Off by default.</Field>
    <Field name="review" type="function">An <a href="/docs/review">optional review</a> before anything is signed.</Field>
    <Field name="beforeSign" type="function">Your own check. It gets the terms and the unsigned transaction before the wallet does. If it throws, the wallet signs nothing.</Field>
    <Field name="onSigned" type="function">Gets the signed payment before it is sent. <a href="#recover">Save it</a> to survive a crash.</Field>
    <Field name="api" type="string">The facilitator you trust. The default is PQ402’s own. A seller that uses another one is refused before you pay.</Field>
  </Fields>
  <p>Check <code>receiptProblem</code> on the result. It is <code>null</code> when the receipt proves this payment.</p>

  <H2 id="how-it-settles">How a payment settles</H2>
  <Steps>
    <Step title="Authorize"><p>The buyer’s ML-DSA-65 key signs the price, seller, exact URL and expiry.</p></Step>
    <Step title="Pay"><p>The buyer’s ordinary wallet sends one transfer with the hash of that authorization in its memo.</p></Step>
    <Step title="Verify"><p>Once Mainnet finalizes the transfer, the facilitator verifies the recipient, amount and memo, then records the transaction’s signature. One transaction pays for one request.</p></Step>
    <Step title="Issue a receipt"><p>The seller answers with an ML-DSA-65 receipt for that transaction, URL and authorization.</p></Step>
  </Steps>
  <p>Mainnet typically finalizes a transfer in 10 to 30 seconds, but that isn’t a promise. The money goes straight from the buyer’s wallet to the seller’s.</p>
  <p>This is what the buyer shows the seller. The memo of the transaction is <code>pq402:</code> followed by the authorization’s <code>hash</code>. A transaction signature is public, so the memo stops anyone else from claiming the payment. The hosted facilitator refuses a transfer with a second PQ402 memo. SDK 0.9.1 and earlier don’t check for one.</p>
  <Block title="Payment payload" lang="json" code={payload} />

  <H2 id="limits">Limits</H2>
  <Table label="Bridge Mode limits" head={['What', 'Limit']} rows={[
    ['Assets', 'SOL and USDC'],
    ['Authorization', 'The SDK’s expires after 10 minutes. The transfer has to land before that'],
    ['Claiming a payment', 'Up to 24 hours after the transfer lands'],
    ['Use of a transaction', 'Once, for one URL'],
    ['Transaction', 'A direct transfer in an ordinary transaction. Transfers made by another program don’t count'],
    ['Recipients', 'One, or two or three with a split'],
    ['Hosted checks', '120 a minute for everyone together, on each server'],
  ]} />
  <ul>
    <li><strong>The buyer pays first.</strong> The seller answers afterwards, and there is no automatic refund. Pay only sellers you trust.</li>
    <li><strong>The facilitator relies on its RPC server</strong> to say what is finalized. If you run your own, use a server you trust and a payment store that keeps its data.</li>
    <li><strong>The Ed25519 key is yours to protect.</strong> <code>mainnetWalletFromSecretKey</code> keeps it in memory, so use a wallet that holds only what you are willing to spend.</li>
  </ul>

  <H2 id="bind">Bind the exact transaction</H2>
  <p>By default, a wallet may add instructions of its own, such as a priority fee, and only the transfer and memo are checked. With <code>bindTransaction: true</code>, the authorization also names the digest of the exact transaction. If one byte differs, nothing is sent, and the facilitator refuses any other transaction.</p>
  <Block title="pay-bound.ts" code={samples.bridgeBound} />
  <ul>
    <li>Browser wallets that add their own instructions don’t work with a bound transaction. That is why it is off by default.</li>
    <li>The receipt then has <code>transactionDigest</code>, <code>messageSha256</code> and <code>messageBlake3</code>. <code>digestBridgeTransaction</code> computes them again from the transaction.</li>
    <li>It is always on with a <a href="/docs/review">review</a>.</li>
    <li>It needs SDK 0.8.0 or later, also for the facilitator.</li>
  </ul>

  <H2 id="recover">Recover an interrupted payment</H2>
  <p>If the connection drops after signing, <code>bridgeFetch</code> throws a <code>BridgePaymentError</code>. Its <code>paid</code> says whether the money moved, and its <code>payment</code> holds the proof.</p>
  <Table label="What to do after a BridgePaymentError" head={['paid', 'Meaning', 'What to do']} rows={[
    ['no', 'No money reached the seller', 'Delete what onSigned saved. Then you can start again'],
    ['unknown', 'The transfer may still land', 'Don’t pay again. Send the same payment, or look up its transaction'],
    ['yes', 'The seller has the money, but gave no answer', 'Don’t pay again. Pass payment to sendPayment within 24 hours'],
  ]} />
  <Block title="recover.ts" code={samples.bridgeRecover} />
  <p>Sending the same payment again never pays twice. It is the same transaction, which can land only once.</p>
  <H3 id="paid-without-receipt">Paid without a receipt</H3>
  <p><code>bridgeFetch</code> can also return an answer that has a <code>payment</code> and a <code>receiptProblem</code>, for example when the seller keeps answering 503. The money may have moved. Keep the <code>payment</code> and give it to <code>sendPayment</code> again. Don’t call <code>bridgeFetch</code> a second time, because that signs a new payment.</p>
  <H3 id="save-a-payment">Save a payment</H3>
  <p>A payment holds <code>receiptKey</code> and <code>signedTransaction</code> as bytes. <code>JSON.stringify</code> doesn’t keep them as bytes, so store both as base64 and turn them back with <code>base64ToBytes</code>. Keep the file private until you have claimed the payment. If <code>paid</code> is <code>no</code>, delete it.</p>
  <p>To send an old saved payment again, use an RPC server with the full history. One without it can’t find an old transfer, and may then say that it wasn’t paid.</p>

  <H2 id="errors">Common errors</H2>
  <Fields>
    <Field name="bridge_transfer_unconfirmed">The authorization is valid, but no Mainnet transaction came with it. Send both together.</Field>
    <Field name="transaction_not_finalized">Mainnet hasn’t finalized the transfer yet. Wait a few seconds and send the same payment again. Don’t pay twice.</Field>
    <Field name="authorization_not_in_transaction">The transaction’s memo doesn’t name this authorization. Send the authorization that the transfer was made for.</Field>
    <Field name="resource_mismatch">The authorization is for another URL. Send it to the URL it names. If you sell behind a proxy, check <code>origin</code>. With a wrong one, PQ402’s client stops before it signs and says that the server names another URL.</Field>
    <Field name="transaction_digest_mismatch">The transaction isn’t the one that the authorization names. The wallet or another program changed it.</Field>
    <Field name="transaction_too_old">The transfer landed more than 24 hours ago, so it can’t be claimed any more.</Field>
    <Field name="mainnet_unavailable">Mainnet can’t be reached right now. The payment is still valid, so send the same one again later.</Field>
  </Fields>
  <p>See <a href="/docs/errors">Errors</a> for the full list.</p>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/go-live" title="Go-live checklist">Check your setup before you accept real money.</Card>
    <Card href="/docs/review" title="Optional review">Review a payment’s terms before your wallet signs.</Card>
    <Card href="/docs/checkout" title="Checkout links">Take Mainnet payments without your own server.</Card>
    <Card href="/docs/receipts" title="Verify receipts">Check the ML-DSA-65 signature offline.</Card>
  </Cards>
</>;
