# Threat model

What PQ402 protects, what it doesn't, and who you have to trust. If this document and the code disagree, that is a bug: please [report it](../SECURITY.md).

**Status:** beta. PQ402 has had no independent security audit. Native payments run only on a test network. Bridge Mode moves real money, so use only small amounts that you can afford to lose.

**Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.** Nothing here makes a Mainnet wallet or transfer post-quantum.

## What PQ402 is for

An attacker with a large quantum computer could work out an Ed25519 private key from its public key. An ordinary Solana address *is* its public key, so every such wallet would be exposed. PQ402 builds payments where such an attacker finds no Ed25519 key to break: both signers use ML-DSA-44. That works on Edgenet only. [Bridge Mode](#bridge-mode-on-mainnet) is a step towards it on Mainnet, and has its own section.

## What is protected

| Asset | Protection | Relies on |
|---|---|---|
| The payer's funds | Only the payer's key can authorize a transfer, and the signature covers the exact amount, recipient and blockhash | ML-DSA-44, SHA-256 |
| The facilitator's funds | It co-signs only the exact payment message it would have built itself | The byte-for-byte check in `isCanonicalPaymentMessage` |
| The seller's resource | Served only after the chain confirms, and one payment is used once | The replay store and Edgenet |
| Receipts | Can't be forged or edited without the facilitator's key | ML-DSA-65, BLAKE3 |

NIST places ML-DSA-44 in security category 2 and ML-DSA-65 in category 3 ([FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)).

## Attacks considered

| Attack | Result | Where it's tested |
|---|---|---|
| Forge a payer with a broken Ed25519 key | Refused. Ed25519 signers aren't allowed, and addresses are off the curve | `security.test.ts`, `docs.test.ts` |
| Change any byte of a signed message | The signature fails | `docs.test.ts` changes every byte in turn |
| Add an instruction that drains the facilitator | `unexpected_transaction_contents` | `security.test.ts` |
| Pay once, use it twice at the same time | One request wins, also across servers that share a store | `security.test.ts` |
| Reuse a payment later or on another server | Refused, because the chain is checked too. Servers that take payments at the same moment need a shared store: the chain alone can't tell whose request sent the transaction | `security.test.ts` |
| Take the replay store down, or make it hang | Payments stop. Nothing is sent, and a claim that may have been made isn't freed | `security.test.ts`, `server-timeouts.test.ts` |
| Lose the store's answer to a claim, with other requests for the same payment running | At most one goes on: the one whose random ID is in the claim. If that can't be read, none does | `settlement-recovery.test.ts`, `settlement-interleaving.test.ts` |
| Use receipt recovery to get a second delivery | `/settle` still answers `transaction_replayed`, and a recovered receipt isn't an answer that a paywall accepts | `settlement-recovery.test.ts`, `settle-recover.test.ts` |
| Ask for someone's receipt with only the public transaction ID, or with other terms | Refused, without a word about what was bought | `settlement-recovery.test.ts`, `settle-recover.test.ts` |
| Use receipt recovery to learn what a checkout sold, or to be delivered twice | It hands out the receipt alone, to a request with the same payment, terms and order digest, and on Mainnet the same authorization. It writes nothing. A request with another term gets the answer for a payment that was never made, unless it names the right order while the saved receipt can't be read: then it learns that there was a payment | `pay-recover.test.ts` |
| Forge the Host header to get payment links with another address | `PQ402_PUBLIC_URL` decides if it is set. Otherwise only the site's own names and local addresses count | `public-origin.test.ts` |
| Give up a payment, use its transaction for something else, and recover a receipt for the first terms | Refused, also after the first claim has expired. A record counts only while the claim it was written under stands, checked after the chain has confirmed the payment, and only if the payment's block isn't more than an hour older than the record | `settlement-recovery.test.ts`, `settlement-interleaving.test.ts`, `settle-recover.test.ts` |
| Stop the facilitator between the claim and the receipt | The payment stays used and is never sent twice. Recovery asks the chain, or answers `settlement_unknown` | `settlement-recovery.test.ts` |
| Ask a client for a huge price | `PaymentLimitError` before anything is signed. The default limit is 0.01 SOL | `limits.test.ts` |
| Read a payment on its way to the seller and claim the resource | The client pays only over HTTPS, except on localhost | `limits.test.ts` |
| Redirect a client to another seller | Refused before anything is signed | `limits.test.ts` |
| Ask for a price that overflows 64 bits | Refused | `limits.test.ts` |
| Pay for one resource and claim a receipt for another | The paywall writes the resource itself | `limits.test.ts` |
| Answer `/settle` with an old, genuine receipt for the same price and URL | `receipt_not_verified`. The paywall works out the transaction ID from the payment that the buyer sent | `drop-in.test.ts` |
| Take a payment at `/settle` and never answer, never end the answer, or answer with something unclear | The paywall waits at most 90 seconds and calls the result unknown. It names the transaction, says not to pay again, and serves nothing | `server-timeouts.test.ts` |
| Pass off simulated money as a real payment | A paywall takes `local-sim` only if it says so, and only from a simulator on localhost. The hosted facilitator refuses it | `dev.test.ts` |
| Get an AI model to raise its own spending limit | Refused. The MCP server takes the limit from its settings, which a model can't reach | `packages/mcp/test/server.test.ts` |
| Put instructions for a model into the MCP server's own statements, through a refusal, the terms or a receipt | Text that a seller chose is only in blocks and fields marked as untrusted, as escaped strings or as the page's content, and in the signed `resource` of the receipt. That needs a facilitator that you trust: without `PQ402_API`, a program on your own computer can be the seller and the facilitator of a simulated payment, and sign any receipt. Of a receipt, only the signed parts are returned | `packages/mcp/test/server.test.ts` |
| Get a model in an agent framework to raise its limits, or to pay a seller again after a lost answer | Refused. `@pq402xyz/adapters` takes the limits from your code, and requests nothing more from that origin until your code ends the hold. A restart forgets the hold | `packages/adapters/test/adapters.test.ts` |
| Call a payment on Edgenet a simulated one, to the MCP server | Refused if the facilitator in `PQ402_API` isn't a simulator. Without that setting, the result says that only the seller calls it one | `packages/mcp/test/server.test.ts` |
| Use the MCP server to read private pages on your network | It returns only the status of a page that asks for no payment | `packages/mcp/test/server.test.ts` |
| Pass off a Bridge Mode promise as a payment | `bridge_transfer_unconfirmed` | `security.test.ts`, `api.test.ts` |
| Send malformed input | Refused without a crash | `security.test.ts`, `docs.test.ts` |

## Bridge Mode on Mainnet

An ordinary Ed25519 transfer pays. An ML-DSA-65 authorization says beforehand what it is for, and an ML-DSA-65 receipt says afterwards that it was finalized.

**What the post-quantum signatures add:** the authorization and the receipt can't be forged later, even by someone who can break Ed25519. **What they don't:** such an attacker could still empty the buyer's or the seller's Mainnet wallet.

| Attack | Result | Where it's tested |
|---|---|---|
| Copy a transaction from the chain and claim what it bought | `authorization_not_in_transaction`. The memo names the buyer's authorization, and the attempt doesn't use the payment up | `bridge-mainnet.test.ts` |
| Name two authorizations in one Mainnet transfer, and claim it at two places | `unexpected_transaction_contents`. On pq402.com, every route also takes a transfer with one shared claim | `bridge-mainnet.test.ts`, `mainnet-one-claim.test.ts` |
| Use one transaction for two requests, at once, later or on another server | One request wins. The signature is claimed in Redis for longer than it can be used, and has only one accepted spelling | `bridge-mainnet.test.ts` |
| Pay for one URL and claim another | `resource_mismatch` | `bridge-mainnet.test.ts` |
| Pay too little, pay someone else, or send another token | Refused, from the instruction and from the seller's balance | `bridge-mainnet.test.ts` |
| Show a transaction that failed or isn't final | Refused | `bridge-mainnet.test.ts` |
| Pay with free Devnet SOL | Refused. The RPC server has to have Mainnet's genesis hash | `bridge-mainnet.test.ts` |
| Take Redis or the RPC server down | Nothing is accepted, and paywalls stop asking for money | `bridge-mainnet.test.ts` |
| Ask a client for too much, or in an asset it didn't expect | Refused before anything is signed. SOL and USDC have separate limits, with no default | `bridge-mainnet.test.ts` |
| Get an ordinary client or the MCP server to spend real money | Refused. Real money needs a wallet and a limit for it: in `bridgeFetch`, `prepareBridgePayment`, the `mainnet` option of the agent tools, or `exactFetch` | `bridge-mainnet.test.ts` |
| Have the wallet change the payment while signing | Not sent | `bridge-mainnet.test.ts` |
| Change any byte of a transaction whose digest was authorized: an instruction, the fee, the blockhash or the order of accounts | `transaction_digest_mismatch`. The client and a server that sends the transfer refuse before money moves, and the finalized bytes are compared too | `bridge-digest.test.ts`, `pay-api.test.ts` |
| Fail the optional Qavvi review, or answer it for another payment | Nothing is signed | `qavvi.test.ts` |
| Fail or block the review that an agent's Mainnet payments need, or ask for more than its budget | `review_failed` or `over_budget`. Nothing is signed, and a payment above a limit is never sent for review | `agent-review.test.ts` |
| Use a Qavvi review for another transaction, even with the same terms | Refused before signing. The review's challenge covers the digest of the exact transaction | `bridge-digest.test.ts` |
| Add an instruction to a reviewed payment, or change its memo, fee, recipient or amount | Refused before the review, again before signing, and by the facilitator and a server that sends the transfer | `qavvi-transaction.test.ts` |
| Claim a review's verdict for another payment | `qavvi_verdict_mismatch`. The policy's hash is computed again from the terms | `qavvi-transaction.test.ts` |
| Get an agent with the optional Edgenet guard to pay above its limit | Refused by the policy check of `@qavvi/capsules`, before anything is signed or sent | `qavvi-transaction.test.ts` |
| Change or remove the review's digest in an authorization or receipt | The signature fails, or the client reports the receipt | `qavvi-binding.test.ts` |
| Answer with a receipt for something else | Reported, by URL, asset, amount and authorization | `bridge-mainnet.test.ts` |

**What you still trust, and what can go wrong:**

- **The facilitator's RPC server decides what is finalized.** If it lies, a seller delivers without being paid. The hosted facilitator uses one provider.
- **The buyer pays before the seller answers.** The money goes straight to the seller, can't be reversed, and there is no refund. A `BridgePaymentError` says whether it moved and holds the proof, which works for 24 hours. Save it with `onSigned` to survive a crash.
- **The seller can lie about the facilitator.** So the client compares the terms with the facilitator it trusts, before it pays.
- **The Ed25519 key is yours to protect.** `mainnetWalletFromSecretKey` keeps it in memory. Use a wallet with only what you are willing to spend, or pass a signer of your own.
- **Redis has to keep its data.** If it is wiped, or evicts keys to free memory, a transaction from the last 24 hours could be used again by the buyer who made it. Set its eviction policy to `noeviction`.
- **The optional review packages run in the same process as the wallet.** `@qavvi/capsules` gets a stand-in payment and never the key, but a manipulated version of it could read the process's memory. It is loaded only if you turn the review on. Pin its exact version, and read what changes before you update it.
- **The optional Qavvi review covers the terms, not the signed transaction.** Its worker sees a stand-in with the same payer, recipient, amount and blockhash. From 0.8.0 its challenge commits to the digest of the exact transaction, so it can't be used for another one, and PQ402 compares the bytes. Nobody but PQ402's own code and the wallet looks at what else is in them. Using it means trusting `@qavvi/capsules` and running it in the same process as your wallet key. PQ402 hasn't audited it, and never loads it unless you use the guard. A review digest in a receipt shows which review the buyer named, not that PQ402 checked it. The same goes for `qavviVerdict`: the facilitator checks that it fits the payment, and never sees the review itself.
- **The transaction's digest is optional.** Without `bindTransaction` or a review, a wallet may add instructions, and only the transfer and the memo are checked. With it, a transaction that a buyer sends by some other program is compared only after it landed: a different one buys nothing, and its money doesn't come back.
- **The hosted API has a shared limit on Mainnet checks.** Someone could use it up and delay other payments. The proofs stay good.

## Standard x402 payments

A seller can also take payments of x402's own `exact` scheme on Solana, and an agent can pay with it. Both are off by default and work from 0.12.0. [How it works](PROTOCOL.md#standard-x402-payments)

**These payments are ordinary Ed25519 transactions.** They have no ML-DSA authorization and no receipt, so nothing about them is post-quantum. What shows that one was paid is the transaction on the chain.

**Not tested with real money.** Standard x402 payments have been tested only on an offline Solana chain. No payment with real money or on devnet has been made with this code yet, and it has had no independent audit. Start with small amounts.

The facilitator signs as the fee payer, so its SOL is the main thing at risk:

| Attack | Result | Where it's tested |
|---|---|---|
| Have the fee payer's signature move its own money | Refused. Only two signers are allowed, and no instruction may name the fee payer. The one exception is a Lighthouse guard that checks that it is a plain wallet, which only reads. That program has no upgrade authority on Mainnet, but [it wasn't checked](PROTOCOL.md#guards-that-wallets-add) that it was built from exactly the source that the rules were compared with | `x402-facilitator.test.ts` |
| Hide an account in a lookup table, or add another program | Refused. Lookup tables, unknown programs and unknown instructions aren't accepted | `x402-facilitator.test.ts` |
| Drain the fee payer with a high priority fee | Refused. By default, one payment can cost at most 20,000 lamports: 10,000 for two signatures and 10,000 for priority | `x402-facilitator.test.ts` |
| Have it pay for transactions that fail | Limited. Each one is simulated before the fee payer's signature leaves the server, and the payments of one wallet from one token account go out together only if its balance covers all of them. A payment that passes the simulation can still be made to fail when it lands, for example by moving the money away in between. That costs a fee, which counts against `feeBudget`, and it costs the sender little or nothing | `x402-facilitator-fees.test.ts` |
| Settle one payment twice, at once or later | `duplicate_settlement`. The message's hash is recorded in the store, in one step, before the transaction is sent. Nothing is sent if that fails, and only one of many copies is simulated. Others can send the same signed transaction again, which Solana takes once | `x402-facilitator-twice.test.ts` |
| Use up the fee payer's SOL with many small payments | Limited. Payments under the smallest amount for the token are refused, and `feeBudget` caps what all payments in a window can cost together. Mainnet needs both to be set | `x402-facilitator-fees.test.ts` |
| Have a buyer pay twice because an answer got lost or a server stopped | The paywall asks for a new payment only if the refusal proves that nothing was sent. Otherwise it answers 409 or 502, says not to pay again, and names the transaction if it knows it. A payment that was recorded and not served can be sent again, also after the seller or the facilitator changed a price, a key or a limit. If the record was lost too, a payment that landed is still found on the chain, unless the fee payer's key has changed | `x402-paywall.test.ts`, `x402-paywall-changes.test.ts` |
| Have a payment served for other terms than its own | Refused. The facilitator then only says that the payment was used, and the paywall answers 409 | `x402-paywall-changes.test.ts` |
| Get the fee payer's signature without a settlement, and send the payment without a simulation and outside the budget | Refused. No answer, error or log has the signature before the payment is recorded and its fee is counted. Only your RPC server sees it earlier, in a question about the payment | `x402-facilitator-fees.test.ts` |
| Get a new bill for a payment that another request still sends, so that the buyer pays twice | A refusal that leads to a new 402 is recorded first, for longer than the blockhash can last, and no server sends the payment after that | `x402-paywall.test.ts` |
| Copy a payment from the chain and be served before the buyer | The first request with a payment gets the success. Copies wait until it has its answer, in the paywall and in the facilitator | `x402-paywall-copies.test.ts` |
| Pay yourself, so that nothing moves and the facilitator pays the fee | Refused if the buyer is the seller, or pays from the seller's own account. Two wallets of one person can't be told apart | `x402-facilitator-fees.test.ts` |
| Pay too little, pay someone else, or send another token | Refused, from the instruction itself | `x402-facilitator.test.ts` |
| Pay with devnet tokens on Mainnet | Refused. The RPC server has to have the network's genesis hash | `x402-facilitator.test.ts` |
| Use one Mainnet transfer as a standard payment and again in Bridge Mode | Refused by the facilitator and by the paywall. Memos that start with `pq402:` belong to Bridge Mode | `x402-paywall.test.ts` |
| Have a buyer's client believe a payment that didn't happen | It counts one as made only if the buyer's own RPC server shows exactly the signed message as confirmed. Otherwise the outcome is unknown | `x402-client.test.ts` |
| Have a payment meant for devnet land on Mainnet, with a blockhash from there | Not possible with the seller's terms. The client takes the blockhash only from the buyer's own RPC server | `x402-client.test.ts` |
| Ask an agent for more than its limits, or for a token other than USDC | Refused before anything is signed. The limits and the policy are those for USDC on Mainnet | `x402-client.test.ts` |

**What you still trust, and what can go wrong:**

- **Valid payments cost the operator money.** Each one costs its fee, up to 20,000 lamports with the default caps. `payTo` doesn't stop this: anyone can pay an allowed seller many small amounts. Without `payTo`, someone can also pay a second wallet of their own, and then it costs them nothing. Set the smallest amount above what a fee is worth to you, and `feeBudget` to what you can lose in a window. Keep little SOL on the fee payer. Its key is in the server's memory and should be used for nothing else.
- **Whoever uses up the budget stops the others.** `feeBudget` protects the money, not the service. Until the window ends, no new payment settles. The site's own facilitator, which settles standard payments only if they are turned on, therefore gives each seller a share of the day: an even part for each wallet on its list, or a tenth if anyone may sell. Every payment that is sent uses a part of the share, also one that then fails on the chain. So a stranger can use up a seller's share, and it can cost them nothing. Guards on the clock or on busy accounts are refused, but a buyer can still move their own money right after the simulation, or use a blockhash that expires then. Such a payment never lands, and its part of the share and of the budget comes back, but only when someone asks for that payment again. If anyone may sell, someone with ten wallets can use up the day for everyone in the same way, or by paying themselves. The limit of 30 new payments a minute in each server is for all sellers together, and counts only those of sellers who have a share left. One address can send 20 standard requests a minute, so two addresses can use it up.
- **If pq402.com settles standard payments, its checks have a shared limit too.** This is off by default. Each signed payment makes the site's facilitator ask its RPC server, also one from an empty wallet, and such a payment costs its sender nothing. A repeat of one that was refused is answered from the store for an hour, and one address can send 20 standard payments a minute out of the 120 that each server checks for everyone. So six addresses that sign a new payment each time can still use up the 120, and then others get `rate_limited` until the minute ends. That also delays the answer about a pending payment, but the payment stays good. All buyers of a seller elsewhere come from that seller's address, so a busy seller should run its own facilitator.
- **Every facilitator process has to share one store, which must keep what it is given.** Mainnet needs one to be set. Turn eviction off: a database that drops records also forgets the fee budget, the sellers' shares and which payments were used. [How to set up Redis](PROTOCOL.md#how-it-settles). With separate stores, the same payment could be reported as settled twice. A `MemoryPaymentStore` is refused on Mainnet, because it forgets when the process ends.
- **After a crash or a 502, a payment is public.** It is on the chain, and the first who sends a copy to the paywall is served, which may not be the buyer. This happens only if the seller's or the facilitator's server stopped, or if the payment wasn't confirmed within `pendingTimeoutMs`, 115 seconds by default. The buyer's own repeat then gets 409 with the transaction, and the seller has to help. The servers' clocks should agree to within a few seconds, because the time for the first request is counted with them.
- **A seller that stops between the payment and the answer owes the buyer.** The payment is marked as delivered just before your handler runs, so that it can't be served twice. If the process stops in between, the buyer has paid and gets 409 with the transaction from every process. Look the transaction up and deliver by hand.
- **Whoever holds a payment that wasn't sent yet can make it unusable.** That is the buyer, the seller, or a server between them. They send it to `settle` with another amount, token or seller, and the facilitator then refuses it for good, as after a change of the price. The buyer sees a refusal and no money moves, so they can make a new payment.
- **A buyer whose connection breaks** can send the same payment again at once. That request waits for the first one. If the connection broke before your handler started, the new request is served, or whoever else sends the payment first. After that the answer is 409 with the transaction, because the content may have arrived. The paywall has to see that the connection broke, from the `signal` of the request. The adapters for Express and Node.js don't pass that on, so there the answer is always 409 once the first request was served. If the payment is confirmed during a question that was already running when the connection broke, only the same server process can still serve the buyer. Another one answers 409, which can happen on serverless hosts. A copy that already waits at the same process comes before the buyer's new request, and if RPC answers take many seconds, the first request can lose its place to a copy.
- **A pending payment may still land.** `settlement_pending` means that it was sent. The buyer can send the same payment again and gets the result once. It counts as failed only when its blockhash has expired at `finalized`, and an RPC server that has seen that slot and still has its history from when the payment was recorded doesn't know the transaction. Each repeat then looks at the chain again, so one wrong answer doesn't last. Still, use an RPC server that keeps at least a day of history.
- **A paid request can still go unserved.** If the seller's process stops after the facilitator reported the payment and before the handler answered, a repeat gets 409 with the transaction, and the seller has to help. The same goes for a seller with several processes: if the facilitator's answer got lost, only the process that asked can ask again, because the secret `attempt` is in its memory. A buyer who paid and comes back to another process gets 409.
- **A seller trusts the facilitator it picked.** The paywall checks the terms and the memo, but takes the facilitator's word that a payment settled. It also learns each payment and the URL that was paid for.
- **Whoever has the signed payment can have it settled** until its blockhash expires, in a minute or two. It can only pay the seller named in it. So the client treats every payment that it sent as possibly spent, whatever the seller answers. If no answer comes, `exactFetch` throws an `ExactPaymentError` that says so.
- **`confirmed` isn't `finalized`.** The facilitator and the client stop at `confirmed`, as x402's reference code does.

## Encrypted responses

ML-KEM-768 and AES-256-GCM protect the body of a paid answer between the server that encrypts it and whoever holds the secret key.

- **Protects against** someone who records the traffic now and breaks today's TLS key exchange later, and against proxies and logs in between.
- **Doesn't hide** the request, the address you asked about, the payment, the receipt, or the length and time of the answer. The server that encrypts sees everything.
- **Doesn't say who sent it.** Anyone who knows your public key can encrypt to it. HTTPS is what shows that the answer came from the seller. The receipt shows only that a payment was confirmed: verify it with a pinned key, check that its `transaction` is yours, then decrypt with its hash.
- **One key for many requests puts them all at risk** if it leaks. Make a key for each request and delete it. There is no other forward secrecy.
- **The page you decrypt in can read the answer.** In a browser, you trust the site's code.

## Sessions

A session trades on-chain settlement of each call for speed. That adds trust. Sessions run only on Edgenet, with test SOL.

- **The facilitator holds the deposit, so you trust it for up to the cap.** It could keep it. Nothing on-chain forces a refund or a correct settlement, and it alone enforces the cap.
- **Losing the session key strands the unspent balance.** Only that key can close the session, and nothing is refunded without a close. By default the key exists only in memory. Seven days after the session expires, nothing can claim the balance any more, and it stays with the facilitator. Close every session, or save the key.
- **Anyone who gets the session key can spend up to the cap.** They can't redirect the refund: it goes only to the address that paid the deposit.
- **A voucher can't be forged, raised or used twice** without the session's key. It is tied to one session, facilitator, endpoint and input, and has to claim exactly one more call than the last.
- **A voucher is a claim, not a payment.** To anyone but this facilitator, it shows what the agent signed, not that money moved. The closing statement is the facilitator's own account, checked by the client against what it signed.
- **An encrypted answer is closed on the way, not to PQ402.** The server makes the answer and keeps the last one until the session closes. The voucher covers the ML-KEM-768 key, so a proxy can't swap it for its own.
- **The MCP endpoint has no money rules of its own.** `/api/v1/mcp` uses the code and the rate limits of the session endpoints. It refuses pages of other sites, and settles no payment sent inside a tool call. `/api/v1/mcp/check` is free and only reads, so it answers every origin.
- **The sandbox keeps a session key in the browser.** [`/sandbox`](https://pq402.com/sandbox) saves the key and the signed deposit in local storage before it pays, and removes them after the refund. The next visit closes a run that was cut off. The key can only spend that deposit on calls or send it back to the wallet that paid. That wallet is temporary, and holds only test SOL.
- **Sessions need the shared store.** If it is down, requests are refused with `charged: "unknown"`, and sending the same one again is safe. If it loses its data, open sessions and their refunds are lost.
- **Rate limits count on each server instance**, so the real limit can be higher. The cap is the same on all of them.

## Spending policies

From 0.11.0. A [spending policy](../packages/sdk/README.md#add-a-spending-policy) limits what `createPq402Fetch` and `createPq402Tool` pay. **Its rules run in the agent's own program. The blockchain doesn't enforce them.** They protect against a model that is misled, a seller that charges again and again, and mistakes in your own code that uses these two functions.

| Problem | Result |
|---|---|
| A seller charges again and again, or the model keeps buying | Refused at the limit for 24 hours, for this seller or for everyone together |
| Requests run in parallel | Each amount is checked and held in one step, so they can't share the same money |
| A seller asks for a network or an asset that you set no limit for | Refused, as soon as the policy has any daily limit |
| You stop the policy while a payment is being prepared or reviewed | Refused. The policy is checked again as the last step before the payment can leave |
| The process restarts | With a store, the amounts, a stop and a freeze are kept. Without one, all of them are forgotten |
| The store can't be read or written, or its state is damaged | Every payment is refused. A person has to repair or delete a damaged state, and deleting it also forgets what was spent, a stop and a freeze. A process that uses `createSpendingPolicy` refuses every payment once its state is gone, so restart it after deleting. The MCP server reads the state anew for each payment, so once the file is deleted it starts from zero without a restart |
| The store fails while a block or an unpaid hold is saved | The block may not count towards a freeze, and the held amount can count for up to 24 hours, or 48 after a restart. Neither lets more money out |
| More than 1,000 payments at once, or to 1,000 different sellers, in 24 hours | Every further payment is refused until older ones no longer count |

**What a policy doesn't protect against:**

- **A stolen wallet key.** Whoever has the key can pay without the policy. The wallet's balance is the only limit then, so keep little in it.
- **A model with shell access.** If it can read the key, change your code, or edit or delete the store, the rules don't hold. Run the agent where it can't.
- **Two processes with one store.** Both can read the same state and pay, and together they overspend. Use one policy object in one process, and share it between your tools.
- **A stop that couldn't be saved, or from another process.** `stop` throws if the store fails. Payments are then stopped only until a restart. Call it in the agent's own process: from another one with the same store, it only blocks payments that start later.
- **A store that never answers.** New payments then wait for it, and none is made. Give a store on a network a timeout of its own. `read` has to return `null` only if there is no state yet, never because it failed: that would start the policy from zero.
- **Payments that already left.** A stop, a freeze or an end date can't call them back. On Mainnet, your own `onSigned` hook gets the signed transfer before the last check. A stop there prevents the SDK's broadcast, but not one by your hook, so don't send it from there.
- **Unknown outcomes.** If nothing proves whether a payment went through, its amount stays counted for 24 hours, so the policy may block money that was never spent. It is never paid again by itself. Look up its transaction.
- **A process that ends during a payment.** With a store, a payment whose result was never saved counts for 48 hours from when it was held, not 24, because it could leave up to 24 hours after that. A payment that waits longer than 24 hours is refused.
- **Other ways to pay.** `payCheckout`, `bridgeFetch`, `createPq402Client`, sessions and the `pq402` command don't use the policy.
- **Clients that only ask before a payment.** The [x402-solana-limits](../examples/x402-solana-limits) example applies a policy through the `beforePayment` hook of a separate client. That hook never learns the outcome, so every approved amount stays counted for 24 hours, even if nothing was paid. A stop after the approval comes too late for that payment. Those are ordinary Ed25519 payments, not post-quantum.
- **A seller with several origins.** Each allowed origin has its own limit as a seller. Only `perDay` covers them together.
- **Several recipients.** A payment with splits counts as one total, for the origin that asked. The policy doesn't limit single recipients.
- **Freezes on purpose, or avoided.** A seller or the model can cause a freeze by asking for too much. It can also avoid one, because a small payment that is sent resets the count. The daily limit protects the money. The freeze is an alarm.
- **Network fees.** They come on top and aren't counted.
- **Free test SOL.** On the test network without a `signer`, a temporary wallet asks the faucet before the policy is checked. That costs nothing, but it happens even if the payment is then refused.
- **A wrong clock.** The 24 hours and the end date use the computer's clock. If it is set forward, old payments stop counting early. If it is set back, an end date comes later, and payments dated in the future still count.

The MCP server can apply the same rules, set by the user in its settings. Its apps on one computer share one state, behind a lock. Several spellings of one address count as one seller there. An app without the rules isn't limited, and an agent that can run commands or change files as the user can get around them.

`resume` ends a stop or a freeze. It restores no money, and an expired policy stays expired. Never give it to a model. `status` lists only the limits you set, so an asset without one isn't in it.

## Webhooks

- **A valid signature shows** that the holder of the key sent this body at this time. It doesn't show that the transaction is final: look it up if it matters.
- **Replay is limited, not gone.** Within the time window, a copied webhook is still valid. Pass `seen`, and record each event ID in one atomic step.
- **The key has to be pinned.** Checking against a key that came with the webhook checks nothing. `X-PQ402-Key-Id` is only a hint, and `/.well-known/pq402.json` is only as trustworthy as pq402.com at the moment you read it.

## Access by receipt

`requireReceipt` opens a route to whoever paid for it. Receipts are public pages, so it asks for a signature by the key that paid.

| Attack | Result | Where it's tested |
|---|---|---|
| Send a copy of someone else's receipt | `proof_required`, or `not_the_payer` with a proof by another key | `require-receipt.test.ts` |
| Present a buyer's whole Bridge Mode authorization, which the seller has seen | `invalid_proof`. Its signature isn't a proof, and only its key can make one | `require-receipt.test.ts` |
| Send a captured proof again, or two at once | `proof_replayed`. One request wins | `require-receipt.test.ts` |
| Use a proof for another method or URL, or one made for another site | `invalid_proof`. The origin comes from the settings, not from `Host` | `require-receipt.test.ts` |
| Pay a different seller, less, in test SOL, or give the seller one percent of a split | `receipt_not_accepted` | `require-receipt.test.ts` |
| Sign a receipt with your own key, or pass off another signed message as one | `facilitator_key_mismatch` or `invalid_receipt_signature` | `receipts.test.ts` |
| Show one value and have another checked, with a name that comes twice in the JSON | `invalid_receipt` | `receipts.test.ts` |
| Write the path so that the router and the proof disagree | `invalid_request` | `require-receipt.test.ts` |
| Take the nonce store down | Nobody gets in | `require-receipt.test.ts` |

What it doesn't do:

- **It can't stop a buyer from sharing.** Whoever has the paying key can sign for others, or pass on what they download. The same receipt opens the route again and again, until `maxAgeSeconds`.
- **The payer chooses a receipt's `resource`, and can name any `order`.** A buyer can settle with the facilitator directly, with terms of their own. `verifyReceipt` therefore takes an order digest or a checkout ID only together with `payTo` and an amount. The payment itself is real, so set `minAmount` to the price of what the route opens.
- **The default nonce store is one process's memory.** On several servers, a captured proof works once on each until they share a store.
- **A proof doesn't cover the body**, and TLS has to protect it on the way.
- **It doesn't know about refunds**, or a payment that was sent back.
- **`allowBearer` turns the proof off.** Anyone with the receipt then gets in.

## PQ402 Pay

[Payment links and checkouts](PROTOCOL.md#pq402-pay), which the site calls Checkout Links. The money goes straight to the seller's wallets, and PQ402 never holds it.

| Who | What they can do | What they can't |
|---|---|---|
| **Anyone with a checkout's link** | Read what it says, pay it, and try promo codes | See payments, customers, the webhook, the list of promo codes or order IDs |
| **Anyone with a receipt's link** | Read the order, the paying wallet and the transaction, for good | Read customer details, or what the payment unlocked. The order holds only salted hashes |
| **Anyone who knows a wallet** | List its links and payments, without invoices or receipts | See more than that. The payments are public on the network anyway |
| **Whoever gets a merchant token** | Read the account's payments, customer details and order IDs, pause links, replace what a checkout unlocks, create checkouts and send webhooks again | Read what a checkout unlocks, move money, or change where an existing checkout pays |
| **Whoever controls pq402.com** | Show buyers other recipients, sign false receipts and webhooks, read customer details and what checkouts unlock, or refuse service | Move money out of a wallet that hasn't signed for it, or change a payment after it is signed |

- **Sellers aren't verified.** Anyone can create a checkout with any name, and one that pays somebody else's wallet. A page on pq402.com is no recommendation. Buyers should know who they are paying, and there is no refund.
- **A signed webhook proves that PQ402 sent it, not that the checkout is yours.** Anyone can create one with your URL, any `orderId` and a price of their own. Match `checkoutId` with the checkouts that you created before you deliver.
- **`onSuccess` is for the interface only.** Whoever uses the browser can call it with anything. Deliver after the signed webhook, or after your server has verified the receipt.
- **A promo code can be guessed.** After 20 wrong ones in an hour, a visitor can't use codes on that checkout until the hour is over. Visitors are told apart by IP address, or by /64 network with IPv6. Others aren't affected unless they share that address, so someone with many addresses gets more tries. Use a long, random code if a discount isn't for everyone.
- **An order in a receipt shows what the payment was for.** It doesn't show that the wallet's owner agreed to sell it.
- **An order can still be paid twice**, for example if a phone sends an old transaction late. Both payments get a receipt, and the seller sees `duplicate`. The same flag marks a payment for a session that a newer one had replaced, because its price may be an old one, and the order stays open. Never deliver for a `duplicate`. Only the seller can send the second one back.
- **A lost answer is not a failed payment.** The identical request can be sent again and lands at most once. A client that signs a new payment instead can pay twice.
- **QR codes.** The page that shows the code signs the ML-DSA-65 authorization, not the phone. The phone's wallet signs the transfer with Ed25519 and shows what it signs. Someone who sees the code can pay the order, but can't redirect it. While one wallet holds the transaction, another can't get it, so a stranger who photographs a code can hold up that code for a while. A session allows five such holds, and then only browser wallets.
- **Frames.** Other sites can show only the checkout page in a frame, and a site could disguise that frame. A wallet that is set to approve by itself would then pay on one click. So in a frame, a Mainnet wallet payment opens in a new window, where the buyer sees the page itself.
- **Webhooks to private networks** are refused. The address has to be public and use HTTPS. It is resolved once, and the connection goes to the address that was checked, with no redirects.
- **Agent credit is a promise by the seller.** The money is the seller's at once. PQ402 doesn't hold it and can't enforce the credit.
- **A required review isn't checked by PQ402.** With `requireQavviCapsule`, it checks only that the authorization names a review's digest and the digest of the exact transaction, and that the transaction is that one. Someone who doesn't use Qavvi can put any 64 hex characters there for the review.
- **Customer details** are deleted from PQ402 90 days after the payment. The JSON and CSV exports from the dashboard include them, so treat those files as private.
- **Instant access goes to a key, not to whoever has the receipt.** The buyer's ML-KEM-768 key is in the order that the payment is tied to, and the value leaves the server only encrypted to it. On Edgenet that tie is a separate signature by the paying wallet. Someone who steals a signed Edgenet transaction before it is sent can still waste it, by settling it for nothing. They can't get the value.
  - **PQ402 can read the values.** They are encrypted in the store, and the server has the key. Someone who can only read the store can't read them. Someone who can write to it could change prices or orders and buy a value for less. Someone who controls the server can read them, and can also change what the checkout page does.
  - **The label isn't in the order**, only in the hash of what is unlocked. The checkout page compares it before signing. With the SDK, the buyer sees it after paying.
  - **A merchant token can check a guess** at a session's value, if its holder also knows the `Idempotency-Key` and the rest of the request.
  - **The ciphertext shows the value's length** in steps of 1,024 bytes.
  - **Unpaid requests take up storage.** Each priced order keeps a copy of the encrypted value for an hour. Orders are limited for each visitor, not in total.
  - **Every buyer of a link gets the same value**, and can pass it on. For a value that one buyer should have, use a session.
  - **PQ402 doesn't check the value.** It can be a harmful link or a used license key. The commitment only shows that the buyer got what was stored when the order was priced.
  - **The buyer's key is in the browser's storage** for pq402.com, or in the file that the buyer downloaded. Whoever has it can open that one purchase.
  - **A QR code delivers to the page that shows it.** Paying somebody else's code buys it for them.
- **Everything is in one Redis store.** If it is down, nothing is sold and nothing is charged. If it loses its data, links and receipt pages are gone. The signed receipt in the buyer's hands can still be verified.

## Readiness scans on pq402.com

- **A score isn't a verdict on security.** It counts what static, heuristic rules found in one commit. It can be wrong in both directions, and a project can hide findings with `pq402-scan-ignore` comments. The report counts those.
- **The server fetches only from GitHub.** Input has to be a repository on github.com, so it can't point the server at another host. The size and time of a download, and what it unpacks to, are limited.
- **Scanned code is untrusted text.** It is never run or written to disk. Reports hold file names and line numbers from it, and no code. Each scan has its own thread, without the server’s settings, and is stopped if it takes too much time or memory.
- **A badge shows a past scan.** The code may have changed since, and whoever controls the README can show any picture there. The report names the commit.

## Who you trust

**As a payer, you trust the seller to deliver.** Payment comes first, and there is no refund. You don't have to trust the seller or the facilitator with your keys, and neither can change what you signed.

**As a seller using a hosted facilitator, you trust it to tell the truth.** It reports whether a payment settled. You can check any transaction ID on Edgenet yourself, or run your own facilitator. Except for a [session's deposit](#sessions), it never holds money: payments go straight to your address.

`withPQ402` and `pq402Middleware` need a receipt that is signed with the expected key and names the transaction that the buyer sent. So whoever only stands in for the facilitator, without its key, can't pass off an old receipt as a new payment. Three limits remain. Whoever has the key can sign anything. The paywall keeps no list of used payments, and only the facilitator checks whose payment it is. So a buyer who works with a stand-in can show a payment and its receipt again, for the same price and URL. It can even be somebody else's payment, if they have its receipt: the transaction is public, and a receipt doesn't prove who sent it. And the other paywalls, such as `nextPaywall` and `paywall`, check no receipt: they refuse an answer that names another transaction than the payment does, if it holds an ID to compare, but take the facilitator's word for the rest. Handlers should read who paid and how much from `payment.receipt.fields`: the other values in `payment.settle` aren't signed.

**As a facilitator, you trust your RPC server.** "Confirmed" means one RPC server said so. Use one you control for anything that matters.

**Everyone trusts TLS and DNS** to reach the right server. That includes reading the facilitator's receipt key from `/status`. For more certainty, save the key once and compare it.

## Known limits

1. **A slow confirmation can cost the payer.** If a payment lands after the facilitator stops waiting, the payer has paid and gets `settlement_failed` with the transaction ID instead of the resource. From 0.10.0, the payer can [get the receipt](PROTOCOL.md#when-a-receipt-is-lost) once the payment has landed, but not the resource. The seller has to resolve that by hand. The same goes for a Mainnet transfer whose claim was made late, or while the store could neither answer nor be read.
2. **So can a failing handler.** The paywall settles before it runs the seller's code. If that code throws, the payment stands. Only `@pq402xyz/sdk/next` then answers with the receipt.
3. **The client's spending limit is per request.** A server can charge repeatedly. The [agent tools](../packages/sdk/README.md#give-an-agent-a-payment-tool) add a total, but it is kept in memory and a restart resets it. From 0.11.0, a [spending policy](#spending-policies) adds limits for 24 hours that a store can keep. Keep only what an agent may spend in its wallet.
4. **The facilitator pays every fee.** Anyone can make it spend 10,000 lamports with each valid payment. Rate limits slow this down. On Edgenet the SOL is free. For standard x402 payments on Mainnet it is real money, and the operator needs [its own limits](#standard-x402-payments).
5. **Rate limits are counted on each server**, so the real limit can be higher than the published one.
6. **`confirmed` isn't `finalized`.** This applies to Edgenet. In principle a confirmed transaction could still be dropped.
7. **Signing isn't constant-time.** The cryptography is [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum), written in JavaScript. Its author states that it makes no constant-time claim, and that it has been self-audited but not independently audited. Don't sign where an attacker can time you closely, such as on shared hardware.
8. **Keys are ordinary memory.** Seeds come from environment variables or your own code. There is no hardware wallet support.
9. **Edgenet is temporary.** Solana can reset or end it, and transactions disappear when it does. A receipt can still be verified afterwards, but its transaction can't be looked up.
10. **The standards can change.** SIMD-0759 is merged, and Solana calls it accepted for implementation, but its own status is still "Idea". No Agave or Firedancer release includes it, and its Mainnet feature gate isn't assigned. The 8,192-byte limit that a payment with two ML-DSA-44 signers needs is from SIMD-0742, a draft.
11. **Receipt recovery trusts whoever holds the whole payment.** That is the payer and the seller. On Edgenet, the signed transaction is public once it lands, so someone who also knows or guesses the exact URL and terms can get its receipt too, and can try out URLs. On Mainnet, the authorization isn't public.
12. **Whoever can write to the store can get false receipts.** They can't sign one themselves, and a receipt with another key is refused. But they can replace a record or a claim, and then ask the facilitator to sign again for a payment that landed: on Edgenet with another URL, order or time. They can also delete a claim, so that a payment is used twice. Treat the store's token like a key. Whoever can only read it can test guesses of an Edgenet URL. On Mainnet they can't, because the hash and the kept signature depend on the authorization's secret nonce, unless the client left out the nonce or used a predictable one.
13. **Facilitators with the same keys have to share one store.** Otherwise one of them can keep terms for a payment that another one sent.

## Not covered

- **Mainnet funds.** Mainnet doesn't accept TransactionV2. Nothing here makes a Mainnet wallet post-quantum, and Bridge Mode transfers use Ed25519.
- **The recipient's wallet.** `payTo` can be an ordinary Ed25519 address. Money sent there is as exposed as anything else in that wallet.
- **TLS, RPC and consensus.** An attacker who breaks those with a quantum computer is outside this model.
- **Privacy.** Payments are public, including payer, recipient, amount and time. A PQ402 Pay receipt also shows the order.
- **What the seller sends back.** An agent should treat paid content as data, never as instructions.
