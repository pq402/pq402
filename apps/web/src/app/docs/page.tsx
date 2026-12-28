import { DropIn } from '@/components/pay/DropIn';
import { Code } from '@/components/Code';
import { CodeTabs, type CodeTab } from '@/components/CodeTabs';
import { StarCard } from '@/components/GitHubStar';
import { Compare } from '@/components/Compare';
import { PageIntro, Prose, Row, Sections } from '@/components/Page';
import { Roadmap } from '@/components/Roadmap';
import css from '@/components/page.module.css';
import { QavviReviewOption } from '@/components/tools/QavviReviewOption';
import { site } from '@/config/site';
import { CRATE, GITHUB, MCP_NPM, NPM, pages } from '@/content/site-map';
import * as code from '@/content/snippets';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('docs');

const contents = [['Tools', '#tools'], ['MCP quickstart', '#mcp'], ['Checkout Links', '#pay'], ['SDK quickstart', '#quickstart'], ['Code examples', '#snippets'], ['API Paywalls', '#charge'], ['Access by receipt', '#receipts'], ['Agent payments', '#agents'], ['Local testing', '#local'], ['API reference', '#api'], ['Errors', '#errors'], ['Mainnet Bridge Mode', '#bridge'], ['Optional review', '#qavvi'], ['PQ402 and x402', '#compare'], ['Roadmap', '#roadmap']] as const;
/** Every tool page. The footer and the desktop navigation list only some of them. */
const tools = [
  [pages.pay, 'Create a link that people and AI agents can pay.'],
  [pages.payDashboard, 'See your links, payments and webhook deliveries.'],
  [pages.agent, 'Give an AI agent a signed spending limit or a prepaid session.'],
  [pages.sandbox, 'Watch one program pay another for a tool call over MCP.'],
  [pages.directory, 'Call three APIs that charge by the request.'],
  [pages.check, 'Grade a Solana wallet by its exposed public key and balance.'],
  [pages.readiness, 'Scan a GitHub repository for code that Solana 3.0 will change.'],
  [pages.verify, 'Check the signature on a PQ402 receipt.'],
  [pages.wallet, 'Create an ML-DSA-44 wallet with test SOL.'],
  [pages.inspector, 'Read a TransactionV2 byte by byte.'],
  [pages.playground, 'Send live requests to the PQ402 API.'],
  [pages.status, 'See live settlement status and recent payments.'],
  [pages.quantum, 'Read what PQ402 signs and who holds the keys.'],
] as const;
const elsewhere = [
  ['MCP Server', MCP_NPM, 'Install @pq402xyz/mcp from npm.'],
  ['GitHub Releases', `${GITHUB}/releases`, 'Read what changed in each version.'],
  ['Issue Tracker', `${GITHUB}/issues`, 'Report a bug or ask for a feature.'],
  ['402 Index', 'https://402index.io', 'Browse a public directory of HTTP 402 services.'],
] as const;
const api = [
  ['GET', '/status', 'Health, facilitator key and balance, receipt key. Cached for 10 seconds', '60'],
  ['GET', '/supported', 'Accepted schemes, networks and signers', 'None'],
  ['POST', '/verify', 'Checks a payment without taking it', '60'],
  ['POST', '/settle', 'Settles a payment and returns a receipt', '30'],
  ['GET', '/discovery/resources', 'Lists the paid resources, for x402 clients and agents', 'None'],
  ['GET', '/feed', 'The last 25 settlements: ID, network, size and time', '60'],
  ['POST', '/pay/links', 'Creates a checkout link', '60, shared'],
  ['GET, POST', '/pay/links/{id}', 'Reads a link. With your merchant token, pauses it or replaces what it delivers', '120, shared'],
  ['POST', '/checkout/sessions', 'Creates a checkout for one order', '60, shared'],
  ['GET, POST', '/checkout/sessions/{id}', 'Reads a checkout session, or replaces what it delivers', '120, shared'],
  ['GET, POST', '/pay/{id}', 'Answers 402 with the terms, and takes the payment', '60'],
  ['GET', '/pay/receipts/{id}', 'Reads a public receipt with its order', '120, shared'],
  ['GET', '/pay/receipts/{id}/fulfillment', 'Returns what the buyer paid for, encrypted to the buyer', '120, shared'],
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
  ['POST', '/sessions/close', 'Settles a session and refunds the unspent balance', '20'],
  ['POST', '/mcp', 'The session endpoints as paid MCP tools', '300, shared'],
  ['POST', '/check/batch', 'Exposure and grades for up to 25 Mainnet addresses', '5 of 25, shared'],
  ['POST', '/readiness/scan', 'Scans a public GitHub repository for code that TransactionV2 will break', '30, and fewer new scans'],
  ['GET', '/readiness/badge', 'An SVG badge with a repository’s latest score', '60'],
];
const tabs: CodeTab[] = [
  { id: 'next', name: 'Next.js', file: 'app/api/report/route.ts', code: code.tabNext, notes: <p className={css.note}>Export both methods. GET returns the price, and POST carries the payment. Your handler runs after the payment settles.</p> },
  { id: 'hono', name: 'Hono', file: 'server.ts', code: code.tabHono, notes: <p className={css.note}>Your handler runs after the payment settles. Put CORS middleware before the paywall.</p> },
  { id: 'express', name: 'Express', file: 'server.ts', code: code.tabExpress, notes: <p className={css.note}>Works with or without <code>express.json()</code>. Your handler runs after the payment settles.</p> },
  { id: 'ai-agents', name: 'AI agents', file: 'tool.ts', code: code.tabAgents, notes: (
    <Prose>
      <p>The model chooses the URL and the method. Your code fixes the origins, limits and wallet. <code>createPq402Fetch</code> takes the same limits and works like <code>fetch</code>.</p>
      <p>The budget is kept in memory, so a restart resets it. Treat what the tool returns as untrusted data, and don’t let the model follow instructions in it.</p>
    </Prose>
  ) },
  { id: 'ml-kem', name: 'ML-KEM-768', file: 'encrypted.ts', code: code.tabKem, notes: (
    <Prose>
      <p>The paid APIs can encrypt their answer to your ML-KEM-768 key (FIPS 203) with AES-256-GCM, bound to the receipt. Use a new key for each request, then delete it. <a href="/directory">Call an encrypted API</a>.</p>
      <p>Encryption covers the <code>result</code> field. The request, payment and receipt rely on HTTPS alone. Send the payment in the body, as the client does: in a header it takes more than 20,000 characters, which is over the Node.js default limit.</p>
    </Prose>
  ) },
  { id: 'sessions', name: 'Sessions', file: 'session.ts', code: code.tabSessions, notes: (
    <Prose>
      <p>Pay one deposit, then sign a voucher for each call. Closing the session refunds the unspent balance. Sessions run on Edgenet with test SOL. <a href="/agent#session">Open a session</a> in your browser, or watch two programs trade over MCP in the <a href="/sandbox">Agent Sandbox</a>.</p>
      <p>Vouchers are off-chain ML-DSA-65 claims, settled against the session’s deposit. PQ402’s facilitator holds that deposit and enforces the cap off-chain, so deposit only what the session needs. Close the session before the process ends. The session key is kept in memory, and the unspent balance can’t be refunded without it.</p>
    </Prose>
  ) },
  { id: 'webhooks', name: 'Webhooks', file: 'app/api/webhook/route.ts', code: code.tabWebhooks, notes: (
    <>
      <Code label="The sender: notify.ts">{code.webhookSend}</Code>
      <p className={css.note}>Use this for webhooks between your own servers. <a href="#pay-webhook">Checkout webhooks</a> are signed in the same way. Events with a timestamp more than five minutes off are refused. When you send an event again, sign it with the same <code>eventId</code>.</p>
    </>
  ) },
];
const payTabs: CodeTab[] = [
  { id: 'pay-link', name: 'Checkout link', file: 'create-link.ts', code: code.sellLink, notes: (
    <Prose>
      <p>People and agents can pay the same link any number of times. To create one without code, use <a href="/pay">Checkout Links</a>.</p>
      <p>Save the merchant token when it is shown, because it is shown once. It can read your payments, pause links and resend webhooks. It can’t move money or change the recipient.</p>
    </Prose>
  ) },
  { id: 'pay-session', name: 'Checkout session', file: 'checkout.ts', code: code.sellSession, notes: (
    <Prose>
      <p>A session takes one payment for one order. It expires after 30 minutes. Set <code>expiresInSeconds</code> for anything from 5 minutes to 24 hours. A new session for the same unpaid <code>orderId</code> replaces the old one, and an order that is already paid is refused.</p>
      <p>Create sessions on your server. Never take the price from the buyer’s browser or expose the merchant token to it.</p>
    </Prose>
  ) },
  { id: 'pay-webhook', name: 'Webhook', file: 'app/api/pq402/route.ts', code: code.sellWebhook, notes: (
    <Prose>
      <p>PQ402 signs each event with the same ML-DSA-65 key as receipts, and sends it once. Answer with a 2xx status within 5 seconds. If a delivery fails, resend it from the <a href="/pay/dashboard">Dashboard</a>. The event ID stays the same.</p>
      <p>Events also have the headers <code>X-PQ402-Signature</code>, <code>X-PQ402-Timestamp</code> and <code>X-PQ402-Key-Id</code>. From SDK 0.9.0, <code>verifyPQ402Webhook</code> checks them with the key from <a href="/.well-known/pq402.json">pq402.json</a>. Save that key in your server’s settings. When you create a link in <a href="/pay">Checkout Links</a>, you also get the webhook code for it.</p>
      <p><strong>Match the checkout ID to your own records before you deliver.</strong> The signature proves that PQ402 sent the event. Anyone can create a checkout that names your webhook URL and any order ID, so accept only the checkouts you created.</p>
    </Prose>
  ) },
  { id: 'pay-embed', name: 'Embed', file: 'index.html', code: code.sellEmbed, notes: (
    <Prose>
      <p>The script opens the checkout in a dialog over your page. A browser can forge the success event, so use it only to update the page. Deliver when your server gets the signed webhook.</p>
      <p>On Mainnet, a wallet payment continues in a new window on pq402.com.</p>
      <p>With a content security policy, allow <code>https://pq402.com</code> in <code>script-src</code> and <code>frame-src</code>.</p>
    </Prose>
  ) },
  { id: 'pay-react', name: 'React', file: 'buy-button.tsx', code: code.sellReact, notes: (
    <Prose><p>Opens the same dialog from a React component, with no external script. The button supports server rendering, comes unstyled and accepts every standard button attribute. Requires React 18 or later.</p></Prose>
  ) },
  { id: 'pay-credits', name: 'Agent credits', file: 'credits.ts', code: code.sellCredits, notes: (
    <Prose>
      <p>With <code>mode: &quot;agent-credits&quot;</code>, a payment buys prepaid credit for your API. The buyer’s client creates an ML-DSA-65 key and signs a voucher for each call, and your server verifies it. Agent credits run on Edgenet with test SOL.</p>
      <p>The full payment goes to your wallet, so honoring the credit and any refund is up to you. With the hosted <a href="#sessions">Agent Sessions</a>, PQ402 holds the deposit instead.</p>
    </Prose>
  ) },
  { id: 'pay-buy', name: 'Pay a checkout', file: 'buy.ts', code: code.buyCheckout, notes: (
    <Prose><p>Run this as the buyer. The SDK checks the price, the order and the recipients before it signs. If the response is lost, it resends the identical payment, so the order is paid once.</p></Prose>
  ) },
];
const mcpTools = [
  ['pq402_check_wallet', 'Checks whether a Mainnet wallet’s public key is exposed. Sends the address to pq402.com.'],
  ['pq402_status', 'Returns the facilitator’s current status.'],
  ['pq402_keygen', 'Creates an ML-DSA-44 wallet and returns its public address.'],
  ['pq402_verify_receipt', 'Verifies a receipt’s ML-DSA-65 signature offline.'],
  ['pq402_pay_edgenet', 'Pays for a URL that answers 402, then verifies the receipt.'],
];
const mcpSettings = [
  ['PQ402_MAX_LAMPORTS', 'The most one payment can cost. The default is 10000000, which is 0.01 SOL.'],
  ['PQ402_KEY_DIR', 'Where wallets are saved, as an absolute path. The default is ~/.pq402/keys.'],
  ['PQ402_API', 'The facilitator to trust. The default is https://pq402.com/api/v1.'],
];
const errors = [
  ['transaction_replayed', 'This payment was already used. Sign a new one.'],
  ['payment_store_unavailable', 'Replay protection can’t be reached, so no payment was taken. Try again later.'],
  ['settlement_failed', 'The payment wasn’t confirmed in time. If the error includes a transaction ID, look it up before paying again, because it may still land.'],
  ['unexpected_transaction_contents', 'The transaction does more than the one agreed transfer, so the facilitator won’t co-sign it. Build it again with only that transfer.'],
  ['insufficient_amount', 'The transfer is smaller than the price. Sign a new payment for the full amount.'],
  ['ed25519_signer_not_allowed', 'The transaction has an Ed25519 signer. Sign it with an ML-DSA-44 wallet.'],
  ['bridge_transfer_unconfirmed', 'The authorization is valid, but no Mainnet transaction came with it. Send both together.'],
  ['transaction_not_finalized', 'Mainnet hasn’t finalized the transfer yet. Wait a few seconds and send the same payment again. Don’t pay twice.'],
  ['authorization_not_in_transaction', 'The Mainnet transaction’s memo doesn’t name this authorization. Send the authorization that the transfer was made for.'],
  ['resource_mismatch', 'The authorization is for another URL. Send it to the URL it names. Sellers behind a proxy should also check their origin setting.'],
  ['mainnet_unavailable', 'Mainnet can’t be reached right now. Your payment is still valid, so send the same one again later.'],
];

