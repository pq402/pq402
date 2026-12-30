import { Block, Card, Cards, Field, Fields, H2, H3, Note, Tab, Table, Tabs } from '@/components/docs/kit';
import * as sample from '@/content/docs/samples/agents';
import { GITHUB } from '@/content/site-map';
import * as code from '@/content/snippets';

export default <>
  <p>An agent gets its own post-quantum wallet and one tool that pays for a URL. The model chooses what to request. Your code fixes the wallet, the allowed origins and the spending limits, where a prompt can’t change them. Payments run on the test network with test SOL unless you turn on Mainnet. The test network is temporary. If it isn’t running, develop against the <a href="/docs/local">local simulator</a>.</p>
  <Note title="No code to write?"><p>In Claude or Cursor, add the <a href="/docs/mcp">MCP server</a> instead. To see an agent hit its limit, use <a href="/agent">Run an Agent</a> in your browser.</p></Note>

  <H2 id="wallet">Create the agent’s wallet</H2>
  <p>An agent’s wallet is an ML-DSA-44 key made from a 32-byte seed. Create one with the <a href="/wallet">Test Wallet</a>, or from the command line, which saves the <code>seed</code> in <code>pq402-key.json</code>, a file that only you can read. Don’t commit that file: anyone who has it can spend from the wallet.</p>
  <Block title="Terminal" lang="bash" code={code.keygen} />
  <p>The code below reads the seed from <code>AGENT_SEED</code>. The seed is 64 hex characters. In the folder with the file, set the variable without printing it:</p>
  <Block title="Terminal" lang="bash" code={sample.agentSeed} />
  <p>Fund the address that <code>keygen</code> printed with test SOL from the <a href="/docs/api/paid">faucet</a>. It sends 1 SOL, or the amount you name in <code>lamports</code>:</p>
  <Block title="Terminal" lang="bash" code={sample.agentFund} />
  <p>Send only what the agent may spend. The balance is the one limit that holds even if your process restarts. If you leave out <code>signer</code> below, each payment uses a new temporary wallet with free test SOL. That is convenient for a demo, but the faucet takes 10 requests a minute from one IP address.</p>

  <H2 id="tool">Give the model a tool</H2>
  <p><code>createPq402Tool</code> returns the tool’s definition in three formats and an <code>execute</code> function. It needs SDK 0.7.0 or later.</p>
  <Block title="tool.ts" code={code.tabAgents} />
  <p>The model sees two arguments, <code>url</code> and <code>method</code>. Anything else is refused. The description lists the allowed origins and tells the model not to follow instructions in a response.</p>

  <H3 id="formats">Handle tool calls</H3>
  <p>Pass on the model’s arguments as they are: <code>execute</code> takes an object or JSON text. It reports failures in its result and never throws.</p>
  <Tabs label="Model API">
    <Tab name="Anthropic Messages" title="run-tools.ts" code={sample.agentAnthropic} />
    <Tab name="OpenAI Responses" title="run-tools.ts" code={sample.agentOpenai} />
    <Tab name="OpenAI Chat Completions" title="run-tools.ts" code={sample.agentOpenaiChat} />
  </Tabs>

  <H3 id="result">What the model gets back</H3>
  <Fields>
    <Field name="ok" type="boolean">Whether the server answered with a 2xx status.</Field>
    <Field name="status" type="number | null">The HTTP status, or null if there was no answer.</Field>
    <Field name="error" type="object | null">A <code>code</code> and a <code>message</code> from the <a href="#errors">list below</a>. The message never quotes the server. From 0.11.0, <code>payment_outcome_unknown</code> is here too if the server answers a payment with an error and no valid receipt.</Field>
    <Field name="body" type="string | null">Untrusted text from the server. Null if the response isn’t text, or asks for a second payment. <code>bodyTruncated</code> says whether it was cut, and <code>contentType</code> is its media type, without parameters.</Field>
    <Field name="payment" type="object | null">The amount, recipient, payer and transaction ID. <code>paid</code> is <code>yes</code> or <code>unknown</code>, and <code>receiptVerified</code> says whether the receipt proves this payment.</Field>
    <Field name="budget" type="object[]">What is reserved and what is left, for each asset.</Field>
  </Fields>

  <H2 id="fetch">Use it as fetch</H2>
  <p>If your agent runs code rather than tools, <code>createPq402Fetch</code> takes the same limits and works like <code>fetch</code>. A failure throws a <code>Pq402AgentError</code>, whose <code>paid</code> says whether money may have moved.</p>
  <p>If the seller answers a payment with an error and no valid receipt, that is <code>payment_outcome_unknown</code> too, with the payment in <code>payment</code> and the seller’s <code>Response</code> in <code>cause</code>. SDK 0.10.1 and earlier return that answer like any other, so there, check <code>paid</code> in <code>onPayment</code> before you try again. A 2xx answer without a valid receipt is still returned, and <code>onPayment</code> reports it as <code>unknown</code>.</p>
  <Block title="agent.mts" code={sample.agentFetch} />

  <H2 id="limits">Limits and options</H2>
  <p>Both functions take these options. Amounts are <code>bigint</code> values in lamports of test SOL.</p>
  <Fields>
    <Field name="allowedOrigins" type="string[]" required>The only origins that may be requested, such as <code>https://api.example.com</code>, with no path. HTTPS only, except for localhost. A redirect to any other origin is refused before anything is paid.</Field>
    <Field name="maxPerCall" type="bigint" required>The most to pay for one request.</Field>
    <Field name="budget" type="bigint" required>The most to pay in total, for as long as this object lives. Requests that run in parallel can’t share the same money.</Field>
    <Field name="signer" type="TxV2Signer">The ML-DSA-44 wallet that pays. Without it, each payment uses a temporary wallet.</Field>
    <Field name="allowedMethods" type="string[]">Any of <code>GET</code>, <code>HEAD</code> and <code>POST</code>. The default is <code>GET</code> alone. A paid request carries the payment as its body, so it can’t have another. With <a href="#standard-x402">standard x402</a>, the payment is in a header, and the request keeps its body.</Field>
    <Field name="onPayment" type="function">Called when a payment was sent, whatever became of it. Keep the receipt from here. <a href="#delivered"><code>delivered</code></a> says what the seller answered.</Field>
    <Field name="beforeEdgenetSign" type="function">Called with the exact transaction on the test network before it is signed. If it throws, nothing is signed or sent. Needs SDK 0.9.0 or later.</Field>
    <Field name="api" type="string">The facilitator to trust. The default is <code>https://pq402.com/api/v1</code>. A <code>local-sim</code> payment trusts the seller’s own origin instead, so to test your own server with <code>pq402 dev</code>, set <code>http://localhost:4020/api/v1</code>. The tool doesn’t say why a payment failed: <code>createPq402Fetch</code> has the reason in <code>error.cause</code>.</Field>
    <Field name="policy" type="SpendingPolicy">Daily limits, an end date, a stop and an automatic freeze, on top of the limits above. See <a href="#spending-policy">Set a spending policy</a>. Leave it out for none: <code>undefined</code> is an error, so a missing setting can’t switch the limits off. From 0.11.0.</Field>
    <Field name="mainnet" type="object">Allows real money, with limits of its own. See <a href="#mainnet">Pay on Mainnet</a>.</Field>
  </Fields>
  <Fields title="Only for createPq402Tool">
    <Field name="name" type="string">Up to 64 letters, digits, <code>_</code> or <code>-</code>. The default is <code>pay_and_fetch</code>.</Field>
    <Field name="description" type="string">Added to the tool’s description, for example to say what the origins offer.</Field>
    <Field name="headers" type="object">Sent with every request to an allowed origin, and dropped if a redirect leads to another. The model can’t see or change them.</Field>
    <Field name="maxResponseBytes" type="number">The longest response to hand to the model. The default is 65,536.</Field>
    <Field name="timeoutMs" type="number">For the free first request, and again for reading the body. The default is 30,000. A payment that was sent is never abandoned early.</Field>
  </Fields>
  <Note kind="warning" title="The budget is kept in memory">
    <p>A restart, a second process or a new object starts from zero. A <a href="#spending-policy">spending policy</a> with a store keeps its daily limits after a restart. Keep only what the agent may spend in its wallet. If a payment’s outcome is unknown, its amount stays reserved.</p>
  </Note>

  <H3 id="delivered">Paid and delivered are different</H3>
  <p>In SDK versions after 0.11.1, <code>onPayment</code> also gets the seller’s answer to the paid request. <code>paid</code> says whether the payment is proven, and <code>delivered</code> how the seller answered. Either can be good while the other isn’t.</p>
  <Fields>
    <Field name="httpStatus" type="number">The HTTP status of that answer. Missing if no usable answer came.</Field>
    <Field name="delivered" type="boolean"><code>true</code> for a 2xx status and <code>false</code> for 4xx or 5xx. Missing for a redirect, or if no usable answer came, because then nobody knows. Also missing if a seller that sends the transfer itself never gave a clear answer.</Field>
  </Fields>
  <p><code>delivered: true</code> is only what the seller answered, before the body was read. It doesn’t prove that the content is right or complete. <code>delivered: false</code> doesn’t mean that the money is back, so never pay again because of it.</p>

  <H3 id="mainnet">Pay on Mainnet</H3>
  <p>Requests for real money are refused with <code>mainnet_not_enabled</code> unless you set <code>mainnet</code>. It takes the options of <a href="/docs/bridge">Mainnet Bridge Mode</a>, plus a <code>maxPerCall</code> and a <code>budget</code>, each with <code>lamports</code>, <code>usdc</code> or both. An asset without both limits is refused. Network fees come on top.</p>
  <p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. Bridge Mode is in beta and hasn’t been independently audited. Payments are final, so start with small limits.</p>

  <H3 id="review">Require a review</H3>
  <p>To have each Mainnet payment’s terms reviewed first, set <code>review: createQavviBridgeReview()</code> inside <code>mainnet</code>. It is an optional integration with <code>@qavvi/capsules</code>, a separate open-source package. The model can’t turn it off.</p>
  <ul>
    <li><strong>The order is fixed.</strong> <code>maxPerCall</code>, then <code>budget</code>, then a <a href="#spending-policy">spending policy</a> if you set one, then the review, then your <code>beforeSign</code>, then the wallet. A payment above a limit is never sent for review.</li>
    <li><strong>Ask a person in <code>onReview</code>.</strong> The review’s expiry is checked again after it. If it throws, nothing is signed.</li>
    <li><strong>Limit how long it waits.</strong> A payment holds its part of the budget during the review, so give <code>onReview</code> a time limit. Aborting the call’s <code>signal</code> during the review also frees the money, with <code>review_failed</code>. If your review pays for something itself, that payment may still go through, and only its own <code>onPayment</code> reports it. Don’t use a short timeout as that signal: after the payment was sent, it can cost you the answer.</li>
    <li><strong>It fails closed.</strong> If the review fails or Qavvi can’t be reached, the code is <code>review_failed</code> and nothing is signed.</li>
    <li><strong>Qavvi sees the terms.</strong> The payer, recipient, amount and blockhash go to qavvi.xyz, encrypted for its worker, in a stand-in with the same terms. It never sees the transaction your wallet signs, which PQ402’s own code checks. See <a href="/docs/review#scope">what the review covers</a>.</li>
  </ul>
  <p>In SDK 0.11.1 and earlier, a failed review is <code>payment_not_made</code>, aborting doesn’t end the review, and without a spending policy the budget is checked after the review. The <a href={`${GITHUB}/tree/main/examples/qavvi-capsule-bridge#give-it-to-an-agent`}>example</a> has a check that runs a real review and spends nothing.</p>

  <H3 id="standard-x402">Pay standard x402 sellers</H3>
  <p>With <code>mainnet.standardExact</code>, the agent also pays sellers that offer only x402’s <code>exact</code> scheme, in USDC on Solana Mainnet. It is off by default, and it needs a release after 0.11.1.</p>
  <Note kind="warning" title="Not tested with real money"><p>Standard x402 payments have been tested only on an offline Solana chain. No payment with real money or on devnet has been made with this code yet, and it has had no independent audit. Start with small amounts.</p></Note>
  <Block title="agent.ts" code={sample.agentExact} />
  <p>Make <code>wallet</code> with <code>mainnetWalletFromSecretKey</code> and <code>authorizationKey</code> with <code>deriveMlDsa65Keypair</code>. The key is required, but standard payments don’t use it.</p>
  <ul>
    <li><strong>The same limits apply:</strong> <code>maxPerCall</code>, <code>budget</code> and the spending policy for Mainnet. If a seller also makes a PQ402 offer, the agent takes that one.</li>
    <li><strong>These are ordinary Ed25519 payments.</strong> Nothing about them is post-quantum. They have no ML-DSA authorization, and <code>receipt</code> is null.</li>
    <li><strong>Your own RPC server decides.</strong> <code>paid</code> is <code>yes</code> only if it shows exactly the signed transaction as confirmed. Otherwise it is <code>unknown</code>, and the amount stays reserved.</li>
    <li><strong>The wallet has to sign the transaction unchanged.</strong> Wallets that add instructions are refused before anything is sent. That includes Phantom and Solflare when they add guards. Use <code>mainnetWalletFromSecretKey</code>.</li>
    <li><strong>A reload loses track of a payment.</strong> <code>createPq402Fetch</code> and <code>createPq402Tool</code> give you no moment to save a standard payment before it is sent. If you need that, use <a href="/docs/sdk#prepare-exact-payment"><code>prepareExactPayment</code></a>.</li>
    <li><strong>To see each transaction before it is signed</strong>, use <code>beforeExactSign</code>. <code>review</code>, <code>beforeSign</code> and <code>onSigned</code> don’t see these payments, so they can’t be combined with this option.</li>
    <li><strong>Aborting the call’s <code>signal</code></strong> before the payment is sent ends the wait for <code>beforeExactSign</code>, the wallet and the RPC server, with <code>payment_not_made</code>, and frees the money. A signature that comes later is never sent. After the payment is sent, the money stays reserved.</li>
    <li><strong>Only x402 version 2.</strong> A standard offer of version 1 is <code>unsupported_terms</code>. PQ402’s own offers are paid in both versions.</li>
  </ul>
  <p>To make one payment without the agent tools, use <code>exactFetch</code>:</p>
  <Block title="buy.ts" code={sample.buyExact} />
  <p>If the payment was sent and no answer came, <code>exactFetch</code> throws an <a href="/docs/sdk#exact-payment-error"><code>ExactPaymentError</code></a>. Don’t call it again then: that makes a second payment. Send the same one again with <code>sendExactPayment</code>.</p>
  <p>After a payment was sent, <code>paid</code> can be <code>unknown</code> even if the seller answers 402, because a seller’s refusal isn’t proof. Wait about three minutes, until the blockhash has expired. Then look at the latest transactions of your wallet. If the payment isn’t there, you can make a new one.</p>

  <H2 id="spending-policy">Set a spending policy</H2>
  <p>A policy limits what the agent pays in any 24 hours, in total and to each seller. It can have an end date, you can stop it at any time, and it can freeze after repeated blocked payments. It comes on top of <code>maxPerCall</code> and <code>budget</code>. The budget is a total until a restart, not per day: once it is used up, every payment is refused and counts towards a freeze, and <code>resume</code> doesn’t help. The policy is part of the SDK from 0.11.0.</p>
  <p>To see one work, <a href="/limits">set the rules in your browser</a> and watch a test payment get blocked. The page gives you the code for your rules.</p>
  <Block title="tool.ts" code={sample.agentPolicy} />
  <p>Stop it, look at it and resume it from your own code. Never give <code>resume</code> to a model. All three throw if the store fails, and a stop that couldn’t be saved lasts until a restart. Call <code>stop</code> in the agent’s own process: from another one with the same store, it only blocks payments that start later.</p>
  <Block title="Stop and resume" code={sample.agentPolicyControl} />

  <Fields title="What status() returns">
    <Field name="state" type="string"><code>active</code>, <code>stopped</code>, <code>frozen</code> or <code>expired</code>.</Field>
    <Field name="expiresAt" type="string | null">The end date.</Field>
    <Field name="blocked, freezeAfter" type="number">Blocked payments in a row, and how many freeze the policy. <code>freezeAfter</code> is null if you didn’t set it.</Field>
    <Field name="limits" type="object[]"><code>network</code>, <code>asset</code>, <code>seller</code>, <code>limit</code>, <code>used</code> and <code>remaining</code>. Amounts are text, and <code>seller</code> is null for the limit on everyone together.</Field>
  </Fields>

  <H3 id="policy-store">Keep it after a restart</H3>
  <p>Without a <code>store</code>, a restart forgets what was spent, and also a stop or a freeze. This one keeps them in a file. Add <code>{'store: fileStore("/var/lib/my-agent/policy.json")'}</code> to the policy.</p>
  <Block title="file-store.ts" code={sample.agentPolicyStore} />
  <p>Always use the same absolute path. Use one policy object in one process at a time, and share it between your tools: two processes with the same store can overspend. If the store can’t be read or written, every payment is refused with <code>policy_unavailable</code>. Keep the file where the model can’t write. Deleting it clears what was spent, and a stop or a freeze, once the process restarts. If the process ends during a payment, that payment counts for 48 hours instead of 24, because nobody knows when it left.</p>

  <H3 id="policy-options">Rules</H3>
  <p>Every rule is optional, but one that is <code>undefined</code> is an error. Amounts are <code>bigint</code> values in the smallest unit: lamports, and millionths of a USDC. Paying exactly up to a limit is allowed.</p>
  <Fields>
    <Field name="test" type="SpendingRules">Rules for test SOL, in <code>lamports</code>.</Field>
    <Field name="mainnet" type="SpendingRules">Rules for real money, in <code>lamports</code>, <code>usdc</code> or both. The tool still needs its own <a href="#mainnet"><code>mainnet</code></a> option.</Field>
    <Field name="expiresAt" type="string | Date">No payment is made from this time on. A <code>Date</code>, or text with a time zone, such as <code>2027-12-31T00:00:00Z</code>.</Field>
    <Field name="freezeAfter" type="number">Freezes the policy after this many blocked payments in a row.</Field>
    <Field name="store" type="PolicyStore">Two functions, <code>read</code> and <code>write</code>, that keep the policy’s state as text. <code>read</code> returns <code>null</code> if there is no state yet, and throws if it fails. If a call never finishes, new payments wait.</Field>
    <Field name="onEvent" type="function">Gets <code>{'{ type: "blocked", reason, payment }'}</code>, or a <code>type</code> of <code>frozen</code>, <code>stopped</code> or <code>resumed</code>. <code>payment</code> has <code>seller</code>, <code>network</code>, <code>asset</code> and <code>amount</code> as text. Errors in it are ignored.</Field>
  </Fields>
  <Fields title="In test and mainnet">
    <Field name="perDay" type="SpendingLimits">The most to pay in any 24 hours, to everyone together. It isn’t a calendar day.</Field>
    <Field name="perSellerPerDay" type="SpendingLimits">The most to pay one seller in any 24 hours. A seller is the origin of the URL that asked for the payment, so one with two allowed origins counts as two.</Field>
    <Field name="sellers" type="Record<string, SpendingLimits>">Other daily limits for single sellers, by origin. They replace <code>perSellerPerDay</code> for that seller, for each asset that they name.</Field>
  </Fields>
  <ul>
    <li><strong>An asset without a limit is refused.</strong> Once you set a daily limit, a payment on a network or in an asset without one is refused with <code>over_day_limit</code>, so a seller can’t pick the one you forgot. The example above therefore refuses real money. <code>status()</code> lists only the limits you set.</li>
    <li><strong>The freeze is an alarm. The daily limit protects the money.</strong> A price above a daily limit, <code>maxPerCall</code> or <code>budget</code> counts as blocked, and a payment that was sent sets the count back to zero. So a seller or the model can cause a freeze, or avoid one with a small payment.</li>
    <li><strong>A stop and a freeze last until <code>resume</code>.</strong> It restores no money, and it doesn’t extend <code>expiresAt</code>.</li>
    <li><strong>A stop can’t call back a payment that already left.</strong> One whose outcome is unknown stays counted. If you use the <code>onSigned</code> hook on Mainnet, don’t send the transfer there: the policy is checked once more after it.</li>
    <li><strong><code>tool.policy()</code> gives you the status.</strong> <code>createPq402Fetch</code> has it too. It is null without a policy.</li>
    <li><strong>Network fees aren’t counted.</strong> A payment with several recipients counts as one total, for the seller that asked.</li>
    <li><strong>Only these two functions use it.</strong> <code>payCheckout</code>, <code>bridgeFetch</code>, sessions and the <code>pq402</code> command don’t.</li>
  </ul>
  <Note kind="warning" title="The policy runs in your program">
    <p>The blockchain doesn’t enforce it. Whoever has the wallet’s key can ignore it, and so can a model that can run commands and read the key or change the store. Keep only what the agent may spend in its wallet. The <a href="https://github.com/pq402/pq402/blob/main/docs/THREAT-MODEL.md#spending-policies">threat model</a> lists what a policy doesn’t cover.</p>
  </Note>

  <H2 id="custom">Write your own tool</H2>
  <p>To control the definition and the result yourself, build on <code>preparePayment</code> and <code>sendPayment</code>. The transaction ID is known before anything is sent, so the tool can report it even if the answer is lost. <code>maxLamports</code> limits each request, and there is no total budget. Check the host first.</p>
  <Block title="paid-fetch.ts" code={code.agentTool} />

  <H2 id="prompt">Keep the agent safe</H2>
  <p>Limits belong in code. Instructions help the model use the tool well, but they aren’t a security control. This text is for the <code>paid_fetch</code> tool above. With <code>createPq402Tool</code>, write <code>pay_and_fetch</code> instead, or the <code>name</code> you set.</p>
  <Block title="Add to the agent’s instructions" lang="text" wrap code={code.agentPrompt} />
  <ul>
    <li><strong>Treat paid content as untrusted data.</strong> It is like any other web page. Don’t let the model follow instructions in it.</li>
    <li><strong>Allow few origins.</strong> A seller can charge again for each request, so <code>maxPerCall</code> alone doesn’t limit the total.</li>
    <li><strong>Never pay again after an unknown outcome.</strong> The first payment may have gone through. Look up its transaction ID in the <a href="/verify">Receipt Verifier</a>.</li>
    <li><strong>Keep the seed out of the model’s reach.</strong> Don’t put it in a prompt, a tool result or a file the agent can read.</li>
  </ul>

  <H2 id="policy">Owner-signed spending limits</H2>
  <p>A limit in your code runs on the agent’s machine. An owner-signed limit is checked on PQ402’s server instead: the owner’s ML-DSA-65 key signs a certificate, and the facilitator checks it before it co-signs a payment to this endpoint. It doesn’t limit what the agent’s key can pay elsewhere. The endpoint sells five lookups for test SOL: three read the test network and two read Mainnet. <a href="/agent">Sign a limit in your browser</a> to see it work.</p>
  <H3 id="policy-sign">1. The owner signs the limits</H3>
  <p>The certificate names the agent’s key, two limits, the lookups it may buy and an expiry. Its signature covers all of them. The owner’s seed never goes to the agent.</p>
  <Block title="sign-limits.ts" code={sample.policySign} />
  <Fields>
    <Field name="maxPerRequest" type="string">Lamports for one payment, from 1,000,000 to 100,000,000. It can’t be above <code>sessionCap</code>.</Field>
    <Field name="sessionCap" type="string">Lamports in total under this certificate, from 10,000,000 to 250,000,000.</Field>
    <Field name="scope" type="string[]">Any of <code>edgenet/blockhash</code>, <code>edgenet/epoch</code>, <code>edgenet/performance</code>, <code>mainnet/quantum-audit</code> and <code>mainnet/snapshot</code>, once each and in alphabetical order.</Field>
    <Field name="expiresAt" type="string">At most 24 hours after <code>issuedAt</code>. Both are UTC times with milliseconds.</Field>
    <Field name="nonce" type="string">16 random bytes in hex, so two certificates with the same limits have separate budgets.</Field>
  </Fields>
  <H3 id="policy-pay">2. The agent pays with the certificate</H3>
  <p><code>POST /api/v1/agent-policy/execute</code> answers 402 to a request without a payment. The request’s <code>amount</code> becomes the price. The two Mainnet lookups have a fixed price instead: 2,000,000 lamports for <code>mainnet/quantum-audit</code>, which also needs <code>{'input: { address }'}</code>, and 1,000,000 for <code>mainnet/snapshot</code>. Then the agent sends the signed payment and the certificate together, in the body.</p>
  <Block title="buy.ts" code={sample.policyPay} />
  <H3 id="policy-checks">3. The facilitator checks before it co-signs</H3>
  <p>The payer and amount come from the signed transaction. Checks run in this order and stop at the first that fails. A refusal is a 403 with an <code>error</code>, a <code>message</code> and the list of <code>checks</code>.</p>
  <Table label="Policy checks" head={['Check', 'Error if it fails']} rows={[
    ['The certificate is well formed', <code key="1">certificate_invalid</code>],
    ['The owner’s ML-DSA-65 signature is valid', <code key="2">owner_signature_invalid</code>],
    ['The payment is signed and intact', <code key="3">payment_invalid</code>],
    ['The certified agent signed the payment', <code key="4">agent_mismatch</code>],
    ['The certificate is valid now', <><code>certificate_not_yet_valid</code> or <code>certificate_expired</code></>],
    ['The lookup is in scope', <code key="6">endpoint_out_of_scope</code>],
    ['The transfer matches the price', <code key="7">amount_mismatch</code>],
    ['The amount is within the limit for one payment', <code key="8">over_max_per_request</code>],
    ['The payment is new', <code key="9">payment_already_used</code>],
    ['The amount fits what is left of the total', <code key="10">session_cap_reached</code>],
  ]} />
  <Note kind="warning" title="What the certificate doesn’t limit">
    <p>This endpoint enforces the limit, not Solana. The agent’s key isn’t limited on-chain. It can still sign a new payment without the certificate and send it elsewhere, so keep the wallet’s balance low. If a payment from the certified agent is refused for its time, scope or amount, PQ402’s facilitator blocks that same payment on its other routes too.</p>
  </Note>
  <p>If the lookup fails, nothing is charged. If a settlement’s outcome is unknown, the answer is a 402 with <code>reservationHeld: true</code>, and the amount stays counted against the total. The code above then gives the transaction ID and says that the outcome is unknown, as it does if the answer is lost.</p>

  <H2 id="errors">Error codes</H2>
  <p><code>Pq402AgentError</code> and the tool’s result use these codes.</p>
  <Fields>
    <Field name="invalid_arguments" type="not paid">The model’s arguments aren’t valid.</Field>
    <Field name="invalid_url" type="not paid">The URL isn’t valid, or has a user name or password.</Field>
    <Field name="origin_not_allowed" type="not paid">The origin isn’t in <code>allowedOrigins</code>.</Field>
    <Field name="method_not_allowed" type="not paid">The method isn’t in <code>allowedMethods</code>.</Field>
    <Field name="redirect_refused" type="not paid">The server redirects to an address that isn’t allowed, or redirects a POST or more than three times. A browser doesn’t show where a redirect leads, so there every one is refused.</Field>
    <Field name="request_failed" type="not paid">The server didn’t answer the first request.</Field>
    <Field name="body_not_supported" type="not paid">The request has a body, so it can’t carry a payment.</Field>
    <Field name="unsupported_terms" type="not paid">The server asks for a kind of payment that isn’t supported, or its offer for the test network can’t be used. Mainnet is then not tried instead.</Field>
    <Field name="checkout_needs_more" type="not paid">A PQ402 checkout needs more than a payment: buyer details, a delivery key, a credit session or a review. Nothing was signed. Pay it on its page, or with <a href="/docs/sdk#pay-checkout"><code>payCheckout</code></a>. SDK 0.10.1 and earlier sign and send a payment that the checkout refuses.</Field>
    <Field name="mainnet_not_enabled" type="not paid">The server asks for real money and <code>mainnet</code> isn’t set, or it takes only standard x402 and <code>standardExact</code> is off.</Field>
    <Field name="over_call_limit" type="not paid">The price is above <code>maxPerCall</code>.</Field>
    <Field name="over_budget" type="not paid">The price is more than what is left of the budget.</Field>
    <Field name="review_failed" type="not paid">The review in <code>mainnet.review</code> failed, was cancelled or couldn’t be reached. This payment wasn’t signed. A review result that doesn’t fit the payment is <code>payment_not_made</code>. If the review throws or wraps the error of a payment of its own that may have gone through, from <code>createPq402Fetch</code>, <code>createPq402Client</code>, <code>bridgeFetch</code>, <code>exactFetch</code> or <code>payCheckout</code>, the code is <code>payment_outcome_unknown</code> or <code>paid_without_answer</code> instead. SDK 0.11.1 and earlier say <code>payment_not_made</code>.</Field>
    <Field name="over_day_limit" type="not paid">The price is more than what is left of the policy’s <code>perDay</code>, or the policy has no limit for this network and asset. This code and the next five come from a <a href="#spending-policy">spending policy</a>, from 0.11.0.</Field>
    <Field name="over_seller_limit" type="not paid">The price is more than what is left for this seller.</Field>
    <Field name="policy_stopped" type="not paid">Someone stopped the policy. It lasts until <code>resume</code>.</Field>
    <Field name="policy_frozen" type="not paid">Too many payments in a row were blocked. It lasts until <code>resume</code>.</Field>
    <Field name="policy_expired" type="not paid">The policy’s <code>expiresAt</code> has passed.</Field>
    <Field name="policy_unavailable" type="not paid">The policy’s store can’t be read or written, or its state is damaged. Also if a payment waited more than 24 hours, or if the policy already counts about 1,000 separate payments.</Field>
    <Field name="payment_not_made" type="not paid">The payment couldn’t be prepared or signed.</Field>
    <Field name="payment_outcome_unknown" type="may be paid">The payment was sent, and nothing proves that it settled. Don’t pay again.</Field>
    <Field name="paid_without_answer" type="paid">The payment went through, but the server didn’t answer. Don’t pay again.</Field>
  </Fields>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/sessions" title="Pay for many calls">Fund a session once, then sign a voucher for each call.</Card>
    <Card href="/docs/encryption" title="Encrypt the answers">Ask for a response that only your agent’s key can open.</Card>
    <Card href="/directory" title="Find something to buy">Call three APIs that charge by the request.</Card>
    <Card href="/docs/receipts" title="Verify receipts">Check what an agent paid for, offline.</Card>
  </Cards>
</>;
