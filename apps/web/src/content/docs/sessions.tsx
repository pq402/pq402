import { Block, Card, Cards, Field, Fields, H2, H3, Note, Table } from '@/components/docs/kit';
import * as sample from '@/content/docs/samples/agents';
import * as code from '@/content/snippets';

export default <>
  <p>A session replaces one transaction per call with one deposit and many signed vouchers. Your agent pays once, signs an ML-DSA-65 voucher for each call and gets the unspent balance back when it closes. Sessions run only on Solana’s temporary test network, with test SOL, and stop when it ends. They need SDK 0.7.0 or later.</p>
  <Block title="session.mts" code={code.tabSessions} />
  <p>To try it without code, <a href="/agent#session">open a session in your browser</a>. The <a href="/sandbox">Agent Sandbox</a> shows two programs trade over MCP in the same way.</p>
  <Note kind="warning" title="Close every session">
    <p>Nothing is refunded without a close, and only the session key can close. By default that key exists only in memory, so close the session before the process ends, or pass a <code>sessionKey</code> that you have saved.</p>
  </Note>

  <H2 id="how">How a session works</H2>
  <ol>
    <li><strong>Open.</strong> The wallet pays the deposit in one transaction on the test network. The deposit is the <code>cap</code>, the most the session can spend. The session’s own ML-DSA-65 key signs the terms, and its key is tied to that deposit.</li>
    <li><strong>Call.</strong> Each call carries a voucher with everything spent so far, this call included. Only the newest one counts. It is tied to one session, endpoint and input, so it can’t pay for anything else.</li>
    <li><strong>Close.</strong> New calls stop at once. The unspent balance goes back to the wallet that paid the deposit, and the facilitator signs a closing statement, which the SDK checks against what it signed.</li>
  </ol>
  <Note title="Who holds the money">
    <p>Vouchers are off-chain claims. Solana doesn’t see them, and no on-chain program holds the deposit. PQ402’s facilitator holds it and enforces the cap, so you trust the facilitator for up to the cap. Deposit only what the session needs.</p>
  </Note>

  <H2 id="limits">Prices and limits</H2>
  <p>The hosted sessions sell three endpoints.</p>
  <Fields>
    <Field name="edgenet/slot" type="10,000 lamports">The test network’s current slot, block height and epoch, with the time they were asked for. A reading that is more than six seconds old when it arrives isn’t sold. No input.</Field>
    <Field name="txv2/size" type="10,000 lamports">The size and network fee of a TransactionV2 before you build it. Input: <code>signers</code>, <code>otherAccounts</code>, <code>instructions</code>, <code>accountRefs</code> and <code>dataBytes</code>.</Field>
    <Field name="mldsa44/address" type="20,000 lamports">The Solana address and bump of an ML-DSA-44 key. Input: <code>publicKey</code>, in base64.</Field>
  </Fields>
  <ul>
    <li><strong>Deposit:</strong> 1,000,000 to 10,000,000 lamports, which is 0.001 to 0.01 test SOL.</li>
    <li><strong>Lifetime:</strong> 60 seconds to an hour. The SDK’s default is 15 minutes.</li>
    <li><strong>Refund:</strong> the facilitator pays the network fee. It doesn’t send back less than 5,000 lamports.</li>
    <li><strong>After expiry:</strong> an expired session makes no more calls, but you can close it for 7 days. After that, nobody can claim the balance.</li>
    <li><strong>Rate limits:</strong> from one IP address, 300 calls, 20 closes and 20 requests to open a minute. Opening a session takes two requests, so that is 10 sessions a minute.</li>
  </ul>

  <H2 id="client">Session client</H2>
  <Fields title="createSessionClient options">
    <Field name="wallet" type="TxV2Signer" required>The ML-DSA-44 wallet that pays the deposit. The refund goes back to its address.</Field>
    <Field name="sessionKey" type="MlDsaKeypair">The ML-DSA-65 key that signs vouchers. The default is a new key, kept only in memory. Whoever has it can spend up to the cap, but can’t redirect the refund.</Field>
    <Field name="maxLamports" type="bigint">Refuse a larger deposit. The default is 0.01 SOL.</Field>
    <Field name="api" type="string">The server that holds the deposit. The default is <code>https://pq402.com/api/v1</code>.</Field>
    <Field name="receiptKey" type="string">The server’s ML-DSA-65 receipt key, in base64. PQ402’s own is built in. For any other server, get it from a source you trust.</Field>
    <Field name="beforeEdgenetSign" type="function">Called with the exact deposit transaction before it is signed. If it throws, nothing is signed or sent. Needs SDK 0.9.0 or later.</Field>
  </Fields>
  <Fields title="Methods">
    <Field name="open({ cap, lifetimeMs })">Pays the deposit once. Returns the session, its receipt and the deposit’s transaction ID.</Field>
    <Field name="call(endpoint, input, { encrypt })">Signs the next voucher and makes one call. Calls run one after another, and the client never signs above the cap. Repeating a lost call with another <code>encrypt</code> value counts as a new call. With <code>encrypt: true</code>, the answer is <a href="/docs/encryption#sessions">encrypted to a new key</a>.</Field>
    <Field name="close()">Ends the session and waits for the refund. Returns the signed statement, the amount refunded and the refund’s transaction ID. Safe to call again.</Field>
    <Field name="state">This client’s own count of what is spent, not what the server says.</Field>
  </Fields>

  <H2 id="lost">When an answer is lost</H2>
  <p>The same deposit, voucher or close never counts twice, so sending an identical request again is always safe. The SDK sends one up to four times. If it still doesn’t know, it throws a <code>SessionError</code> with the code <code>outcome_unknown</code>.</p>
  <ul>
    <li><strong>Make the same call again.</strong> The client sends the same signed request, not a new one. If the first was accepted, you get its answer, with <code>repeated: true</code>, and pay once.</li>
    <li><strong>The last answer can be repeated until the session closes,</strong> even after it expires. Earlier vouchers are refused as <code>voucher_replayed</code>.</li>
    <li><strong>Over HTTP, read <code>charged</code>.</strong> <code>false</code> means that the request cost nothing. <code>&quot;unknown&quot;</code> means that you should send the identical request again. After <code>deposit_already_used</code>, look up the deposit instead.</li>
    <li><strong>A failed lookup costs nothing.</strong> The work is done before the voucher is accepted.</li>
  </ul>
  <p>A close can answer <code>refund_pending</code>: the session is closed, and the same close finishes the refund. <code>refund_blocked</code> means that the wallet would hold less than Solana’s minimum balance. Add the lamports in <code>missingLamports</code>, then close again.</p>

  <H2 id="credits">Agent credits</H2>
  <p>Hosted sessions pay for PQ402’s own endpoints. To sell prepaid calls to your own API, create a <a href="/docs/checkout">checkout</a> with <code>mode: &quot;agent-credits&quot;</code>. The buyer’s client creates an ML-DSA-65 key and signs a voucher for each call, and your server verifies it. Agent credits run only on the test network, with test SOL.</p>
  <Table label="Sessions and agent credits" head={['', 'Hosted session', 'Agent credits']} rows={[
    ['What it buys', 'PQ402’s three endpoints', 'Calls to your own API'],
    ['Who holds the money', 'PQ402’s facilitator', 'You, from the moment of payment'],
    ['Who checks vouchers', 'PQ402’s facilitator', 'Your server'],
    ['Unspent balance', 'Refunded on close', 'Up to you'],
    ['Lifetime', '60 seconds to an hour', 'An hour to 365 days. The default is 30 days'],
  ]} />
  <Note kind="warning" title="You honor the credit"><p>The full payment goes to your wallet at once. PQ402 doesn’t hold it and can’t enforce the credit or refund it, so honoring the credit and any refund is up to you.</p></Note>
  <H3 id="credits-sell">Accept vouchers on your server</H3>
  <p>The signed credit arrives in the <code>payment.settled</code> <a href="/docs/webhooks">webhook</a> as <code>data.credit</code>. Store it once, then check each voucher against it.</p>
  <Block title="credits.ts" code={code.sellCredits} />
  <ul>
    <li>Set <code>creditLifetimeSeconds</code> on the checkout to change how long the credit lasts. Credit can’t be split between wallets or discounted with a promo code.</li>
    <li>In your database, replace the ledger only if the old one is still stored. Otherwise two calls at once could spend the same balance.</li>
    <li>Do the work before you accept the voucher, and keep the last answer. The outcome <code>repeat</code> means that the call is already paid, so send that answer again without charging.</li>
  </ul>
  <H3 id="credits-buy">Spend credit</H3>
  <p><code>payCheckout</code> returns the signed credit and the key that spends it. The buyer and the seller have to agree on the endpoint’s name and price.</p>
  <Block title="spend.mts" code={sample.creditSpend} />
  <p>If an answer is lost, send the same voucher again. Don’t sign a new one for the same call.</p>

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/api/sessions" title="Sessions API">Open, call and close over HTTP, or use the paid tools over MCP.</Card>
    <Card href="/docs/encryption" title="Encrypted responses">Encrypt each answer to a new ML-KEM-768 key.</Card>
    <Card href="/docs/agents" title="Agent payments">Pay for each request instead, with a budget in your code.</Card>
    <Card href="/docs/errors" title="Errors">Every refusal code and what to do next.</Card>
  </Cards>
</>;
