# An agent on Edgenet with a Qavvi review

An agent buys a report over HTTP 402 on Solana Edgenet, a temporary test network. Before its wallet signs, [`@qavvi/capsules`](https://www.npmjs.com/package/@qavvi/capsules) reviews the payment's terms. That is a separate open-source package, and optional: PQ402 works the same without it.

It uses free test SOL, which has no value. It can't pay with real money.

## Run it

You need Node.js 22.13 or later, and a connection to Edgenet, `pq402.com` and `qavvi.xyz`.

```bash
npm install
npm start
```

It starts a seller on your computer and makes three purchases:

1. **A report for 0.001 test SOL.** It is reviewed, signed, paid and delivered, with a receipt.
2. **A report for 0.005 test SOL.** The review's limit is 0.002, so nothing is signed.
3. **The first report again, while Qavvi can't be reached.** Without a review, nothing is signed.

It checks each result, and exits with an error if one isn't as described. Solana can end or reset Edgenet at any time, and then the demo can't pay.

## Who signs what

| Signature | By | Algorithm |
|---|---|---|
| The review | Qavvi's Intel TDX worker | ML-DSA-65 |
| The transfer | The agent's wallet, and PQ402's facilitator, which pays the network fee | ML-DSA-44 |
| The receipt | PQ402's facilitator | ML-DSA-65 |

This holds for payments on Edgenet. Mainnet transfers settle with Ed25519 today.

The payment uses PQ402's own terms, so a standard x402 client can't make it.

## What the review covers

Qavvi doesn't read the transaction that the wallet signs. It reviews **a stand-in with the same payer, recipient, amount and blockhash**, against the limit. PQ402 compares every byte of the real transaction with the payment's terms, and the review's challenge commits to its ID. So the review can't be used for another transaction.

The limit is checked on your computer first. A payment above it never reaches Qavvi.

The terms go to `qavvi.xyz`, encrypted for its worker. You trust Qavvi's package to check that worker. PQ402 hasn't audited it.

## Give it to a model

[`agent.ts`](src/agent.ts) makes the tool. Give your model `tool.anthropic`, `tool.openai` or `tool.openaiChat`, and pass what it asks for to `tool.execute`. In the demo, the program makes these calls itself, without a model.

The model can't change the limits or skip the review. [`seller.ts`](src/seller.ts) is an ordinary PQ402 paywall, and has nothing to do with the review.
