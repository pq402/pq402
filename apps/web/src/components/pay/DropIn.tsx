import { CodeTabs, type CodeTab } from '@/components/CodeTabs';
import { Prose, Row } from '@/components/Page';
import page from '@/components/page.module.css';
import { dropInExpress, dropInHono, dropInNext } from '@/content/drop-in';
import { ByNetwork } from '../site/ByNetwork';

const tabs: CodeTab[] = [
  { id: 'drop-in-next', name: 'Next.js', file: 'app/api/report/route.ts', code: dropInNext, notes: <p className={page.note}>The payment and its verified receipt are in <code>context.payment</code>, the handler’s second argument.</p> },
  { id: 'drop-in-hono', name: 'Hono', file: 'server.ts', code: dropInHono, notes: <p className={page.note}>Add these lines to an app that has <code>const app = new Hono()</code>. The payment and its verified receipt are in <code>c.get(&quot;payment&quot;)</code>.</p> },
  { id: 'drop-in-express', name: 'Express', file: 'server.ts', code: dropInExpress, notes: <p className={page.note}>Add these lines to an app that has <code>const app = express()</code>. The payment and its verified receipt are in <code>res.locals.payment</code>.</p> },
];

/** The three-line server examples under the link builder. */
export function DropIn() {
  return (
    <Row id="drop-in" title="Charge for your API" intro="Put a price on any route with three lines of code. An unpaid request gets an HTTP 402 with your terms. Your code runs once the payment has settled and its receipt is verified.">
      <CodeTabs label="Server examples" tabs={tabs} />
      <Prose>
        <ul>
          <li><strong>From SDK 0.9.0.</strong> Run <code>npm install @pq402xyz/sdk@latest</code> first. The <a href="/docs/paywalls">longer examples</a> show every option.</li>
          <li><strong>Test SOL by default.</strong> <ByNetwork up="These lines run on the test network, where SOL has no value." ended={<>These lines name Solana’s test network, which has ended. Test them in the <a href="/docs/local#paywall">local simulator</a>.</>} /> To accept real SOL or USDC, set <code>network: &quot;solana-mainnet-bridge&quot;</code>. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</li>
          <li><strong>Exact prices.</strong> <code>&quot;0.001&quot;</code> is in whole SOL or USDC, and <code>1_000_000n</code> is in the smallest unit. The SDK refuses JavaScript numbers, because floats round.</li>
          <li><strong>Require a review.</strong> On Mainnet, <code>requireQavvi: true</code> takes only payments that name a review by the optional integration with @qavvi/capsules. PQ402 doesn’t check Qavvi’s signature. PQ402’s client signs only after the review. If another client pays without one, its request is refused after the money has reached you, so you would have to refund it.</li>
        </ul>
      </Prose>
    </Row>
  );
}
