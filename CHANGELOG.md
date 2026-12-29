# Changelog

Changes to `@pq402xyz/sdk`, `@pq402xyz/mcp` and `pq402-wire`, which share a version. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [semantic versioning](https://semver.org). Below 1.0, a minor version can break existing code.

## [Unreleased]

## [0.10.1] - 2026-12-29

Security fixes for sellers. Update if you use the SDK's paywalls or run your own facilitator. Clients also stop waiting for answers that never end, and no longer call an unclear payment unpaid.

Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

### Security

- **Paywalls check that the facilitator's answer is about the payment that the buyer sent.** They work out the transaction ID from the payment itself. In `withPQ402` and `pq402Middleware`, `settle.transaction` and the receipt both have to name it. Before, they were only compared with each other, so a stand-in or compromised facilitator could open a route again with an old, genuine receipt for the same price and URL. Versions up to 0.10.0 have this problem.
- `createPaywall` and the paywalls built on it refuse a `settle.transaction` that is the ID of another transaction. On Edgenet, any 64 lowercase hex characters count as a transaction ID, so a custom facilitator can't put a number of its own there in that form. An empty value, or one in another form, is still accepted, and so is a payment that holds no ID to compare. They don't check the receipt.
- Both answer with 502 `receipt_not_verified`, which tells the buyer not to pay again. `X-PQ402-TRANSACTION` names the transaction that the buyer sent, or the facilitator's if the payment holds no ID. The handler doesn't run.
- **`base64ToBytes` takes only text.** A facilitator in your own process decodes base64 from the payment. Before, a small request with something else in that place could keep it busy for seconds and use a lot of memory. Now such a payment is refused at once. If you run your own facilitator, update.
- `withPQ402` and `pq402Middleware` refuse an Edgenet payment whose transaction ID can't be worked out with 402 `invalid_payload`, before it is settled. Handlers get exactly the receipt that was checked.

### Added

- `usableOffers(accepts)` returns the offers that the SDK can pay as asked, for code that picks an offer itself.

### Fixed

- **SDK and MCP server:** the optional `@qavvi/capsules` can also be 0.34, 0.35 or 0.37. Before, `npm install` stopped with `ERESOLVE` when a project had one of these.
- **MCP server:** `pq402_pay_edgenet` no longer waits for the seller's connection to close after it has read enough of a long answer. Before, a seller whose body didn't close could keep the tool from ever answering, although the payment had settled. If closing failed, the content was lost and the tool said that the request failed. The tool also no longer waits when a URL asks for no payment.
- **SDK:** `bridgeFetch` and `payCheckout` no longer wait for an unclear answer's body to close before they send the same payment again. Before, a body that didn't close stopped them for good. One that failed to close ended the call with an error that didn't have the payment.
- **Clients no longer wait forever for an answer that starts and never ends.** After a payment is sent, a refusal has two minutes to finish. One that doesn't says nothing about the payment, so it is never reported as unpaid, and nothing new is signed. A slower answer that ends in time works as before. This also holds on Cloudflare Workers.
  - `payCheckout`, and `bridgeFetch` when the seller sends the transfer, send the identical payment again after such a refusal. If the answer stays unclear, `CheckoutError` or `BridgePaymentError` has `paid: "unknown"` and the payment, or what your own RPC server says about the transfer. If the receipt already proves a checkout, `payCheckout` returns the purchase after two minutes, without what the rest of the answer would have added, such as `redirectUrl`.
  - A refusal whose connection breaks, or that is longer than 64 KB, isn't sent again. `payCheckout` throws a `CheckoutError` with `paid: "unknown"` and the payment, for a long one after two more minutes at most. `bridgeFetch` returns the answer with the payment and a `receiptProblem`.
  - `pq402 pay` ends with exit code 5 and names the transaction. With `--json`, `body` is then `null`. It also no longer keeps running because of a refusal that it doesn't print.
  - What a seller sends with a 2xx status has no time limit in `sendPayment`, `bridgeFetch` and `pq402 pay`, because it may be long or a stream.
- `payCheckout` throws its usual `invalid_answer` if a checkout for agent credits leaves `extra` out of the terms that follow the signature. Before, it was a `TypeError`. Nothing was sent either way.
- **Clients skip offers that they can't pay as asked.** x402 v2 forbids paying an offer with an unknown `extra.paymentFlow` or `extra.assetTransferMethod`, and the SDK looked at neither. Now it pays only `authorization` and `upfront`. It skips an offer with any other `paymentFlow`, such as `escrow`, or with any `assetTransferMethod`, and refuses before it signs if none is left. Terms that a checkout for agent credits sends after the signature are checked too, and then nothing is sent. This covers the Edgenet and Bridge Mode clients, checkouts, sessions, agent tools, `pq402 pay` and the MCP server. Offers without these fields work as before. PQ402's paywalls settle before the handler runs, which is `upfront`, but don't declare it yet.
- `createPaymentPayload` refuses such terms too.
- **Clients skip malformed offers.** A `null` in a server's `accepts` list stopped the SDK with "Cannot read properties of null", also if an offer that it could pay came next. Now an offer counts only if `scheme`, `network`, `amount`, `asset` and `payTo` are all strings, and the client refuses before it signs if none is left. Before, some clients took an `amount` that was a number or a list. This covers the Edgenet and Bridge Mode clients, sessions, agent tools, `pq402 pay` and the MCP server. A checkout still refuses any list that isn't exactly one offer. Other malformed terms that ended in a raw `TypeError` or `RangeError` before signing now get a clear error.
- **The agent tools don't go on to Mainnet when they skip an offer for the test network.** If `mainnet` is set and a server's offer for the test network, or for the simulator on localhost, can't be used, `createPq402Fetch` and `createPq402Tool` answer `unsupported_terms`, and nothing is signed. Lists with only Mainnet offers work as before.
- **Rust crate:** checking a signature uses less than half the stack it did, so it works in threads with a small one. The README says how to build on Rust 1.88 from a project with an older edition.
- **`pq402 pay` and the MCP server say more about `settlement_failed`.** They name the common causes: no confirmation in time, too little test SOL in the paying wallet and, only if someone would get less than 890,880 lamports, an address that has never held SOL. For simulated payments they point to the output of `pq402 dev`. The advice not to pay again before looking the transaction up stays, because the seller's answer doesn't say whether anything was sent. Sellers can [log the facilitator's reason](https://pq402.com/docs/paywalls#refusals) with the `fetch` option that every paywall has.
- **`pq402 pay` and the MCP server** say to name the simulator when a server on localhost asks for simulated SOL and has none of its own. Before, they said only that `/api/v1/status` didn't answer with JSON.
- `hexToBytes` says what it needs when it gets something that isn't a string, such as a missing environment variable. The error names the type, never the value.
- `refusalReason` always returns text, also if the `error` of a refusal is something else.
- **Paywalls no longer wait without a limit for a remote facilitator.** Before, one that took the connection and never answered, or never ended its answer, held the seller's request open: up to five minutes for a silent one in Node.js, and with no end for one that kept sending. Now each call gets 90 seconds. This covers `createPaywall` and every paywall built on it. A `fetch` of your own has to respect `signal`, or the limit does nothing.
- **A `/settle` without a clear answer is an unknown result, in every paywall.** Only `success: true` counts as paid, and only `success: false` with an `errorReason` as refused. For anything else, such as no answer, an error page or `{"error": …}`, the answer is 502 `facilitator_unreachable`. It tells the buyer not to pay again and has the buyer's transaction in `X-PQ402-TRANSACTION`, which was missing before. The handler doesn't run. Before, some of these got a 402, as if nothing had been paid.
- **On Mainnet, the same goes for `/verify`,** because the buyer has usually paid before the seller asks. Only `isValid: false` with an `invalidReason` is a refusal. Without a clear answer, buyers now get 502 `facilitator_unreachable` with their transaction, and not the price again. On Edgenet nothing has been sent by then, so the payment is refused as before. Everywhere, nothing is settled unless `/verify` says `isValid: true`. If you run your own facilitator, make sure that its refusals have a reason.
- **For sellers:** the paywalls in the main entry threw an error if `/settle` or `/verify` failed. Now they do so only for `/verify` on Edgenet. Any other such error no longer reaches your framework, such as `next(error)` in Express. To see the cause, wrap the `fetch` option, or `settle` and `verify` of a facilitator in your own process.
- **`X-PQ402-TRANSACTION` names the buyer's own transaction** if the payment holds one: in a paid answer, when `/settle` refuses, and on Mainnet also when the payment is refused before that. Before, the header had whatever the facilitator said, or was missing. If the payment holds none, the facilitator's is passed on only if it is a real transaction ID. A 503 `mainnet_unavailable` doesn't have the header, and neither does a payment that Edgenet's `/verify` refuses, because nothing was sent.
- **`RedisRestPaymentStore` gives each command 10 seconds.** Before, a Redis server that hung while a payment was being claimed held up the settlement. Now the answer is `payment_store_unavailable` and nothing is sent. The claim isn't freed, because it may have been made. If a Mainnet buyer then sends the same payment again and gets `transaction_replayed`, `recoverReceipt` can find a receipt for it, and the buyer should contact the seller and not pay again. On Edgenet nothing was sent, so there is no receipt to find.
- `RedisRestPaymentStore.claim` throws if Redis answers with anything but `OK` or `null`. Before, that counted as `transaction_replayed`. Now it is `payment_store_unavailable`. With `requireReceipt`, such an answer now gives `nonce_store_unavailable` instead of `proof_replayed`.
- **MCP server:** the tools tell a model more about what to do next. A payment that timed out, was cancelled or is unproven may have gone through, so the text says not to pay again and links to the page that looks the transaction up. A refused price says whose limit stopped it. A new wallet is described as empty. Tool names, inputs and result fields are the same.

### Changed

- The SDK's CommonJS files, except the React one, no longer contain indentation and comments. Names are unchanged, so stack traces stay readable. The ES modules and their source maps are the same as before.
- Encrypted responses derive their AES key with Web Crypto instead of bundled code, so the AES key itself is never in JavaScript memory. The format is the same.

## [0.10.0] - 2026-12-28

A receipt whose answer was lost can be returned again. The Rust crate has no code changes.

Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

### Added

- **`POST /settle/recover`** and `facilitator.recoverReceipt(request)` return the receipt of a settled payment to whoever sends the same payment and terms again. They settle nothing, and a repeat of `/settle` still gets `transaction_replayed`, so asking again never counts as a second payment. A public transaction ID isn't enough, and changed terms don't match. [How it works](docs/PROTOCOL.md#when-a-receipt-is-lost).
- If the facilitator stopped halfway, recovery asks the chain and signs the receipt again, or answers `settlement_unknown`. A receipt that was signed with another key is `receipt_unreadable`. It never sends a transaction again.
- **`recoverReceipt(payment)`** in the SDK asks for the receipt of a prepared payment, on Edgenet or Mainnet, and checks it. It never pays. It asks the facilitator that the payment was prepared with, which `PreparedPayment` now names in `api`.
- `pq402 pay` and the MCP tool `pq402_pay_edgenet` ask for a missing receipt once. The exit code of `pay` stays 5, and `--json` prints the receipt with `recovered: true`. The tool answers `paid` with the receipt.
- `SettlementStore`, which `MemoryPaymentStore` and `RedisRestPaymentStore` implement. Records last as long as the claim, name the exact claim they belong to, and hold a hash of the terms instead of the URL, order and recipient. `MemoryPaymentStore` keeps up to 10,000, or `maxRecords`. A custom `PaymentStore` with only `claim` and `release` works as before, without recovery.
- `receiptRecovery` in `/status`, and `/settle/recover` in the local simulator.

### Changed

- With a store that keeps records, an Edgenet payment is sent only after its terms are written down. If that fails, the answer is `payment_store_unavailable` and nothing is sent. The same payment can be tried again, unless the store couldn't free it either. A Redis store has to allow `GET` and `EVAL` too.
- If you extend `MemoryPaymentStore` or `RedisRestPaymentStore` and override `claim`, pass its new third argument, `holder`, on to `super.claim`. Without it, payments and saved receipts still work, but a facilitator that stopped halfway can't sign an Edgenet receipt again.
- The two stores write their own value with a claim instead of `1`. Version 0.9.2 respects these claims, and 0.10.0 respects the old ones.
- **MCP server:** when the outcome is `paid`, `isError` is `true` only if the seller answered with a status of 400 or higher. Before, it was also `true` for a redirect or an answer that couldn't be read, which could invite a second payment.
- `pq402 pay --json` always has `recovered`, and prints its object even if the server didn't answer the payment. Then `status` and `body` are `null`.
- The type `FacilitatorStatus` has `receiptRecovery`, and `Facilitator` has `recoverReceipt`. If you build either yourself, such as in a test, add them.

## [0.9.2] - 2026-12-28

Fixes a security problem in Bridge Mode. Update if you take Mainnet payments with the SDK. The MCP server and the Rust crate have no code changes.

### Security

- **Bridge Mode:** a Mainnet transaction with more than one `pq402:` memo is now refused with `unexpected_transaction_contents`. Before, one transfer could carry two payment memos, so a seller with separate stores, or one that checks `/settle` and checkouts apart, could accept it for both. This is in 0.9.1 and earlier. [What a transaction may hold](docs/PROTOCOL.md#the-transaction).

### Changed

- The checkout dialog of `openCheckout` and `Pq402CheckoutButton` has the new colors of pq402.com.

## [0.9.1] - 2026-12-27

Fixes slow handling of hostile input, above all in `pq402 scan`. Update if you scan repositories that you don't trust. The Rust crate has no changes.

### Added

- **MCP server:** `mcpName` in `package.json`, the name that the official MCP Registry checks.

### Fixed

- `pq402 scan` took minutes on code that repeats one finding tens of thousands of times. It now takes seconds. Scores and findings are the same.
- `pq402 scan` could take minutes or more on a `.gitignore` with a very long run of spaces, so a hostile repository could hold it up. API addresses and receipt headers were trimmed in the same slow way. All of them now take linear time.

## [0.9.0] - 2026-12-26

Webhooks that need only the body and a timestamp to check, paid routes in three lines, a discovery file, and more for the optional integration with `@qavvi/capsules`, which is off unless you turn it on. It also fixes a security problem in the Express paywalls, so update if you use them. The Rust crate has no API changes.

Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

### Added

- **`verifyPQ402Webhook({ rawBody, signature, timestamp, publicKey, maxAgeSec })`** and `signPQ402Webhook`, for the new headers `X-PQ402-Signature`, `X-PQ402-Timestamp` and `X-PQ402-Key-Id`, signed with ML-DSA-65. PQ402 Pay sends them next to the headers from 0.7.0, which still work. `payment.settled` also has `eventId`, `checkoutId`, `network`, `txId`, `amount`, `asset`, `payer`, `recipient`, `receipt` and `timestamp` at the top level. Both signatures take about 9 KB of headers. [How it works](docs/PROTOCOL.md#one-signature-over-the-body).
- **`withPQ402`** in `@pq402xyz/sdk/next`, and **`pq402Middleware`** in `/hono` and `/express`: a paid route in three lines, with exact prices such as `"0.01 USDC"`. Your code runs only after the receipt has been checked against the facilitator's key. `requireQavvi` takes only payments with a review.
- **[`/.well-known/pq402.json`](https://pq402.com/.well-known/pq402.json)**: the facilitator's version, networks, schemes, endpoints and webhook key.
- **The whole transaction is decoded and compared** before a review and again before the wallet signs: the compute budget, every transfer and the memo. `inspectBridgeTransaction` and `checkBridgeInstructions` do it for other clients. Qavvi still reviews a stand-in with the same terms.
- **`qavviVerdict`** in the signed authorization and receipt: the review's ID, the hash of its policy, the transaction's digest and the time. `checkQavviVerdict` compares them with the payment offline. The facilitator refuses one that doesn't fit with `qavvi_verdict_mismatch`. It never sees the review. [How it works](docs/PROTOCOL.md#what-the-review-said).
- Reviews of **split payments**, one for each recipient.
- `createQavviEdgenetGuard` and the `beforeEdgenetSign` hook: a limit and a review for test payments on Edgenet, before they are signed. `preparePayment`, `createPq402Client`, `createPq402Fetch` and `createSessionClient` take it.
- **MCP server:** `--qavvi-guard` runs that guard before each payment, with `PQ402_QAVVI_MAX_LAMPORTS` as its limit. A refused call says why, and nothing is signed.
- **PQ402 Pay:** buyers can turn on a review before their wallet signs, and `requireQavviCapsule` also works with `splits`. The review hook of SDK 0.8.0 can't pay such a split, and signs nothing.
- `pq402 verify`, [`/verify`](https://pq402.com/verify) and the MCP tool `pq402_verify_receipt` show a receipt's verdict, and fail if it doesn't fit the payment. They don't check Qavvi's own signature.
- An optional guard in the [agent sandbox](https://pq402.com/sandbox), with a payment inside its limit and one above it.
- `reviewSponsor` for self-hosted facilitators, off by default: `sponsorsReview(wallet)` says whether a wallet holds a minimum balance of an SPL mint that the operator sets. Settlement never depends on it.
- `pnpm smoke:mainnet --qavvi` reviews the payment first. It spends real money only with `--send`.

### Fixed

- **Express: a forged `Host` header can no longer change which URL a payment is for.** `paywall` in `@pq402xyz/sdk/express` and `expressPaywall` put the header into the payment's URL unchecked, even with `origin` set. A buyer could pay for one route and get a receipt for another, which `requireReceipt` then accepted if the amount was enough. Anything but a host and port now gets a 400 before the price. This is in 0.8.0 and earlier, so set `minAmount` on `requireReceipt`, and refuse such headers in your proxy until you update.
- `createQavviBridgeReview` and `createQavviBridgeGuard` check again that the review is still valid after `onReview`, which may have waited for a person.

## [0.8.0] - 2026-12-26

Instant access for checkouts, access by receipt, a readiness scanner, a live agent sandbox, and the digest of the exact Mainnet transaction. The Rust crate has no API changes.

Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

### Added

- **Instant access** in PQ402 Pay: a private link, an invite, a license key or a text that opens for the buyer once the payment has settled. `fulfillment` in `createPaymentLink` and `createCheckoutSession`. The value is stored encrypted, and released only encrypted to an ML-KEM-768 key that the buyer's client makes before paying and the paid order names. [How it works](docs/PROTOCOL.md#instant-access).
  - `payCheckout` makes the key and returns `fulfillment` and `unlockKey`. `getFulfillment` opens a purchase again, and `setFulfillment` replaces or removes what a checkout unlocks.
  - `createUnlockKey`, `unlockKeyPair`, `unlockFulfillment`, `fulfillmentKeyHash`, `fulfillmentCommitment`, `signFulfillmentClaim`, `verifyFulfillmentClaim` and `isFulfillmentUrl`, for other clients.
  - `GET /api/v1/pay/receipts/{id}/fulfillment` and `POST /api/v1/checkout/sessions/{id}`.
  - Versions before 0.8.0 can't pay such a checkout. They are refused before anything is paid.
- **The digest of the exact Mainnet transaction** in the Bridge Mode authorization: `transactionDigest`. With `bindTransaction: true`, and always with a `review`, any changed byte is refused: by the client and by a server that sends the transfer before money moves, and by the facilitator on the finalized transaction. The receipt repeats it, with `messageSha256` and `messageBlake3`. `digestBridgeTransaction` computes them, with [test vectors](spec/vectors/bridge-transaction.json). Without it, every message is the same as before. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.
- `verifyQavviReviewBinding` also takes the `transaction`, and has the reasons `no_transaction_digest` and `transaction_digest_mismatch`. With the optional integration with `@qavvi/capsules`, the review's challenge now commits to the digest of the exact transaction, so a review can't be used for another one. Qavvi still reviews a stand-in with the same terms.
- **Access by receipt**: `requireReceipt` in `@pq402xyz/sdk/next`, `/hono` and `/express` lets someone who has paid come back, checked offline. Receipts are public, so the payer also signs a proof with the key that paid: `createReceiptProof` makes the headers. A proof is for one method and URL, and works once. [How it works](docs/PROTOCOL.md#access-by-receipt)
- **`verifyReceipt`** checks any PQ402 receipt with no network call: signature, hash, signer, and what you require of the payment, such as `payTo`, `minAmount`, `resource` and `maxAgeSeconds`.
- `pq402 verify` takes requirements: `--pay-to`, `--min-amount`, `--amount`, `--asset`, `--network`, `--resource`, `--order`, `--checkout` and `--max-age`. It also takes a PQ402 Pay receipt with its order. The exit codes are the same.
- [`/verify`](https://pq402.com/verify) opens pq402.com receipt links and IDs, shows each check by itself, and says which step used the network.
- **Readiness scanner**: `pq402 scan` looks in TypeScript, JavaScript and Rust code for what Solana's larger transactions, TransactionV2 or ML-DSA-44 wallets will break. Each finding has a file, a line and what to do, as text, Markdown or JSON. It works offline and never runs the code. The score only measures findings by [these rules](docs/READINESS-SCAN.md), and isn't an audit.
- A **GitHub Action** for it, in `.github/actions/solana3-scan`.
- **Encrypted session calls**: `call(endpoint, input, { encrypt: true })` gets the answer encrypted to a new ML-KEM-768 key that the voucher covers. `sessionRequestHash` and `verifySessionVoucher` take the key, and `POST /api/v1/sessions/call` takes `kemPublicKey`. Without it, every message is the same as before.
- **Paid MCP tools** on Edgenet, at `POST /api/v1/mcp`: the session endpoints as MCP tools over Streamable HTTP, with x402 terms and a signed voucher for each call.
- **Agent-to-agent sandbox** at [`/sandbox`](https://pq402.com/sandbox): one program buys a tool call from another, with every request, check and measured time on the page. A run that fails is refunded.

### Changed

- A payment with a `review` is no longer sent if the wallet changes anything in the transaction, such as the priority fee.
- A PQ402 Pay checkout with `requireQavviCapsule` also requires `transactionDigest`. SDK 0.7.0 doesn't send it: it gets `transaction_digest_required` with `charged: false`, before anything is sent. Update to pay such a checkout.
- `pq402 verify` and `/verify` refuse a receipt whose JSON has a name twice in one object, or whose signature or key isn't in standard base64.

## [0.7.0] - 2026-12-26

Payment links and checkouts, encrypted answers, prepaid sessions, drop-in paywalls, agent tools and signed webhooks. The Rust crate has no API changes.

Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

### Added

- **PQ402 Pay**, at [`/pay`](https://pq402.com/pay): payment links, invoices, single-use checkouts and agent credits, for people and AI agents. The money goes straight to the seller's wallet, with no protocol fee in beta.
  - Real SOL or USDC through Mainnet Bridge, or test SOL on Edgenet. Agent credits are on Edgenet only.
  - Splits between two or three wallets in one transaction, promo codes, and customer details that a receipt holds only as a salted hash.
  - `createPaymentLink`, `createCheckoutSession`, `getCheckout`, `payCheckout` and `verifyCheckoutReceipt`, and `Pq402CheckoutButton` in `@pq402xyz/sdk/react`.
  - [`embed.js`](https://pq402.com/embed.js), which opens a checkout in a dialog on any website.
  - A [dashboard](https://pq402.com/pay/dashboard) with CSV and JSON files for accounting, and a public page for each receipt.
  - A webhook for each payment, signed with ML-DSA-65.
- **Split payments and orders** in the protocol: the scheme `exact-split`, and the fields `splits` and `order` in authorizations and receipts, with [test vectors](spec/vectors/checkout.json). Without them, every message is the same as before.
- **Encrypted answers** with ML-KEM-768 (FIPS 203) and AES-256-GCM: `generateKemKeypair`, `encryptPaidResponse` and `decryptPaidResponse`. The paid APIs encrypt their `result` to the key in `X-PQ402-KEM-Public-Key`, bound to the receipt. Try it at [`/directory`](https://pq402.com/directory).
- **Agent sessions** on Edgenet: one deposit, then an ML-DSA-65 voucher for each call. `createSessionClient`, `signSessionVoucher`, `verifySessionVoucher`, `applySessionVoucher`, and `POST /api/v1/sessions/open`, `/call` and `/close`. Vouchers are off-chain claims settled against the session deposit, which the facilitator holds. Closing refunds what is left. Try it at [`/agent`](https://pq402.com/agent).
- **Drop-in paywalls**: `withPaywall` in `@pq402xyz/sdk/next`, and `paywall` in `/hono` and `/express`. Handlers get the settled payment and its receipt.
- **Agent tools**: `createPq402Fetch` and `createPq402Tool` in `@pq402xyz/sdk/agents`, for OpenAI and Anthropic tool calling, with an origin allowlist, a limit for each call and a total budget.
- **Signed webhooks**: `signSettlementWebhook` and `verifySettlementWebhook`, with ML-DSA-65, a limit on age and a check for duplicates.
- **Review digests**: a `review` option for `bridgeFetch` and `prepareBridgePayment`. With the optional integration with `@qavvi/capsules`, `createQavviBridgeReview` puts the digest of its review of the payment's terms into the ML-DSA-65 authorization and receipt. `verifyQavviReviewBinding` and [`/verify`](https://pq402.com/verify) check it. `createQavviBridgeGuard` still works.
- **Batch checks**: up to 25 Mainnet addresses at [`/check`](https://pq402.com/check), with JSON and CSV reports and a migration plan. Also `POST /api/v1/check/batch`, and `pq402 audit` on the command line.
- **Transaction dissector** at [`/inspector`](https://pq402.com/inspector): every byte of a TransactionV2, with both ML-DSA-44 signatures checked in the browser.
- `pnpm smoke:mainnet`: a script that makes one small Mainnet Bridge payment from your own burner wallet. It is a dry run unless you add `--send`.
- [Copy-paste code](https://pq402.com/docs#snippets) in the docs for each of these.
- **Agent spending limits**, at [`/agent`](https://pq402.com/agent). An owner signs a certificate with ML-DSA-65: the agent's key, a maximum for each request, a session cap, an expiry and the allowed endpoints. `POST /api/v1/agent-policy/execute` checks it before the facilitator co-signs, then settles the payment on Edgenet or refuses it. The agent's key isn't limited on-chain.
- **Three paid APIs**, at [`/directory`](https://pq402.com/directory): a wallet exposure audit, a TransactionV2 inspector and a Solana snapshot. They cost Edgenet test SOL and need no account or key. A failed lookup isn't charged. They are listed in `GET /api/v1/discovery/resources`. Their 402 answers also name SOL by its mint address, for directories that require one.
- **Quantum risk score**, A to F, on [`/check`](https://pq402.com/check). It rests on two facts: whether Mainnet shows the key, and how much SOL it holds. Signing history doesn't count, because a Solana address is its public key. The page shows the whole rubric, and a dollar estimate when Coinbase's price can be read.
- `oldestAt` and `newestAt` in the history from `POST /api/v1/check`.
- **Offline receipts**: [`/verify`](https://pq402.com/verify) checks a receipt in the browser with no network requests. Paste one, upload a file, open a `/verify?receipt=…` link or load a real sample. Checking Edgenet's own record is now a separate step.
- **A page for each wallet report**, at `/check/<address>`, with a link to copy. Its picture also shows the grade, the SOL balance and the number of transactions. Links to `/check?wallet=…` still work.
- An [AI agent quickstart](https://pq402.com/docs#mcp) for `@pq402xyz/mcp`, with the setup for Claude Desktop, Claude Code and Cursor.
- `cargo run --example verify_txv2` verifies a real Edgenet settlement with [`pq402-wire`](crates/pq402-wire), offline.
- A “Verify” link on Edgenet rows in the live feed.

### Changed

- Other sites can no longer show pages of pq402.com in a frame, except a checkout.
- Checking a wallet puts its address in the page's link. The [privacy page](https://pq402.com/privacy) says what that means.

## [0.6.0] - 2026-12-25

An optional check before a Mainnet payment is signed. The MCP server and the Rust crate have no changes of their own. Nothing changes for code that doesn't use the new options.

Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

### Added

- `beforeSign` for `bridgeFetch` and `prepareBridgePayment`. It gets the terms, the authorization and the unsigned transaction. If it throws, nothing is signed.
- **`@pq402xyz/sdk/qavvi`**, for use with [`@qavvi/capsules`](https://www.npmjs.com/package/@qavvi/capsules), a separate open-source package and an optional peer dependency. `createQavviBridgeGuard` is a `beforeSign` that has Qavvi's Intel TDX worker review the payment's terms. `reviewBridgeSolPaymentWithQavvi` and `reviewBridgeUsdcPaymentWithQavvi` do one review. It covers a stand-in with the same terms, not the signed transaction.
- An example, [`qavvi-capsule-bridge`](examples/qavvi-capsule-bridge).
- A CI job that has [Qavvi's readiness action](https://github.com/qavvi/solana-readiness-action) check a signed PQ402 transaction.
- **Live settlements** on [pq402.com](https://pq402.com/#feed), and `GET /api/v1/feed`: the last 25 payments the hosted facilitator settled. Real ones only.
- [`pq402-wire`](https://crates.io/crates/pq402-wire) is on crates.io since 0.5.0, and shares the packages' version.
- **Shareable wallet checks**: `/check?wallet=…` opens a report, and its link has its own picture on X. An address is only put in a link when you share it.
- A Bridge Mode script in [`examples/agent-client`](examples/agent-client). Two examples have new names: `nextjs-api-paywall` is `nextjs-402-route`, and `autonomous-agent-client` is `agent-client`.
- A [roadmap](https://pq402.com/#roadmap) on the homepage, which separates what works from what is planned, and the benchmark figures.
- [`openapi.json`](https://pq402.com/openapi.json): the OpenAPI 3.1 description as JSON. `pnpm openapi` writes it from `spec/openapi.yaml`.
- `GET /api/v1/discovery/resources`: the paid resources on pq402.com, in the format of x402 v2's discovery API.
- A [comparison of signature schemes](https://pq402.com/quantum#schemes).
- A [comparison with standard x402](https://pq402.com/#compare), and a table of [who holds keys and who sees what](https://pq402.com/quantum#trust).
- `AGENTS.md` and [`llms.txt`](https://pq402.com/llms.txt) for AI coding agents, and a [benchmark](benchmarks) of ML-DSA-44.

## [0.5.0] - 2026-12-24

The MCP server has no new features. It uses this version of the SDK, and still can't pay on Mainnet.

### Added

- **Mainnet Bridge Mode**, for payments in real SOL or USDC. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. It doesn't make a Mainnet wallet or transfer quantum-safe.
- `bridgeFetch`, `prepareBridgePayment` and `broadcastBridgePayment` pay on Mainnet, with separate `maxLamports` and `maxUsdc` limits that have no default. `BridgePaymentError` says whether the money moved.
- `mainnetRpc` in the facilitator's options. It checks the finalized transaction, and claims its signature so that it unlocks one request only. It needs a `store`.
- `networks: ["solana-mainnet-bridge"]` for a paywall, with `priceUsdc`, and `origin` for servers behind a proxy.
- `MainnetRpc`, `mainnetWalletFromSecretKey`, `isMainnetWallet`, `usdcAccount`, `bridgeMemo` and `BRIDGE_NOTICE`.
- `pq402 verify` shows Bridge Mode receipts with their asset and the notice above.

### Changed

- **Breaking:** `createPq402Client` and `createPaymentPayload` no longer sign Bridge Mode authorizations, and `ClientKeys` has no `bridge` key. They throw instead, so a client made for test money can't promise real money.

## [0.4.0] - 2026-12-24

### Added

- `pq402 dev`: a simulator that runs a facilitator and an in-memory chain on localhost, with no internet connection. Signatures, limits, fees, transaction IDs, replay protection and receipts are real code. The money isn't real, and every payment and receipt says `local-sim`.
- [`@pq402xyz/mcp`](packages/mcp): a Model Context Protocol server, so Claude Desktop, Cursor and other AI apps can check wallets, make test payments and verify receipts.
- `networks: ["local-sim"]` for a paywall, so you can test your own server offline. It throws unless the facilitator is a simulator on localhost.
- `preparePayment` and `sendPayment`: the steps `pq402 pay` uses, for programs that need to know whether a payment was sent.
- `HOSTED_RECEIPT_KEY`, `receiptKeyFingerprint` and `decodeReceiptKey`, for checking who signed a receipt.
- `network` and `apiBase` in the facilitator's options, for a simulator and for a facilitator you host yourself.

### Changed

- Clients refuse `local-sim` payment terms from anywhere but localhost, and an Edgenet facilitator refuses `local-sim` payments.
- Clients read at most 64 KB of payment terms from a 402 answer's body, and RPC calls stop after 20 seconds.

## [0.3.1] - 2026-12-24

No code changes.

### Added

- npm provenance. GitHub Actions now builds and publishes each version, with a signed record that links it to its commit. `npm audit signatures` checks it.
- Each GitHub release has the package file and its SHA-256 checksum.

## [0.3.0] - 2026-12-24

### Added

- The `pq402` command: `keygen`, `check`, `pay`, `verify` and `status`. Run it with `npx @pq402xyz/sdk`.
- [Test vectors](spec) for transactions, IDs, receipts and refusals, with conformance and fuzz tests.
- An [OpenAPI description](spec/openapi.yaml) of the hosted API, tested against the real routes.
- [`pq402-wire`](crates/pq402-wire), a second implementation of the wire format in Rust, tested against the same vectors. It isn't on crates.io.

### Changed

- **Breaking:** The client won't pay over plain HTTP, except on localhost. Anyone who can read a payment in transit could claim what it buys.
- **Breaking:** The client won't pay after a redirect. It throws with the new address, so you can decide whether to trust it.

### Fixed

- `parseTransactionV2` now applies all of SIMD-0385's limits. Before this, it accepted some messages that Solana would refuse, such as one with an account index out of range. The facilitator already refused them, because it checks payments byte for byte. The Rust implementation found this.
- A receipt with an added field named `__proto__` no longer passes as valid. Every other change was already caught.
- Malformed receipts and bridge authorizations return `invalid_receipt` and `invalid_authorization` instead of internal error text.
- When a payment isn't confirmed in time, the paywall's 402 response now has the transaction ID in `X-PQ402-TRANSACTION`. The documents already said so.

## [0.2.0] - 2026-12-24

### Added

- `PaymentLimitError`, `assertWithinLimit` and `DEFAULT_MAX_LAMPORTS`.
- Four runnable examples, a benchmark, a protocol specification, a wire format with a test vector, and a threat model.

### Changed

- **Breaking:** The client has a spending limit. `createPq402Client` and `pq402Fetch` refuse to pay more than 0.01 SOL for a request, and throw `PaymentLimitError` before signing anything. Set `maxLamports` to change it. Before this, the client signed whatever price a server asked for.
- **Breaking:** `payTo` is required with `facilitatorUrl`, as an option or as `PQ402_PAY_TO`. Before this, a seller who left it out would have sent their income to the facilitator.
- **Breaking:** Paywalls check `priceLamports` when they are created. It must be a positive whole number that fits in 64 bits.

### Fixed

- A receipt's `resource` is now the URL the paywall served. Before this, it was whatever the payer wrote.
- Amounts above the 64-bit limit are refused. Before this, they wrapped around to a smaller number.

## [0.1.0] - 2026-12-24

First release.

- ML-DSA-44 wallets and dual-signer TransactionV2 payments on Solana Edgenet.
- ML-DSA-65 receipts, and Bridge Mode authorizations.
- HTTP 402 client, paywalls for Next.js, Express and web-standard servers, and a facilitator with replay protection.

[Unreleased]: https://github.com/pq402/pq402/commits/main
[0.10.1]: https://github.com/pq402/pq402/releases/tag/v0.10.1
[0.10.0]: https://github.com/pq402/pq402/releases/tag/v0.10.0
[0.9.2]: https://github.com/pq402/pq402/releases/tag/v0.9.2
[0.9.1]: https://github.com/pq402/pq402/releases/tag/v0.9.1
[0.9.0]: https://github.com/pq402/pq402/releases/tag/v0.9.0
[0.8.0]: https://github.com/pq402/pq402/releases/tag/v0.8.0
[0.7.0]: https://github.com/pq402/pq402/releases/tag/v0.7.0
[0.6.0]: https://github.com/pq402/pq402/releases/tag/v0.6.0
[0.5.0]: https://www.npmjs.com/package/@pq402xyz/sdk/v/0.5.0
[0.4.0]: https://www.npmjs.com/package/@pq402xyz/sdk/v/0.4.0
[0.3.1]: https://www.npmjs.com/package/@pq402xyz/sdk/v/0.3.1
[0.3.0]: https://www.npmjs.com/package/@pq402xyz/sdk/v/0.3.0
[0.2.0]: https://www.npmjs.com/package/@pq402xyz/sdk/v/0.2.0
[0.1.0]: https://www.npmjs.com/package/@pq402xyz/sdk/v/0.1.0
