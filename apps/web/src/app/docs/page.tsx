import { DropIn } from '@/components/pay/DropIn';
import { Code } from '@/components/Code';
import { CodeTabs, type CodeTab } from '@/components/CodeTabs';
import { StarCard } from '@/components/GitHubStar';
import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import css from '@/components/page.module.css';
import { QavviReviewOption } from '@/components/tools/QavviReviewOption';
import { site } from '@/config/site';
import { CRATE, GITHUB, MCP_NPM, NPM } from '@/content/site-map';
import * as code from '@/content/snippets';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('docs');

const contents = [['AI agent quickstart', '#mcp'], ['Accept payments', '#pay'], ['SDK quickstart', '#quickstart'], ['Copy and paste', '#snippets'], ['Charge for an API', '#charge'], ['Access by receipt', '#receipts'], ['Guide for agents', '#agents'], ['Run it locally', '#local'], ['API reference', '#api'], ['Errors', '#errors'], ['Bridge Mode', '#bridge'], ['Qavvi Capsules', '#qavvi']] as const;
const api = [
  ['GET', '/status', 'Health, facilitator key and balance, receipt key. Cached for 10 seconds', '60'],
  ['GET', '/supported', 'Accepted schemes, networks and signers', 'None'],
  ['POST', '/verify', 'Checks a payment without taking it', '60'],
  ['POST', '/settle', 'Settles a payment and returns a receipt', '30'],
  ['GET', '/discovery/resources', 'Lists the paid resources, for x402 clients and agents', 'None'],
  ['GET', '/feed', 'The last 25 settlements: ID, network, size and time', '60'],
  ['POST', '/pay/links', 'Creates a payment link', '60, shared'],
  ['GET, POST', '/pay/links/{id}', 'Reads a link. With your merchant token, pauses it or replaces what it unlocks', '120, shared'],
  ['POST', '/checkout/sessions', 'Creates a checkout for one order', '60, shared'],
  ['GET, POST', '/checkout/sessions/{id}', 'Reads a checkout session, or replaces what it unlocks', '120, shared'],
  ['GET, POST', '/pay/{id}', 'Answers 402 with the terms, and takes the payment', '60'],
  ['GET', '/pay/receipts/{id}', 'Reads a public receipt with its order', '120, shared'],
  ['GET', '/pay/receipts/{id}/fulfillment', 'What a payment unlocked, encrypted to its buyer', '120, shared'],
  ['GET', '/pay/dashboard', 'Lists your links and payments', '120, shared'],
  ['POST', '/pay/webhooks/test, /pay/webhooks/retry', 'Sends a test event, or an event again', '30, shared'],
  ['POST', '/demo/faucet', 'Sends Edgenet test SOL to an address', '10'],
  ['GET, POST', '/demo/protected', 'A resource that costs 1,000 lamports', '60'],
  ['GET, POST', '/paid/quantum-audit', 'Exposure report for a Mainnet address, for 0.002 test SOL', '30, shared'],
  ['GET, POST', '/paid/txv2-inspect', 'Sizes and signature checks for a TransactionV2, for 0.001 test SOL', '30, shared'],
  ['GET, POST', '/paid/solana-snapshot', 'Mainnet slot, epoch and priority fees, for 0.001 test SOL', '30, shared'],
  ['POST', '/agent-policy/execute', 'Pays under an owner-signed spending limit', '30'],
  ['POST', '/sessions/open', 'Opens a prepaid session with one Edgenet payment', '20'],
  ['POST', '/sessions/call', 'Pays for a call with an off-chain voucher', '300'],
  ['POST', '/sessions/close', 'Settles a session and refunds what is left', '20'],
  ['POST', '/mcp', 'The session endpoints as paid MCP tools', '300, shared'],
  ['POST', '/check/batch', 'Exposure and grades for up to 25 Mainnet addresses', '5 of 25, shared'],
  ['POST', '/readiness/scan', 'Scans a public GitHub repository for code that TransactionV2 will break. Not an audit', '30, and fewer new scans'],
  ['GET', '/readiness/badge', 'An SVG badge with a repository’s latest score', '60'],
];
const tabs: CodeTab[] = [
  { id: 'next', name: 'Next.js', file: 'app/api/report/route.ts', code: code.tabNext, notes: <p className={css.note}>Export both methods: GET asks for the price, and POST carries the payment. Your handler runs after it settles.</p> },
  { id: 'hono', name: 'Hono', file: 'server.ts', code: code.tabHono, notes: <p className={css.note}>Your handler runs after the payment settles. Put CORS middleware before the paywall.</p> },
  { id: 'express', name: 'Express', file: 'server.ts', code: code.tabExpress, notes: <p className={css.note}>Works with or without <code>express.json()</code>. Your handler runs after the payment settles.</p> },
  { id: 'ai-agents', name: 'AI agents', file: 'tool.ts', code: code.tabAgents, notes: (
    <Prose>
      <p>The model picks only a URL and a method. It can’t change the origins, limits or wallet. <code>createPq402Fetch</code> takes the same limits and works like <code>fetch</code>.</p>
      <p>The budget is kept in memory, so a restart resets it. Treat what the tool returns as data, not instructions.</p>
    </Prose>
  ) },
  { id: 'ml-kem', name: 'ML-KEM-768', file: 'encrypted.ts', code: code.tabKem, notes: (
    <Prose>
      <p>The paid APIs can encrypt their answer to your ML-KEM-768 key (FIPS 203) with AES-256-GCM, bound to the receipt. Use a new key for each request, then delete it. <a href="/directory">Try it</a>.</p>
      <p>Only the <code>result</code> is encrypted. The request, payment and receipt aren’t. Send the payment in the body, as the client does. In a header it is over 20,000 characters, more than Node.js accepts by default.</p>
    </Prose>
  ) },
  { id: 'sessions', name: 'Sessions', file: 'session.ts', code: code.tabSessions, notes: (
    <Prose>
      <p>Pay one deposit on Edgenet, then pay for each call with a signed voucher instead of a transaction. Closing sends back what is left. Test SOL only. <a href="/agent#session">Try it</a>, or watch two agents do it over MCP in the <a href="/sandbox">sandbox</a>.</p>
      <p>Vouchers are off-chain ML-DSA-65 claims, settled against the session’s deposit. The facilitator holds that deposit and enforces the cap. No on-chain program does, so you trust it with what you put in. Close before the process ends: the session key is in memory, and without it nobody can claim the unspent balance.</p>
    </Prose>
  ) },
  { id: 'webhooks', name: 'Webhooks', file: 'app/api/webhook/route.ts', code: code.tabWebhooks, notes: (
    <>
      <Code label="The sender: notify.ts">{code.webhookSend}</Code>
      <p className={css.note}>For webhooks between your own servers. <a href="#pay-webhook">PQ402 Pay</a> signs its webhooks in the same way. A timestamp more than five minutes off is refused. When you send an event again, sign it with the same <code>eventId</code>.</p>
    </>
  ) },
];
const payTabs: CodeTab[] = [
  { id: 'pay-link', name: 'Payment link', file: 'create-link.ts', code: code.sellLink, notes: (
    <Prose>
      <p>A link can be paid any number of times, by people and by agents. You can make one without code on <a href="/pay">/pay</a>.</p>
      <p>The merchant token is shown once. It reads your payments, pauses links and sends webhooks again. It can’t move money or change where it goes.</p>
    </Prose>
  ) },
  { id: 'pay-session', name: 'Checkout session', file: 'checkout.ts', code: code.sellSession, notes: (
    <Prose>
      <p>A session is for one order and one payment. It expires after 30 minutes, or after 5 minutes to 24 hours if you set <code>expiresInSeconds</code>. A new session for the same open <code>orderId</code> replaces the old one, and a paid order is refused.</p>
      <p>Create it on your server. The buyer’s browser must never send the price or see the merchant token.</p>
    </Prose>
  ) },
  { id: 'pay-webhook', name: 'Webhook', file: 'app/api/pq402/route.ts', code: code.sellWebhook, notes: (
    <Prose>
      <p>PQ402 signs each event with the ML-DSA-65 key that signs receipts, and sends it once. If your server doesn’t answer with a 2xx status in 5 seconds, send it again from the <a href="/pay/dashboard">dashboard</a>. The event ID stays the same.</p>
      <p>Events also have the headers <code>X-PQ402-Signature</code>, <code>X-PQ402-Timestamp</code> and <code>X-PQ402-Key-Id</code>. From SDK 0.9.0, <code>verifyPQ402Webhook</code> checks them with the key from <a href="/.well-known/pq402.json">pq402.json</a>. Copy that key once, and keep it on your server. <a href="/pay">/pay</a> has the code for each link that you make.</p>
      <p><strong>Check the checkout ID against your own records.</strong> The signature says that PQ402 sent the event, not that the checkout is yours: anyone can create one with your URL and any order ID.</p>
    </Prose>
  ) },
  { id: 'pay-embed', name: 'Embed', file: 'index.html', code: code.sellEmbed, notes: (
    <Prose>
      <p>The script opens the checkout in a dialog over your page. A receipt from a browser is easy to forge, so use it only to update the page.</p>
      <p>On Mainnet, a wallet payment continues in a new window on pq402.com.</p>
      <p>With a content security policy, allow <code>https://pq402.com</code> in <code>script-src</code> and <code>frame-src</code>.</p>
    </Prose>
  ) },
  { id: 'pay-react', name: 'React', file: 'buy-button.tsx', code: code.sellReact, notes: (
    <Prose><p>The same dialog without a script from another site. The button renders on a server, has no styles of its own and takes every attribute of a button. React 18 or later.</p></Prose>
  ) },
  { id: 'pay-credits', name: 'Agent credits', file: 'credits.ts', code: code.sellCredits, notes: (
    <Prose>
      <p>With <code>mode: &quot;agent-credits&quot;</code>, a payment buys prepaid credit for your API. The buyer’s new ML-DSA-65 key signs a voucher for each call, and your server checks it. Edgenet and test SOL only.</p>
      <p>The money goes to your wallet at once, so you honor the credit. PQ402 holds nothing and refunds nothing. This is separate from the <a href="#sessions">sessions</a> that PQ402 hosts.</p>
    </Prose>
  ) },
  { id: 'pay-buy', name: 'Pay one', file: 'buy.ts', code: code.buyCheckout, notes: (
    <Prose><p>The buyer’s side. The SDK checks the price, the order and the recipients before it signs. If the answer is lost, it sends the identical payment again and never a second one.</p></Prose>
  ) },
];
const mcpTools = [
  ['pq402_check_wallet', 'Checks whether a Mainnet wallet’s public key is exposed. Sends the address to pq402.com.'],
  ['pq402_status', 'Shows whether the facilitator is up.'],
  ['pq402_keygen', 'Makes an ML-DSA-44 wallet and returns its public address.'],
  ['pq402_verify_receipt', 'Checks a receipt’s ML-DSA-65 signature offline.'],
  ['pq402_pay_edgenet', 'Pays for a URL that answers 402, then checks the receipt.'],
];
const mcpSettings = [
  ['PQ402_MAX_LAMPORTS', 'The most one payment can cost. The default is 10000000, which is 0.01 SOL.'],
  ['PQ402_KEY_DIR', 'Where wallets are saved, as an absolute path. The default is ~/.pq402/keys.'],
  ['PQ402_API', 'The facilitator to trust. The default is https://pq402.com/api/v1.'],
];
const errors = [
  ['transaction_replayed', 'This payment was already used. Sign a new one.'],
  ['payment_store_unavailable', 'Replay protection can’t be reached, so nothing was taken. Try again later.'],
  ['settlement_failed', 'It could not be confirmed. If there is a transaction ID, look it up before paying again: it may still land.'],
  ['unexpected_transaction_contents', 'The transaction does more than the one agreed transfer, so the facilitator won’t co-sign it.'],
  ['insufficient_amount', 'The transfer is smaller than the price.'],
  ['ed25519_signer_not_allowed', 'Both signers have to use ML-DSA-44.'],
  ['bridge_transfer_unconfirmed', 'The authorization is valid, but no Mainnet transaction came with it.'],
  ['transaction_not_finalized', 'Mainnet hasn’t finalized the transfer yet. Send the same payment again shortly. Don’t pay twice.'],
  ['authorization_not_in_transaction', 'The Mainnet transaction’s memo doesn’t name this authorization.'],
  ['resource_mismatch', 'The authorization is for another URL.'],
  ['mainnet_unavailable', 'Mainnet can’t be checked right now. The payment is still good, so send it again later.'],
];

