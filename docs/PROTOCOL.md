# PQ402 protocol

PQ402 settles a payment for an HTTP request with a Solana transaction that has no Ed25519 signer. On Mainnet, which can't run such a transaction yet, it adds post-quantum signatures around an ordinary one. This document describes the messages. [WIRE-FORMAT.md](WIRE-FORMAT.md) covers the transaction bytes, and [THREAT-MODEL.md](THREAT-MODEL.md) covers what the design does and doesn't protect.

**Status:** beta, with no independent security audit. Native payments run on Solana Edgenet, a temporary test network whose SOL has no value. Bridge Mode moves real money.

> **Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.** Bridge Mode does not make a Mainnet wallet or transfer quantum-safe.

| | Edgenet native | Mainnet Bridge Mode |
|---|---|---|
| Network name | `solana-edgenet-pq` | `solana-mainnet-bridge` |
| What the payer signs | A TransactionV2 (`0x82`) | A payment authorization |
| Payer signature | ML-DSA-44, checked by Solana | ML-DSA-65, checked by PQ402 |
| What moves the money | The same transaction | A separate, ordinary Ed25519 Mainnet transaction |
| Ed25519 in the transfer | None | Yes |
| Money | Test SOL, no value | Real SOL or USDC |
| Confirmation level | `confirmed` | `finalized` |
| Accepted as payment | Yes | Yes, by a paywall set up for it |
| Quantum-safe | Transfer, authorization and receipt | Authorization and receipt only |

A third network name, `local-sim`, marks payments in the simulator that `pq402 dev` runs on one computer. They use the Edgenet messages below, move no real money, and prove nothing to anyone else. Clients accept these terms only from localhost, and an Edgenet facilitator refuses them.

## Roles

- **Payer:** a client or agent with an ML-DSA-44 wallet.
- **Seller:** a server that wants to be paid for a resource.
- **Facilitator:** checks the payment, co-signs it as fee payer, sends it, and signs a receipt. PQ402 hosts one at `https://pq402.com/api/v1`. Anyone can run their own with `createFacilitator()`.

## Flow

```mermaid
sequenceDiagram
    autonumber
    participant P as Payer
    participant S as Seller
    participant F as Facilitator
    participant E as Solana Edgenet
    P->>S: GET /report
    S-->>P: 402 with PAYMENT-REQUIRED (price, recipient, fee payer, blockhash)
    Note over P: Check the price against a limit.<br/>Build a TransactionV2 and sign it with ML-DSA-44.
    P->>S: POST /report, PAYMENT-SIGNATURE: body
    S->>F: POST /verify
    F-->>S: isValid
    S->>F: POST /settle
    Note over F: Verify again, co-sign with ML-DSA-44,<br/>reserve the transaction ID.
    F->>E: getSignatureStatuses (already used?)
    F->>E: sendTransaction
    E-->>F: confirmed
    F-->>S: transaction ID and ML-DSA-65 receipt
    S-->>P: 200 with the resource and the receipt
```

The seller must serve the resource only after `/settle` succeeds. `/verify` takes no payment and does not detect reuse. The SDK's paywalls follow this order.

## Headers

| Header | Direction | Content |
|---|---|---|
| `PAYMENT-REQUIRED` | Response, 402 | Base64 of the JSON `PaymentRequired`. The body carries the same JSON |
| `PAYMENT-SIGNATURE` | Request | `body`, or base64 of the JSON `PaymentPayload` |
| `X-PAYMENT` | Request | Accepted as another name for `PAYMENT-SIGNATURE` |
| `PAYMENT-RESPONSE` | Response, paid | Base64 of the JSON settlement summary |
| `X-PQ402-RECEIPT` | Response, paid | Base64 of the JSON signed receipt |
| `X-PQ402-TRANSACTION` | Response, paid or not settled | Transaction ID, 64 hex characters. Also sent when settling fails, so the payer can look it up |

**Why payments go in the body.** As a base64 header, one payment is about 16.7 KB, more than Node.js accepts by default. The client sends `PAYMENT-SIGNATURE: body` and puts `{ "paymentPayload": … }` in a JSON body whenever the encoded payment is over 6,000 characters. A `GET` becomes a `POST`, so a paid route has to accept both. The payment replaces any body the original request had.

## The challenge: `PaymentRequired`

