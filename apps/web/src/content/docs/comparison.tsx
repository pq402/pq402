import { Block, Card, Cards, H2, Table } from '@/components/docs/kit';
import { comparison, type Cell } from '@/content/compare';

const marks: Record<Cell['mark'], string> = { yes: 'Yes: ', no: 'No: ', unknown: '' };
const terms = `{
  "x402Version": 2,
  "accepts": [
    {
      "scheme": "exact",
      "network": "solana-edgenet-pq",
      "amount": "1000",
      "asset": "SOL",
      …
    }
  ],
  …
}`;

export default <>
  <p>{comparison.body}</p>
  <Table label={comparison.title} head={['Feature', ...comparison.products.map((p) => p.name)]} rows={comparison.rows.map((r) => [r.name, ...r.cells.map((c) => `${marks[c.mark]}${c.text}`)])} />
  <p>{comparison.note} Sources: {comparison.products.map((p, i) => <span key={p.href}>{i > 0 && ' and '}<a href={p.href}>{p.name}</a></span>)}.</p>
  <p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. PQ402 is in beta and hasn’t had an independent audit. <a href={comparison.more.href}>{comparison.more.label}</a>.</p>

  <H2 id="shared">What stays the same</H2>
  <p>PQ402 uses the names and shapes of x402 version 2. If you know x402, you can read a PQ402 answer:</p>
  <Block title="402 answer, shortened" lang="json" code={terms} />
  <ul>
    <li>The <code>PaymentRequired</code> answer, with its <code>accepts</code> list.</li>
    <li>The <code>exact</code> scheme.</li>
    <li>The <code>PAYMENT-REQUIRED</code>, <code>PAYMENT-SIGNATURE</code> and <code>PAYMENT-RESPONSE</code> headers.</li>
    <li>A facilitator with <code>/verify</code>, <code>/settle</code> and <code>/supported</code>.</li>
  </ul>

  <H2 id="different">What is different</H2>
  <p>This is about PQ402’s own payments. A paywall can <a href="#compatibility">take standard ones too</a>.</p>
  <ul>
    <li><strong>The networks are PQ402’s own.</strong> They are <code>solana-edgenet-pq</code>, <code>solana-mainnet-bridge</code> and, for development, <code>local-sim</code>.</li>
    <li><strong>Payments travel in the body.</strong> A post-quantum payment is too large for a header, so the client sends <code>PAYMENT-SIGNATURE: body</code> and the payment as JSON.</li>
    <li><strong>The receipt is an addition.</strong> A paid answer has an <code>X-PQ402-RECEIPT</code> header, signed with ML-DSA-65.</li>
    <li><strong>The price is a minimum.</strong> The facilitator and the paywalls accept a payment to one recipient that is larger than the price, and refund nothing. In x402’s <code>exact</code> scheme on Solana, a payment from a standard wallet has to equal the price. Payments to several recipients have to be exact here too. The <a href="https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#whether-a-payment-may-exceed-the-price">protocol document</a> lists every case.</li>
  </ul>

  <H2 id="compatibility">Use them together</H2>
  <p>A standard x402 Solana client can’t make PQ402’s own payments. It doesn’t support TransactionV2, and Bridge Mode needs an ML-DSA-65 authorization. For those, buyers need the PQ402 SDK, command line or MCP server.</p>
  <p>A seller can also take <a href="/docs/paywalls#standard-x402">standard x402 payments</a> in USDC, which are off by default and work from 0.12.0. They are ordinary Ed25519 transfers with no ML-DSA authorization and no PQ402 receipt, so nothing about them is post-quantum. They haven’t been tested with real money yet. An agent can also <a href="/docs/agents#standard-x402">pay standard x402 sellers</a>.</p>
  <p>An x402 client can still read PQ402’s terms, and find its paid resources at <a href="https://pq402.com/api/v1/discovery/resources">/discovery/resources</a>, in the format of x402 version 2’s discovery API.</p>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/how-it-works" title="How PQ402 works">Follow a payment message by message.</Card>
    <Card href="/docs/paywalls" title="API paywalls">Charge for a request in Next.js, Hono or Express.</Card>
    <Card href="/docs/roadmap" title="Roadmap">See what works today and what is planned.</Card>
  </Cards>
</>;
