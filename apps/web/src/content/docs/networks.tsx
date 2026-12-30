import { Block, Card, Cards, Field, Fields, H2, Note, Table } from '@/components/docs/kit';
import * as code from '@/content/snippets';
import * as samples from './samples/concepts';

const status = `{
  "ok": true,
  "cluster": "edgenet",
  "modes": ["solana-edgenet-pq", "solana-mainnet-bridge"],
  "replayProtection": { "store": "redis", "ready": true },
  …
}`;

export default <>
  <p>PQ402’s own payments settle on two networks and one simulator. Take real SOL and USDC through Mainnet Bridge Mode. Before that, build in the local simulator, or on Solana’s temporary test network while it runs. Money has no value in either.</p>
  <Table label="Networks compared" head={['', 'Mainnet Bridge Mode', 'Test network', 'Local simulator']} rows={[
    ['Network ID', <code key="m">solana-mainnet-bridge</code>, <code key="e">solana-edgenet-pq</code>, <code key="l">local-sim</code>],
    ['Money', 'Real SOL and USDC', 'Test SOL, no value', 'Simulated SOL'],
    ['Transfer signature', 'Ed25519', 'ML-DSA-44, two signers', 'ML-DSA-44, two signers'],
    ['ML-DSA-65 signs', 'The authorization and the receipt', 'The receipt', 'The receipt'],
    ['Accepted when', 'finalized', 'confirmed', 'At once'],
    ['Usual time', '10 to 30 seconds', 'A few seconds', 'Immediate'],
    ['Largest transaction', '1,232 bytes', '8,192 bytes', '8,192 bytes'],
    ['Network fee', 'Paid by the buyer', '10,000 lamports, paid by the facilitator', '10,000 lamports, simulated'],
  ]} />

  <H2 id="choose">Choose a network</H2>
  <p>A paywall takes one network, set in <code>networks</code>. The default is the test network. Networks can’t be combined, because test money would then buy what others pay real money for.</p>
  <Block title="routes.ts" code={samples.twoNetworks} />
  <Fields title="Assets and units">
    <Field name="priceLamports" type="bigint | number | string">The price in SOL, in lamports. 1 SOL is 1,000,000,000 lamports. Works on every network.</Field>
    <Field name="priceUsdc" type="bigint | number | string">The price in millionths of a USDC, so 1 USDC is 1,000,000. Only on <code>solana-mainnet-bridge</code>. Set both prices to let the buyer choose.</Field>
  </Fields>
  <p>A <a href="/docs/checkout">checkout link</a> has one <code>network</code> and one <code>asset</code>: <code>SOL</code> or <code>USDC</code> on Mainnet, or <code>SOL</code> on the test network.</p>

  <H2 id="edgenet">Test network</H2>
  <p>PQ402 uses the Solana test network that runs Solana’s coming transaction format. PQ402 pays there with a TransactionV2 (version byte <code>0x82</code>) that has two ML-DSA-44 signers and no Ed25519 signer.</p>
  <ul>
    <li><strong>Minimum amount.</strong> An address that has never held SOL can’t receive less than 890,880 lamports. A smaller payment is refused with <code>settlement_failed</code>. Set a higher price or fund the address first.</li>
    <li><strong>Size.</strong> A payment to a separate recipient is 7,664 bytes, under the network’s limit of 8,192. The two signatures take 7,468 of them.</li>
    <li><strong>Waiting time.</strong> The facilitator waits about 20 seconds for <code>confirmed</code>, or longer if the network answers slowly. After that you get <code>settlement_failed</code> with the transaction ID. The payment may still land, so look it up first.</li>
    <li><strong>Payment lifetime.</strong> A signed payment is good while its blockhash is recent. <code>maxTimeoutSeconds</code> in the terms is only advice.</li>
    <li><strong>Spending limit.</strong> The SDK’s client pays at most 0.01 SOL for a request unless you set <code>maxLamports</code>.</li>
    <li><strong>RPC server.</strong> <code>https://edgenet.solana.com</code></li>
  </ul>
  <p>Get test SOL from the faucet. It sends 1 SOL unless you name another amount in <code>lamports</code>.</p>
  <Block title="Terminal" lang="bash" code={`curl https://pq402.com/api/v1/demo/faucet \\
  -H 'content-type: application/json' \\
  -d '{"address":"YOUR_TEST_ADDRESS"}'`} />
  <Note kind="warning" title="The test network is temporary"><p>Test SOL has no value. Solana may end or reset the network at any time, and its transactions disappear when it does. The network’s own <a href="https://edgenet.solana.com/info.json">info.json</a> gave the one that started on 23 December 2026 a lifetime of 14 days, until about 6 January 2027. That date can change, and the <a href="/status">status page</a> shows whether a test network is running. When one ends, you can still verify an old receipt, but you can’t look up its transaction any more. To test payments without it, use the <a href="#local-sim">local simulator</a>. Don’t keep anything there that you need, and never send Mainnet funds to a test wallet.</p></Note>

  <H2 id="mainnet">Mainnet Bridge Mode</H2>
  <p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. A Bridge Mode payment is real money and final. PQ402 is in beta and hasn’t had an independent audit, so start with small amounts.</p>
  <ul>
    <li><strong>Assets.</strong> Native SOL, and USDC with the mint <code>EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v</code>.</li>
    <li><strong>Recipient.</strong> <code>payTo</code> has to be an ordinary Mainnet wallet. An ML-DSA-44 address can’t spend on Mainnet, so it is refused. For USDC, the wallet needs a USDC account already.</li>
    <li><strong>Minimum amount.</strong> PQ402 sets none. Solana does for a new account: its first payment in SOL has to cover the account’s minimum balance.</li>
    <li><strong>Fees.</strong> The buyer pays Solana’s network fee. By default the SDK adds a priority fee of 1,000 lamports. PQ402 charges no protocol fee in beta.</li>
    <li><strong>Buyer limits.</strong> <code>maxLamports</code> and <code>maxUsdc</code> have no default. An asset without a limit is refused.</li>
    <li><strong>Time to claim.</strong> A finalized transfer can be shown to the seller for 24 hours. One transfer pays for one request.</li>
  </ul>
  <p>Read <a href="/docs/bridge">Mainnet Bridge Mode</a> for both sides of a payment, and the <a href="/docs/go-live">go-live checklist</a> before you take real money.</p>

  <H2 id="local-sim">Local simulator</H2>
  <p><code>pq402 dev</code> runs a facilitator and a simulated ledger on your computer. Signatures, transaction IDs, replay protection and receipts use the same code as the real service.</p>
  <Block title="Terminal" lang="bash" code={`${code.devServer}\n\n# From another terminal\n${code.devPay}`} />
  <ul>
    <li>Every payment and receipt is labeled <code>local-sim</code>. A receipt proves no real payment.</li>
    <li>Clients accept these terms only from localhost, and the hosted facilitator refuses them.</li>
    <li>It doesn’t model consensus, rent, other programs or confirmation times. A new address can receive any amount, unlike on the test network. While the test network is running, test there too before you release.</li>
  </ul>
  <p>See <a href="/docs/local">Local simulator</a> to test your own server.</p>

  <H2 id="availability">Check what is available now</H2>
  <p><code>GET /status</code> lists the networks that PQ402 settles on. The test network leaves <code>modes</code> once it has ended, and <code>ok</code> is <code>false</code> while it can’t settle. <code>solana-mainnet-bridge</code> is in <code>modes</code> only while Mainnet payments can be checked. When they can’t, a Mainnet paywall answers 503 with <code>mainnet_unavailable</code> instead of asking for money.</p>
  <Block title="GET https://pq402.com/api/v1/status, shortened" lang="json" code={status} />
  <p>Answers are cached for 10 seconds. The <a href="/status">status page</a> shows the same information.</p>

  <H2 id="native-mainnet">When Mainnet takes post-quantum signatures</H2>
  <p>Mainnet doesn’t accept TransactionV2 yet, so there is no native PQ402 payment on it today. Once Mainnet accepts ML-DSA-44 transactions, a native payment can replace the Ed25519 transfer. The two-signer payment also needs a transaction limit above 4,096 bytes. The <a href="/docs/roadmap">roadmap</a> says what depends on Solana.</p>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/quickstart" title="Make a first payment">Create a wallet, fund it and pay for a request.</Card>
    <Card href="/docs/local" title="Work offline">Test payments against the simulator.</Card>
    <Card href="/docs/bridge" title="Take SOL and USDC">See how a Mainnet payment settles.</Card>
    <Card href="/docs/go-live" title="Go live">Check your setup before you accept real money.</Card>
  </Cards>
</>;
