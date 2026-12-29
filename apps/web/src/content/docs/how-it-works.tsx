import { Block, Card, Cards, Field, Fields, H2, H3, Note, Step, Steps, Tab, Table, Tabs } from '@/components/docs/kit';
import * as samples from './samples/concepts';

const challenge = `HTTP/1.1 402 Payment Required
content-type: application/json
PAYMENT-REQUIRED: <base64 of the body below>

{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header is required",
  "resource": { "url": "https://pq402.com/api/v1/demo/protected", … },
  "accepts": [
    {
      "scheme": "exact",
      "network": "solana-edgenet-pq",
      "amount": "1000",
      "asset": "SOL",
      "payTo": "<base58 address>",
      "maxTimeoutSeconds": 60,
      "extra": {
        "feePayer": "<facilitator address>",
        "feePayerPublicKey": "<base64, 1,312 bytes>",
        "recentBlockhash": "<base58, 32 bytes>",
        "transactionVersion": 2,
        "signatureScheme": "ml-dsa-44",
        …
      }
    }
  ]
}`;
const payment = `POST /api/v1/demo/protected HTTP/1.1
Host: pq402.com
content-type: application/json
PAYMENT-SIGNATURE: body

{
  "paymentPayload": {
    "x402Version": 2,
    "resource": { "url": "https://pq402.com/api/v1/demo/protected", … },
    "accepted": { …the chosen entry from accepts, unchanged… },
    "payload": {
      "mode": "solana-edgenet-pq",
      "transaction": "<base64 TransactionV2>",
      "payer": "<payer address>",
      "feePayer": "<facilitator address>"
    }
  }
}`;
const settleRequest = `POST /api/v1/settle HTTP/1.1
Host: pq402.com
content-type: application/json

{
  "x402Version": 2,
  "paymentPayload": { …what the buyer sent… },
  "paymentRequirements": { …the seller’s own terms… }
}`;
const settled = `{
  "success": true,
  "payer": "<payer address>",
  "transaction": "<transaction ID, 64 hex characters>",
  "network": "solana-edgenet-pq",
  "amount": "1000",
  "indexKey": "<base58>",
  "receipt": { …the signed receipt… }
}`;
const delivered = `HTTP/1.1 200 OK
PAYMENT-RESPONSE: <base64 of a short settlement summary>
X-PQ402-RECEIPT: <base64 of the signed receipt>
X-PQ402-TRANSACTION: <transaction ID, 64 hex characters>

…the content the buyer paid for…`;
const receipt = `{
  "fields": {
    "mode": "solana-edgenet-pq",
    "network": "solana-edgenet-pq",
    "transaction": "<transaction ID>",
    "payer": "<payer address>",
    "payTo": "<seller address>",
    "amount": "1000",
    "asset": "SOL",
    "resource": "https://pq402.com/api/v1/demo/protected",
    "settledAt": "2026-12-23T21:40:00.000Z"
  },
  "signature": "<base64, 3,309 bytes>",
  "publicKey": "<base64, 1,952 bytes>",
  "hash": "<64 hex characters>"
}`;

