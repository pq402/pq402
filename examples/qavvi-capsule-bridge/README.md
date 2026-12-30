# Bridge Mode with a Qavvi review

**This spends real money.** Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. It doesn't make a Mainnet wallet or transfer post-quantum.

A Mainnet [Bridge Mode](https://github.com/pq402/pq402/blob/main/packages/sdk/README.md#mainnet-bridge-mode) payment that the wallet signs only after [`@qavvi/capsules`](https://www.npmjs.com/package/@qavvi/capsules) has reviewed its terms. That is a separate open-source package, and optional: PQ402 works the same without it. The code is in [`index.ts`](index.ts).

1. Requests a URL and gets `402 Payment Required`.
2. Checks the price against your limit, builds the transaction, and prepares an authorization that names its digest.
3. Qavvi's Intel TDX worker reviews the payer, recipient, amount and blockhash, and signs the review with ML-DSA-65. The review's challenge is the hash of that authorization.
4. The review's digest is added to the authorization, and your ML-DSA-65 key signs all of it. The wallet signs the PQ402 transaction with Ed25519. If its bytes are exactly the authorized ones, it is sent.
5. The server answers with the resource and an ML-DSA-65 receipt that names the same authorization and digest.

If the review fails or Qavvi can't be reached, it stops at step 3 and nothing is signed.

## What the review covers

Qavvi accepts only a bare transfer, and a PQ402 transaction also has fee instructions and a memo. So Qavvi reviews **a stand-in with the same terms, not the transaction your wallet signs**. PQ402 checks that one itself: it decodes every instruction and compares it with the terms, before the review and again before the wallet signs.

The review's challenge does commit to the digest of the exact transaction. So the review can't be used for another one, and PQ402 refuses any other bytes.

The digest in the receipt means that the payer's authorization names this review. The facilitator copies it and doesn't check the review. Whoever has the private evidence can compare it with `verifyQavviReviewBinding`.

The payment's terms go to `qavvi.xyz`, encrypted for its worker. You trust Qavvi's package to check that worker. PQ402 hasn't audited it.

## Run it

You need Node.js 22.13 or later. It has no default URL, wallet or limit, so it can't pay until you set them all. Put them in a `.env` file that you never commit:

| Variable | What it is |
|---|---|
| `MAINNET_SECRET_KEY` | The Mainnet wallet that pays, in base58. Use a new wallet that holds only what you can lose |
| `BRIDGE_SEED` | 64 hex characters for the ML-DSA-65 key that signs the authorization. Make one with `openssl rand -hex 32` |
| `MAINNET_RPC_URL` | Your Solana Mainnet RPC server |
| `MAX_USDC` | The most to pay, in millionths of a USDC. `250000` is 0.25 USDC |
| `MAX_LAMPORTS` | The most to pay in SOL, plus network fees. `1000000` is 0.001 SOL. Set at least one of the two |

```bash
npm install
npm start -- https://example.com/report
```

If it stops with `paid: unknown`, look up the transaction before you do anything else. If it says `paid: yes`, don't pay again.

## Give it to an agent

[`agent.ts`](agent.ts) is a payment tool for a model, with the same review. Try it first without money:

```bash
npm run agent:check
```

It makes new keys, reviews a sample payment for 0.001 SOL on Qavvi's hosted worker, and stops when the wallet is asked to sign. The seller is inside the program, the wallet can't sign, and nothing is sent to Mainnet. It exits with an error if the review fails.

To pay for real, set the variables above and a total: `BUDGET_USDC` with `MAX_USDC`, and `BUDGET_LAMPORTS` with `MAX_LAMPORTS`. The total is kept in memory, so a restart starts from zero.

```bash
npm run agent -- https://example.com/report
```

| Step | If it fails |
|---|---|
| 1. The price is within the limit for one request | `over_call_limit` |
| 2. The price fits what is left of the total | `over_budget` |
| 3. PQ402 decodes the exact transaction, and Qavvi reviews the stand-in | `review_failed` |
| 4. `onReview`, where you can ask a person | `review_failed`, also if the review expired in the meantime |
| 5. Your ML-DSA-65 key signs the authorization, which names the review | `payment_not_made` |
| 6. `beforeSign`, if you set it, then the wallet signs | `payment_not_made` |
| 7. PQ402 compares the signed transaction with the reviewed payment, and only then is it sent | `payment_not_made` |

With each of these codes, nothing was paid, and the amount goes back to the budget. Qavvi never gets a payment that a limit refuses. In SDK 0.11.1 and earlier, a failed review is `payment_not_made`, and without a spending policy step 2 comes after the review.

**If `payment` isn't null, never pay again, whatever the error code or status.** A payment was sent. If its `paid` is `unknown`, look up the transaction: it may have gone through. This is so with the codes `payment_outcome_unknown` and `paid_without_answer`, but there can also be no code at all, for example with a 200 without a receipt, or a 500 with one. In SDK 0.10.2 and earlier, a 404, a redirect or a 500 without a receipt has no code either. The amount still counts against the budget. The program prints this too.

Once a payment was sent, the program saves it with its receipt in `payment-<transaction>.json`. Keep that file: the tool's result, which the model sees, doesn't hold the receipt. It also holds the full URL, with any token in its query, so keep it private. It never overwrites a file: if one exists, the program prints the payment instead. After SDK 0.11.1 the file also has `delivered`, which says whether the seller answered with a 2xx status. That is separate from `paid`.

Put a time limit on `onReview` if it waits for a person. Until it ends, the payment holds its part of the budget, and other calls can get `over_budget`. After SDK 0.11.1, aborting the `signal` given to `tool.execute` during the review also ends it with `review_failed` and frees the money. Don't use a short timeout as that signal: if it fires after the payment was sent, you can lose the answer.

The model can't turn the review off: it picks only a URL and a method. The review doesn't judge whether the purchase is a good idea, or whether the seller is honest.

Uses `@pq402xyz/sdk` 0.7.0 or later. The digest of the exact transaction needs 0.8.0. [How the protocol works](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md)
