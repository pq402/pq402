import { Block, Card, Cards, H2, Note, Step, Steps } from '@/components/docs/kit';
import * as sample from '@/content/docs/samples/agents';
import * as code from '@/content/snippets';

export default <>
  <p>You’ll create a wallet, fund it with test SOL, pay for a live endpoint and check the receipt. The payment settles on the Solana test network, whose SOL has no value. You need Node.js 20.19 or later.</p>
  <Note title="Start on your own computer"><p>The test network is temporary, and Solana can end or reset it at any time. The <a href="/docs/local">local simulator</a> needs no network and makes the same kind of payment with simulated money. If the steps below can’t get test SOL, use it instead. The <a href="/status">status page</a> shows whether the test network is running.</p></Note>
  <H2 id="first-payment">Make your first payment</H2>
  <Steps>
    <Step title="Install the SDK"><Block title="Terminal" lang="bash" code={code.install} /></Step>
    <Step title="Pay for a request">
      <p>Save this as <code>pay.mts</code>. The endpoint answers with HTTP 402 and a price of 1,000 lamports. The SDK builds the payment, signs it with ML-DSA-44 and sends the request again.</p>
      <Block title="pay.mts" code={code.pay} />
    </Step>
    <Step title="Run it"><Block title="Terminal" lang="bash" code="npx tsx pay.mts" /><p>It prints <code>200</code>, a BLAKE3 transaction ID and <code>The receipt is valid</code>. The paid content is in <code>response</code>.</p></Step>
    <Step title="Verify the receipt"><p>The last lines of <code>pay.mts</code> did this with <a href="/docs/receipts">verifyReceipt</a>. It has pq402.com’s key built in, so it works offline. A valid receipt proves that pq402.com confirmed the payment. It doesn’t prove what the seller delivered. You can also save a receipt and check it from your terminal:</p><Block title="Terminal" lang="bash" code={sample.receiptCli} /></Step>
  </Steps>
  <Note kind="tip" title="No code yet?"><p>Run the same payment from your terminal with <code>npx @pq402xyz/sdk pay https://pq402.com/api/v1/demo/protected</code>. To give an agent a task instead, open <a href="/agent">pq402.com/agent</a> and pay from your wallet or with free test SOL.</p></Note>
  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/checkout" title="Sell something">Create a checkout link that people and agents can pay.</Card>
    <Card href="/docs/paywalls" title="Charge for an API">Put a price on a Next.js, Hono or Express route.</Card>
    <Card href="/docs/agents" title="Let an agent pay">Give a model one tool with a spending limit.</Card>
    <Card href="/docs/how-it-works" title="See how it works">Follow a payment from the 402 to the receipt.</Card>
  </Cards>
</>;