export default <>
  <p>PQ402 uses HTTP 402, the status code for “payment required”. A server answers a request with its price, the buyer signs a payment and sends the request again, and the server delivers once the payment has settled. Both sides get a signed receipt.</p>
  <p>This page follows one payment on the test network, where the buyer and the facilitator both sign with ML-DSA-44. <a href="#mainnet">Mainnet Bridge Mode</a> has the same flow with a different payment in the middle.</p>

  <H2 id="roles">Who takes part</H2>
  <ul>
    <li><strong>Buyer.</strong> A person, a program or an AI agent with a wallet.</li>
    <li><strong>Seller.</strong> A server that wants to be paid for a resource.</li>
    <li><strong>Facilitator.</strong> Checks the payment, co-signs it as fee payer, sends it to Solana and signs the receipt. PQ402 hosts one at <code>https://pq402.com/api/v1</code>. You can run your own with <code>createFacilitator()</code>.</li>
  </ul>

  <H2 id="run-it">Follow a payment in code</H2>
  <p><code>createPq402Client</code> does all of this in one call. Here is the same payment with each step visible. It needs a funded wallet on the test network, whose seed is in <code>AGENT_SEED</code>.</p>
  <Block title="steps.mts" code={samples.stepByStep} />

  <H2 id="flow">The flow, message by message</H2>
  <p>In these examples, <code>…</code> marks what was cut and <code>&lt;…&gt;</code> stands for a value.</p>
  <Steps>
    <Step title="The buyer asks">
      <p>The buyer sends an ordinary request, such as <code>GET /api/v1/demo/protected</code>. No account or API key is involved.</p>
    </Step>
    <Step title="The seller answers with its price">
      <p>The answer is HTTP 402. It names the network, the amount in lamports, the recipient and the facilitator that will co-sign. The same JSON is in the body and in the <code>PAYMENT-REQUIRED</code> header.</p>
      <Block title="402 answer, shortened" lang="http" code={challenge} />
    </Step>
    <Step title="The buyer checks and signs">
      <p>The SDK compares the price with your limit, which is 0.01 SOL unless you set <code>maxLamports</code>. It also checks that the seller uses the facilitator you trust. Then it builds a TransactionV2 and signs it with ML-DSA-44. If a check fails, nothing is signed.</p>
      <p>The terms can also name a <code>receiptPublicKey</code>. It comes from the seller, so don’t trust it. The SDK reads the key from the facilitator’s own <code>/status</code>.</p>
      <p>The signature covers the accounts, amount, blockhash and limits. The facilitator can refuse the payment, but can’t change it.</p>
    </Step>
    <Step title="The buyer sends the payment">
      <p>One payment is about 20 KB as a base64 header, more than Node.js accepts by default. So the payment goes in the body, and a <code>GET</code> becomes a <code>POST</code>. A paid route has to accept both methods.</p>
      <Block title="Paid request, shortened" lang="http" code={payment} />
    </Step>
    <Step title="The seller verifies">
      <p>The seller’s server sends the payment and its own terms to <code>POST /verify</code>. The facilitator checks both signers, the recipient and the amount. The message has to be byte for byte the one PQ402 would build, so nothing else can be hidden in it.</p>
      <p>Verifying takes no money and doesn’t detect reuse.</p>
    </Step>
    <Step title="The facilitator settles">
      <p>The seller’s server sends the same body to <code>POST /settle</code>. The facilitator verifies again, adds its own ML-DSA-44 signature, reserves the transaction ID so the payment counts once, sends the transaction and waits for <code>confirmed</code>. It pays the network fee of 10,000 lamports.</p>
      <Block title="Settle request, shortened" lang="http" code={settleRequest} />
      <Block title="Settle answer, shortened" lang="json" code={settled} />
    </Step>
    <Step title="The seller delivers">
      <p>Only now does the seller’s handler run. The answer carries the content and the receipt.</p>
      <Block title="Paid answer, shortened" lang="http" code={delivered} />
    </Step>
  </Steps>
  <Note kind="warning" title="Deliver only after settle"><p>If you call the API yourself, serve the content only when <code>/settle</code> succeeds, and take <code>paymentRequirements</code> from your own settings, never from the buyer. The SDK’s <a href="/docs/paywalls">paywalls</a> do both.</p></Note>

  <H2 id="keys">Who holds which key</H2>
  <Table label="Keys and who holds them" head={['Key', 'Held by', 'What it can do']} rows={[
    ['Test network wallet, ML-DSA-44', 'The buyer', 'Spend the test SOL in that wallet'],
    ['Mainnet wallet, Ed25519', 'The buyer', 'Spend the SOL and USDC in that wallet'],
    ['Authorization key, ML-DSA-65', 'The buyer, for Bridge Mode', 'Sign what a Mainnet payment is for. It can’t move money'],
    ['Fee payer key, ML-DSA-44', 'The facilitator', 'Co-sign payments on the test network and pay their network fee'],
    ['Receipt key, ML-DSA-65', 'The facilitator', 'Sign receipts and checkout webhooks'],
  ]} />
  <p>PQ402 never asks for your seed or private key. Payments go from the buyer’s wallet straight to the seller’s address. The one exception is a <a href="/docs/sessions">prepaid session</a>, where PQ402 holds a deposit of test SOL until the session closes.</p>

  <H2 id="algorithms">Which algorithm signs what</H2>
  <Table label="Signature algorithms" head={['Algorithm', 'Signature size', 'Signs', 'Checked by']} rows={[
    ['ML-DSA-44', '2,420 bytes', 'Transactions on the test network: the buyer and the facilitator', 'The test network and the facilitator'],
    ['ML-DSA-65', '3,309 bytes', 'Receipts, webhooks, session vouchers and Mainnet payment authorizations', 'PQ402, and anyone with the public key'],
    ['Ed25519', '64 bytes', 'The Mainnet transfer in Bridge Mode', 'Solana Mainnet'],
  ]} />
  <p>ML-DSA is the post-quantum signature standard in <a href="https://csrc.nist.gov/pubs/fips/204/final">NIST FIPS 204</a>. ML-DSA-44 and ML-DSA-65 are two of its parameter sets. The transaction bytes are described in the <a href="https://github.com/pq402/pq402/blob/main/docs/WIRE-FORMAT.md">wire format</a>.</p>

  <H2 id="mainnet">What changes on Mainnet</H2>
  <p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. Bridge Mode doesn’t make a Mainnet wallet or transfer quantum-safe.</p>
  <Table label="Mainnet Bridge Mode and the test network compared" head={['', 'Mainnet Bridge Mode', 'Test network']} rows={[
    ['What the buyer signs first', 'A payment authorization, with ML-DSA-65', 'A TransactionV2, with ML-DSA-44'],
    ['What moves the money', 'A separate Ed25519 transfer', 'The same transaction'],
    ['Who pays the network fee', 'The buyer', 'The facilitator'],
    ['Accepted when', 'finalized', 'confirmed'],
    ['Transaction ID', 'Solana signature, base58', 'BLAKE3 hash, 64 hex characters'],
    ['Quantum-safe', 'Authorization and receipt only', 'Transfer and receipt'],
  ]} />
  <p>See <a href="/docs/bridge">Mainnet Bridge Mode</a> for its own steps.</p>

  <H2 id="receipt">What a receipt proves</H2>
  <Block title="receipt.json" code={receipt} />
  <Fields title="Main fields">
    <Field name="fields.transaction" type="string">The payment’s transaction ID on its network.</Field>
    <Field name="fields.amount" type="string">On the test network, the price in lamports. A buyer may have sent more. On Mainnet, what the transfer sent.</Field>
    <Field name="fields.resource" type="string">The URL that was paid for. On the test network, it comes from whoever called <code>/settle</code>.</Field>
    <Field name="signature" type="string">An ML-DSA-65 signature over <code>fields</code>, in base64.</Field>
    <Field name="publicKey" type="string">The key that signed. Compare it with a key you trust, because anyone can sign with their own.</Field>
    <Field name="hash" type="string">The BLAKE3 hash of the signed bytes. It also serves as the receipt’s ID.</Field>
  </Fields>
  <p><strong>It proves</strong> that the facilitator saw this payment confirmed on the test network, or finalized on Mainnet. Nobody can edit it without breaking the signature.</p>
  <p><strong>It doesn’t prove:</strong></p>
  <ul>
    <li>That the seller delivered anything.</li>
    <li>That whoever shows it is the buyer. Receipts are public. Use <a href="/docs/receipt-access">access by receipt</a> to let a buyer back in.</li>
    <li>On the test network, that the <code>resource</code> is right, beyond the word of whoever settled the payment.</li>
  </ul>
  <H3 id="check-a-receipt">Check a receipt</H3>
  <Tabs label="Check a receipt" sync="lang">
    <Tab name="TypeScript" title="check.ts" code={samples.checkReceipt} />
    <Tab name="Command line" title="Terminal" lang="bash" code={'npx @pq402xyz/sdk verify receipt.json --pay-to YOUR_SOLANA_ADDRESS --min-amount 1000000'} />
  </Tabs>

  <H2 id="when-it-fails">When something goes wrong</H2>
  <ul>
    <li><strong>The payment is refused.</strong> The seller answers 402 again, with the reason in <code>error</code>. See <a href="/docs/errors">Errors</a>.</li>
    <li><strong>The payment isn’t confirmed in time.</strong> You get <code>settlement_failed</code> with a transaction ID. It may still land, so look it up before you pay again.</li>
    <li><strong>The answer never arrives.</strong> Don’t pay again. <a href="/docs/sdk#recover-receipt"><code>recoverReceipt</code></a> gets the receipt of a payment that settled.</li>
    <li><strong>The payment was already used.</strong> You get <code>transaction_replayed</code>. Sign a new payment, unless an earlier answer was lost or a Mainnet transfer has moved the money.</li>
    <li><strong>Replay protection can’t be reached.</strong> You get <code>payment_store_unavailable</code>. On the test network, no payment is taken. At a Mainnet paywall the money has already moved, so send the same payment again and don’t sign a new one. If that gets <code>transaction_replayed</code>, use <a href="/docs/sdk#recover-receipt"><code>recoverReceipt</code></a> or contact the seller.</li>
    <li><strong>The seller’s code fails after settling.</strong> The payment stands. Payments are final, so any refund comes from the seller.</li>
  </ul>
  <p>PQ402 is in beta and hasn’t had an independent audit. The <a href="https://github.com/pq402/pq402/blob/main/docs/THREAT-MODEL.md">threat model</a> lists what it protects and who you trust.</p>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/quickstart" title="Make a payment">Run the whole flow on the test network with test SOL.</Card>
    <Card href="/docs/paywalls" title="Charge for an API">Put a price on a Next.js, Hono or Express route.</Card>
    <Card href="/docs/networks" title="Choose a network">Compare Mainnet, the test network and the simulator.</Card>
    <Card href="/docs/receipts" title="Verify receipts">Check signatures in TypeScript, Rust or the command line.</Card>
  </Cards>
</>;