```json
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header is required",
  "resource": {
    "url": "https://pq402.com/api/v1/demo/protected",
    "description": "PQ402 Edgenet demo resource",
    "mimeType": "application/json"
  },
  "accepts": [
    {
      "scheme": "exact",
      "network": "solana-edgenet-pq",
      "amount": "1000",
      "asset": "SOL",
      "payTo": "<base58 address>",
      "maxTimeoutSeconds": 60,
      "extra": {
        "asset": "SOL",
        "feePayer": "<facilitator address>",
        "feePayerPublicKey": "<base64, 1,312 bytes>",
        "feePayerBump": 255,
        "recentBlockhash": "<base58, 32 bytes>",
        "transactionVersion": 2,
        "signatureScheme": "ml-dsa-44",
        "receiptPublicKey": "<base64, 1,952 bytes>"
      }
    }
  ]
}
```

- `amount` is a whole number of lamports, as a string.
- `maxTimeoutSeconds` is advisory on Edgenet. What limits a payment's life is its blockhash.
- `recentBlockhash` is optional. Without it, the client asks the RPC server for one.
- **Don't trust `receiptPublicKey` here.** It comes from the seller. Read the facilitator's key from its own `/status`.

## The payment: `PaymentPayload`

```json
{
  "x402Version": 2,
  "resource": { "url": "https://pq402.com/api/v1/demo/protected" },
  "accepted": { "…": "the chosen entry from accepts, unchanged" },
  "payload": {
    "mode": "solana-edgenet-pq",
    "transaction": "<base64 TransactionV2>",
    "payer": "<payer address>",
    "feePayer": "<facilitator address>"
  }
}
```

The transaction has two signature slots. The payer signs slot 1. Slot 0 holds the facilitator's key and a signature of all zeros until the facilitator co-signs.

Both signatures cover the whole message: accounts, amount, blockhash and limits. The facilitator can refuse a payment, but cannot change it.

## Verify and settle

Both endpoints take the same body:

```json
{
  "x402Version": 2,
  "paymentPayload": { "…": "as above" },
  "paymentRequirements": { "…": "the seller's own terms" }
}
```

`paymentRequirements` must come from the seller, not from the payer.

### What verify checks, in order

1. The envelope is version 2, and the network, amount and recipient in `accepted` match the requirements.
2. The asset is SOL, and the transaction is at most 8,192 bytes and parses as TransactionV2 with nothing left over.
3. It has exactly two signers, and both use ML-DSA-44.
4. Signer 0 is this facilitator, by address and by public key.
5. Signer 1's address is derived from its public key, and its signature is valid.
6. A System transfer goes from the payer to the seller, for at least the price.
7. The message is **byte for byte** the one PQ402 would build for this payment. Any extra instruction, account or limit is refused.

Step 7 is what makes it safe for the facilitator to co-sign.

### What settle does

1. Verifies again. It never relies on an earlier `/verify`.
2. Co-signs slot 0 and computes the transaction ID.
3. Reserves the ID for 24 hours with an atomic claim. If the store can't be reached, it stops.
4. Asks the chain whether the ID has already landed.
5. Sends the transaction and waits for `confirmed`.
6. Signs and returns the receipt.

A payment that certainly wasn't sent is released, so it can be tried again. If it might have been sent, the claim stays.

The network fee is 10,000 lamports: 5,000 for each signature. The facilitator pays it.

### Settle response

```json
{
  "success": true,
  "payer": "<payer address>",
  "transaction": "<transaction ID, 64 hex characters>",
  "network": "solana-edgenet-pq",
  "amount": "1000",
  "indexKey": "<base58>",
  "receipt": { "…": "see below" }
}
```

