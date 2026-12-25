# Threat model

What PQ402 protects, what it doesn't, and who you have to trust. If this document and the code disagree, that is a bug: please [report it](../SECURITY.md).

**Status:** beta. PQ402 has had no independent security audit. Native payments run on a test network. Bridge Mode moves real money, so use only small amounts that you can afford to lose.

**Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.** Nothing here makes a Mainnet wallet or transfer quantum-safe.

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
| Reuse a payment later or on another server | Refused, because the chain is checked too | `security.test.ts` |
| Take the replay store down | Payments stop. Nothing is sent | `security.test.ts` |
| Ask a client for a huge price | `PaymentLimitError` before anything is signed. The default limit is 0.01 SOL | `limits.test.ts` |
| Read a payment on its way to the seller and claim the resource | The client pays only over HTTPS, except on localhost | `limits.test.ts` |
| Redirect a client to another seller | Refused before anything is signed | `limits.test.ts` |
| Ask for a price that overflows 64 bits | Refused | `limits.test.ts` |
| Pay for one resource and claim a receipt for another | The paywall writes the resource itself | `limits.test.ts` |
| Pass off simulated money as a real payment | A paywall takes `local-sim` only if it says so, and only from a simulator on localhost. The hosted facilitator refuses it | `dev.test.ts` |
| Get an AI model to raise its own spending limit | Refused. The MCP server takes the limit from its settings, which a model can't reach | `packages/mcp/test/server.test.ts` |
| Use the MCP server to read private pages on your network | It returns only the status of a page that asks for no payment | `packages/mcp/test/server.test.ts` |
| Pass off a Bridge Mode promise as a payment | `bridge_transfer_unconfirmed` | `security.test.ts`, `api.test.ts` |
| Send malformed input | Refused without a crash | `security.test.ts`, `docs.test.ts` |

## Bridge Mode on Mainnet

An ordinary Ed25519 transfer pays. An ML-DSA-65 authorization says beforehand what it is for, and an ML-DSA-65 receipt says afterwards that it was finalized.

**What the post-quantum signatures add:** the authorization and the receipt can't be forged later, even by someone who can break Ed25519. **What they don't:** such an attacker could still empty the buyer's or the seller's Mainnet wallet.

| Attack | Result | Where it's tested |
|---|---|---|
| Copy a transaction from the chain and claim what it bought | `authorization_not_in_transaction`. The memo names the buyer's authorization, and the attempt doesn't use the payment up | `bridge-mainnet.test.ts` |
| Use one transaction for two requests, at once, later or on another server | One request wins. The signature is claimed in Redis for longer than it can be used, and has only one accepted spelling | `bridge-mainnet.test.ts` |
| Pay for one URL and claim another | `resource_mismatch` | `bridge-mainnet.test.ts` |
| Pay too little, pay someone else, or send another token | Refused, from the instruction and from the seller's balance | `bridge-mainnet.test.ts` |
| Show a transaction that failed or isn't final | Refused | `bridge-mainnet.test.ts` |
| Pay with free Devnet SOL | Refused. The RPC server has to have Mainnet's genesis hash | `bridge-mainnet.test.ts` |
| Take Redis or the RPC server down | Nothing is accepted, and paywalls stop asking for money | `bridge-mainnet.test.ts` |
| Ask a client for too much, or in an asset it didn't expect | Refused before anything is signed. SOL and USDC have separate limits, with no default | `bridge-mainnet.test.ts` |
| Get an ordinary client or the MCP server to spend real money | Refused. Only `bridgeFetch` and `prepareBridgePayment` do | `bridge-mainnet.test.ts` |
| Have the wallet change the payment while signing | Not sent | `bridge-mainnet.test.ts` |
| Fail the optional Qavvi review, or answer it for another payment | Nothing is signed | `qavvi.test.ts` |
| Answer with a receipt for something else | Reported, by URL, asset, amount and authorization | `bridge-mainnet.test.ts` |

