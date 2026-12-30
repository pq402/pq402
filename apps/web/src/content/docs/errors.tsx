import { Fragment, type ReactNode } from 'react';
import { Block, Card, Cards, Field, Fields, H2, H3, Note, Tab, Table, Tabs } from '@/components/docs/kit';
import { API } from './openapi';

// Search keeps about 1,200 characters for each heading, so the long lists are split into short sections.
const codes = (names: string) => names.split(' ').map((name, i) => <Fragment key={name}>{i > 0 && ', '}<code>{name}</code></Fragment>);
const list = (label: string, rows: [names: string, meaning: ReactNode, action: ReactNode][]) => (
  <Table label={label} head={['Code', 'Meaning', 'What to do']} rows={rows.map(([names, meaning, action]) => [codes(names), meaning, action])} />
);
const answers = (label: string, rows: [status: string, names: string, meaning: ReactNode, action: ReactNode][]) => (
  <Table label={label} head={['Status', 'Code', 'Meaning', 'What to do']} rows={rows.map(([status, names, meaning, action]) => [status, codes(names), meaning, action])} />
);
const stop = <strong>Don’t pay again.</strong>;

export default <>
  <p>Every failure has a code that says what went wrong. Look yours up here, or type it into the docs search. If a payment was involved, read <a href="#pay-again">Before you pay again</a> first.</p>

  <H2 id="format">How errors are returned</H2>
  <p>Where the code is depends on what answered.</p>
  <Table label="Where to find the error code" head={['Source', 'Status', 'Where the code is']} rows={[
    [<code key="s">POST /verify</code>, '400', <><code>invalidReason</code>, sometimes with <code>invalidMessage</code></>],
    [<code key="s">POST /settle</code>, '400', <><code>errorReason</code>, sometimes with <code>errorMessage</code>. <code>transaction</code> has the ID, or is empty</>],
    [<code key="s">POST /settle/recover</code>, '400, 404, 410, 413 or 503', <><code>errorReason</code>, next to <code>recovered: false</code></>],
    ['A paywall that refuses a payment', '402', <><code>error</code>, in the body and in the <code>PAYMENT-REQUIRED</code> header. If settling failed, or if it was a Mainnet payment, <code>X-PQ402-TRANSACTION</code> has the ID</>],
    ['A paywall that can’t go on', '400 to 503', <><code>error</code>, usually with <code>message</code></>],
    ['PQ402 Pay and sessions', '400 to 503', <><code>error</code>, <code>message</code> and <code>charged</code></>],
    [<code key="s">requireReceipt</code>, '400, 401, 403 or 503', <><code>error</code> and <code>message</code>, sometimes with <code>reason</code></>],
    ['SDK functions that verify something', 'None', <><code>reason</code> in the result</>],
    ['SDK clients', 'None', <>A thrown error with a <code>code</code>. <code>BridgePaymentError</code> and <code>ExactPaymentError</code> have <code>paid</code> instead</>],
  ]} />
  <p>You can see the formats without paying anything:</p>
  <Tabs label="Error formats">
    <Tab name="Settle" title="Terminal" lang="bash" code={`curl -X POST ${API}/settle \\\n  -H "Content-Type: application/json" -d '{}'`}>
      <Block title="400 Bad Request" lang="json" code={`{\n  "success": false,\n  "errorReason": "invalid_payload",\n  "errorMessage": "x402Version must be 2",\n  "transaction": "",\n  "network": ""\n}`} />
    </Tab>
    <Tab name="Verify" title="Terminal" lang="bash" code={`curl -X POST ${API}/verify \\\n  -H "Content-Type: application/json" -d '{}'`}>
      <Block title="400 Bad Request" lang="json" code={`{\n  "isValid": false,\n  "invalidReason": "invalid_payload",\n  "invalidMessage": "x402Version must be 2"\n}`} />
    </Tab>
    <Tab name="PQ402 Pay" title="Terminal" lang="bash" code={`curl ${API}/pay/links/pl_1111111111111111`}>
      <Block title="404 Not Found" lang="json" code={`{\n  "ok": false,\n  "error": "checkout_not_found",\n  "message": "There is no such checkout.",\n  "charged": false\n}`} />
    </Tab>
  </Tabs>
  <p>A 402 whose <code>error</code> is <code>PAYMENT-SIGNATURE header is required</code> isn’t a failure. It is the price, and nobody has paid yet.</p>
  <H3 id="rate-limited">Status 429</H3>
  <p>Too many requests get 429 with <code>rate_limited</code>. The <code>Retry-After</code> header and <code>retryAfterSeconds</code> in the body say how many seconds to wait. <code>/verify</code> and <code>/settle</code> also put the code in <code>invalidReason</code> or <code>errorReason</code>.</p>
  <p>A rate limit doesn’t use a payment up. Wait, then send the same payment again. If a paywall runs into the facilitator’s limit, its buyer gets a 402 with <code>rate_limited</code>, and the same advice applies. For a <a href="#standard-x402">standard x402 payment</a>, that answer is a 502. See <a href="/docs/api#rate-limits">Rate limits</a>.</p>

  <H2 id="pay-again">Before you pay again</H2>
  <p>Signing a new payment is only safe if the last one can’t land. Sending the same signed payment again is always safe: it is one transaction, and it can land only once.</p>
  <Table label="Whether it is safe to pay again" head={['What you got', 'What to do']} rows={[
    [<><code>charged: false</code>, or <code>paid</code> is <code>no</code></>, <>This request cost nothing. Fix the cause, then you can start again. Don’t pay again if the code is <code>order_already_paid</code>, <code>payment_already_used</code> or <code>payment_processing</code>, or if an earlier request got no answer. For a Mainnet checkout, PQ402 looks your transfer up before it answers <code>false</code>.</>],
    [<><code>charged: &quot;unknown&quot;</code></>, <>{stop} Money may have moved. Send the identical request again, except after <code>deposit_already_used</code>. If it is refused again, look up the transaction. If Mainnet has it, correct the request with that same transaction, or contact the seller.</>],
    [<><code>paid</code> is <code>unknown</code> or <code>yes</code></>, <>{stop} Send the same payment with <code>sendPayment</code>, or for standard x402 with <code>sendExactPayment</code>, or look up its transaction.</>],
    [codes('transaction_not_finalized mainnet_unavailable payment_store_unavailable rate_limited'), <>{stop} The payment is still good. Send the same one again shortly.</>],
    [codes('settlement_failed facilitator_unreachable'), <>{stop} Money may have moved. Look up the transaction ID first.</>],
    [<><code>transaction_replayed</code> after an answer was lost</>, <>{stop} Your first request probably paid. Get its receipt with <a href="/docs/sdk#recover-receipt"><code>recoverReceipt</code></a>, or look up the transaction ID.</>],
    [codes('handler_failed receipt_not_verified'), <>{stop} The payment was taken. Keep the receipt or transaction ID and contact the seller.</>],
    ['Any other refusal from a Mainnet paywall, after you sent the transfer', <>{stop} Contact the seller with the transaction ID. Only <code>transaction_failed</code> means that no money moved.</>],
  ]} />
  <Note kind="warning" title="On Mainnet, the transfer can come first"><p>At a Mainnet API paywall, the buyer sends the transfer and then shows it to the seller. A refusal can arrive after the money has moved, whatever its code. At a PQ402 checkout, PQ402 checks the signed payment first and then sends it.</p></Note>

  <H2 id="common">Most common errors</H2>
  <Fields>
    <Field name="transaction_replayed">This payment was already used. Sign a new one, unless you never got the answer to your first request. Then look up the transaction, because it probably paid.</Field>
    <Field name="payment_store_unavailable">Replay protection failed, and the facilitator sent nothing. Send the same payment again later. If you then get <code>transaction_replayed</code> on the test network, sign a new one. At a Mainnet paywall the money has already moved, so don’t pay again. Get the receipt with <a href="/docs/sdk#recover-receipt"><code>recoverReceipt</code></a>, or contact the seller.</Field>
    <Field name="settlement_failed">The test network refused the payment, or didn’t confirm it in time. Often the paying wallet has too little test SOL, or a <a href="/docs/paywalls#limits">new recipient address</a>, one that has never held SOL, would get less than 890,880 lamports. The code doesn’t say whether anything was sent, so look up the transaction ID before paying again. Sellers can <a href="/docs/paywalls#refusals">see more about the reason</a>.</Field>
    <Field name="unexpected_transaction_contents">The transaction does more than the agreed transfer. On the test network, the facilitator won’t co-sign it. Build it again with only that transfer.</Field>
    <Field name="insufficient_amount">The transfer is smaller than the price. On the test network, sign a new payment for the full amount. On Mainnet, contact the seller if you have sent the transfer.</Field>
    <Field name="ed25519_signer_not_allowed">The transaction has an Ed25519 signer. Sign it with an ML-DSA-44 wallet.</Field>
    <Field name="bridge_transfer_unconfirmed">The authorization is valid, but no Mainnet transaction came with it. Send both together.</Field>
    <Field name="transaction_not_finalized">Mainnet hasn’t finalized the transfer yet. Wait a few seconds and send the same payment again. Don’t pay twice.</Field>
    <Field name="authorization_not_in_transaction">The Mainnet transaction’s memo doesn’t name this authorization. Send the authorization that the transfer was made for.</Field>
    <Field name="resource_mismatch">The authorization is for another URL. Send it to the URL it names. Sellers behind a proxy should also check their <a href="/docs/paywalls#origin">origin setting</a>.</Field>
    <Field name="mainnet_unavailable">Mainnet can’t be reached right now. Your payment is still valid, so send the same one again later.</Field>
  </Fields>

  <H2 id="settle">Settle</H2>
  <p><code>POST /settle</code> checks a payment first, so it can also return every code from <a href="#verify">Verify</a>. These come after the checks.</p>
  {list('Errors from settle', [
    ['transaction_replayed', <>The payment was already used. A deposit that <code>/sessions/open</code> refused also can’t be used on another route for five minutes</>, 'Sign a new payment. If an earlier answer was lost, or you have sent a Mainnet transfer for it, look up the transaction first.'],
    ['payment_store_unavailable', 'The replay store failed. The facilitator sent nothing', <>Send the same payment again later. It can still be marked as used. If you then get <code>transaction_replayed</code>, sign a new one on the test network only. On Mainnet the money has moved: use <a href="/docs/sdk#recover-receipt"><code>recoverReceipt</code></a> or contact the seller.</>],
    ['settlement_failed', <>The test network refused the payment, or didn’t confirm it in time. <code>errorMessage</code> tells you if it lacked funds, its blockhash was too old or the recipient’s address may be new. A paywall’s buyer doesn’t get it, but <a href="/docs/paywalls#refusals">the seller can</a></>, <>{stop} It may still land, so look up <code>transaction</code> first. Then check the wallet’s test SOL, and the price if the recipient’s address is new.</>],
  ])}

  <H2 id="recover">Receipt recovery</H2>
  <p><a href="/docs/api/facilitator#recover-receipt"><code>POST /settle/recover</code></a> returns the receipt of a settled payment again. It checks the request like <code>/verify</code>, so it can also return those codes. Only <code>transaction_failed</code> says that the payment didn’t go through.</p>
  {answers('Errors from receipt recovery', [
    ['404', 'receipt_not_found', 'No settlement with exactly these terms is on record. It was never settled here, its record has expired, or a term is different', <>Send the payment and terms unchanged. If you still get this, look up the transaction before you pay again.</>],
    ['503', 'settlement_unknown', 'The payment was taken, but the chain can’t say yet whether it went through', <>{stop} Ask again later.</>],
    ['410', 'receipt_unreadable', 'The payment was settled, but the facilitator’s receipt key can’t open the saved receipt, for example after a key change', <>{stop} Asking again doesn’t help. Look up the transaction.</>],
    ['503', 'payment_store_unavailable', 'The records can’t be read right now', <>{stop} Ask again later.</>],
    ['400', 'transaction_failed', 'The transaction failed on the chain, so no money moved', 'You can sign a new payment.'],
    ['413', 'body_too_large', 'The body is over 65,536 bytes', 'Send only the payment and its terms.'],
    ['None', 'recovery_unavailable', 'This facilitator keeps no records. PQ402’s own does', 'Look up the transaction.'],
  ])}

  <H2 id="verify">Verify</H2>
  <p>These come from <code>/verify</code>, from <code>/settle</code> and from any paywall. On the test network, a payment that fails here was not sent by that request, so the request cost nothing.</p>
  <H3 id="verify-request">The request</H3>
  {list('Verify errors about the request', [
    ['invalid_payload', 'The request is malformed, or its parts disagree', <>Read <code>invalidMessage</code>. The payment’s <code>accepted</code> terms must have the same network, amount and <code>payTo</code> as <code>paymentRequirements</code>.</>],
    ['invalid_json', 'The hosted API couldn’t read the body', 'Send valid JSON.'],
    ['body_too_large', 'Hosted API only: the body is over 131,072 bytes', 'Send only the payment and its terms.'],
    ['unsupported_network', 'The facilitator doesn’t settle on this network, or the paywall doesn’t offer it', <>Pay on a network that <code>accepts</code> lists.</>],
    ['unsupported_asset', 'Not SOL, or in Bridge Mode not SOL or USDC', 'Pay in an asset that the network takes.'],
    ['mode_mismatch', <>The payload’s <code>mode</code> names another network</>, 'Build the payment again for the network in the terms.'],
    ['rate_limited', 'Too many requests to the hosted API', <>Wait for <code>Retry-After</code>, then send the same payment.</>],
  ])}
  <H3 id="verify-signers">Test network signers</H3>
  {list('Verify errors about test network signers', [
    ['transaction_too_large', 'Over 8,192 bytes', 'Build it again with only the payment.'],
    ['expected_dual_mldsa44_signers', 'Not exactly two signers', 'Use two: the facilitator at 0 and the payer at 1.'],
    ['ed25519_signer_not_allowed', 'A signer uses Ed25519', 'Sign with an ML-DSA-44 wallet.'],
    ['fee_payer_mismatch', 'Signer 0 isn’t this facilitator', <>Use <code>extra.feePayer</code> from fresh terms.</>],
    ['fee_payer_key_mismatch', 'Signer 0 carries another public key', <>Use <code>extra.feePayerPublicKey</code> from fresh terms.</>],
    ['invalid_agent_signature', 'The payer’s signature or address is wrong', 'Sign the final message again with the paying key.'],
    ['payer_mismatch', <><code>payer</code> isn’t signer 1</>, <>Set <code>payer</code> to the address that signs.</>],
  ])}
  <H3 id="verify-transfer">Test network transfer</H3>
  {list('Verify errors about the transfer on the test network', [
    ['missing_sol_transfer', 'No System Program transfer', 'Add the transfer that the terms ask for.'],
    ['transfer_source_mismatch', 'The money doesn’t come from the payer', 'Send it from signer 1.'],
    ['transfer_recipient_mismatch', 'The money doesn’t go to the seller', <>Send it to <code>payTo</code>.</>],
    ['insufficient_amount', 'Less than the price', 'Sign a new payment for the full amount.'],
    ['unexpected_transaction_contents', 'Anything beyond the agreed transfers, or a second PQ402 memo', 'Build it again with only those transfers.'],
    ['split_mismatch', <>A <a href="/docs/checkout#splits">split</a> that doesn’t pay every recipient exactly its share</>, 'Pay each share in one transfer, in the order of the terms.'],
  ])}
  <p>A Mainnet payment can get the last three too. If you have sent the transfer, don’t pay again. Contact the seller. The SDK checks for a second memo on Mainnet from 0.9.2.</p>
  <H3 id="verify-authorization">Mainnet authorization</H3>
  <p>Mainnet Bridge Mode is in beta and hasn’t been independently audited. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. If you have already sent the transfer, don’t pay again for any code in these three tables except <code>transaction_failed</code>. Send the same payment again, or contact the seller.</p>
  {list('Verify errors about a Mainnet authorization', [
    ['invalid_authorization', 'The authorization is malformed', 'Build it with the SDK.'],
    ['network_mismatch', 'It is for another network', 'Sign one for this payment.'],
    ['payer_key_mismatch', 'The key next to it isn’t the one inside it', 'Send the authorization unchanged.'],
    ['authorization_expired', <>It expired before the transfer landed, or before a transfer was sent. Or no transfer was sent and <code>expiresAt</code> isn’t a real date and time with a time zone</>, <>If you sent a transfer: {stop} Contact the seller. Otherwise sign a new authorization.</>],
    ['invalid_signature', 'The ML-DSA-65 signature is wrong', 'Send it exactly as it was signed.'],
    ['hash_mismatch', 'The hash isn’t the hash of its fields', 'Send it exactly as it was signed.'],
  ])}
  <H3 id="verify-terms">Mainnet terms</H3>
  {list('Verify errors about Mainnet terms', [
    ['pay_to_mismatch', <>The authorization names another recipient, or <code>payTo</code> isn’t an ordinary Mainnet wallet</>, <>Compare it with the terms. Sellers: use a wallet that can spend on Mainnet.</>],
    ['asset_mismatch', 'The authorization names another asset', 'Send it with the terms that it was signed for.'],
    ['order_mismatch', <>It is for another <a href="/docs/checkout">order</a>, or for none</>, <>Send the <code>orderDigest</code> that it was signed for.</>],
    ['resource_mismatch', 'It is for another URL, or it names none', <>Send it to the URL it names. Sellers: check <code>origin</code>.</>],
    ['bridge_transfer_unconfirmed', 'It is valid, but no Mainnet transaction came with it, or this facilitator doesn’t check them', 'Send both together, to a facilitator with Mainnet turned on.'],
    ['qavvi_verdict_mismatch', <>The <a href="/docs/review">review</a> verdict doesn’t fit the payment, or the transaction has anything but the reviewed instructions</>, <>If you sent the transfer: {stop} Contact the seller.</>],
  ])}
  <H3 id="verify-transaction">Mainnet transaction</H3>
  {list('Verify errors about a Mainnet transaction', [
    ['transaction_not_finalized', 'Mainnet hasn’t finalized it, or doesn’t know it', <>{stop} Send the same payment again shortly.</>],
    ['mainnet_unavailable', 'Mainnet can’t be checked now. A paywall can also answer 503 with this', <>{stop} Send the same payment again later.</>],
    ['transaction_failed', 'It failed on Mainnet, so the seller got nothing', 'You can sign a new payment.'],
    ['authorization_not_in_transaction', 'Its memo doesn’t name this authorization', 'Send the authorization that the transfer was made for.'],
    ['missing_mainnet_transfer', 'No direct transfer of this asset to the seller', 'Look up what the transaction paid.'],
    ['transaction_digest_mismatch', <>It isn’t, byte for byte, the transaction named in <code>transactionDigest</code></>, <>{stop} Look it up and contact the seller. Use a wallet that signs transactions unchanged.</>],
    ['transaction_too_old', 'It landed more than 24 hours ago', <>{stop} It can’t be claimed any more, so contact the seller.</>],
  ])}
  <H3 id="standard-x402">Standard x402 payments</H3>
  <p>Only for <a href="/docs/paywalls#standard-x402">standard x402 payments</a>, which work from 0.12.0. Other codes that start with <code>invalid_exact_svm_</code>, <code>split_</code> or <code>unsupported_</code> say which rule the transaction broke. They have the names that x402 gives them.</p>
  {list('Errors about standard x402 payments', [
    ['settlement_pending', 'The payment was sent and isn’t confirmed yet, or another request is checking it right now', <>{stop} Send the same payment again shortly.</>],
    ['payment_store_unavailable', 'The facilitator’s store failed', <>{stop} Send the same payment again shortly.</>],
    ['rate_limited', 'Too many payments for now, in all or for this seller', <>{stop} Send the same payment again shortly.</>],
    ['other_payments_open', 'Other payments from the same token account are on their way, and its balance doesn’t cover this one too, or a wallet added a check of the balance. It was never sent', <>{stop} Send the same payment again shortly.</>],
    ['unexpected_settle_error', 'The facilitator had an error that has no code of its own', <>{stop} Send the same payment again shortly.</>],
    ['duplicate_settlement', 'This payment was already settled, or it was sent for other terms', <>{stop} Look up the transaction.</>],
    ['pay_to_not_allowed', 'The facilitator doesn’t pay network fees for this seller', 'As the seller, use another facilitator or have your wallet added.'],
    ['solana_unavailable', 'The facilitator’s RPC server gave no usable answer, so nothing was sent this time', 'Send the same payment again later.'],
    ['amount_below_minimum', 'The facilitator doesn’t pay network fees for so small a payment', 'As the seller, use another facilitator or raise the price.'],
    ['fee_budget_exhausted', 'The facilitator’s budget for network fees is used up for now, so nothing was sent', <>{stop} Don’t sign a new payment until this one has expired, after about three minutes, and expect the same answer until the facilitator has budget again. As the seller, raise the budget or use another facilitator.</>],
    ['invalid_exact_svm_transaction_failed', 'The transaction failed on the chain, or expired before it got there, so nothing was paid', 'Sign a new payment.'],
    ['invalid_exact_svm_recipient_ata_missing', 'The seller’s wallet has no account for the token', 'As the seller, create it first.'],
    ['invalid_exact_svm_transaction_simulation_failed', 'The transaction would fail, so it wasn’t sent. Often the buyer has too little money, or the blockhash is too old', 'Check the balance and sign a new payment.'],
  ])}
  <H3 id="verify-functions">Receipt checks in the SDK</H3>
  <p><code>verifyDeliveryReceipt</code> returns the first four. The last comes from <code>checkSignedBridgeTransaction</code>, which otherwise uses codes from the sections above.</p>
  {list('Reasons from verifyDeliveryReceipt and checkSignedBridgeTransaction', [
    ['invalid_receipt', 'The receipt is malformed', 'Pass it exactly as you got it.'],
    ['facilitator_key_mismatch', 'Another key signed it than the one you trust', <>Don’t accept it. Check that you <a href="/docs/receipts#key">pinned the right key</a>.</>],
    ['invalid_receipt_signature', 'The signature is wrong, or a field was changed', 'Don’t accept it.'],
    ['receipt_hash_mismatch', 'The hash isn’t the hash of its fields', 'Don’t accept it.'],
    ['invalid_transfer_signature', 'The wallet’s Ed25519 signature is wrong', 'Sign the transaction again. Don’t send this one.'],
  ])}

  <H2 id="sessions">Sessions</H2>
  <p><a href="/docs/sessions">Session</a> refusals have <code>ok: false</code>, <code>error</code>, <code>message</code> and <code>charged</code>. A paid MCP tool puts the same fields in its result.</p>
  <H3 id="session-request">Session requests</H3>
  {answers('Errors about session requests', [
    ['400', 'invalid_json', 'The body isn’t a JSON object', 'Send valid JSON.'],
    ['400', 'invalid_request', 'The body has an unknown field, or a cap next to a payment', 'Send only the documented fields.'],
    ['413', 'body_too_large', 'Over 65,536 bytes to open, or 16,384 to call or close', 'Send a shorter body.'],
    ['400', 'invalid_cap', 'The cap isn’t a string from 1,000,000 to 10,000,000 lamports', <>Choose a cap inside the <a href="/docs/sessions#limits">limits</a>.</>],
    ['400', 'invalid_expiry', 'The session would last less than 60 seconds or more than an hour', 'Sign another expiry, and check your clock.'],
    ['400', 'invalid_open invalid_payment invalid_voucher invalid_close', 'A signed message or the payment is missing or malformed', 'Build it with the SDK.'],
    ['400', 'invalid_kem_public_key', <><code>kemPublicKey</code> isn’t an ML-KEM-768 public key in base64</>, 'Send all 1,184 bytes of the key.'],
    ['429', 'rate_limited', 'Too many requests. This one cost nothing', <>Wait for <code>Retry-After</code>, then send it again.</>],
  ])}
  <H3 id="session-deposit">Session deposits</H3>
  {answers('Errors about session deposits', [
    ['402', 'invalid_deposit', <>The payment failed <a href="#verify">verify</a>. <code>reason</code> says why</>, <>Look up the <code>reason</code>, then sign a new deposit.</>],
    ['403', 'deposit_mismatch', 'The open request names another deposit or amount', 'Sign the open request for this deposit, with the cap as its amount.'],
    ['402', 'deposit_not_settled', 'The wallet doesn’t have enough test SOL for it. Nothing was paid', 'Add test SOL, then sign a new deposit.'],
    ['409', 'deposit_expired', 'Its blockhash is too old. Nothing was paid', 'Sign a new deposit.'],
    ['409', 'deposit_failed', 'It failed on the test network. Nothing was paid', 'Check the wallet’s balance, then sign a new one.'],
    ['409', 'deposit_already_used', 'It paid for something else, belongs to another session, was sent outside this one, or settled more than a day ago', 'Don’t send it again. Look up the deposit before you sign another.'],
    ['503', 'deposit_unconfirmed', 'It isn’t confirmed yet, or wasn’t sent', <>{stop} Send the identical request again. If the deposit was never paid, the answer is <code>deposit_expired</code> after about two minutes.</>],
  ])}
  <H3 id="session-signatures">Session signatures</H3>
  <p>These answer 403. The message was signed for something else, and nothing was charged.</p>
  {list('Errors about signed session messages', [
    ['network_mismatch', 'Signed for another network', 'Sign for the network in the terms.'],
    ['facilitator_mismatch', 'Signed for another facilitator', 'Use the facilitator’s address from the terms.'],
    ['session_mismatch', 'Signed for another session', 'Use the ID of this session.'],
    ['endpoint_mismatch', 'Signed for another endpoint', 'Call the endpoint that the voucher names.'],
    ['request_mismatch', <>The input or <code>kemPublicKey</code> isn’t the signed one</>, 'Send exactly what the voucher covers.'],
    ['invalid_signature', 'Not signed by this session’s key', 'Sign with the key that opened the session.'],
  ])}
  <H3 id="session-calls">Session calls</H3>
  {answers('Errors about session calls', [
    ['400', 'unknown_endpoint invalid_input', 'No such endpoint, or a wrong input for it', <>Read <code>message</code>.</>],
    ['404', 'session_not_found', 'No such session, or it is no longer kept', 'Check the ID. Open a new session.'],
    ['410', 'session_closed', 'It makes no more calls', 'Open a new session.'],
    ['410', 'session_expired', 'It makes no more calls', 'Close it to get the unspent balance back.'],
    ['403', 'cap_exceeded', 'The voucher claims more than the deposit', 'Close the session and open another.'],
    ['409', 'voucher_replayed nonce_not_increasing', 'The voucher was used, or its nonce isn’t higher than the last', <>Read <code>session.nonce</code> in the answer and sign the next one.</>],
    ['409', 'amount_not_increasing amount_mismatch', 'The amount isn’t the last one plus the price of this call', <>Read <code>session.spent</code> in the answer and add the price.</>],
    ['503', 'resource_unavailable', 'The lookup failed. The voucher wasn’t used', 'Send the same request again.'],
  ])}
  <H3 id="session-close">Closing and outages</H3>
  {answers('Errors when a session closes or a service is down', [
    ['409', 'refund_blocked', 'The refund would leave the payer’s account with less than Solana allows', <>Add <code>missingLamports</code> to that account, then close again.</>],
    ['503', 'refund_pending', 'The session is closed, and its refund isn’t confirmed', 'Send the identical request again. The refund can’t be paid twice.'],
    ['503', 'session_busy', 'Too many requests for this session at once', 'Send the identical request again.'],
    ['503', 'session_store_unavailable edgenet_unavailable service_unavailable', 'A service didn’t answer', <>{stop} Send the identical request again.</>],
  ])}
  <H3 id="session-client">Session client</H3>
  <p><code>SessionError</code> has the server’s code, or one of the first four here. <code>verifySessionStatement</code> returns one of the last three as its <code>reason</code>.</p>
  {list('Codes from the session client and verifySessionStatement', [
    ['outcome_unknown', 'The server didn’t confirm the request', <>{stop} Call the same method again. It sends the same request.</>],
    ['invalid_answer', 'The answer doesn’t match what was signed', <>Don’t trust it. If the client’s <code>state</code> isn’t null, the deposit was paid, so call <code>close</code> for the refund.</>],
    ['not_open', 'There is no open session', <>Call <code>open</code> first.</>],
    ['already_open', 'This client already has a session', 'Make a new client for another one.'],
    ['invalid_statement', 'The closing statement is malformed', 'Pass it exactly as you got it.'],
    ['facilitator_key_mismatch', 'Another key signed the statement', 'Don’t accept it. Check the key you trust.'],
    ['invalid_signature', 'The statement’s signature is wrong', 'Don’t accept it.'],
  ])}

  <H2 id="pay">PQ402 Pay</H2>
  <p>Refusals have the form <code>{'{ "ok": false, "error", "message", "charged" }'}</code>. <code>charged</code> is <code>false</code> if the request certainly cost nothing. If it is <code>&quot;unknown&quot;</code>, send the identical request again. It can’t pay twice.</p>
  <p>For a Mainnet checkout, <code>false</code> means that PQ402 asked Mainnet, and the transfer isn’t there or failed. A refusal is <code>&quot;unknown&quot;</code> if the transfer is on Mainnet, if you sent it yourself and it isn’t visible yet, if Mainnet doesn’t answer, or if the payment can’t be read.</p>
  <H3 id="pay-request">Pay requests</H3>
  {answers('PQ402 Pay errors about the request', [
    ['400', 'invalid_<field>', <>A field breaks a rule, as in <code>invalid_status</code>, <code>invalid_payTo</code> or <code>invalid_idempotency_key</code></>, <>Read <code>message</code>.</>],
    ['400', 'unknown_field invalid_json', 'A field that doesn’t exist, or a body that isn’t a JSON object', <>Read <code>message</code>.</>],
    ['413', 'body_too_large', 'The body is too long', 'Send a shorter one. The message has the limit.'],
    ['400', 'usdc_account_missing', 'A recipient has no USDC account', 'Send it any amount of USDC first.'],
    ['400', 'share_too_small', 'A share is zero, or below what a new account needs', 'Raise the price or the share, or fund the recipient’s account.'],
    ['401', 'merchant_token_required', <>The token is missing. Also 400, for an <code>Idempotency-Key</code> without a token</>, <>Send <code>Authorization: Bearer</code> with your token.</>],
    ['401', 'invalid_merchant_token', 'The token is malformed or unknown', <>Check the <a href="/docs/checkout#merchant-token">merchant token</a>.</>],
  ])}
  <H3 id="pay-limits">Pay lookups and limits</H3>
  {answers('PQ402 Pay errors about lookups and limits', [
    ['404', 'checkout_not_found receipt_not_found payment_not_found qr_not_found', 'No such thing, or it belongs to another account', 'Check the ID and the merchant token.'],
    ['429', 'creation_limit', 'Too many checkouts were created in this hour', <>Wait for <code>Retry-After</code>.</>],
    ['429', 'order_limit', 'Too many orders were priced from one address: 200 in an hour', <>Wait for <code>Retry-After</code>.</>],
    ['409', 'too_many_links', 'The account has 1,000 links', 'Use checkout sessions for single orders.'],
    ['429', 'rate_limited', 'Too many requests', <>Wait for <code>Retry-After</code>. If you sent a payment, send the same one again.</>],
    ['409', 'idempotency_key_reused', 'The key was used for another request', 'Use a new key for each order.'],
  ])}
  <H3 id="pay-status">Checkout status</H3>
  {answers('PQ402 Pay errors about the checkout’s status', [
    ['410', 'link_paused', 'The seller paused the link', 'Ask the seller.'],
    ['410', 'checkout_expired', 'The checkout expired', 'Ask the seller for a new one.'],
    ['410', 'checkout_replaced', 'The seller made a newer checkout for this order', 'Pay the newer one.'],
    ['409', 'order_already_paid', 'The order is paid', <>{stop} Look for the receipt.</>],
    ['409', 'order_processing', 'A payment for this order is on its way, so the seller can’t replace the checkout', 'Try again in a minute or two.'],
    ['409 or 503', 'payment_processing', '409: another payment for this checkout is on its way. 503: yours is sent, but not final', <>409: wait a minute or two. 503: {stop} Send the identical request again.</>],
  ])}
  <H3 id="pay-order">Order details</H3>
  <p>These say what the order still needs. PQ402 sent nothing to the network. If <code>charged</code> is <code>&quot;unknown&quot;</code>, your transfer may be on Mainnet already: don’t pay again. Correct the request with the same transaction, or contact the seller. The same goes for the codes under <a href="#pay-fulfillment">Instant access and reviews</a>.</p>
  {answers('PQ402 Pay errors about the order', [
    ['400', 'promo_code_invalid', 'The promo code isn’t valid here', 'Correct it or leave it out.'],
    ['400', 'customer_required', 'The seller asks for buyer details', <>Send them as <code>customer</code> before you pay.</>],
    ['400', 'credit_required', 'Agent credit needs a signed session open', <>Send it as <code>credit</code>.</>],
    ['400', 'invalid_credit', 'The signed session open doesn’t fit this checkout', <>Read <code>message</code>, then sign it again.</>],
    ['403', 'credit_mismatch', 'The signed session open is for another payment', 'Sign it for this payment’s transaction.'],
    ['400', 'order_digest_required', <>A payment came with <code>promoCode</code>, <code>customer</code> or <code>kemPublicKey</code></>, <>Send those without a payment first. Then pay with the <code>orderDigest</code> from the answer.</>],
    ['410', 'order_expired', 'The terms are more than 15 minutes old or unknown, or another wallet has paid this discounted order', <>If <code>charged</code> is <code>false</code>, ask for new terms.</>],
  ])}
  <H3 id="pay-fulfillment">Instant access and reviews</H3>
  {answers('PQ402 Pay errors about instant access and reviews', [
    ['400', 'fulfillment_key_required', 'The checkout delivers instantly and needs your key', <>Send <code>kemPublicKey</code> first, or use <code>payCheckout</code>.</>],
    ['403', 'invalid_fulfillment_claim', 'On the test network, the paying wallet didn’t sign that this payment is for this order. Nothing was paid', <>Use <code>payCheckout</code>, which signs it.</>],
    ['409', 'fulfillment_not_configured', 'The checkout was made without instant access, or it was removed', 'Create a new checkout.'],
    ['404', 'fulfillment_not_found', 'No such payment unlocked anything', 'Check the receipt ID.'],
    ['503', 'fulfillment_unavailable', 'The server can’t store or open instant access now, so it doesn’t sell any', <>If you have paid: {stop} Your purchase is kept, so ask again later.</>],
    ['403', 'qavvi_review_required', 'The seller requires a review, and the authorization names none', <>If <code>charged</code> is <code>false</code>, pay with a <a href="/docs/review">review</a>.</>],
    ['403', 'transaction_digest_required', <>With a required review, the authorization must name <code>transactionDigest</code>. SDK 0.7.0 doesn’t</>, <>If <code>charged</code> is <code>false</code>, update the SDK to 0.8.0 or later and pay again. Otherwise: {stop} Contact the seller.</>],
  ])}
  <H3 id="pay-payment">Payment mismatches</H3>
  <p>The payment isn’t the one in the terms. Codes from <a href="#verify">Verify</a> apply here too, with status 402.</p>
  {answers('PQ402 Pay errors about the payment', [
    ['400 or 402', 'network_mismatch', 'The payment is for another network', <>If <code>charged</code> is <code>false</code>, pay on the checkout’s network.</>],
    ['402', 'amount_mismatch', 'Not exactly the order’s total', <>If <code>charged</code> is <code>false</code>, sign the exact total.</>],
    ['402', 'transaction_mismatch', 'The transaction ID isn’t the signed transaction’s', 'Send the ID of the transaction you signed.'],
    ['402', 'payer_is_recipient', 'The paying wallet is one that gets paid', 'Pay from another wallet.'],
    ['402', 'invalid_transfer_signature', 'The wallet’s Ed25519 signature is wrong', 'Sign the transaction again.'],
    ['409', 'payment_already_used', 'This transaction paid for something else', 'Look up what it paid for. A new purchase needs a new payment.'],
  ])}
  <H3 id="pay-landing">Payments that don’t land</H3>
  {answers('PQ402 Pay errors about payments that did not land', [
    ['402 or 409', 'payment_expired', 'It didn’t land and no longer can. Nothing was paid', 'Sign a new payment.'],
    ['402', 'blockhash_not_found', 'The network didn’t accept its blockhash. Nothing was sent', 'Sign a new payment.'],
    ['402', 'insufficient_funds', 'The wallet doesn’t hold enough. Nothing was sent', 'Add funds, then sign a new payment.'],
    ['402', 'transaction_refused', 'The network refused the transfer. Nothing was sent', 'Check the wallet, then sign a new payment.'],
    ['402', 'transaction_failed', 'It failed on-chain. The seller got nothing', 'Sign a new payment.'],
    ['402', 'transaction_digest_mismatch', <>If <code>charged</code> is <code>&quot;unknown&quot;</code>, another transaction may have landed than the authorized one</>, <>If <code>charged</code> is <code>false</code>, nothing was sent: sign again with a wallet that doesn’t change transactions. If it is <code>&quot;unknown&quot;</code>: {stop} Look it up on Mainnet and ask the seller.</>],
    ['503', 'transaction_not_finalized', 'Sent, but not final yet', <>{stop} Send the identical request again.</>],
  ])}
  <H3 id="pay-qr">QR codes</H3>
  {answers('PQ402 Pay errors about QR codes', [
    ['400', 'qr_not_available', 'The checkout isn’t on Mainnet, or requires a review', 'Pay in the browser.'],
    ['400', 'authorization_expires_soon', 'The authorization is valid for less than five minutes', 'Sign a new one.'],
    ['409', 'qr_in_use', 'A wallet is already paying with this code', 'Let it finish, or try again in a few minutes.'],
    ['409', 'qr_limit', 'Phones got a transaction for this checkout five times and didn’t pay', 'Pay in the browser, or ask the seller for a new checkout.'],
    ['410', 'qr_expired', 'The code expired', 'Show a new one.'],
  ])}
  <H3 id="pay-outages">Pay outages</H3>
  {answers('PQ402 Pay errors when a service is down', [
    ['503', 'pay_store_unavailable', 'PQ402’s store didn’t answer', 'Send the identical request again.'],
    ['503', 'edgenet_unavailable mainnet_unavailable', 'The network didn’t answer', 'Send the identical request again.'],
    ['503', 'checkout_busy', 'Too many requests at once', 'Send the identical request again.'],
    ['503', 'service_unavailable', 'PQ402 couldn’t handle the request', 'Send the identical request again.'],
  ])}
  <H3 id="pay-mainnet-apis">Paid APIs on Mainnet</H3>
  <p>The two <a href="/docs/api/paid#pay-mainnet-audit">paid APIs on Mainnet</a> use the codes above, and these.</p>
  {answers('Errors of the paid APIs on Mainnet', [
    ['400', 'address_required', 'The URL names no wallet to audit', <>Add <code>?address=</code>.</>],
    ['503', 'mainnet_payments_unavailable', 'Real payments aren’t offered now', <>Try again later. If <code>charged</code> is <code>&quot;unknown&quot;</code>, send the identical request again.</>],
    ['503', 'lookup_busy', 'The data can’t be read now, so the payment wasn’t sent', <>If <code>charged</code> is <code>false</code>, sign a new payment. Otherwise send the identical request again.</>],
    ['402', 'priority_fee_too_high', 'The priority fee is above 0.001 SOL or can’t be read, so the payment wasn’t sent', 'Sign again with a lower fee.'],
    ['402', 'payment_refused', 'This payment was refused before and was never sent', 'Sign a new payment.'],
    ['410', 'result_expired', 'This was delivered more than a year ago', 'The answer still has the receipt. Buy the data again if you need it.'],
  ])}
  <p>If <code>charged</code> is <code>&quot;unknown&quot;</code>, don’t sign a new payment. Send the identical request again.</p>
  <H3 id="agent-chat">Agent chat</H3>
  <p><a href="/docs/agent-chat">The chat endpoint</a> answers with <code>error</code> and <code>message</code>. It never takes a payment itself.</p>
  {list('Errors of the agent chat', [
    ['chat_unavailable', 'No model is set up', <>Use the preset tasks on <a href="/agent">Run an Agent</a>.</>],
    ['rate_limited', 'Too many messages', <>Wait for <code>retryAfterSeconds</code>.</>],
    ['chat_busy', 'Too many people are using the chat at once', <>Wait for <code>retryAfterSeconds</code>, then send the same request again. If you sent <code>results</code>, the purchase isn’t made again.</>],
    ['daily_limit', 'The day’s budget for the model is used', <>Wait for <code>retryAfterSeconds</code>.</>],
    ['invalid_json invalid_request', 'The request is malformed, or the results don’t match the calls that are waiting', 'Correct the request.'],
    ['body_too_large', 'The body is too large', 'Send less data with the results.'],
    ['conversation_not_found', 'There is no such conversation, or it has expired', 'Start a new one.'],
    ['conversation_busy', 'The conversation is answering another request', 'Wait for that answer.'],
    ['conversation_over', 'The conversation has used all its messages', 'Start a new one.'],
    ['model_refused', 'The model declined to answer', 'Ask something else.'],
    ['service_unavailable', 'The model or the store didn’t answer', 'Try again.'],
  ])}
  <H3 id="pay-webhooks">Webhook deliveries</H3>
  <p>A test or a retry answers 409 with <code>webhook_not_configured</code> if the checkout has no webhook. A <a href="/docs/webhooks#delivery">delivery</a> that failed has one of these in <code>problem</code>.</p>
  {list('Problems of a webhook delivery', [
    ['url_malformed url_too_long url_not_https url_has_port url_has_credentials url_host_not_public', 'The address is refused', 'Use a public https address on port 443, without a user name or password.'],
    ['host_not_public', 'The address points to a private network', 'Use a public server.'],
    ['host_not_found', 'No server was found at the address', 'Check the URL and its DNS records.'],
    ['timeout', 'Your server took more than 5 seconds', 'Answer first, then do the work.'],
    ['connection_failed', 'PQ402 couldn’t connect', 'Check that your server is running.'],
    ['certificate_invalid', 'The HTTPS certificate isn’t valid', 'Renew or replace it.'],
    ['redirect_not_followed', 'Your server redirects', 'Use the final address.'],
    ['http_status', 'The status wasn’t from 200 to 299', 'Answer with a 2xx status once the event is stored.'],
  ])}
  <H3 id="checkout-client">Checkout client</H3>
  <p><code>CheckoutError</code> has the server’s code, or one of these. Its <code>paid</code> is <code>no</code> or <code>unknown</code>.</p>
  {list('Codes from CheckoutError', [
    ['invalid_answer', 'The checkout’s answer can’t be used', <>Check <code>paid</code> before you try again.</>],
    ['invalid_receipt', 'The receipt doesn’t prove this payment', <>{stop} Look up <code>payment.transaction</code>.</>],
    ['not_paid', 'The transfer didn’t happen', 'You can start again.'],
    ['outcome_unknown', 'The checkout gave no clear answer', <>{stop} Send <code>payment</code> again with <code>sendPayment</code>.</>],
  ])}
  <H3 id="checkout-functions">Checkout receipts and unlocking</H3>
  <p><code>verifyCheckoutReceipt</code> returns the first three, and the <a href="#verify-functions">receipt reasons</a>. <code>unlockFulfillment</code> returns all of these. Paying again fixes none of them.</p>
  {list('Reasons from verifyCheckoutReceipt and unlockFulfillment', [
    ['invalid_order', 'The order is malformed', 'Pass it exactly as you got it.'],
    ['order_mismatch', 'The receipt is for another order', 'Use the order that came with it.'],
    ['payment_mismatch', 'The payment doesn’t fit the order', 'Don’t accept it as paid.'],
    ['no_fulfillment', 'The order has no instant access', 'Ask the seller how they deliver.'],
    ['wrong_unlock_key', 'The order names another key', 'Use the unlock key from this purchase.'],
    ['invalid_envelope', 'The encrypted value is malformed', <>Get it again with <code>getFulfillment</code>.</>],
    ['decryption_failed', 'The key is wrong, or the data was changed', <>Get it again with <code>getFulfillment</code>.</>],
    ['fulfillment_mismatch', 'The value isn’t the one in the order', 'Don’t use it. Contact the seller.'],
  ])}

  <H2 id="encryption">Encrypted responses</H2>
  <p>The hosted API answers 400 with <code>invalid_kem_public_key</code>, before it takes a payment. In the SDK, <code>ResponseEncryptionError</code> has these codes. If you have paid and can’t decrypt, don’t pay again. Keep the receipt.</p>
  {list('Codes from ResponseEncryptionError', [
    ['invalid_kem_seed', 'The seed isn’t 64 bytes', 'Pass 64 random bytes, or none.'],
    ['invalid_kem_public_key', 'Not an ML-KEM-768 public key', 'Send all 1,184 bytes in base64.'],
    ['invalid_kem_secret_key', 'Not an ML-KEM-768 secret key', 'Pass all 2,400 bytes.'],
    ['invalid_receipt_id', 'Not 64 lowercase hex characters', <>Pass the receipt’s <code>hash</code>.</>],
    ['invalid_body', 'The body isn’t text or bytes', <>Encode it first, for example with <code>JSON.stringify</code>.</>],
    ['body_too_large', 'Over 16 MiB', 'Send less, or split it.'],
    ['invalid_envelope', 'The envelope is malformed', 'Pass it exactly as you got it.'],
    ['receipt_mismatch', 'The envelope names another receipt', 'Use the receipt from the same answer.'],
    ['webcrypto_unavailable', 'The page has no Web Crypto', 'Serve it over HTTPS or from localhost.'],
    ['decryption_failed', 'The key is wrong, or the data was changed', 'Use the key you sent with this request.'],
  ])}

  <H2 id="webhooks">Webhooks</H2>
  <p><code>verifyPQ402Webhook</code> and <code>verifySettlementWebhook</code> return one of these as <code>reason</code>. Don’t deliver an order for a request that fails. See <a href="/docs/webhooks">Webhooks</a>.</p>
  {list('Reasons a webhook is refused', [
    ['body_too_large', 'Over 1 MiB, or your own limit', <>Raise <code>maxBodyBytes</code> if you expect more.</>],
    ['missing_header', 'A signature header is absent', 'Check that no proxy removes it.'],
    ['invalid_header', 'A header is malformed', 'Pass the headers unchanged.'],
    ['timestamp_too_old', 'Signed more than 300 seconds ago, by default', 'Check your server’s clock.'],
    ['timestamp_in_future', 'Signed too far in the future', 'Check your server’s clock.'],
    ['invalid_signature', 'The body was changed, or the key is wrong', 'Pass the raw body, before any JSON parser, and check the key.'],
    ['invalid_body', <><code>verifyPQ402Webhook</code> only: the signed body has no valid <code>eventId</code></>, <>Senders: add an <code>eventId</code>.</>],
    ['duplicate_event', <><code>seen</code> already had this event</>, 'Don’t deliver twice.'],
    ['duplicate_check_failed', <><code>seen</code> threw an error</>, 'Fix your store, then have the event sent again.'],
  ])}

  <H2 id="paywalls">Drop-in paywalls</H2>
  <p>A refused payment answers 402 with a code from <a href="#settle">Settle</a> or <a href="#verify">Verify</a>. A <a href="/docs/paywalls">paywall</a> can also answer with these.</p>
  <H3 id="paywall-answers">All drop-in paywalls</H3>
  {answers('Answers of all drop-in paywalls', [
    ['502', 'facilitator_unreachable', 'No clear answer from the facilitator, or none in time', <>Buyers: {stop} The payment may have settled, so look it up. If it was being settled, or was on Mainnet, <code>X-PQ402-TRANSACTION</code> has its ID.</>],
    ['500', 'handler_failed', 'Your handler threw after the payment settled. /next answers with this, and so do nextPaywall, withPq402Paywall and createPaywall for a standard x402 payment. Hono and Express send their own error page. With /next, Hono and Express, X-PQ402-RECEIPT has the receipt of a PQ402 payment. A standard payment has none, and its transaction is in PAYMENT-RESPONSE', <>Buyers: {stop} Keep the receipt or the transaction ID. Sellers: check your logs.</>],
    ['500', 'payment_body_unreadable', 'Hono and Express: something read the body before the paywall, which read no payment', 'Buyers: if you have already sent a Mainnet transfer, don’t pay again. Contact the seller. Sellers: put the paywall before whatever reads the body.'],
    ['413', 'payment_too_large', 'Express: the body is over 102,400 bytes. The paywall read no payment', 'Send only the payment. If you have already sent a Mainnet transfer, don’t pay again. Contact the seller.'],
    ['414', 'url_too_long', 'The URL is longer than 2,048 characters. Every paywall sends this, before it shows a price or reads a payment', 'Send a shorter URL. If you have already sent a Mainnet transfer for this one, don’t pay again. Contact the seller.'],
    ['400', 'invalid_request', 'Express: the address or method is invalid', 'Correct the request.'],
    ['503', 'mainnet_unavailable', 'Mainnet can’t be checked, so no price is offered', 'If you have paid, send the same payment again later.'],
  ])}
  <H3 id="paywall-short">withPQ402 and pq402Middleware</H3>
  <p>The first comes before anyone pays, and the next three before the payment is settled.</p>
  {answers('Answers of withPQ402 and pq402Middleware', [
    ['502', 'facilitator_key_mismatch', 'The facilitator names another receipt key than the server expects. This request took no payment', <>Sellers: check <code>receiptKey</code> and <code>facilitatorUrl</code>.</>],
    ['403', 'qavvi_review_required', <><code>requireQavvi</code> is on, and the authorization names no review or no verdict</>, <>{stop} Contact the seller.</>],
    ['403', 'transaction_digest_required', <><code>requireQavvi</code> is on, and the authorization names no <code>transactionDigest</code></>, <>{stop} Contact the seller.</>],
    ['403', 'qavvi_verdict_mismatch', 'The verdict doesn’t fit this payment', <>{stop} Contact the seller.</>],
    ['502', 'receipt_not_verified', 'The facilitator took the payment, but its receipt doesn’t prove it, or its answer names another transaction. Every paywall sends this for another transaction', <>{stop} Look up the transaction and contact the seller.</>],
  ])}
  <Note kind="warning" title="A 403 comes after the transfer"><p>On Mainnet the buyer has already sent the transfer when a server answers 403. Terms with <code>requireQavvi</code> have <code>extra.submit: &quot;client-reviewed&quot;</code>, which the SDK’s client from 0.7.0 refuses before it signs, unless it has the review. A client that ignores it can still lose the money to the seller.</p></Note>

  <H2 id="receipt-access">Access by receipt</H2>
  <p><a href="/docs/receipt-access"><code>requireReceipt</code></a> answers with these. It never charges, and a refusal doesn’t use the receipt up.</p>
  <H3 id="receipt-answers">Answers of requireReceipt</H3>
  {answers('Answers of requireReceipt', [
    ['401', 'receipt_required proof_required', 'The receipt or the proof is missing', <>Send both headers from <code>createReceiptProof</code>.</>],
    ['401', 'invalid_receipt', 'The receipt can’t be read', 'Send it unchanged.'],
    ['401', 'invalid_proof', 'The proof can’t be read, or isn’t for this method, URL and receipt', 'Make it for the exact URL, with its query.'],
    ['401', 'proof_expired proof_replayed', 'The proof is too old, or was used before', 'Make a new proof for each request, and check your clock.'],
    ['403', 'receipt_not_accepted', <><code>reason</code> says what doesn’t match</>, <>Look up the <code>reason</code> below.</>],
    ['403', 'not_the_payer', 'Another key signed the proof than the one that paid', 'Sign with the key that paid.'],
    ['403', 'payer_not_provable', 'The receipt names no key that could prove who paid', 'Ask the seller for another way in.'],
    ['400', 'invalid_request', 'The path isn’t in its normalized form', <>Send <code>/b</code>, not <code>/a/../b</code>.</>],
    ['503', 'nonce_store_unavailable', 'The nonce couldn’t be recorded', 'Try again later with a new proof.'],
  ])}
  <H3 id="verify-receipt">Reasons from verifyReceipt</H3>
  <p><code>verifyReceipt</code> also gives the reasons of <a href="#verify-functions"><code>verifyDeliveryReceipt</code></a> and <a href="#checkout-functions"><code>verifyCheckoutReceipt</code></a>. Refuse access for any of them.</p>
  {list('Reasons from verifyReceipt', [
    ['receipt_too_large', 'Over 100,000 characters', 'Send only the receipt.'],
    ['network_mismatch asset_mismatch pay_to_mismatch', 'Paid on another network, in another asset or to someone else', 'Compare the receipt’s fields with your options.'],
    ['insufficient_amount amount_mismatch', <>Less than <code>minAmount</code>, or not exactly <code>amount</code></>, 'Use the asset’s smallest unit.'],
    ['resource_mismatch', 'Paid for another URL', <>Set <code>resource</code> to the URL that was sold.</>],
    ['order_mismatch', 'Paid for another order', 'Use the receipt for this order.'],
    ['order_required', 'A checkout’s ID can be checked only with its order', 'Pass the order with the receipt.'],
    ['checkout_mismatch', 'The order is from another checkout', <>Check <code>checkoutId</code>.</>],
    ['receipt_too_old', <>Older than <code>maxAgeSeconds</code></>, 'Access has ended.'],
    ['receipt_in_future', 'Dated too far ahead of your clock', 'Check your server’s clock.'],
  ])}

  <H2 id="agents">Agent tools</H2>
  <p><code>Pq402AgentError</code> and the <a href="/docs/agents">tool’s</a> result use these codes. <code>paid</code> says whether money moved.</p>
  <H3 id="agent-refused">Nothing was paid</H3>
  {list('Agent codes without a payment', [
    ['invalid_arguments', 'The model’s arguments aren’t valid', <>Pass only <code>url</code> and <code>method</code>.</>],
    ['invalid_url', 'The URL is malformed, or has a user name or password', 'Correct the URL.'],
    ['origin_not_allowed', 'The origin isn’t on the allowlist', <>Add it to <code>allowedOrigins</code> if you trust it.</>],
    ['method_not_allowed', 'The method isn’t allowed', <>Add it to <code>allowedMethods</code>.</>],
    ['body_not_supported', 'A paid request can’t have a body of its own', 'Send the input in the URL.'],
    ['redirect_refused', 'The server redirects somewhere that isn’t allowed', 'Request the final address.'],
    ['unsupported_terms', 'The server asks for a kind of payment that isn’t supported, or its offer for the test network can’t be used', 'Use another service.'],
    ['checkout_needs_more', 'The checkout needs buyer details, a delivery key, a credit session or a review', <>Pay it on its page, or with <a href="/docs/sdk#pay-checkout"><code>payCheckout</code></a>.</>],
    ['mainnet_not_enabled', 'The server asks for real money, or takes only standard x402', <>Set <code>mainnet</code> with limits if you want that, and <code>standardExact</code> for standard x402.</>],
    ['over_call_limit', <>The price is above <code>maxPerCall</code></>, 'Raise the limit only if the price is right.'],
    ['over_budget', 'The price is more than what is left of the budget', 'Give the agent a new budget. If another payment is still being reviewed, try again when it is done. From SDK 0.12.0, it always holds its amount until then.'],
    ['over_day_limit', <>The price is more than what is left of the <a href="/docs/agents#spending-policy">spending policy’s</a> limit for 24 hours, or the policy has no limit for this network and asset</>, 'Wait until earlier payments are 24 hours old, or set the missing limit.'],
    ['over_seller_limit', 'The price is more than what is left for this seller in 24 hours', 'Wait, or use another seller.'],
    ['policy_stopped', 'Someone stopped the policy', <>A person can call <code>resume</code>.</>],
    ['policy_frozen', 'Too many payments in a row were blocked', <>A person should find out why, then call <code>resume</code>.</>],
    ['policy_expired', 'The policy’s end date has passed', <>Create a policy with a later <code>expiresAt</code>.</>],
    ['policy_unavailable', 'The policy’s store can’t be read or written, or its state is damaged', <>Read <code>cause</code>, then repair the store. Deleting a damaged state also forgets what was spent, a stop and a freeze. It can also mean that the payment waited more than 24 hours, or that the policy already counts about 1,000 separate payments.</>],
    ['request_failed', 'The server didn’t answer the first request', 'Try again.'],
    ['review_failed', <>The review in <code>mainnet.review</code> failed, was cancelled or couldn’t be reached</>, <>Read <code>cause</code>. This payment wasn’t signed. SDK 0.11.1 and earlier say <code>payment_not_made</code>.</>],
    ['payment_not_made', 'The payment couldn’t be made', <>Read <code>cause</code>, then try again.</>],
  ])}
  <H3 id="agent-paid">A payment was sent</H3>
  {list('Agent codes after a payment', [
    ['payment_outcome_unknown', 'It may have gone through. It still counts against the budget', <>{stop} Look up <code>payment.transaction</code>.</>],
    ['paid_without_answer', 'It went through, but the server didn’t answer', <>{stop} Contact the seller with the transaction ID.</>],
  ])}

  <H2 id="review">Review checks</H2>
  <p>These are for the optional integration with <code>@qavvi/capsules</code>. See <a href="/docs/review">Optional payment review</a>.</p>
  <H3 id="review-binding">Reasons from verifyQavviReviewBinding</H3>
  {list('Reasons from verifyQavviReviewBinding', [
    ['invalid_evidence', 'The evidence isn’t a plain JSON object', 'Pass the evidence as you saved it.'],
    ['invalid_authorization invalid_receipt', 'The authorization or the receipt doesn’t verify', <>Pass it unchanged, and check <code>receiptKey</code>.</>],
    ['authorization_mismatch', 'The receipt is for another authorization', 'Use the two from one payment.'],
    ['no_review_digest', 'The payment names no review', 'There is no review to check.'],
    ['review_digest_mismatch', 'The payment names another review', 'Find the evidence for this payment.'],
    ['review_challenge_mismatch', 'The review was made for other terms', 'Don’t accept it for this payment.'],
    ['no_transaction_digest', <>The authorization, the receipt or both leave out <code>transactionDigest</code></>, 'The exact transaction can’t be checked.'],
    ['transaction_digest_mismatch', 'The transaction isn’t the authorized one', 'Don’t accept it for this payment.'],
    ['verdict_mismatch', <>The <code>qavviVerdict</code> isn’t what the evidence says, or doesn’t fit the payment</>, 'Don’t accept it for this payment.'],
  ])}
  <H3 id="review-verdict">Reasons from checkQavviVerdict</H3>
  <p><code>checkQavviVerdict</code> needs no evidence. It returns <code>null</code> if everything fits, or one of these.</p>
  {list('Reasons from checkQavviVerdict', [
    ['invalid_verdict', 'The verdict is missing or malformed', 'Don’t accept it.'],
    ['no_review_digest', 'The payment names no review', 'Don’t accept it.'],
    ['no_transaction_digest', 'The payment doesn’t name its exact transaction', 'Don’t accept it.'],
    ['transaction_digest_mismatch', 'The verdict is for another transaction', 'Don’t accept it.'],
    ['policy_mismatch', 'The reviewed wallets or amounts aren’t those of the payment', 'Don’t accept it.'],
  ])}
  <H3 id="review-guard">createQavviEdgenetGuard</H3>
  <p>The guard throws a <code>QavviPolicyError</code> with the code <code>qavvi_policy_refused</code> and the policy’s own <code>reason</code>. Nothing was signed or paid. Change the payment or the guard’s limit.</p>

  <H2 id="paid-apis">Paid APIs and tools</H2>
  <p>The <a href="/docs/api/paid">paid APIs</a> also use codes from <a href="#settle">Settle</a> and <a href="#verify">Verify</a>, with status 402. The codes in the first table cost nothing.</p>
  {answers('Errors from the paid APIs', [
    ['400', 'invalid_json unknown_field address_required invalid_address invalid_transaction invalid_kem_public_key', 'The input is wrong', 'Correct it and send the same payment again.'],
    ['413', 'body_too_large', 'Over 65,536 bytes', 'Send a shorter body.'],
    ['503', 'mainnet_unavailable edgenet_unavailable lookup_busy feed_unavailable no_settlement service_unavailable', 'The work couldn’t be done now', <>Wait for <code>Retry-After</code>, then try again.</>],
  ])}
  <H3 id="agent-policy">Agent policy</H3>
  {answers('Errors from the agent policy endpoint', [
    ['400', 'invalid_json invalid_request unknown_endpoint invalid_amount address_required invalid_address invalid_payment resource_mismatch', 'The request is malformed, or the payment was quoted for another lookup', 'Send only the documented fields, with the resource from the 402.'],
    ['403', 'certificate_invalid owner_signature_invalid certificate_not_yet_valid certificate_expired', 'The certificate can’t be used', 'Ask the owner for a new one.'],
    ['403', 'agent_mismatch endpoint_out_of_scope amount_mismatch over_max_per_request session_cap_reached payment_invalid', 'The payment breaks the owner’s limits, or isn’t valid. It was not co-signed', <>Read <code>message</code>, then sign a payment that fits.</>],
    ['403', 'payment_already_used', 'This payment was already sent under this certificate', <>{stop} Look up the transaction first.</>],
    ['413', 'body_too_large', 'Over 65,536 bytes', 'Send a shorter body.'],
    ['503', 'resource_unavailable policy_store_unavailable', 'Nothing was co-signed', 'Try again later.'],
    ['503', 'service_unavailable', 'The payment may have settled', <>{stop} Look up the transaction first.</>],
  ])}
  <H3 id="faucet-scan">Faucet and repository scan</H3>
  {answers('Errors from the faucet and the scan', [
    ['400', 'invalid_json', 'The body isn’t JSON', 'Send valid JSON.'],
    ['400', 'invalid_address invalid_repo', 'The address or the repository name is wrong', 'Correct it.'],
    ['413', 'body_too_large', 'Scan: the body is over 1,024 bytes', 'Send only the repository.'],
    ['503', 'faucet_unavailable', 'The test network is down or has ended, or its faucet didn’t confirm the test SOL', <>Read <code>message</code>. If the network is up, try again in a minute.</>],
    ['404', 'repo_not_found', 'GitHub has no such public repository', 'Check the name.'],
    ['413', 'repo_too_large', 'Too large to scan here', <>Run <code>npx @pq402xyz/sdk scan</code> on a clone.</>],
    ['422', 'nothing_to_scan', 'There is no TypeScript, JavaScript or Rust code', 'Scan another repository.'],
    ['429', 'scanner_busy', 'Too many scans are running', <>Wait for <code>Retry-After</code>.</>],
    ['502', 'github_unavailable', 'GitHub didn’t answer', 'Try again in a minute.'],
  ])}

  <H2 id="batch">Batch checks</H2>
  <p><a href="/docs/api/reads"><code>POST /check/batch</code></a> reads public data and never charges. A refusal has <code>error</code> and the fields named here.</p>
  {answers('Errors from batch checks', [
    ['400', 'invalid_json', 'The body isn’t JSON', 'Send valid JSON.'],
    ['400', 'addresses_required', <><code>addresses</code> is missing, empty or not a list</>, 'Send at least one address.'],
    ['400', 'too_many_addresses', <>More than <code>max</code>, which is 25. <code>received</code> has your count</>, 'Send several smaller batches.'],
    ['400', 'invalid_addresses', <><code>positions</code> lists the wrong ones, counted from 1</>, 'Correct or remove them.'],
    ['413', 'body_too_large', 'Over 16,384 bytes', 'Send a shorter body.'],
    ['429', 'rate_limited', 'Too many checks', <>Wait for <code>Retry-After</code>.</>],
  ])}

  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/docs/how-it-works#when-it-fails" title="When something goes wrong">See where in the flow a payment can fail.</Card>
    <Card href="/docs/bridge#recover" title="Recover an interrupted payment">Claim a Mainnet payment whose answer was lost.</Card>
    <Card href="/docs/api" title="API reference">Read how every endpoint answers.</Card>
    <Card href="/docs/local" title="Local simulator">Build and test offline against a simulated ledger.</Card>
  </Cards>
</>;