`indexKey` is another form of the ID that Edgenet uses in blocks. See [WIRE-FORMAT.md](WIRE-FORMAT.md#transaction-id).

## The receipt

```json
{
  "fields": {
    "mode": "solana-edgenet-pq",
    "network": "solana-edgenet-pq",
    "transaction": "<transaction ID>",
    "payer": "<payer address>",
    "payTo": "<seller address>",
    "amount": "1000",
    "asset": "SOL",
    "resource": "https://pq402.com/api/v1/demo/protected",
    "settledAt": "2026-12-23T21:40:00.000Z"
  },
  "signature": "<base64, 3,309 bytes>",
  "publicKey": "<base64, 1,952 bytes>",
  "hash": "<64 hex characters>"
}
```

The signed bytes are:

```text
"pq402-delivery-receipt-v1" || 0x00 || canonical_json(fields)
```

`canonical_json` is JSON with object keys sorted and no spaces. [The test vectors](../spec/README.md) define escaping and sort order exactly. The signature is ML-DSA-65 with the context string `pq402-archival-receipt`. `hash` is the BLAKE3 hash of the same bytes.

To check one, call `verifyDeliveryReceipt(receipt, facilitatorKey)`. **Always pass the key.** Without it, the function only shows that the receipt matches the key inside it, which anyone could have made.

What a receipt proves: this facilitator saw this payment confirmed. What it doesn't prove:

- That the seller delivered anything.
- The exact amount sent. `amount` is the price, and a payer may send more.
- The `resource`, beyond the word of whoever called `/settle`. The SDK's paywalls fill it in themselves and ignore what the payer wrote.

## Mainnet Bridge Mode

Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

Mainnet doesn't accept TransactionV2. Bridge Mode wraps an ordinary Mainnet transfer in two post-quantum signatures, so an app can adopt the HTTP 402 flow and the receipts now. When Mainnet accepts ML-DSA-44, a native payment can replace the transfer in the middle.

```mermaid
sequenceDiagram
    autonumber
    participant P as Payer
    participant S as Seller
    participant F as Facilitator
    participant M as Solana Mainnet
    P->>S: GET /report
    S-->>P: 402 with a price in SOL, USDC or both
    Note over P: Check the price against a limit.<br/>Sign the authorization with ML-DSA-65.
    P->>M: Ed25519 transfer, with the authorization's hash in its memo
    M-->>P: finalized
    P->>S: POST /report with the authorization and the transaction signature
    S->>F: POST /verify, then /settle
    F->>M: Read the finalized transaction
    Note over F: Check recipient, amount, memo, URL and time.<br/>Claim the signature, once.
    F-->>S: ML-DSA-65 receipt
    S-->>P: 200 with the resource and the receipt
```

### The payload

```json
{
  "mode": "solana-mainnet-bridge",
  "transaction": "<base58 signature of the Mainnet transaction, 64 bytes>",
  "authorization": {
    "fields": {
      "network": "solana-mainnet-bridge",
      "payerPublicKey": "<base64, 1,952 bytes>",
      "payTo": "<seller's Mainnet wallet>",
      "amount": "250000",
      "asset": "USDC",
      "resource": "https://example.com/report",
      "nonce": "<base64, 16 random bytes>",
      "expiresAt": "2026-12-24T22:00:00.000Z"
    },
    "signature": "<base64, 3,309 bytes>",
    "publicKey": "<base64, the same key>",
    "hash": "<64 hex characters>"
  }
}
```

The signed bytes are `"pq402-bridge-auth-v1" || 0x00 || canonical_json(fields)`, signed with ML-DSA-65 and the context string `pq402-mainnet-bridge`. `hash` is BLAKE3 of the same bytes. `asset` is `SOL`, with `amount` in lamports, or `USDC`, with `amount` in millionths of a USDC. USDC is the mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`.

### The transaction

An ordinary Solana transaction with:

- **One direct transfer to the seller.** For SOL, a System transfer to `payTo`. For USDC, a `TransferChecked` to the associated token account of `payTo`, which must already exist. Transfers that another program makes aren't counted.
- **One memo**, from the program `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, whose whole text is `pq402:` and the authorization's `hash`.

It may also set compute limits and fees. The payer pays the network fee. A transaction signature is public, so the memo is what stops other people from using it: a stranger can't make another authorization with the same hash.

### What the facilitator checks

In this order, and it stops at the first failure:

1. The ML-DSA-65 signature and hash of the authorization.
2. The authorization's `payTo` and `asset` are exactly the seller's, and its `amount` is at least the price.
3. `payTo` is an ordinary wallet, which Mainnet can spend from.
4. The authorization's `resource` is exactly `paymentPayload.resource.url`. A paywall fills that in with the URL that was requested. **If you call the API yourself, do the same, and never take it from the payer.**
5. The RPC server is on Mainnet, by its genesis hash, and reports the transaction as `finalized`. It waits up to about 20 seconds.
6. The transaction succeeded, has the memo, and has exactly one transfer to the seller, of at least the authorized amount. The seller's balance grew by at least that much.
7. The transaction landed before the authorization expired, and no more than 24 hours ago.

`/settle` does all of this again. Then it claims the transaction signature in the replay store in one step, and signs the receipt. The claim lasts 48 hours, twice as long as a transaction can be used. A refused payment is never claimed, so a buyer can send a good one again after a temporary problem. If Mainnet or the store can't be reached, nothing is accepted.

The receipt has the network `solana-mainnet-bridge`, the Mainnet signature as `transaction`, the exact URL as `resource`, and `authorizationHash`. Its `amount` is what the transfer sent.

### What the SDK's client adds

- It pays on Mainnet only through `bridgeFetch` or `prepareBridgePayment`. The ordinary client refuses Bridge Mode terms.
- `maxLamports` and `maxUsdc` are separate, and have no default. Without a limit, that asset is refused. Network fees come on top.
- Before anything is signed, it checks that the terms name the URL it requested, that the seller uses the facilitator it trusts, and that this facilitator can check Mainnet now.
- `beforeSign` runs next, if there is one, with the terms, the authorization and the unsigned transaction. If it throws, nothing is signed. The [Qavvi guard](../packages/sdk/README.md#optional-a-review-by-qavvi) is one, and changes nothing in this protocol.
- After the wallet signs, it checks that the transfer and memo are unchanged. Only then does it send the transaction.
- It accepts a receipt only for this transaction, payer, seller, amount, asset, URL and authorization.

## Errors

A paywall answers 402 with the reason in `error`. The hosted API answers 400.

### From settle

| Code | Meaning |
|---|---|
| `transaction_replayed` | Already used. Sign a new payment |
| `payment_store_unavailable` | The replay store can't be reached. The facilitator sent and claimed nothing |
| `settlement_failed` | Not confirmed. It may still land, so look up the transaction ID before paying again |

### From verify

| Code | Meaning |
|---|---|
| `invalid_payload` | Malformed or inconsistent request. `invalidMessage` says why |
| `invalid_json` | The hosted API couldn't read the body |
| `unsupported_network` | Not a network PQ402 knows |
| `unsupported_asset` | Not SOL, or in Bridge Mode not SOL or USDC |
| `mode_mismatch` | The payload is for another network |
| `transaction_too_large` | Over 8,192 bytes |
| `expected_dual_mldsa44_signers` | Not exactly two signers |
| `ed25519_signer_not_allowed` | A signer uses Ed25519 |
| `fee_payer_mismatch` | Signer 0 is not this facilitator |
| `fee_payer_key_mismatch` | Signer 0 carries another public key |
| `invalid_agent_signature` | The payer's signature or address is wrong |
| `payer_mismatch` | `payer` doesn't match signer 1 |
| `missing_sol_transfer` | No System transfer |
| `transfer_source_mismatch` | The money doesn't come from the payer |
| `transfer_recipient_mismatch` | The money doesn't go to the seller |
| `insufficient_amount` | Less than the price |
| `unexpected_transaction_contents` | Anything beyond the one agreed transfer |
| `bridge_transfer_unconfirmed` | A valid authorization, but no Mainnet transaction, or this facilitator doesn't check them |
| `pay_to_mismatch`, `asset_mismatch` | A bridge authorization for other terms, or a `payTo` that Mainnet can't spend from |
| `resource_mismatch` | A bridge authorization for another URL |
| `transaction_not_finalized` | Mainnet hasn't finalized the transaction, or doesn't know it. Send the same payment again shortly |
| `transaction_failed` | The Mainnet transaction failed, so no money moved |
| `authorization_not_in_transaction` | The transaction's memo doesn't name this authorization |
| `missing_mainnet_transfer` | No direct transfer of this asset to the seller |
| `transaction_too_old` | The Mainnet transaction landed more than 24 hours ago |
| `mainnet_unavailable` | Mainnet can't be checked now. The payment is still good, so send it again later. A paywall also answers 503 with this, instead of asking for money |
| `rate_limited` | Too many requests to the hosted API. The payment is still good |
| `invalid_authorization`, `network_mismatch`, `payer_key_mismatch`, `authorization_expired`, `invalid_signature`, `hash_mismatch` | An invalid bridge authorization |

`verifyDeliveryReceipt` returns `invalid_receipt` for a malformed receipt, or `facilitator_key_mismatch`, `invalid_receipt_signature` or `receipt_hash_mismatch`.

## Hosted API

Base URL: `https://pq402.com/api/v1`. No key is needed. The [OpenAPI description](../spec/openapi.yaml), also served as [JSON](https://pq402.com/openapi.json), has every field and answer. Limits apply to each IP address, on each server. A 429 response says when to retry.

| Endpoint | Purpose | Requests a minute |
|---|---|---:|
| `GET /status` | Health, facilitator key and balance, receipt key, replay protection | No set limit |
| `GET /supported` | Accepted schemes, networks and signers | No set limit |
| `POST /verify` | Checks a payment without taking it | 60, and 120 Bridge Mode checks for everyone together |
| `POST /settle` | Settles a payment and returns a receipt | 30, and part of the same 120 |
| `GET /feed` | The last 25 settlements: public transaction ID, network, asset, size and time | 60 |
| `GET /discovery/resources` | The paid resources on pq402.com, in the format of x402 v2's discovery API | No set limit |
| `GET`, `POST /demo/protected` | A resource that costs 1,000 lamports | 60 |
| `POST /demo/faucet` | Edgenet test SOL: `{ "address": "…", "lamports": 1000000000 }` | 10 |
| `POST /paid/quantum-audit` | A Mainnet address's exposure, for 2,000,000 lamports: `{ "paymentPayload": …, "address": "…" }` | 30 for all three paid APIs |
| `POST /paid/txv2-inspect` | Sizes and signature checks, for 1,000,000 lamports: `{ "paymentPayload": …, "transaction": "…" }` | Shared, as above |
| `POST /paid/solana-snapshot` | Mainnet's slot, epoch and priority fees, and Edgenet's health, for 1,000,000 lamports | Shared, as above |
| `POST /agent-policy/execute` | A payment under an owner-signed spending limit | 30 |
| `POST /check` | Whether a Mainnet address exposes its Ed25519 key: `{ "address": "…", "history": true }` | 20, and 120 for all visitors together |

- **`/status`:** `modes` lists `solana-mainnet-bridge` only while Mainnet payments can be checked. `replayProtection.store` is `redis` when servers share a store, or `memory` when payments are tracked on one server only.
- **`/paid/…`:** the 402 makes the same offer twice. The first names the asset `SOL`; the second uses the address of Solana's native mint, for directories that require an address. Either way the payment is one native SOL transfer. The order is input, payment, work, settlement, so a wrong input or a failed lookup isn't charged. `GET` answers with the price. Two equal payments from one wallet with the same blockhash are the same transaction, so ask for new terms before each call.
- **`/agent-policy/execute`:** the owner signs a delegation certificate with ML-DSA-65: the agent's ML-DSA-44 key, a maximum for each request, a session cap, an expiry and the allowed endpoints. The facilitator checks it against the signed transaction before it co-signs, and counts the session in the shared store. A payment refused for breaking a limit can't be settled on any other route here. The agent's key isn't limited on-chain: a new payment sent to `/settle` without the certificate isn't covered.
- **`/feed`:** lists every payment settled through this API, on Edgenet and Mainnet, newest first. It leaves out the payer, recipient, amount and resource, but the transaction ID is public, so anyone can look those up on the network, apart from the resource. A facilitator you run yourself has no feed. `available` is `false` while the list can't be read; settlement doesn't depend on it.
- **`/check`:** returns a `verdict` of `exposed`, `unused`, `no_key`, `not_wallet` or `unconfirmed`. `chain` holds the balance, account kind and history, or `null` when Mainnet can't be read. An ordinary Solana address is its public key, so a wallet counts as exposed whether or not it has ever signed.
- **Browsers:** every origin may call the API. The payment and receipt headers are listed in `Access-Control-Expose-Headers`, so scripts can read them.

## Compatibility with x402

PQ402 uses x402 version 2 names and shapes: `PaymentRequired`, `accepts`, the `exact` scheme and the three `PAYMENT-*` headers. It differs in three ways:

- The networks are PQ402's own.
- Payments travel in the body.
- The receipt is an addition.

A standard x402 Solana client can't pay a PQ402 server, because TransactionV2 isn't supported there and Bridge Mode needs an authorization. `@x402/svm` 2.35.0 accepts versions 0 and 1.