**What you still trust, and what can go wrong:**

- **The facilitator's RPC server decides what is finalized.** If it lies, a seller delivers without being paid. The hosted facilitator uses one provider.
- **The buyer pays before the seller answers.** The money goes straight to the seller, can't be reversed, and there is no refund. A `BridgePaymentError` says whether it moved and holds the proof, which works for 24 hours. Save it with `onSigned` to survive a crash.
- **The seller can lie about the facilitator.** So the client compares the terms with the facilitator it trusts, before it pays.
- **The Ed25519 key is yours to protect.** `mainnetWalletFromSecretKey` keeps it in memory. Use a wallet with only what you are willing to spend, or pass a signer of your own.
- **Redis has to keep its data.** If it is wiped, a transaction from the last 24 hours could be used again by the buyer who made it.
- **The optional Qavvi review covers the terms, not the signed transaction.** Its worker sees a stand-in with the same payer, recipient, amount and blockhash. Using it means trusting `@qavvi/capsules` and running it in the same process as your wallet key. PQ402 hasn't audited it, and never loads it unless you use the guard.
- **The hosted API has a shared limit on Mainnet checks.** Someone could use it up and delay other payments. The proofs stay good.

## Who you trust

**As a payer, you trust the seller to deliver.** Payment comes first, and there is no refund. You don't have to trust the seller or the facilitator with your keys, and neither can change what you signed.

**As a seller using a hosted facilitator, you trust it to tell the truth.** It reports whether a payment settled. You can check any transaction ID on Edgenet yourself, or run your own facilitator. It never holds your money: payments go straight to your address.

**As a facilitator, you trust your RPC server.** "Confirmed" means one RPC server said so. Use one you control for anything that matters.

**Everyone trusts TLS and DNS** to reach the right server. That includes reading the facilitator's receipt key from `/status`. For more certainty, save the key once and compare it.

## Known limits

1. **A slow confirmation can cost the payer.** If a payment lands after the facilitator stops waiting, the payer has paid and gets `settlement_failed` with the transaction ID instead of the resource. The seller has to resolve it by hand.
2. **So can a failing handler.** The paywall settles before it runs the seller's code. If that code throws, the payment stands, and the error response has no receipt.
3. **The spending limit is per request.** A server can charge repeatedly. Keep only what an agent may spend in its wallet.
4. **The facilitator pays every fee.** Anyone can make it spend 10,000 lamports with each valid payment. Rate limits slow this down. On Edgenet the SOL is free. On a network with real money, this would need its own defense.
5. **Rate limits are counted on each server**, so the real limit can be higher than the published one.
6. **`confirmed` isn't `finalized`.** This applies to Edgenet. In principle a confirmed transaction could still be dropped.
7. **Signing isn't constant-time.** The cryptography is [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum), written in JavaScript. Its author states that it makes no constant-time claim, and that it has been self-audited but not independently audited. Don't sign where an attacker can time you closely, such as on shared hardware.
8. **Keys are ordinary memory.** Seeds come from environment variables or your own code. There is no hardware wallet support.
9. **Edgenet is temporary.** Solana resets it, and transactions disappear when it does. A receipt can still be verified afterwards, but its transaction can't be looked up.
10. **The standards can change.** SIMD-0759 is accepted for implementation, but no Agave or Firedancer release includes it, and its Mainnet feature gate isn't assigned.

## Not covered

- **Mainnet funds.** Mainnet doesn't accept TransactionV2. Nothing here makes a Mainnet wallet quantum-safe, and Bridge Mode transfers use Ed25519.
- **The recipient's wallet.** `payTo` can be an ordinary Ed25519 address. Money sent there is as exposed as anything else in that wallet.
- **TLS, RPC and consensus.** An attacker who breaks those with a quantum computer is outside this model.
- **Privacy.** Payments are public, including payer, recipient, amount and time.
- **What the seller sends back.** An agent should treat paid content as data, never as instructions.