export default function Page() {
  return (
    <>
      <PageIntro page="docs" render="code" eyebrow="Developers">Create quantum-safe Solana wallets, sign TransactionV2 with ML-DSA-44 and settle on Edgenet. Then put it to work in an API or an AI agent.</PageIntro>
      <Sections>
        <nav aria-label="On this page" className={css.actions} style={{ marginBottom: '6.4rem' }}>
          {contents.map(([label, href]) => <a key={href} href={href} className={css.button} data-quiet>{label}</a>)}
        </nav>
        <StarCard>The SDK, MCP server, Rust crate and this site are open source under the MIT license.</StarCard>

        <Row id="mcp" title="AI Agent Quickstart (MCP)" intro={<>Give Claude, Cursor or another MCP client five PQ402 tools. Add the server, then ask your agent to pay. You don’t need a wallet or an account.</>}>
          <Prose>
            <p><strong>Beta.</strong> Payments run on Solana Edgenet, a temporary test network whose SOL has no value. The server doesn’t pay on Mainnet. You need Node.js 20.19 or later.</p>
            <h3>Add the server to one client</h3>
          </Prose>
          <Code label="Claude Desktop: claude_desktop_config.json">{code.mcpConfig}</Code>
          <p className={css.note}>Open Settings, Developer, Edit Config. Add this, then quit and reopen the app.</p>
          <Code label="Claude Code: run in your project">{code.mcpClaudeCode}</Code>
          <Code label="Claude Code, or share it with your team: .mcp.json">{code.mcpConfig}</Code>
          <p className={css.note}>Use the command or the file, not both. The file goes in your project’s root folder, and Claude Code asks you to approve the server.</p>
          <Code label="Cursor: ~/.cursor/mcp.json">{code.mcpConfigCursor}</Code>
          <p className={css.note}>For one project, use <code>.cursor/mcp.json</code> in its root folder. Restart Cursor after saving.</p>
          <Prose>
            <h3>1. Ask your agent to pay</h3>
            <p>The URL answers HTTP 402 with a price of 1,000 lamports.</p>
          </Prose>
          <Code label="Prompt" wrap>{code.mcpPrompt}</Code>
          <Prose>
            <h3>2. It pays on Edgenet</h3>
            <p><code>pq402_pay_edgenet</code> makes a temporary wallet and funds it with test SOL. It then settles one TransactionV2 with two ML-DSA-44 signatures, the payer’s and the facilitator’s.</p>
          </Prose>
          <Code label="pq402_pay_edgenet input">{code.mcpPayInput}</Code>
          <Code label="pq402_pay_edgenet result, shortened">{code.mcpPayResult}</Code>
          <Prose>
            <h3>3. It verifies the receipt</h3>
            <p>The agent passes the full <code>receipt</code> to <code>pq402_verify_receipt</code>, which checks its ML-DSA-65 signature and signer on your computer. <code>trusted</code> means that pq402.com signed it. It shows that the payment was confirmed, not what the seller delivered.</p>
          </Prose>
          <Code label="pq402_verify_receipt result, shortened">{code.mcpVerifyResult}</Code>
          <Prose><h3>Tools</h3></Prose>
          <dl className={css.rows}>{mcpTools.map(([name, what]) => <div key={name}><dt><code style={{ fontFamily: 'var(--font-mono)', fontSize: '.88em', overflowWrap: 'anywhere' }}>{name}</code></dt><dd>{what}</dd></div>)}</dl>
          <Prose>
            <h3>Settings</h3>
            <p>All optional. Set them under <code>env</code>, next to <code>args</code>. A model can’t change them.</p>
          </Prose>
          <dl className={css.rows}>{mcpSettings.map(([name, what]) => <div key={name}><dt><code style={{ fontFamily: 'var(--font-mono)', fontSize: '.88em', overflowWrap: 'anywhere' }}>{name}</code></dt><dd>{what}</dd></div>)}</dl>
          <Prose>
            <ul>
              <li>The cap is for each payment, not the total. The model can lower it but not raise it.</li>
              <li>Secret keys stay in a private file on your computer and never appear in the chat. The file isn’t encrypted.</li>
            </ul>
          </Prose>
          <p className={css.note}><a href={MCP_NPM}>@pq402xyz/mcp on npm</a> has the full guide.</p>
        </Row>

        <Row id="pay" title="Accept Payments (PQ402 Pay)" intro={<>Payment links and checkouts for people and AI agents. The money goes straight from the buyer to your wallet, and PQ402 never holds it. There is no protocol fee in beta. <a href="/pay">Create a link</a>.</>}>
          <CodeTabs label="Accept payments" tabs={payTabs} />
          <Prose>
            <ul>
              <li><strong>Networks.</strong> Real SOL or USDC through Mainnet Bridge, or test SOL on Solana Edgenet. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</li>
              <li><strong>Splits.</strong> Pay two or three wallets in one transaction with <code>splits</code>, in basis points that add up to 10,000.</li>
              <li><strong>Receipts.</strong> Each one names the hash of the exact order. The <code>/receipt/&lt;id&gt;</code> page is public and permanent. An email address or order ID appears there only as a salted hash.</li>
              <li><strong>Refunds.</strong> Payments are final. Only you can send money back.</li>
            </ul>
          </Prose>
        </Row>

        <Row id="quickstart" title="SDK quickstart" intro="Make an ML-DSA-44 wallet, fund it and settle a TransactionV2 by paying for a live endpoint. This runs on Edgenet, where SOL has no value.">
          {site.npmPublished
            ? <><Code label="Install">{code.install}</Code><p className={css.note}>See <a href={NPM}>@pq402xyz/sdk on npm</a> for versions and release dates, or read the <a href={GITHUB}>source on GitHub</a>.</p></>
            : <><Code label="Install from source">{code.installSource}</Code><p className={css.note}>The npm package is coming soon. Until then, build it from <a href={GITHUB}>GitHub</a>. You need Node.js 20.19 or later, and pnpm.</p></>}
          <Code label="pay.ts">{code.pay}</Code>
          <Prose>
            <p>The response holds the content, the BLAKE3 transaction ID and a signed receipt. Paste either into <a href="/verify">Verify a receipt</a>.</p>
            <h3>Check a receipt in code</h3>
          </Prose>
          <Code label="receipt.ts">{code.verifyReceipt}</Code>
          <p className={css.note}>Working in Rust? <a href={CRATE}>pq402-wire on crates.io</a> parses and verifies PQ402 transactions, and checks receipt signatures. It doesn’t sign or pay.</p>
        </Row>

        <Row id="snippets" title="Copy and paste" intro="Short starting points. They need version 0.7.0 or later of the SDK, and run on Edgenet with test SOL.">
          <CodeTabs label="Code examples" tabs={tabs} />
        </Row>

        <DropIn />

        <Row id="charge" title="Use case: charge for an API" intro="x402 lets a server ask for payment over HTTP. Wrap a route: unpaid requests get a 402 with your price. Paid ones reach your handler after the payment settles.">
          <Code label="Next.js route handler">{code.charge}</Code>
          <Prose>
            <ul>
              <li>An address that has never held SOL can’t receive less than 890,880 lamports, so price above that or fund it first.</li>
              <li>Accept both GET and POST. The first asks for the price, the second carries the payment.</li>
              <li>There are <a href="#hono">Hono</a> and <a href="#express">Express</a> versions above. For any other server built on <code>Request</code> and <code>Response</code>, use <code>withPq402Paywall</code>.</li>
              <li>Serve the content only after settling. Verifying alone doesn’t take the payment. The wrappers do this for you.</li>
              <li>Running your own facilitator on more than one server? Give them a shared <code>RedisRestPaymentStore</code>, or the same payment could be used on each.</li>
            </ul>
          </Prose>
        </Row>

        <Row id="receipts" title="Use case: access by receipt" intro="Let someone who has paid come back, with no account and no second payment. Your server checks the receipt offline. Needs version 0.8.0 or later of the SDK.">
          <Code label="Next.js route handler">{code.accessServer}</Code>
          <Code label="The buyer">{code.accessClient}</Code>
          <Prose>
            <ul>
              <li><strong>Receipts are public.</strong> A copied one opens nothing: the buyer also signs a proof with the key that paid, for one method and URL. It works once, within a minute.</li>
              <li><code>requireReceipt</code> is in <code>@pq402xyz/sdk/express</code> and <code>/hono</code> too. All of them answer 401 or 403 with a typed <code>error</code>.</li>
              <li>Set the price in <code>minAmount</code>. On Edgenet, only whoever settled the payment vouches for its <code>resource</code>, so a buyer can name another of your URLs.</li>
              <li>On more than one server, pass a shared <code>nonceStore</code> such as <code>RedisRestPaymentStore</code>. Otherwise a proof works once on each.</li>
              <li>For Mainnet Bridge, the buyer keeps the ML-DSA-65 <code>authorizationKey</code> and the authorization, and passes both. Someone who has lost the key can’t prove that they paid.</li>
              <li>To only check a receipt, use <code>verifyReceipt(receipt, {'{ payTo, minAmount }'})</code> or <code>pq402 verify receipt.json --pay-to … --min-amount …</code>. Neither uses the network, and neither shows who sent the receipt.</li>
            </ul>
          </Prose>
        </Row>

        <Row id="agents" title="Use case: AI agents that pay" intro="Let an agent buy access with its own quantum-safe wallet. One tool, with its spending limits in code. A model can be talked out of a prompt, but not out of an if statement.">
          <Code label="paid-fetch.ts">{code.agentTool}</Code>
          <Code label="Add to the agent’s instructions" wrap>{code.agentPrompt}</Code>
          <Prose>
            <ul>
              <li>Make a seed with the <a href="/wallet">wallet generator</a> and store it as <code>AGENT_SEED</code>. Keep only what the agent may spend in that wallet.</li>
              <li><code>maxLamports</code> caps each request, and the check runs on the price that gets signed. It doesn’t cap the total, so the wallet’s balance is the hard limit.</li>
              <li>Treat paid content like any other web page: it’s data, not instructions.</li>
            </ul>
          </Prose>
        </Row>

        <Row id="local" title="Run it locally" intro="A simulator on your own computer. After the first download it needs no internet connection, so it keeps working if Edgenet is paused.">
          <Code label="Start the simulator">{code.devServer}</Code>
          <Code label="In another terminal, pay it">{code.devPay}</Code>
          <Prose>
            <p>Real: the ML-DSA-44 signatures, the 8,192-byte limit, the ban on Ed25519 signers, transaction IDs, replay protection and the ML-DSA-65 receipts. Simulated: the ledger and its money. Every payment and receipt is labeled <code>local-sim</code>.</p>
            <h3>Test your own paywall</h3>
          </Prose>
          <Code label="Your server, during development">{code.devPaywall}</Code>
          <Prose>
            <ul>
              <li>To pay your server, add <code>--api http://localhost:4020/api/v1</code> to the pay command.</li>
              <li>A <code>local-sim</code> receipt proves nothing outside your computer. Hosted PQ402 refuses these payments.</li>
              <li>It doesn’t model consensus, rent, other programs or real confirmation times. Test on Edgenet too, while it runs.</li>
            </ul>
          </Prose>
        </Row>

        <Row id="api" title="API reference" intro={<>Base URL: <code>https://pq402.com/api/v1</code>. No key needed. Try it in the <a href="/playground">playground</a>.</>}>
          <div className={css.tableWrap} tabIndex={0} role="region" aria-label="Endpoints">
            <table className={css.table} style={{ minWidth: '46rem' }}>
              <thead><tr><th scope="col">Endpoint</th><th scope="col">What it does</th><th scope="col" data-num>Requests a minute</th></tr></thead>
              <tbody>{api.map(([method, path, what, limit]) => <tr key={path}><td><code>{method} {path}</code></td><td>{what}</td><td data-num>{limit === 'None' ? 'No set limit' : limit}</td></tr>)}</tbody>
            </table>
          </div>
          <Prose>
            <p><code>/verify</code> and <code>/settle</code> take the same body: <code>x402Version</code> (2), <code>paymentPayload</code> and <code>paymentRequirements</code>. Limits apply to each IP address, and a 429 says when to retry.</p>
            <p>Every route, field and error is in <a href="/openapi.json">openapi.json</a> (OpenAPI 3.1). Agents can start from <a href="/llms.txt">llms.txt</a>, and find the version, networks and public keys in <a href="/.well-known/pq402.json">pq402.json</a>.</p>
            <p>The <a href="/readiness">readiness index</a> uses <code>/readiness/scan</code>: the same static checks as <code>pq402 scan</code>, on one commit of a public repository.</p>
          </Prose>
        </Row>

        <Row id="errors" title="Errors" intro={<>Failed requests return a reason in <code>errorReason</code> or <code>invalidReason</code>.</>}>
          <dl className={css.rows}>{errors.map(([name, what]) => <div key={name}><dt><code style={{ fontFamily: 'var(--font-mono)', fontSize: '.88em', overflowWrap: 'anywhere' }}>{name}</code></dt><dd>{what}</dd></div>)}</dl>
        </Row>

        <Row id="bridge" title="Mainnet Bridge Mode" intro="Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.">
          <Prose>
            <p>Bridge Mode takes real SOL or USDC on Mainnet, so an app can adopt PQ402’s HTTP 402 flow and signed receipts now. Mainnet doesn’t accept ML-DSA-44 transactions yet. When it does, native payments can replace the transfer in the middle.</p>
            <p><strong>It doesn’t make a Mainnet wallet or transfer quantum-safe.</strong> It is beta software without an independent audit, and payments can’t be reversed. Start with small amounts. It needs version 0.5.0 or later of the SDK.</p>
            <h3>How a payment works</h3>
            <ul>
              <li><strong>Authorize.</strong> The buyer’s ML-DSA-65 key signs the price, seller, exact URL and expiry.</li>
              <li><strong>Pay.</strong> The buyer’s ordinary wallet sends one transfer, whose memo holds the hash of that authorization.</li>
              <li><strong>Check.</strong> Once Mainnet finalizes it, the facilitator checks the recipient, amount and memo, and claims its signature in Redis. One transaction unlocks one request.</li>
              <li><strong>Prove.</strong> The seller answers with an ML-DSA-65 receipt for that transaction, URL and authorization.</li>
            </ul>
            <p>Finalizing usually takes 10 to 30 seconds.</p>
          </Prose>
          <Code label="Charge on Mainnet">{code.bridgeCharge}</Code>
          <Prose>
            <p>A Mainnet paywall can’t be combined with a test network, and won’t start with an address that Mainnet can’t spend from. Behind a proxy, set <code>origin</code> to your public address, because the authorization has to name the exact URL.</p>
            <h3>Pay with a limit</h3>
            <p>Nothing pays on Mainnet unless you call <code>bridgeFetch</code>. SOL and USDC each need their own limit. Without one, that asset is refused.</p>
          </Prose>
          <Code label="Pay on Mainnet">{code.bridge}</Code>
          <Prose>
            <p>Optional: have <a href="#qavvi">Qavvi Capsules</a> review the payment’s terms first, through a stand-in transfer.</p>
          </Prose>
          <QavviReviewOption />
          <Prose>
            <h3>If something goes wrong</h3>
            <p>If a <code>BridgePaymentError</code> says <code>paid</code> is <code>yes</code> or <code>unknown</code>, don’t pay again. Pass its <code>payment</code> to <code>sendPayment</code>. A payment can be claimed for 24 hours.</p>
          </Prose>
        </Row>

        <Row id="qavvi" title="Qavvi Capsules interop (Mainnet Bridge Mode)" intro={<>An optional integration with a separate open-source package, <a href="https://www.npmjs.com/package/@qavvi/capsules">@qavvi/capsules</a>. It reviews a payment’s terms before anything is signed.</>}>
          <Code label="Install">{code.qavviInstall}</Code>
          <Code label="Review, then pay">{code.qavvi}</Code>
          <Prose>
            <ul>
              <li><strong>What it adds.</strong> Qavvi’s Intel TDX worker reviews the payer, recipient, amount and blockhash, and signs the review with ML-DSA-65. The review names the hash of your authorization’s fields, so it doesn’t fit another payment.</li>
              <li><strong>What it doesn’t cover.</strong> Qavvi accepts only a bare transfer, so it reviews a stand-in with the same terms, not the transaction your wallet signs. PQ402 checks that one itself: it decodes every instruction, including the fee settings and the memo, and compares it with the terms. The transfer still settles with Ed25519.</li>
              <li><strong>One transaction only.</strong> From SDK 0.8.0, those fields include the digest of the exact transaction. So the review can’t be used for another one, and PQ402 refuses any other bytes. Without a review, <code>bindTransaction: true</code> does the same. Some browser wallets add instructions of their own, and can’t be used then.</li>
              <li><strong>What the proof says.</strong> The ML-DSA-65 authorization and receipt hold the review’s digest. With the evidence you kept, <code>verifyQavviReviewBinding</code> or <a href="/verify">/verify</a> shows that they name this review. The facilitator copies the digest and doesn’t check the review.</li>
              <li><strong>What the receipt says about it.</strong> <code>qavviVerdict</code> has the review’s ID, the hash of its policy, the transaction’s digest and the time. <code>checkQavviVerdict</code>, <code>pq402 verify</code> and <a href="/verify">/verify</a> compare them with the payment offline. They are what the payer’s client reported. From SDK 0.9.0.</li>
              <li><strong>If it fails, nothing is signed.</strong> That includes Qavvi being unreachable.</li>
              <li><strong>What it sends.</strong> The payment’s terms, encrypted for the worker, to qavvi.xyz.</li>
            </ul>
            <p>Qavvi is a separate project, and PQ402 hasn’t audited it. PQ402 works the same without it. You need version 0.7.0 of the SDK, and Node.js 22.13 or later. See the <a href={`${GITHUB}/tree/main/examples/qavvi-capsule-bridge`}>full example</a>.</p>
          </Prose>
        </Row>
      </Sections>
    </>
  );
}
