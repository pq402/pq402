import { Block, Card, Cards, Field, Fields, H2, H3, Note, Step, Steps, Table } from '@/components/docs/kit';
import * as sample from '@/content/docs/samples/agents';
import * as code from '@/content/snippets';

export default <>
  <p><code>pq402 dev</code> runs a facilitator and a simulated ledger on your own computer. You can build and test a whole payment without a network, a faucet or an account. After the first download, it works without an internet connection. You need Node.js 20.19 or later.</p>
  <H2 id="start">Make a simulated payment</H2>
  <Steps>
    <Step title="Start the simulator"><Block title="Terminal" lang="bash" code={code.devServer} /><p>It listens on <code>http://localhost:4020</code>, and only your computer can reach it. Leave it running.</p></Step>
    <Step title="Pay from another terminal"><Block title="Terminal" lang="bash" code={code.devPay} /><p>The command makes a temporary wallet, funds it with simulated SOL, pays 1,000 lamports and checks the receipt.</p></Step>
  </Steps>
  <p>Press Ctrl+C to stop. Everything is in memory and is forgotten: wallets, balances, payments and the receipt key.</p>

  <H2 id="paywall">Test your own paywall</H2>
  <p>Point the paywall at the simulator with <code>network</code> and <code>facilitatorUrl</code>. For <code>recipient</code>, use any Solana address, or make one with <code>{code.keygen}</code>. That saves the wallet’s seed in <code>pq402-key.json</code>. Don’t commit that file.</p>
  <Block title="app/report/route.ts" code={code.devDropIn} />
  <p>Start your Next.js app on port 3000, then pay the route. Pass the simulator’s address with <code>--api</code>, because your server runs on another port. If a payment is refused, <code>pq402 dev</code> prints the reason.</p>
  <Block title="Terminal" lang="bash" code="npx @pq402xyz/sdk pay http://localhost:3000/report --api http://localhost:4020/api/v1" />
  <p><code>pq402Middleware</code> for Hono and Express takes the same options. The longer versions name <code>local-sim</code> in <code>networks</code>, as the only one:</p>
  <Block title="app/report/route.ts" code={code.devPaywall} />
  <Note kind="warning" title="Before you deploy"><p>Remove <code>network: &quot;local-sim&quot;</code> or <code>networks: [&quot;local-sim&quot;]</code>, and set <code>facilitatorUrl</code> to a real facilitator. A paywall takes <code>local-sim</code> only when you name it, only from a simulator on localhost, and never together with another network.</p></Note>

  <H2 id="tests">Use it in automated tests</H2>
  <p>With the simulator running, a test can use the same client as production. This one funds a wallet, pays and verifies the receipt with the simulator’s own key.</p>
  <Block title="payment.test.mts" code={sample.localTest} />
  <p>In continuous integration, start <code>npx @pq402xyz/sdk dev</code> in the background and wait until <code>/api/v1/status</code> answers. The <a href="/docs/mcp#offline">MCP server</a> can pay the simulator too.</p>

  <H2 id="options">Options and paths</H2>
  <Fields>
    <Field name="--port <n>" type="default 4020">The port on localhost. <code>0</code> picks a free one. If the port is taken, the command stops and says so.</Field>
  </Fields>
  <Table label="Simulator paths" head={['Path', 'What it is']} rows={[
    [<code key="1">/protected</code>, 'A sample resource that costs 1,000 lamports'],
    [<code key="2">/api/v1</code>, <>The facilitator: <code>/status</code>, <code>/supported</code>, <code>/verify</code>, <code>/settle</code>, <code>/settle/recover</code> and <code>/demo/protected</code></>],
    [<code key="3">/api/v1/demo/faucet</code>, 'Free simulated SOL'],
    [<code key="4">/rpc</code>, 'The ledger’s JSON-RPC, with the methods that PQ402 uses'],
  ]} />
  <p>It doesn’t simulate checkout links, sessions, the paid APIs or Mainnet Bridge Mode.</p>
  <p>Web pages on <code>localhost</code>, <code>127.0.0.1</code> or <code>[::1]</code> can call it from the browser, over http or https and on any port. A request from a page on any other origin gets 403 <code>invalid_origin</code>.</p>

  <H2 id="simulated">What is real and what isn’t</H2>
  <p>The simulator enforces the same rules as the hosted facilitator, with the same code.</p>
  <H3 id="real">Checked for real</H3>
  <ul>
    <li>ML-DSA-44 signatures, with no Ed25519 signers</li>
    <li>The 8,192-byte transaction limit, blockhash expiry, balances and fees</li>
    <li>Replay protection</li>
    <li>BLAKE3 transaction IDs and ML-DSA-65 receipts</li>
  </ul>
  <H3 id="not-real">Not simulated</H3>
  <ul>
    <li>Consensus and confirmation times. Payments confirm at once.</li>
    <li>Rent. A new address can receive any amount here, but not on the test network.</li>
    <li>Compute limits, priority fees and programs other than System transfers.</li>
  </ul>
  <Note title="A local receipt proves no payment"><p>The ledger and its money are simulated, so every payment and receipt is labeled <code>local-sim</code>. The hosted facilitator refuses these payments. Use <code>local-sim</code> receipts only for development. While the test network is running, try your code there too before you release.</p></Note>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/paywalls" title="API paywalls">Build the route that you test here.</Card>
    <Card href="/docs/networks" title="Networks">Move from the simulator to Mainnet or the test network.</Card>
    <Card href="/docs/cli" title="Command line">Every command, option and exit code.</Card>
    <Card href="/docs/go-live" title="Go-live checklist">What to check before you take real money.</Card>
  </Cards>
</>;
