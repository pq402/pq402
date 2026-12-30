# Spending limits for x402-solana

Applies a PQ402 [spending policy](https://github.com/pq402/pq402/blob/main/packages/sdk/README.md#add-a-spending-policy) to payments made with [`x402-solana`](https://www.npmjs.com/package/x402-solana), a separate open-source client by PayAI. It uses that client's public `beforePayment` hook, which runs before anything is signed.

**These are ordinary Ed25519 payments with real money.** They have no ML-DSA authorization and no PQ402 receipt, and nothing about them is post-quantum.

## Try it

```bash
npm install
npm start
```

It runs offline, with a stand-in shop and a stand-in client that signs nothing. Our automated tests use that stand-in too, not `x402-solana` itself. We checked this file separately with version 3.0.1 of the real client, without a real payment.

## Add it to your client

Copy [`limit-payments.ts`](limit-payments.ts) into your project and install `@pq402xyz/sdk` 0.11.0 or later. Then:

```ts
import { createSpendingPolicy } from "@pq402xyz/sdk/agents";
import { createX402Client } from "x402-solana/client";
import { limitPayments } from "./limit-payments.js";

const policy = createSpendingPolicy({ mainnet: { perDay: { usdc: 5_000_000n }, perSellerPerDay: { usdc: 1_000_000n } }, freezeAfter: 3 });
const beforePayment = limitPayments({ policy, buyer: wallet.publicKey.toString(), maxPerPayment: 100_000n, allowedOrigins: ["https://shop.example"] });
const client = createX402Client({ wallet, network: "solana", beforePayment });
```

Amounts are in millionths of a USDC. `buyer` is the address of the wallet that pays. If the user connects another wallet, call `limitPayments` again with the same `policy` and the new address, and make a new client. Otherwise a seller can make the new wallet pay the network fee. `await policy.stop()` refuses every payment from then on, and `await policy.resume()` ends a stop or a freeze. Never give `resume` to a model. Without a [`store`](https://github.com/pq402/pq402/blob/main/packages/sdk/README.md#add-a-spending-policy), a restart or a page reload forgets what was spent, and also a stop or a freeze.

A refused payment throws an error with a code in its text, such as `over_seller_limit`.

## What it refuses

| Payment | Code |
|---|---|
| To an origin that isn't in `allowedOrigins` | `origin_not_allowed` |
| To a receiver that isn't in `allowedPayTo`, if you set it | `receiver_not_allowed` |
| Asked for by another origin, if the response shows its final URL | `redirect_refused` |
| From a URL without a scheme and a host, or passed as a `URL` object. Pass text | `invalid_url` |
| In anything but USDC on Solana Mainnet, or with a malformed amount or receiver. Devnet is refused too | `unsupported_terms` |
| Where the seller names no valid payer of the network fee, or names `buyer` | `unsupported_terms` |
| Above `maxPerPayment` | `over_call_limit` |
| Above what is left for 24 hours | `over_day_limit`, `over_seller_limit` |
| While the policy is stopped, frozen or expired | `policy_stopped`, `policy_frozen`, `policy_expired` |
| When the policy or its store fails | `policy_unavailable` |

A seller is the origin of the URL you requested, never a name that the server gives. Spellings of one origin count together, such as `https://shop.example.` with a dot at the end. Name each seller once in `allowedOrigins`, in the same spelling as in the policy's `sellers`: a limit there under another spelling isn't found. Two origins that pay the same receiver are two sellers, and only `perDay` covers them together.

Only refusals by a limit count towards `freezeAfter`: `over_call_limit`, `over_day_limit` and `over_seller_limit`. The client's own `amount` limit is checked before the hook, so what it refuses isn't counted. Use `maxPerPayment` instead.

## What it can't do

- **It never learns whether a payment went through.** The hook runs only before the payment. So every approved amount stays counted for 24 hours, also if the wallet declines, the payment fails or you abort the request afterwards. The policy may block money that was never spent.
- **It may not see a redirect.** The built-in `fetch` gives a response its final URL, and `redirect_refused` relies on that. If your `customFetch` returns a response without one, such as `new Response(...)`, the client reports the requested URL instead, and the redirect goes unnoticed. The payment then counts for the origin you requested.
- **It can't stop an approved payment.** The policy is checked as the hook's last step. After that the client builds, signs and sends the payment, and a stop comes too late for it. The 24 hours also start at the approval.
- **It runs in the buyer's own process.** Neither the blockchain nor the seller enforces it. Whoever holds the wallet's key, or can change this code, can pay without it.
- **It covers only clients that have the hook,** and one process. Two processes that share a store can overspend.
- **An approval ends the row of refused payments,** so a small payment can keep a freeze from happening. The daily limits protect the money.

The [threat model](https://github.com/pq402/pq402/blob/main/docs/THREAT-MODEL.md#spending-policies) has the other limits of a spending policy.
