import { Block, Card, Cards, Field, Fields, H2, H3, Note, Step, Steps, Tab, Tabs } from '@/components/docs/kit';
import * as sample from '@/content/docs/samples/agents';
import { MCP_NPM } from '@/content/site-map';
import * as code from '@/content/snippets';

export default <>
  <p>The PQ402 MCP server adds five tools to Claude, Cursor or any other MCP client. Add it, then ask your agent to pay for a URL. It makes a wallet, funds it with test SOL, pays and verifies the receipt.</p>
  <p>You need Node.js 20.19 or later. The server is in beta and hasn’t been independently audited. It pays only with money that has no value: on Solana’s temporary test network while that runs, or on a <a href="#offline">local simulator</a>. It can’t pay on Mainnet.</p>

  <H2 id="setup">Add the server</H2>
  <Tabs label="MCP client">
    <Tab name="Claude Desktop" title="claude_desktop_config.json" code={code.mcpConfig}><p>Open Settings, Developer, Edit Config. Add this configuration, then quit and reopen the app.</p></Tab>
    <Tab name="Claude Code" title="Terminal" lang="bash" code={code.mcpClaudeCode}>
      <p>Run this in your project. To share the server with your team instead, put this file in the project’s root folder. Claude Code asks each person to approve it.</p>
      <Block title=".mcp.json" code={code.mcpConfig} />
    </Tab>
    <Tab name="Cursor" title="~/.cursor/mcp.json" code={code.mcpConfigCursor}><p>For one project, use <code>.cursor/mcp.json</code> in its root folder. Restart Cursor after saving.</p></Tab>
  </Tabs>

  <H2 id="walkthrough">Make a payment</H2>
  <Steps>
    <Step title="Ask your agent to pay">
      <p>The URL answers HTTP 402 with a price of 1,000 lamports. If the test network isn’t running, start the <a href="#offline">local simulator</a> and ask for <code>http://localhost:4020/protected</code> instead.</p>
      <Block title="Prompt" lang="text" wrap code={code.mcpPrompt} />
    </Step>
    <Step title="The agent pays on the test network">
      <p><code>pq402_pay_edgenet</code> creates a temporary wallet, funds it with test SOL and settles one TransactionV2. The payer and the facilitator both sign it with ML-DSA-44.</p>
      <Block title="pq402_pay_edgenet input" lang="json" code={code.mcpPayInput} />
      <Block title="pq402_pay_edgenet result, shortened" lang="json" code={code.mcpPayResult} />
    </Step>
    <Step title="The agent verifies the receipt">
      <p>The agent passes the full <code>receipt</code> to <code>pq402_verify_receipt</code>, which checks its ML-DSA-65 signature and signer on your computer. <code>trusted</code> means that pq402.com signed the receipt and saw the payment confirmed. A receipt doesn’t cover what the seller delivered.</p>
      <p>An app may show the model only the text of a result, without the full receipt. The payment tool has already checked it, so this step is optional.</p>
      <Block title="pq402_verify_receipt result, shortened" lang="json" code={code.mcpVerifyResult} />
    </Step>
  </Steps>

  <H2 id="tools">Tools</H2>
  <H3 id="pay">pq402_pay_edgenet</H3>
  <p>Requests a URL with GET. If it answers 402, the tool pays once, checks the receipt and returns the content. If the URL asks for no payment, only its status comes back.</p>
  <p>For a <a href="/docs/checkout">PQ402 checkout</a>, use its API address, such as <code>https://pq402.com/api/v1/pay/pl_…</code>. Given its page, the tool names that address and pays nothing. A checkout that needs buyer details, unlocks content, sells agent credits or takes real money is paid on its page, or with <a href="/docs/sdk#pay-checkout"><code>payCheckout</code></a>.</p>
  <Fields title="Input">
    <Field name="url" type="string" required>An https URL without a login, or http on localhost. At most 4,096 characters.</Field>
    <Field name="maxLamports" type="integer">Refuse a higher price. It can only lower your <code>PQ402_MAX_LAMPORTS</code>.</Field>
    <Field name="from" type="string">The address of a wallet made by <code>pq402_keygen</code>, with test SOL in it. A new wallet is empty, and paying from it fails. Without this field, a temporary wallet is funded from the faucet.</Field>
  </Fields>
  <Fields title="Result">
    <Field name="outcome" type="string"><code>paid</code>: the receipt proves it. <code>no_payment</code>: the URL asked for none. If the URL is the page of a PQ402 checkout, the text says how to pay it. <code>unproven</code>: the payment was sent and may have gone through. <code>blocked</code>: the <a href="#guard">optional guard</a> or your <a href="#spending-rules">spending rules</a> stopped it, and nothing was sent.</Field>
    <Field name="payment" type="object | null">The transaction ID, network, amount in lamports, payer and recipient. <code>simulated</code> is true if the terms say <code>local-sim</code>. <code>simulatedAccordingTo</code> then says who confirms it: the <code>facilitator</code> that you set in <code>PQ402_API</code>, or only the <code>seller</code>.</Field>
    <Field name="receipt" type="object | null">The full signed receipt, or null if it doesn’t prove this payment. <code>receiptProblem</code> says why.</Field>
    <Field name="receiptUrlMatches" type="boolean | null">False if the receipt names another URL than the one that was paid. The seller chooses that URL. The payment is still <code>paid</code>.</Field>
    <Field name="untrustedText" type="object">Only if there is any: short texts that the seller or another server chose, such as the reason for a refusal. They are never in the tool’s own statements.</Field>
    <Field name="untrustedBody" type="string | null">What the seller returned, cut to 4,000 characters.</Field>
  </Fields>
  <H3 id="verify">pq402_verify_receipt</H3>
  <p>Checks a receipt’s ML-DSA-65 signature and who signed it, without a network request. The <code>result</code> is <code>trusted</code>, <code>unknown_signer</code> or <code>invalid</code>.</p>
  <Fields title="Input">
    <Field name="receipt" type="object | string" required>The receipt as an object, as JSON, or as the base64 value of the <code>X-PQ402-RECEIPT</code> header.</Field>
    <Field name="trustedKey" type="string">Trust this base64 ML-DSA-65 key instead of pq402.com’s. Take it from the facilitator, never from the receipt.</Field>
  </Fields>
  <H3 id="keygen">pq402_keygen</H3>
  <p>Creates an ML-DSA-44 wallet and saves it in a new file on your computer. Returns the address, the public key and the file’s path, never the seed. It takes no input. The wallet is empty and works only on the test network and the local simulator, so never send Mainnet funds to it.</p>
  <H3 id="check-wallet">pq402_check_wallet</H3>
  <p>Shows whether a Mainnet wallet’s Ed25519 public key is exposed, with its balance and history. The address is sent to pq402.com.</p>
  <Fields title="Input">
    <Field name="address" type="string" required>A public Mainnet address in base58. Anything that isn’t an address is refused before it leaves your computer. Never pass a seed phrase or secret key.</Field>
  </Fields>
  <H3 id="status">pq402_status</H3>
  <p>Shows whether the facilitator can settle payments now, which network it uses and which key signs its receipts. It takes no input.</p>

  <H2 id="settings">Settings</H2>
  <p>Every setting is optional, but an empty limit stops the server at start. Set them under <code>env</code>, next to <code>args</code>, where the model can’t change them. This one lowers the cap to 0.001 SOL for each payment.</p>
  <Block title="claude_desktop_config.json" code={sample.mcpSettings} />
  <p>In Claude Code, name each one before the <code>--</code>.</p>
  <Block title="Terminal" lang="bash" code={code.mcpClaudeCodeSettings} />
  <Fields>
    <Field name="PQ402_MAX_LAMPORTS" type="default 10000000">The most one payment can cost. The default is 0.01 SOL.</Field>
    <Field name="PQ402_KEY_DIR" type="default ~/.pq402/keys">Where wallets are saved, as an absolute path to a folder that only you can open.</Field>
    <Field name="PQ402_API" type="default https://pq402.com/api/v1">The facilitator to trust. For a local payment, the default is the simulator that asks for it.</Field>
    <Field name="PQ402_QAVVI_GUARD" type="default off"><code>1</code> turns on the <a href="#guard">optional Qavvi guard</a>, like the <code>--qavvi-guard</code> option.</Field>
    <Field name="PQ402_QAVVI_MAX_LAMPORTS" type="default PQ402_MAX_LAMPORTS">The most one payment can cost under that guard.</Field>
  </Fields>

  <H2 id="spending-rules">Spending rules</H2>
  <p>From 0.11.0, you can set limits for a day, an end date and a freeze, on top of <code>PQ402_MAX_LAMPORTS</code>. They are off until you set one, under <code>env</code> like the settings above.</p>
  <Block title="claude_desktop_config.json" code={sample.mcpSpendingRules} />
  <Fields>
    <Field name="PQ402_MAX_LAMPORTS_PER_DAY">The most to pay in any 24 hours, to everyone together.</Field>
    <Field name="PQ402_MAX_LAMPORTS_PER_SELLER_PER_DAY">The most to pay one seller in any 24 hours. A seller is the origin of the URL. A dot at the end of the name makes no difference, and <code>localhost</code>, <code>127.0.0.1</code>, <code>[::1]</code> and the other names of this computer, such as <code>shop.localhost</code>, are one seller if the port is the same.</Field>
    <Field name="PQ402_EXPIRES_AT">No payment is made from this time on. It needs a time zone, such as <code>2027-12-31T00:00:00Z</code>.</Field>
    <Field name="PQ402_FREEZE_AFTER">Freezes all payments after this many blocked payments in a row.</Field>
    <Field name="PQ402_POLICY_DIR" type="default ~/.pq402/policy">Where the state is kept, as an absolute path to a folder that only you can open. It survives a restart.</Field>
  </Fields>
  <p><strong>Check that your rules hold.</strong> At start, the server’s log lists them. A misspelled name is ignored. If your agent has no <code>pq402_policy_status</code> tool, no rules are active.</p>
  <p>With a rule set, the server has two more tools: <code>pq402_policy_status</code> shows what is left, and <code>pq402_stop_payments</code> stops all payments. You can also stop them in a terminal. A stop works in every app that has rules and uses the same folder. Resume in a terminal: no tool can do it. If you set <code>PQ402_POLICY_DIR</code>, set it for these commands too.</p>
  <Block title="Terminal" lang="bash" code={sample.mcpStop} />
  <ul>
    <li><strong>Apps on one computer share the state.</strong> Give each the same rules: an app without rules isn’t limited, counted or stopped.</li>
    <li><strong>A stop can’t call back a payment that already left.</strong> Resuming doesn’t clear what was spent.</li>
    <li><strong>If every payment is refused because another app is preparing one,</strong> a lock may be stuck. Quit every app that runs a PQ402 server, then delete the files in the folder whose names start with <code>lock</code>.</li>
    <li><strong>The rules run in this server, not on the blockchain.</strong> Whoever has the wallet’s key can ignore them. So can an agent that can run commands or change files as you.</li>
  </ul>

  <H2 id="security">Security</H2>
  <ul>
    <li><strong>The cap applies to each payment, not to the total.</strong> The model can lower it but can’t raise it. For a total, set <a href="#spending-rules">spending rules</a>. Keep only what you can lose in a wallet.</li>
    <li><strong>Key files aren’t encrypted.</strong> Secret keys never appear in the chat, and other users can’t read the files. On Windows, the folder’s own permissions apply. An agent that can read your files can read them too.</li>
    <li><strong>A payment is never retried.</strong> If a receipt doesn’t arrive, the server asks the facilitator for it once. If the payment is still <code>unproven</code>, look up its transaction ID in the <a href="/verify">Receipt Verifier</a> before you pay again. If it shows no record, look again after two minutes, because the payment can still land.</li>
    <li><strong>A cancelled call may have paid.</strong> If you stop the tool or your app stops waiting, a payment that was already sent can still settle. Its transaction ID is in the server’s log.</li>
    <li><strong>A settled payment isn’t an error.</strong> When the outcome is <code>paid</code>, <code>isError</code> is <code>true</code> only if the seller answered with a status of 400 or higher. The text then says not to pay again.</li>
    <li><strong>What a seller returns is untrusted.</strong> The result marks it so, but it can still try to mislead a model. Review what your agent does with it.</li>
    <li><strong>Redirects aren’t followed.</strong> Give the final URL.</li>
  </ul>

  <H2 id="offline">Work offline</H2>
  <p>Start the <a href="/docs/local">local simulator</a> in a terminal, then ask your agent to pay <code>http://localhost:4020/protected</code>.</p>
  <Block title="Terminal" lang="bash" code={code.devServer} />
  <p>Results and receipts say <code>local-sim</code>. Without <code>PQ402_API</code>, only the seller’s own address says that it is a simulator, and the result tells you so. If your own local server uses the simulator from another port, set <code>PQ402_API</code> to <code>http://localhost:4020/api/v1</code>.</p>

  <H2 id="guard">Optional Qavvi guard</H2>
  <p>An optional integration with <a href="https://www.npmjs.com/package/@qavvi/capsules">@qavvi/capsules</a>, a separate project. It checks each payment on the test network before it is signed and blocks one above your limit. The guard is off by default. It needs version 0.9.0 or later of the MCP server and Node.js 22.13 or later. The package isn’t installed with the server, so name both.</p>
  <Block title="claude_desktop_config.json" code={sample.mcpGuard} />
  <ol>
    <li>PQ402 compares every byte of the transaction with the payment.</li>
    <li>The policy check in <code>@qavvi/capsules</code> runs on your computer. A payment above the limit stops here, and nothing is sent to Qavvi.</li>
    <li>Qavvi’s Intel TDX worker makes the same check and signs it. The payer, recipient, amount and blockhash go to qavvi.xyz, encrypted for the worker.</li>
  </ol>
  <ul>
    <li><strong>It fails closed.</strong> If the package is missing, the server doesn’t start. If Qavvi can’t be reached, nothing is signed.</li>
    <li><strong>A blocked call</strong> has the outcome <code>blocked</code>, with a <code>reason</code> and the code <code>qavvi_policy_refused</code> or <code>qavvi_review_failed</code>. A payment that passed has <code>qavviReview</code> in its result. The receipt doesn’t name the review.</li>
    <li><strong>Qavvi sees a stand-in</strong> with the same payer, recipient, amount and blockhash, not the transaction that is signed. The review’s challenge commits to that transaction.</li>
    <li><strong>It works only on the test network.</strong> Payments to a local simulator are blocked while the guard is on.</li>
  </ul>
  <Note kind="warning" title="Not audited by PQ402"><p>PQ402 hasn’t audited <code>@qavvi/capsules</code>. It runs in the same process as the wallet key.</p></Note>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/directory" title="Paid APIs">Three URLs that charge by the request.</Card>
    <Card href="/docs/agents" title="Agent payments">Build the same thing into your own agent, with a total budget.</Card>
    <Card href="/docs/api/sessions" title="Sell tools over MCP">See how paid MCP tools use sessions and vouchers.</Card>
    <Card href={MCP_NPM} title="@pq402xyz/mcp on npm">Versions and the full server guide.</Card>
  </Cards>
</>;
