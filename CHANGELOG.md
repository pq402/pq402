# Changelog

Changes to `@pq402xyz/sdk`, `@pq402xyz/mcp`, `@pq402xyz/adapters` and `pq402-wire`, which share a version. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [semantic versioning](https://semver.org). Below 1.0, a minor version can break existing code.

## [Unreleased]

### Added

- **[`@pq402xyz/adapters`](packages/adapters), a payment tool for the Vercel AI SDK, LangChain.js and the Anthropic SDK's tool runner.** It is a new package, built on `createPq402Tool`. The model picks a URL and a method, and your code sets the sellers and the limits. A tool call that a framework runs again gets the first answer. After a payment with an unknown outcome, that origin is on hold until your code calls `resume`. The budget, the holds and the answers are kept in memory. It pays sellers that accept PQ402, with test SOL by default. Mainnet needs a yes from your `approve` function for each payment, and `standardExact` is refused. It is beta, without an independent security audit. The tests use scripted models and simulated money.
- The example [`agent-frameworks`](examples/agent-frameworks) runs one small agent for each framework, offline and without an API key.
- **An example with spending limits for `x402-solana`,** a separate client: [x402-solana-limits](examples/x402-solana-limits). One file to copy applies a policy from `createSpendingPolicy` through that client's `beforePayment` hook, with an allowlist and limits for one payment, one seller and any 24 hours. The hook never learns whether a payment went through, so every approved amount stays counted for 24 hours. The limits run in the buyer's own process. These are ordinary Ed25519 payments, and nothing about them is post-quantum. The packages themselves don't change.
- **A guide to version 2 transactions:** [TRANSACTION-V2.md](docs/TRANSACTION-V2.md) shows what they change in wallets, indexers and apps, with code before and after for each case.

### Changed

- **`pq402 scan` says that the 8,192-byte limit is a draft.** The advice of `legacy-size-limit` and `v1-size-limit` now says that SIMD-0742 would raise the limit. The findings and scores don't change.

## [0.12.0] - 2026-12-30

Sellers who self-host a paywall can take standard x402 payments in USDC on Solana next to PQ402's own, and agents can pay standard x402 sellers. Both are off until you turn them on. These payments are ordinary Ed25519 transactions. They have no ML-DSA authorization and no receipt, and nothing about them is post-quantum.

Standard x402 payments have been tested only on an offline Solana chain. No payment with real money or on devnet has been made with this code yet, and it has had no independent audit. Start with small amounts.

The agent tools check the budget before a Mainnet review, and tell your code what the seller answered. The MCP server keeps a seller's words out of its own statements.

Read "Check before you update" first if your code reads `signers` from `/supported` or `getSupported()`, if you use `createPq402Tool`, `mainnet.review`, `RedisRestPaymentStore` or the MCP server, or if you write TypeScript. In the Rust crate, only the error code of some refused transactions changes.

`^0.11.0` doesn't update to 0.12 by itself, so change it in your `package.json`.

PQ402 is beta software without an independent security audit. In Bridge Mode, Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

### Check before you update

- **`GET /supported` and `getSupported()` have a new shape,** which the official x402 packages can read. Three fields changed. `signers` has a list of addresses for each network, where it had one address, so code that reads it has to change. `x402Version` is new in each entry of `kinds`. `extensions` is a new list, which is empty.
- **On pq402.com, this holds also while standard payments are off.** `GET /api/v1/supported` has the new shape, and so have the `kinds` in `GET /api/v1/discovery/resources`, where `x402Version` is new. `POST /verify` and `POST /settle` answer 413 `body_too_large` to a body over 131,072 bytes. Before, they read bodies of any size.
- **TypeScript:** `SupportedKind` has a new required field, `x402Version`.
- **TypeScript:** `AgentErrorCode` has the new code `review_failed`. Code that lists every code needs it.
- **`contentType` in the result of `createPq402Tool` is the media type alone,** in lower case, such as `text/html`. Before, it was the whole header, with parameters such as `charset`. It is null if the type isn't valid or has over 100 characters.
- **Agent tools: a seller with only a standard offer in USDC on Mainnet is `mainnet_not_enabled`** while `standardExact` is off. Before, it was `unsupported_terms`. Nothing is signed in either case.
- **A paywall with `networks: []` and without `exact` throws at start.** Before, it answered with a 402 that had no offers.
- **`RedisRestPaymentStore` needs `EVAL` to give a receipt again.** Settling on Edgenet needed it already. Mainnet Bridge still settles without it, but a token that may not run `EVAL` can no longer look up a lost Bridge receipt.
- **A failed `mainnet.review` in the agent tools is `review_failed`.** Before, it was `payment_not_made`, or `over_call_limit` or an agent error's own code if the review threw a `PaymentLimitError` or a `Pq402AgentError`. The original error is in `cause`. Nothing is signed in either case. That covers a review that throws or is cancelled. A review result that doesn't fit the payment is still `payment_not_made`. If the review itself pays for something and throws or wraps that payment's error, and the payment may have gone through, you still get that error, such as `payment_outcome_unknown`. If the call is aborted first, it is `review_failed`, and only the inner payment's own `onPayment` reports what became of it.
- **A payment holds its part of the budget while `mainnet.review` runs.** Other calls can get `over_budget` in the meantime, also if the review is refused later and the money is freed. Before, that was so only with a spending policy. A review that never ends holds the money until the call's `signal` is aborted, so give `onReview` a time limit.
- **MCP server: an empty `PQ402_MAX_LAMPORTS` stops it at start.** Before, it meant the default of 0.01 SOL, which may be more than you wanted. The same goes for an empty `PQ402_QAVVI_MAX_LAMPORTS` while the guard is on. Fill it in or remove it.
- **MCP server: a seller's words moved.** `receiptProblem` no longer quotes what a seller says, except `settlement_failed` and `no reason given`, which read as before. Anything else is in the new `untrustedText`, and in a text block of its own. That includes an asset or a scheme that isn't supported, the faucet's answer, and the `resource` in the text of `pq402_verify_receipt`. A result can have one more text block than before, so don't rely on their number.
- **MCP server: `simulated: true` alone isn't a proof.** Without `PQ402_API`, only the seller's own address says that it is a simulator. The new `simulatedAccordingTo` is then `seller`, and the text no longer says that no real payment was made.
- **MCP server: a limit for a seller can be used up right after the update,** because all spellings of its address now count together, also for what was already paid. Update every app that shares the folder of the rules: an older server still counts each spelling by itself.
- **MCP server: a `local-sim` payment can be refused.** The facilitator now has to say that it is a simulator, as `pq402 dev` does.

### Added

- **`@pq402xyz/sdk/x402`, for the `exact` scheme of x402 on Solana.** `standardExact` makes an offer for the new `exact` option of a paywall. Standard x402 clients with an ordinary wallet can then pay, also ones that don't know PQ402. The [guards](docs/PROTOCOL.md#guards-that-wallets-add) that Phantom and Solflare were seen to add are accepted. Smart wallets, version 1 transactions and address lookup tables are refused. These payments use Ed25519 and have no ML-DSA authorization and no receipt. PQ402's own offers stay as they are. `withPQ402` and `pq402Middleware` don't take the option, because they promise a receipt. With `networks: []`, a route makes only the standard offer, which some directories need. [How it works](docs/PROTOCOL.md#standard-x402-payments)
- **`createExactFacilitator`** settles these payments straight to the seller, alone or as the `exact` option of `createFacilitator`. Whoever runs it pays the network fees. It accepts only version 0 transactions with a fixed layout, caps the compute price, simulates each payment before it sends it and settles each payment once. It records a payment before it sends it, so a crash, a lost answer or a new setting doesn't lose one. It never sends a payment that it refused, because the buyer may have made a new one. Mainnet needs a shared store, a smallest amount for each token and a `feeBudget`. Read [the risks](docs/THREAT-MODEL.md#standard-x402-payments) before you run it on Mainnet.
- **`exactFetch`** pays standard x402 sellers, up to a limit that you have to set. `prepareExactPayment` and `sendExactPayment` do the same in two steps. If a payment was sent and no answer came, you get an `ExactPaymentError`. Its `payment` can be sent again without paying twice. Only version 2 of x402 is supported.
- **`mainnet.standardExact` in `createPq402Fetch` and `createPq402Tool`** lets an agent pay standard x402 sellers in USDC. The limits, the budget and the spending policy for Mainnet apply. `beforeExactSign` sees each such transaction before it is signed.
- `mainnetWalletFromSecretKey` also signs transactions with several signers, in its own place.
- **`onPayment` of the agent tools says what the seller answered.** `AgentPayment` has an optional `httpStatus`, and `delivered`: `true` for a 2xx status, `false` for 4xx or 5xx. Both are missing if no usable answer came, or if a seller that sends the transfer itself never gave a clear one, and `delivered` is also missing for a redirect. `delivered: true` doesn't prove that the content is right or complete, and `delivered: false` doesn't mean that the payment failed. `paid` works as before.
- **`receiptUrlMatches` in the result of `pq402_pay_edgenet`.** It is `false`, and the text says so, if a valid receipt names another URL than the one that was paid. The seller chooses that URL. The outcome is still `paid`.
- The example [`qavvi-capsule-bridge`](examples/qavvi-capsule-bridge/README.md#give-it-to-an-agent) has a payment tool for an agent, with limits and then the optional review by `@qavvi/capsules`. `npm run agent:check` runs a real review with new keys, and never signs or sends a Mainnet transfer.

### Changed

- The description of `createPq402Tool` that the model reads now also says that the content type and the payment's details come from an outside server, and aren't instructions.
- **The served [`openapi.json`](https://pq402.com/openapi.json)** now has whole paths, such as `/api/v1/settle`, and the request bodies and prices inside each operation, so that x402 directories can read it. The API's URLs and the operation IDs stay the same. If you generate a client from the file, it sees another base URL, `https://pq402.com`, other path keys, and the security scheme `apiKey` instead of `MerchantToken`.

### Fixed

- **`RedisRestPaymentStore` reads where the writes go.** It uses `EVAL` instead of `GET`, because with read regions a plain read can be a moment behind, and a used payment then looks new. This covers PQ402's own payments too.
- **The 402 of a paywall has `Cache-Control: no-store`,** so no cache can repeat old terms or give one buyer's answer to another.
- **MCP server: a seller can't write into the server's own statements.** The reason for a refusal, or the asset or scheme in the terms, stood in the middle of the server's text. A seller could end the quotes there and add, for example, that nothing was paid and that the model should pay again. Such text is now only in a block of its own, as an escaped string that is marked as untrusted. An error that the server doesn't know is treated in the same way. In `pq402_verify_receipt`, values that aren't in their usual form are shown there too, and `qavvi.reviewDigest` is null if it isn't a digest.
- **MCP server: `receipt` has only what was signed.** A seller could add members to the receipt, or text after the base64 of its signature or key, and it came back as part of the "full signed receipt". Everything inside `fields` is covered by the facilitator's signature, so a seller can't add anything there, unless it is the facilitator itself. Without `PQ402_API`, that is possible for a simulated payment.
- **MCP server: a payment that calls itself simulated is checked.** A program on your computer could ask for a `local-sim` payment, settle it on Edgenet, and the result still said that no real payment was made. The facilitator must now say that it is a simulator, or nothing is signed. Edgenet's SOL has no value.
- **MCP server: the limit for each seller holds for every spelling of its address.** `https://shop.example.` with a dot at its end had a limit of its own, and so had `localhost`, `127.0.0.1` and `[::1]` with the same port. The daily limit for everyone together always counted all of them.
- **MCP server: `pq402_policy_status` no longer says `active` if the folder of the rules can't be used,** for example because other users can open it. Every payment was refused then, and still is. `pq402-mcp resume` says so too, and suggests deleting `state.json` only if that file itself can't be used.
- The [threat model](docs/THREAT-MODEL.md#spending-policies) said that a running process refuses every payment once its state is gone. That is true for `createSpendingPolicy`, but the MCP server starts from zero.
- **Agent tools:** with `mainnet.review`, the total budget is always checked before the review. Before, that was so only with a spending policy: without one, a payment above the budget was still sent for review, and refused only afterwards.
- **Agent tools:** aborting the call's `signal` during `mainnet.review` ends the call with `review_failed` and frees the money. Before, the call waited until the review ended.
- **A number that doesn't fit its field is an error.** `serializeMessageV2` cut such numbers short: program index 257 became 1, and account index 256 became 0, the fee payer. Numbers that are too large, negative or not whole now throw, and so do counts and lengths. The same goes for `encodeMlDsaTypedSignature`, `typedSignerAddressAtBump` and `buildBridgeTransaction`, where an `amount` or a `computeUnitPrice` outside 64 bits became another one. Valid input gives the same bytes as before. `createPq402Client` and `bridgeFetch` already refused such an amount, but `bridgeFetch` didn't check its option `computeUnitPrice`.
- **`buildBridgeTransaction` refuses addresses and blockhashes that aren't 32 bytes long.** A `payTo` with 31 bytes and a blockhash with 33 made up for each other, and gave a transaction that pays someone else. `bridgeFetch` already checked both. `usdcAccount` refuses such addresses too.
- **Agent tools:** a payment that your own code made could be hidden behind an error that says that nothing was paid. If a hook, a review or your `fetch` now throws or wraps the error of a payment that may have gone through, from `createPq402Fetch`, `createPq402Client`, `bridgeFetch`, `exactFetch` or `payCheckout`, you get a `Pq402AgentError` whose `paid` says so. For that, the error of `createPq402Client` now has `paid: "unknown"`. The errors inside an `AggregateError` count too. If the call was aborted with that same error, it counts as an abort.
- **Agent tools:** an `onPayment` that returns a promise can reject without harm, as it could already throw. Before, that was an unhandled rejection, which ends a Node.js process.
- **Browsers:** `EdgenetRpc` and `payCheckout` accept the browser's own `fetch` as their `fetch` option. Before, they called it in a way that browsers refuse with "Illegal invocation". `sendPayment` and the agent tools work in browsers without `AbortSignal.any`.
- The example [`hono-paywall`](examples/hono-paywall/README.md) says that it needs Node.js 22.12 or later, as its version of `@hono/node-server` does. The SDK still runs on Node.js 20.19.
- **`pq402-wire`:** `verify` says `malformed` if a transaction doesn't have two signers, also if one of them uses Ed25519. It said `ed25519_signer`, against the order in [`spec/README.md`](spec/README.md). Such a transaction was always refused.

## [0.11.1] - 2026-12-29

A fix for code that reads TransactionV2 bytes with the SDK or the Rust crate. Payments aren't affected.

Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

### Fixed

- **A transaction that names the fee payer as a program is refused.** Solana refuses it, but `parseTransactionV2` and the Rust crate's `Transaction::parse` accepted it. PQ402 payments weren't affected, because the facilitator accepts only the exact message that it expects. `spec/vectors/transaction-v2.json` has the case as `fee-payer-as-program`. Found with the test transactions of [SolPQ](https://github.com/0xNyk/solana-pq-readiness).

## [0.11.0] - 2026-12-29

Limits for what an agent spends in 24 hours, in the SDK and the MCP server. They are off until you set them. Update if you sell on Node.js 20: buyers could pay and get an error instead of the answer. Also update if you pay with `createPq402Fetch` or `createPq402Client` and give them a `signal`: a cancelled payment could still be sent, or a wait might never end. The Rust crate has no code changes.

`^0.10.2` doesn't update to 0.11 by itself, so change it in your `package.json`.

PQ402 is beta software without an independent security audit. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

### Check before you update

- **TypeScript:** `AgentErrorCode` has six new codes: `over_day_limit`, `over_seller_limit`, `policy_stopped`, `policy_frozen`, `policy_expired` and `policy_unavailable`. Code that lists every code needs them. They occur only if you set a `policy`. `Pq402Tool` and `Pq402AgentFetch` have a new method, `policy()`, so objects that you type as one, such as in tests, need it too.
- **`createPq402Tool` reports `payment_outcome_unknown` in `error`** if the seller answers a payment without a 2xx status and without a valid receipt. Before, `error` was null. The result still has the payment and the status. If the seller answers a payment with another 402, its body is left out, so the model doesn't see a second offer.

### Added

- **Spending policies for agents:** `createSpendingPolicy` in `@pq402xyz/sdk/agents`, and the option `policy` on `createPq402Fetch` and `createPq402Tool`. It limits what an agent pays in any 24 hours, in total and to each seller, and can have an end date. `stop()` blocks every payment that hasn't left yet, and `freezeAfter` freezes the policy after that many blocked payments in a row. Both last until `resume()`, but after a restart only if a `store` saved them. The same goes for the amounts. Once a daily limit is set, a payment on a network or in an asset without one is refused. The rules run in the agent's own program and aren't enforced by the blockchain: whoever has the wallet's key can ignore them. Without the option, no policy applies. `policy: undefined` is an error, so a missing setting can't switch the limits off. [What a policy doesn't cover](docs/THREAT-MODEL.md#spending-policies)
- **Spending rules in the MCP server:** `PQ402_MAX_LAMPORTS_PER_DAY`, `PQ402_MAX_LAMPORTS_PER_SELLER_PER_DAY`, `PQ402_EXPIRES_AT` and `PQ402_FREEZE_AFTER`. If one is set, the server keeps its state in `PQ402_POLICY_DIR` and has two more tools, `pq402_policy_status` and `pq402_stop_payments`. `pq402-mcp stop` and `pq402-mcp resume` do it from a terminal. No tool can resume. MCP server 0.10.2 and older ignore these settings without a warning, so check your version before you rely on them. The rules run in the server, not on the blockchain: whoever has the wallet's key can ignore them.
- `backupKey` in the answer of `POST /check`: whether a wallet has recorded post-quantum backup keys in [Solana's key registry](https://github.com/solana-program/pq-key-registry). The registry isn't on Mainnet yet, so it is `not_open` for every wallet until it is. `pq402 check` and the MCP tool `pq402_check_wallet` show it.

### Fixed

- **A cancelled `createPq402Fetch` call no longer pays after a garbage collection.** In Node.js, the call could stop following your `signal` once garbage was collected while it ran. If you cancelled after that and before the payment was sent, it was still sent, within `maxPerCall` and `budget`. This affects 0.7.0 to 0.10.2, on Mainnet and on the test network. If a cancelled call matters to you, look at what `onPayment` reported, or at the wallet's transactions. `createPq402Tool`, `createPq402Client` and `bridgeFetch` did stop such a payment.
- **A cancel or a timeout also ends the wait for the rest of an answer.** After a garbage collection, reading a body that never ended could go on without a limit, although the `signal` had fired. It affected `createPq402Fetch`, and `createPq402Client` with the `signal` in a `Request`. On Node.js 20 it also affected `sendPayment` and `bridgeFetch` with an `AbortSignal.timeout()`, and so the MCP server's `pq402_pay_edgenet`: if a seller stalled in the middle of its answer to a payment, the call might not end or name the transaction.
- **A paid handler can still read the request's body on Node.js 20.** `createPaywall`, `withPaywall`, `withPQ402` and the Hono middleware read the payment from a copy of the request. If Node.js 20 collected that copy while the payment settled, it also closed the original. A handler that then read the body failed, and the buyer had paid and got a 500. Handlers that don't read the body, Express, and Node.js 22 and 24 weren't affected. If you sell on Node.js 20, look for `Body is unusable` in your logs. On Node.js 20, `payCheckout` could also lose the reason of a refusal in the same way.
- **A paid handler can return the answer of a `fetch`,** as in `return fetch(url)`, on every Node.js version. `createPaywall`, `withPaywall` and `withPQ402` pass its body on, and a garbage collection before that body was read could close it. The buyer had then paid for an answer that couldn't be read.
- **A payment from a temporary wallet says why it got no test SOL.** If the faucet refuses, the error shows the start of the server's answer, which can say, for example, that the Solana test network isn't available. Before, `pq402 pay`, the MCP server and `preparePayment` showed only `faucet_unavailable`. Nothing is paid in either case.

### Changed

- The SDK's ES modules, except the React one, no longer contain indentation and comments, like the CommonJS files since 0.10.1. Names are unchanged, so stack traces stay readable, and the source maps still have the original code.

## [0.10.2] - 2026-12-29

Fixes for payments whose answer is lost or unclear, for sellers and buyers. Update if you use the SDK's paywalls, run your own facilitator, or pay with the SDK, the `pq402` command or the MCP server. Read "Check before you update" first, because a few of these changes can need one in your code. The Rust crate has no code changes.

Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

### Check before you update

#### If you sell

- **Paid URLs can have at most 2,048 characters.** Every paywall refuses a longer one with 414 `url_too_long`, before any terms go out or a payment is read. The URL counts percent-encoded and with your `origin`, and a backslash counts twice. If you sell longer URLs, shorten them first. A Mainnet buyer who got the terms from the old version and has paid gets the 414 too, and has to contact you. The reason: the receipt repeats the URL in a header, and from about 4,000 characters the headers of the paid answer passed the 16 KB that Node.js reads by default. The payment settled, and the buyer couldn't read the answer.
- **A `payTo` that isn't a Solana address is an error that names it,** also on the test network and the simulator. `PQ402_PAY_TO` is checked too, if it is used. `withPaywall` throws on the first request, and the others when they are created. Before, `createPaywall` and the longer wrappers showed a price that nobody could pay, for example with `YOUR_SOLANA_ADDRESS` left in.
- **If you copied the Express example, put the paywall on the route itself:** `app.all("/report", paywall(options), handler)`. With `app.use`, as the example had it, it also charged for paths below `/report` that don't exist, and the buyer got a 404.
- **`settlement_failed` has one of four fixed texts in `errorMessage`:** `Insufficient funds`, `Blockhash not found`, `An account would hold less than the network's minimum. The recipient's address may be new` or `The network didn't accept or confirm the payment`. Before, it was the RPC server's own text.
- **PQ402 Pay:** in the webhook and the dashboard, `customer` is `{ salt }` for a payment with a promo code and no buyer details. Before, it was `null`. Sessions with an `orderId` already had this. Look for `customer.email`, not only for `customer`.

#### If you run your own facilitator

- **`getStatus()` and `GET /status` give only the origin of the RPC server in `rpcUrl`,** without a path, query, user name or password. A `local-sim` facilitator still gives the whole address, because paywalls on the same computer read blockhashes from it. If your RPC address holds a key, replace that key after you update.
- **Amounts and URLs have to be text.** `/verify` and `/settle` refuse others with `invalid_payload` before anything is sent. A Mainnet transfer that was already sent is still settled.
- **`expiresAt` needs a real date and a time zone,** such as `2026-12-24T22:00:00Z` or an offset like `+01:00`. `signBridgeAuthorization` throws without them, and `/verify` answers `authorization_expired` before a transfer is sent. The SDK's clients always wrote this form.

#### If you pay, or test locally

- **`createPq402Fetch` throws `payment_outcome_unknown`** if the seller answers a payment without a 2xx status and without a valid receipt. The error has the payment, and the seller's `Response` in `cause`. Before, that answer was returned like any other, so code that tries again after an error status could pay again within its budget. A 2xx answer is returned as before, and `createPq402Tool` hasn't changed in this.
- **Agent sessions:** `open` signs a second deposit only if the server said that the first one wasn't paid. After any other refusal, such as `deposit_already_used` with `charged: "unknown"`, the error names the transaction, and `open` sends the same deposit again. A rate limit keeps the deposit too, as it already did. In 0.10.1, the next `open` signed a new one after any other refusal. To give a deposit up, look its transaction up, then make a new client.
- **`CheckoutError.unlockKey` and the new `credit` are not enumerable,** so loggers don't save them. `JSON.stringify` and a spread leave them out too: read and save them by name.
- **`pq402 pay --json` keeps content that isn't UTF-8,** such as an image, or text in Latin-1. It is in `bodyBase64`, and `body` is null, so scripts that read `body` should also check `bodyBase64`. Before, those bytes were replaced, and the exit code was still 0.
- **`pq402 dev` can be called by web pages on `localhost`, `127.0.0.1` and `[::1]`,** over http or https and on any port. Pages from anywhere else get 403 `invalid_origin`. Requests without an `Origin` work as before.
- **TypeScript:** `PQ402ErrorCode` has the new code `url_too_long`, and `AgentErrorCode` has `checkout_needs_more`. Code that lists every code needs them.

### Added

- **`basePath`** in every paywall and `requireReceipt`, for a Next.js app with a `basePath`, or a proxy that takes a prefix off the path. Next.js leaves it out of the URL that a route sees, so the terms and the receipt named another URL than the buyer called. PQ402's client then refused to pay on Mainnet, and `requireReceipt` refused every proof. Without the option, nothing changes.

### Fixed

#### Paywalls

- **413 `payment_too_large` and 500 `payment_body_unreadable` no longer say that nothing was charged.** The paywall read no payment, but a Mainnet buyer may have paid already. Both now say so, and tell that buyer to contact the seller. The codes are the same.
- **`expressPaywall` sends the bytes of a `Response`.** Before, it read every body as text, which changed images, PDFs and other binary content. It also sends every cookie of a `Response`, not only the last one.
- **`expressPaywall` works with a handler that answers through `res`,** such as with `res.json()`. The receipt and the transaction ID are set before the handler runs, so its own answer and an error page have them too. Before, such an answer went out without them, and Express then got an error. For new Express code, use `paywall` from `@pq402xyz/sdk/express`.
- **`getLatestBlockhash()` checks the RPC server's answer.** `EdgenetRpc` and `MainnetRpc` throw unless the blockhash is 32 bytes in base58 and the block height is a whole number. A paywall whose server gives a bad one sends its 402 answer without a blockhash, as it does when the server is down, and the client asks its own.

#### Your own facilitator

- **A lost answer from the payment store no longer uses a payment up.** If `claim` fails or says that the payment is taken, the facilitator reads the claim back and goes on only if it is its own. A Mainnet claim has a random part for this, as Edgenet claims already do, so two servers or two requests can't both take one for theirs. Before, a buyer whose Mainnet transfer had landed got `payment_store_unavailable`, and then `transaction_replayed`. It can still happen if the claim can't be read either, or takes effect only after that. This needs a store that keeps the `holder`, as `RedisRestPaymentStore` does.
- Receipt recovery accepts Mainnet claims of 0.10.1 and earlier, and new ones. Those versions can't use a new claim whose receipt was never saved, and answer `receipt_not_found` for it. Saved receipts work in all of them.
- **One failed status request no longer ends an Edgenet settlement.** `EdgenetRpc.confirm` keeps asking until its attempts run out, or until a request fails after 19 seconds. If the answer to `sendTransaction` is lost, the facilitator asks for the status instead of giving up. It never sends again, and it doesn't count a transaction that landed before. A transaction that failed on the chain, or that the node refused, still ends it at once.
- **A faucet that refuses no longer stops payments** while the facilitator's balance covers the fees. This is for a facilitator with `autoAirdrop`.
- `facilitator.settle` and `recoverReceipt` answer with a refusal, and no longer throw, when `network` isn't text or, on Edgenet, when `resource.url` is nested too deep. `verifySessionVoucher` answers `request_mismatch` for an input that is nested too deep to hash.

#### Paying on Mainnet

- **`bridgeFetch`, `prepareBridgePayment` and `payCheckout` check the clock before a payment is signed.** If this device's clock is more than 5 minutes behind the facilitator's, they refuse and say that the two clocks differ, because an authorization expires 10 minutes after it is made. The facilitator's time comes from `startedAt` and `uptimeSeconds` in `/status`. If they are missing, nothing is compared.
- **Aborting `init.signal` stops a `bridgeFetch` payment until it is sent.** The wallet isn't asked, or, if it has already signed, a `BridgePaymentError` says `paid: "no"`.
- **`broadcastBridgePayment` keeps looking a transaction up when the RPC server refuses it,** because an earlier call may have sent it.
  - If the server says that it was already processed and it is never found, `paid` is `"unknown"`.
  - After another refusal, such as an expired blockhash, `paid` is `"no"` only if the transaction failed on Mainnet or can no longer land. That can take a minute or more to show. A lookup counts only if the server that answers it has reached a slot in which the transaction could no longer land, and a transaction that was seen once is never `"no"` for being missing.
  - It doesn't send a refused transaction again. For an old saved payment, use an RPC server with the full history.
  - If the RPC server or a proxy refuses `getEpochInfo`, a transaction that landed is still found, and a missing one stays `"unknown"`.
  - In `bridgeFetch`, a refused first broadcast still gives `"no"` at once.
- `bridgeFetch` sends `init.credentials` with the paid request too, and `sendPayment` takes `credentials`.

#### Paying from code, agents and checkouts

- If the paid request of `createPq402Client` or `pq402Fetch` fails, the error says that the payment may have gone through and names the transaction ID. The original error is its `cause`, and it keeps that error's `name`, such as `AbortError`. If the `signal` is aborted before the payment is signed, nothing is signed.
- **A limit that isn't a number is refused:** `NaN`, as `Number()` makes of an unset variable, or text such as `"abc"`. This covers `createPq402Client`, `preparePayment`, `assertWithinLimit` and sessions, and `createQavviEdgenetGuard` when it is made. `undefined` still means the default of 0.01 SOL.
- **Clients stop waiting for payment terms that never end.** If the terms are in the body of a 402, it has 30 seconds to finish. Nothing is signed by then, and `pq402 pay` and the MCP server say "Not paid". The MCP server also gives the first answer 30 seconds in all, because many clients give up after 60, which was its limit before.
- **The agent tools don't sign a payment that a PQ402 checkout can't take.** `createPq402Fetch` and `createPq402Tool` answer `checkout_needs_more` if a checkout needs buyer details, a delivery key, a credit session or a review, also if the checkout splits its price. `cause` has the checkout's own code. With `mainnet.review`, a split checkout that needs only a review is paid as before. Before, they signed and sent a payment that was refused, and its amount stayed reserved.
- **Agent tools:** with a raised `maxResponseBytes`, an answer that came in more than about 100,000 pieces was reported as `request_failed` although it had been paid for. Now it is returned.
- **Agent sessions:** `call` copies its input when it is called. Before, a change to the object while a call was waiting or being repeated could change what was sent and charged, or stop the session from working.
- **Agent sessions:** a rate limit or `session_closed` that follows a call with an unknown outcome no longer makes the client forget that call. After a rate limit it is sent again with the same voucher, and `close` accepts its charge. A call that was only ever rate limited is still dropped.
- **Agent credits:** `payCheckout` passes `credit`, with the key that spends it, to `onSigned` as a third argument, and `CheckoutError` has it as `credit`. Before, a new key was lost if the outcome stayed unknown. Keep it secret.
- **Checkout button and `embed.js`:** the checkout stays open while a payment is being confirmed, also after a second Escape in Chromium. Before, it closed and `onSuccess` didn't run. "Close anyway" still closes it.
- The React checkout button works in browsers without `URL.canParse`, such as Safari 16. Before, a click did nothing.
- **TypeScript:** `/next`, `/hono`, `/express`, `/agents`, `/react` and `/qavvi` now compile in TypeScript 5 projects with `"module": "commonjs"`. The types also compile on TypeScript 5.0 to 5.6 without `skipLibCheck`.

#### The `pq402` command and the MCP server

- **`pq402 pay` and the MCP server don't sign a payment that a PQ402 checkout can't take.** They stop if a checkout needs buyer details, unlocks content, sells agent credits, asks for a review or takes a Mainnet payment, and say what is missing and how to pay it: on its page, or with `payCheckout`. Before, on Edgenet, they signed and sent a payment for the first three kinds. It was refused, and they said that you may have paid. Mainnet checkouts, the only ones that can ask for a review, were already refused before signing, but the message didn't say how to pay them.
- Given the page of a checkout that they can pay, such as `https://pq402.com/pay/pl_…`, both name its API address, and `pq402 pay` exits with 4. Before, they said that no payment was asked for, and `pq402 pay` exited with 0.
- **`pq402 pay` finishes a payment if the reader of standard error stops early,** as in `2>&1 | head -1`. Before, it could end with exit code 1 after the payment was sent, without saving the receipt.
- **`pq402 pay` checks `--receipt` better before it pays.** An empty value, a path that ends in a slash and a link that leads nowhere are refused with exit code 2. Before, it paid and then lost the receipt. If saving still fails, the receipt is printed to standard error or, with `--json`, is in the output.
- `pq402 pay --json` gives up with exit code 1 if a URL that asks for no payment doesn't finish its answer within two minutes. It takes at most 256 MB of any body, and less if the body needs many escapes in JSON, such as control characters. If a longer one was paid for, `body` is null, the exit code is 5 and the output still has the receipt.
- `pq402 pay -H` refuses a header without a colon. Before, it dropped the last letter, sent the rest as the header's name, and paid.
- `pq402 verify` refuses a receipt that is nested more than 16 levels deep.

#### pq402.com, and the site on your own server

- **Hosted API:** `POST /settle/recover` also finds receipts of PQ402 Pay checkouts and paid Mainnet APIs. Before, it answered `receipt_not_found` for them, so `recoverReceipt`, the CLI and the MCP server couldn't get a receipt that existed. It still needs the same payment and terms, and it returns the receipt alone.
- **Hosted API:** a session's deposit belongs to the first session that tries to settle it, for a day, and is settled once. `/sessions/open` now says that nothing was paid only after it has checked for an identical request. A deposit that never reached the network gets `deposit_unconfirmed` first, and `deposit_expired` after about two minutes. If a deposit is on the chain and nothing says any more who used it, `deposit_already_used` has `charged: "unknown"`: look the transaction up before you sign another.
- **Site on your own server:** `PQ402_PUBLIC_URL` sets the address in payment links, `/status`, and the terms and receipts of every paid route, sessions and the MCP endpoint included. `/agent` takes messages from pages at that address too. Before, payment links, checkouts and paid Mainnet APIs named `localhost` or `https://pq402.com`, `/status` named `https://pq402.com`, and the other paid routes used the request's own address. Without the setting, nothing changes.

#### Docs

- Keep the event IDs of webhooks for good, because an event can be sent again much later with a new signature.
- The docs now give the right header size for access by receipt on Mainnet: about 13 KB, or 15 KB for a split payment with a review, and more with a long URL. Start Node.js with `--max-http-header-size=32768` for such routes.
- The samples for an agent's own tool and for owner-signed limits give the transaction ID and say that the outcome is unknown if a payment's answer is lost or unclear.
- The docs say what a buyer sees on Deno, whose `fetch` can repeat a paid request by itself if the answer is lost.
- The specification says how the SDK orders names that are whole numbers.

### Changed

- **Stricter input:** `verifyReceipt` reads base64 as strictly as JSON, so a name may come only once in an object. `canonicalJson` throws on a number that isn't finite, which JSON can't write.
- **`base58Decode` has a limit.** It throws for more than 11,188 characters, which is 8,192 bytes, the longest transaction. Addresses and blockhashes are refused by their length before they are decoded.
- Clients refuse 402 terms that are nested more than 64 levels deep, before anything is signed. `callJson`, and the checkout and session clients, stop reading refusals and other short answers after 4 MiB. Paid results can still have any length.
- The npm package holds its TypeScript types once instead of twice, which makes it smaller. ES modules read them from the CommonJS files. The types themselves are the same.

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
[0.12.0]: https://github.com/pq402/pq402/releases/tag/v0.12.0
[0.11.1]: https://github.com/pq402/pq402/releases/tag/v0.11.1
[0.11.0]: https://github.com/pq402/pq402/releases/tag/v0.11.0
[0.10.2]: https://github.com/pq402/pq402/releases/tag/v0.10.2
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