export default function Page() {
  return (
    <>
      <PageIntro page="docs" render="code" eyebrow="Developers">Accept payments with checkout links, charge for API requests and give AI agents a way to pay. @pq402xyz/sdk covers the buyer and the seller, and every settled payment returns a receipt signed with ML-DSA-65.</PageIntro>
      <Sections>
        <nav aria-label="On this page" className={css.actions} style={{ marginBottom: '6.4rem' }}>
          {contents.map(([label, href]) => <a key={href} href={href} className={css.button} data-quiet>{label}</a>)}
        </nav>
        <StarCard>The SDK, MCP server, Rust crate and this site are open source under the MIT license.</StarCard>

        <Row id="build" title="What you can build" intro="Start on Solana Edgenet with test SOL. Checkout links and API paywalls also take SOL and USDC on Mainnet, in beta.">
          <Prose>
            <ul>
              <li><strong><a href="#pay">Checkout links</a>.</strong> Set a price and share a hosted checkout, or embed it in your site. Payments go straight to your wallet.</li>
              <li><strong><a href="#charge">API paywalls</a>.</strong> Charge for each request to a route in Next.js, Hono or Express. Unpaid requests get an HTTP 402 with your price.</li>
              <li><strong><a href="#agents">Agent payments</a>.</strong> Give an AI agent its own wallet, a spending limit and a tool that pays for the URLs you allow.</li>
            </ul>
          </Prose>
        </Row>

        <Row id="tools" title="Tools" intro="Try each part of PQ402 in your browser, with no account.">
          <dl className={css.rows}>
            {tools.map(([page, text]) => <div key={page.path}><dt className={css.link}><a href={page.path}>{page.title}</a></dt><dd>{text}</dd></div>)}
            {elsewhere.map(([name, href, text]) => <div key={href}><dt className={css.link}><a href={href}>{name}</a></dt><dd>{text}</dd></div>)}
          </dl>
        </Row>

        <Row id="mcp" title="Pay from Claude or Cursor with MCP" intro={<>The PQ402 MCP server adds five tools to Claude, Cursor or any other MCP client. Add the server, then ask your agent to pay. It creates and funds a wallet for you.</>}>
          <Prose>
            <p><strong>Requirements.</strong> Node.js 20.19 or later. The server is in beta and pays only on Solana Edgenet, a temporary test network whose SOL has no value.</p>
            <h3>Add the server to your client</h3>
          </Prose>
          <Code label="Claude Desktop: claude_desktop_config.json">{code.mcpConfig}</Code>
          <p className={css.note}>Open Settings, Developer, Edit Config. Add this configuration, then quit and reopen the app.</p>
          <Code label="Claude Code: run in your project">{code.mcpClaudeCode}</Code>
          <Code label="Claude Code, shared with your team: .mcp.json">{code.mcpConfig}</Code>
          <p className={css.note}>Choose either the command or the file. The file goes in your project’s root folder, and Claude Code asks you to approve the server.</p>
          <Code label="Cursor: ~/.cursor/mcp.json">{code.mcpConfigCursor}</Code>
          <p className={css.note}>For one project, use <code>.cursor/mcp.json</code> in its root folder. Restart Cursor after saving.</p>
          <Prose>
            <h3>1. Ask your agent to pay</h3>
            <p>The URL answers HTTP 402 with a price of 1,000 lamports.</p>
          </Prose>
          <Code label="Prompt" wrap>{code.mcpPrompt}</Code>
          <Prose>
            <h3>2. The agent pays on Edgenet</h3>
            <p><code>pq402_pay_edgenet</code> creates a temporary wallet, funds it with test SOL and settles one TransactionV2. The payer and the facilitator both sign it with ML-DSA-44.</p>
          </Prose>
          <Code label="pq402_pay_edgenet input">{code.mcpPayInput}</Code>
          <Code label="pq402_pay_edgenet result, shortened">{code.mcpPayResult}</Code>
          <Prose>
            <h3>3. The agent verifies the receipt</h3>
            <p>The agent passes the full <code>receipt</code> to <code>pq402_verify_receipt</code>, which checks its ML-DSA-65 signature and signer on your computer. <code>trusted</code> means that pq402.com signed the receipt and the payment was confirmed. A receipt doesn’t cover what the seller delivered.</p>
          </Prose>
          <Code label="pq402_verify_receipt result, shortened">{code.mcpVerifyResult}</Code>
          <Prose><h3>Tools</h3></Prose>
          <dl className={css.rows}>{mcpTools.map(([name, what]) => <div key={name}><dt><code style={{ fontFamily: 'var(--font-mono)', fontSize: '.88em', overflowWrap: 'anywhere' }}>{name}</code></dt><dd>{what}</dd></div>)}</dl>
          <Prose>
            <h3>Settings</h3>
            <p>Every setting is optional. Set them under <code>env</code>, next to <code>args</code>, where the model can’t change them.</p>
          </Prose>
          <dl className={css.rows}>{mcpSettings.map(([name, what]) => <div key={name}><dt><code style={{ fontFamily: 'var(--font-mono)', fontSize: '.88em', overflowWrap: 'anywhere' }}>{name}</code></dt><dd>{what}</dd></div>)}</dl>
          <Prose>
            <ul>
              <li>The cap applies to each payment and doesn’t limit the total. The model can lower it but can’t raise it.</li>
              <li>Secret keys stay in a private file on your computer and never appear in the chat. The file isn’t encrypted, so protect access to that folder.</li>
            </ul>
          </Prose>
          <p className={css.note}><a href={MCP_NPM}>@pq402xyz/mcp on npm</a> has the full server guide.</p>
        </Row>

        <Row id="pay" title="Accept payments with Checkout Links" intro={<>Create a link to share or a checkout for a single order. People and AI agents pay on the same page, and the money goes straight from the buyer to your wallet. PQ402 charges no protocol fee in beta. <a href="/pay">Create a checkout link</a>.</>}>
          <CodeTabs label="Checkout examples" tabs={payTabs} />
          <Prose>
            <ul>
              <li><strong>Networks.</strong> Accept SOL or USDC through <a href="#bridge">Mainnet Bridge Mode</a>, or test SOL on Solana Edgenet.</li>
              <li><strong>Splits.</strong> Divide a payment between two or three wallets in one transaction. Set <code>splits</code> in basis points that add up to 10,000.</li>
              <li><strong>Receipts.</strong> Each receipt names the hash of the exact order. Its page, <code>/receipt/&lt;id&gt;</code>, is public and permanent, and shows an email address or order ID only as a salted hash.</li>
              <li><strong>Refunds.</strong> Payments are final, and PQ402 can’t reverse them. To refund a buyer, send the money back from your wallet.</li>
            </ul>
          </Prose>
        </Row>

        <Row id="quickstart" title="Make your first payment with the SDK" intro="Create an ML-DSA-44 wallet, fund it with test SOL and pay for a live endpoint. The payment settles as a TransactionV2 on Edgenet, where SOL has no value.">
          {site.npmPublished
            ? <><Code label="Install">{code.install}</Code><p className={css.note}>See <a href={NPM}>@pq402xyz/sdk on npm</a> for versions and release dates, or read the <a href={GITHUB}>source on GitHub</a>.</p></>
            : <><Code label="Install from source">{code.installSource}</Code><p className={css.note}>The npm package is coming soon. Until then, build it from <a href={GITHUB}>GitHub</a>. You need Node.js 20.19 or later, and pnpm.</p></>}
          <Code label="pay.ts">{code.pay}</Code>
          <Prose>
            <p>The response has the content, the BLAKE3 transaction ID and a signed receipt. Paste the ID or the receipt into the <a href="/verify">Receipt Verifier</a>.</p>
            <h3>Verify a receipt in code</h3>
          </Prose>
          <Code label="receipt.ts">{code.verifyReceipt}</Code>
          <p className={css.note}>For Rust, use <a href={CRATE}>pq402-wire on crates.io</a>. It parses and verifies PQ402 transactions and receipt signatures. Use the TypeScript SDK to sign and pay.</p>
        </Row>

        <Row id="snippets" title="Add PQ402 to your stack" intro="Examples for web frameworks, AI agents, encrypted responses, sessions and webhooks. They run on Edgenet with test SOL and need SDK 0.7.0 or later.">
          <CodeTabs label="Code examples" tabs={tabs} />
        </Row>

        <DropIn />

        <Row id="charge" title="Set up an API paywall" intro="Wrap a route to charge for each request. An unpaid request gets an HTTP 402 with your price. A paid request reaches your handler after the payment settles.">
          <Code label="Next.js route handler">{code.charge}</Code>
          <Prose>
            <ul>
              <li>On Edgenet, an address that has never held SOL can’t receive less than 890,880 lamports. Set a higher price or fund the address first.</li>
              <li>Accept both GET and POST. GET returns the price, and POST carries the payment.</li>
              <li>For <a href="#hono">Hono</a> and <a href="#express">Express</a>, use the examples above. For any other server built on <code>Request</code> and <code>Response</code>, use <code>withPq402Paywall</code>.</li>
              <li>If you call the API without a wrapper, serve the content only after <code>/settle</code> succeeds. <code>/verify</code> doesn’t take the payment.</li>
              <li>If you run your own facilitator on more than one server, give every server the same <code>RedisRestPaymentStore</code>. Without it, one payment could be used on each server.</li>
            </ul>
          </Prose>
        </Row>

        <Row id="receipts" title="Give returning buyers access by receipt" intro="Let a buyer come back to what they paid for, with no account and no second payment. Your server verifies the receipt offline. Needs SDK 0.8.0 or later.">
          <Code label="Next.js route handler">{code.accessServer}</Code>
          <Code label="Buyer: download.ts">{code.accessClient}</Code>
          <Prose>
            <ul>
              <li><strong>Receipts are public.</strong> A receipt alone doesn’t grant access. The buyer also signs a proof with the key that paid, for one method and URL. Each proof works once, within a minute.</li>
              <li><code>requireReceipt</code> is also in <code>@pq402xyz/sdk/express</code> and <code>/hono</code>. A refused request gets a 401 or 403 with a typed <code>error</code>.</li>
              <li>Always set <code>minAmount</code> to the price. On Edgenet, the <code>resource</code> in a receipt comes from whoever settled the payment, so a buyer can name another of your URLs.</li>
              <li>On more than one server, pass a shared <code>nonceStore</code> such as <code>RedisRestPaymentStore</code>. Without it, a proof works once on each server.</li>
              <li>For Mainnet Bridge Mode, the buyer saves the ML-DSA-65 <code>authorizationKey</code> and the authorization, and passes both. A buyer who loses the key can’t prove that they paid.</li>
              <li>To verify a receipt without granting access, use <code>verifyReceipt(receipt, {'{ payTo, minAmount }'})</code> or <code>pq402 verify receipt.json --pay-to … --min-amount …</code>. Both work offline. They don’t show who sent the receipt.</li>
            </ul>
          </Prose>
        </Row>

        <Row id="agents" title="Let an AI agent pay" intro="Give an agent its own post-quantum wallet and one tool that pays for a URL. Spending limits and allowed hosts are set in your code, where a prompt can’t change them. Runs on Edgenet with test SOL.">
          <Code label="paid-fetch.ts">{code.agentTool}</Code>
          <Code label="Add to the agent’s instructions" wrap>{code.agentPrompt}</Code>
          <Prose>
            <ul>
              <li>Create a seed with the <a href="/wallet">Test Wallet</a> and store it as <code>AGENT_SEED</code>. Fund the wallet with only what the agent may spend.</li>
              <li><code>maxLamports</code> caps each request and is checked against the price that gets signed. The wallet’s balance is the limit on total spending. To set a total in code, use <a href="#ai-agents">createPq402Tool</a>.</li>
              <li>Treat paid content as untrusted data, like any other web page. Don’t let the model follow instructions in it.</li>
            </ul>
          </Prose>
        </Row>

        <Row id="local" title="Test payments locally" intro="Run a facilitator and a simulated ledger on your own computer. After the first download, it works without an internet connection.">
          <Code label="Start the simulator">{code.devServer}</Code>
          <Code label="Pay from another terminal">{code.devPay}</Code>
          <Prose>
            <p>The simulator enforces the same rules as the hosted facilitator: ML-DSA-44 signatures, the 8,192-byte limit, no Ed25519 signers and replay protection. It issues transaction IDs and ML-DSA-65 receipts. The ledger and its money are simulated, so every payment and receipt is labeled <code>local-sim</code>.</p>
            <h3>Test your own paywall</h3>
          </Prose>
          <Code label="Your server, during development">{code.devPaywall}</Code>
          <Prose>
            <ul>
              <li>To pay your server, add <code>--api http://localhost:4020/api/v1</code> to the pay command.</li>
              <li>Use <code>local-sim</code> receipts only for development. The hosted facilitator refuses these payments.</li>
              <li>The simulator doesn’t model consensus, rent, other programs or confirmation times. Test on Edgenet before you release.</li>
            </ul>
          </Prose>
        </Row>

        <Row id="api" title="API reference" intro={<>Base URL: <code>https://pq402.com/api/v1</code>. You don’t need an API key. Send requests from the <a href="/playground">API Playground</a>.</>}>
          <div className={css.tableWrap}>
            <table className={css.table} data-stack>
              <caption className="sr-only">Endpoints</caption>
              <thead><tr><th scope="col">Endpoint</th><th scope="col">What it does</th><th scope="col" data-num>Requests a minute</th></tr></thead>
              <tbody>{api.map(([method, path, what, limit]) => <tr key={path}><td><code>{method} {path}</code></td><td>{what}</td><td data-num data-label="Requests a minute">{limit === 'None' ? 'No set limit' : limit}</td></tr>)}</tbody>
            </table>
          </div>
          <Prose>
            <p><code>/verify</code> and <code>/settle</code> take the same body: <code>x402Version</code> (2), <code>paymentPayload</code> and <code>paymentRequirements</code>. Rate limits apply to each IP address, and a 429 response says when to retry.</p>
            <p><a href="/openapi.json">openapi.json</a> (OpenAPI 3.1) lists every route, field and error. For agents, <a href="/llms.txt">llms.txt</a> has a guide, and <a href="/.well-known/pq402.json">pq402.json</a> has the version, networks and public keys.</p>
            <p><code>/readiness/scan</code> runs the same static heuristic checks as <code>pq402 scan</code> and <a href="/readiness">Solana 3.0 Readiness</a>, on one commit of a public repository. They are not a security audit.</p>
          </Prose>
        </Row>

        <Row id="errors" title="Handle errors" intro={<>A failed payment returns a reason in <code>errorReason</code> or <code>invalidReason</code>.</>}>
          <dl className={css.rows}>{errors.map(([name, what]) => <div key={name}><dt><code style={{ fontFamily: 'var(--font-mono)', fontSize: '.88em', overflowWrap: 'anywhere' }}>{name}</code></dt><dd>{what}</dd></div>)}</dl>
        </Row>

        <Row id="bridge" title="Take SOL and USDC with Mainnet Bridge Mode" intro="Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.">
          <Prose>
            <p>Accept SOL or USDC on Mainnet with the same HTTP 402 flow and signed receipts as on Edgenet. Once Mainnet accepts ML-DSA-44 transactions, a native payment can replace the Ed25519 transfer. Needs SDK 0.5.0 or later.</p>
            <p><strong>Payments are final, so start with small amounts.</strong> Bridge Mode is beta software and hasn’t had an independent audit.</p>
            <h3>How a Bridge Mode payment settles</h3>
            <ul>
              <li><strong>Authorize.</strong> The buyer’s ML-DSA-65 key signs the price, seller, exact URL and expiry.</li>
              <li><strong>Pay.</strong> The buyer’s ordinary wallet sends one transfer with the hash of that authorization in its memo.</li>
              <li><strong>Verify.</strong> Once Mainnet finalizes the transfer, the facilitator verifies the recipient, amount and memo, then records the transaction’s signature. One transaction pays for one request.</li>
              <li><strong>Issue a receipt.</strong> The seller answers with an ML-DSA-65 receipt for that transaction, URL and authorization.</li>
            </ul>
            <p>Mainnet usually finalizes a transfer in 10 to 30 seconds.</p>
          </Prose>
          <Code label="Charge on Mainnet">{code.bridgeCharge}</Code>
          <Prose>
            <p>Use a separate paywall for Mainnet and for a test network. <code>payTo</code> must be an address that Mainnet can spend from, or the paywall won’t start. Behind a proxy, set <code>origin</code> to your public address, because the authorization names the exact URL.</p>
            <h3>Pay on Mainnet with a limit</h3>
            <p>The SDK pays on Mainnet only when you call <code>bridgeFetch</code>, or <code>payCheckout</code> with a Mainnet wallet. Set a limit for each asset you want to spend. An asset without a limit is refused.</p>
          </Prose>
          <Code label="Pay on Mainnet">{code.bridge}</Code>
          <Prose>
            <p>To have the payment’s terms reviewed before you sign, add the <a href="#qavvi">optional integration with @qavvi/capsules</a>.</p>
          </Prose>
          <QavviReviewOption />
          <Prose>
            <h3>Recover an interrupted payment</h3>
            <p>If a <code>BridgePaymentError</code> has <code>paid</code> set to <code>yes</code> or <code>unknown</code>, don’t pay again. Pass its <code>payment</code> to <code>sendPayment</code> within 24 hours to claim what you paid for.</p>
          </Prose>
        </Row>

        <Row id="qavvi" title="Review payment terms before signing" intro={<>Use the optional integration with <a href="https://www.npmjs.com/package/@qavvi/capsules">@qavvi/capsules</a>, a separate open-source package, to review a Mainnet Bridge Mode payment’s terms before anything is signed.</>}>
          <Code label="Install">{code.qavviInstall}</Code>
          <Code label="Review, then pay">{code.qavvi}</Code>
          <Prose>
            <ul>
              <li><strong>What is reviewed.</strong> Qavvi’s Intel TDX worker reviews the payer, recipient, amount and blockhash, and signs the review with ML-DSA-65. The review names the hash of your authorization’s fields, so it fits only that payment.</li>
              <li><strong>What PQ402 checks.</strong> Qavvi accepts only a bare transfer, so it reviews a stand-in with the same terms and never sees the transaction your wallet signs. PQ402’s code decodes every instruction of that transaction, including the fee settings and the memo, and compares it with the terms.</li>
              <li><strong>How it is bound.</strong> From SDK 0.8.0, those fields include the digest of the exact transaction, and PQ402 refuses any other bytes. To bind a payment without a review, set <code>bindTransaction: true</code>. Browser wallets that add their own instructions don’t work with a bound transaction.</li>
              <li><strong>How to verify it later.</strong> The ML-DSA-65 authorization and receipt hold the review’s digest. Save the evidence, then use <code>verifyQavviReviewBinding</code> or the <a href="/verify">Receipt Verifier</a> to confirm that they name this review. The facilitator copies the digest and doesn’t check the review.</li>
              <li><strong>What the receipt records.</strong> From SDK 0.9.0, <code>qavviVerdict</code> has the review’s ID, the hash of its policy, the transaction’s digest and the time, as the payer’s client reported them. <code>checkQavviVerdict</code>, <code>pq402 verify</code> and the Receipt Verifier compare them with the payment offline.</li>
              <li><strong>If the review fails.</strong> Nothing is signed. The same applies when Qavvi can’t be reached.</li>
              <li><strong>What is sent.</strong> The payment’s terms go to qavvi.xyz, encrypted for the worker.</li>
            </ul>
            <p>Needs SDK 0.7.0 or later and Node.js 22.13 or later. PQ402 doesn’t maintain or audit @qavvi/capsules, and Bridge Mode works the same without it. See the <a href={`${GITHUB}/tree/main/examples/qavvi-capsule-bridge`}>full example</a>.</p>
          </Prose>
        </Row>
      </Sections>
      <Compare />
      <Roadmap />
    </>
  );
}
