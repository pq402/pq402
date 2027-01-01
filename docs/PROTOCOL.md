# PQ402 protocol

PQ402 settles a payment for an HTTP request with a Solana transaction that has no Ed25519 signer. On Mainnet, which can't run such a transaction yet, it adds post-quantum signatures around an ordinary one. This document describes the messages. [WIRE-FORMAT.md](WIRE-FORMAT.md) covers the transaction bytes, and [THREAT-MODEL.md](THREAT-MODEL.md) covers what the design does and doesn't protect.

**Status:** beta, with no independent security audit. Native payments run only on Solana Edgenet, a temporary test network whose SOL has no value. Bridge Mode moves real money.

> **Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.** Bridge Mode does not make a Mainnet wallet or transfer post-quantum.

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
| Post-quantum | Transfer, authorization and receipt | Authorization and receipt only |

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
| `X-PQ402-RECEIPT` | Request, to a route that takes receipts | The receipt, as below or in the [short form](#access-by-receipt) |
| `X-PQ402-RECEIPT-PROOF` | Request, with it | A [proof](#access-by-receipt) that the sender is the payer |
| `X-PQ402-KEM-Public-Key` | Request, optional | Base64 of an ML-KEM-768 public key, 1,184 bytes. The paid APIs then [encrypt their answer](#encrypted-responses) |
| `X-PQ402-TRANSACTION` | Response, paid or not settled | Transaction ID: 64 hex characters on Edgenet, the transaction's signature in base58 on Mainnet. Also sent when settling fails, when a Mainnet payment is refused before that, and with a 502 [`receipt_not_verified` or `facilitator_unreachable`](#from-the-drop-in-paywalls) for a payment that may have been made. It is the buyer's own transaction if the payment holds one, so the payer can look it up |

**Why payments go in the body.** As a base64 header, one payment is about 20 KB, more than Node.js accepts by default. The client sends `PAYMENT-SIGNATURE: body` and puts `{ "paymentPayload": … }` in a JSON body whenever the encoded payment is over 6,000 characters. A `GET` becomes a `POST`, so a paid route has to accept both. The payment replaces any body the original request had.

### How long a paid URL can be

The SDK's paywalls sell a URL of up to 2,048 characters. They count it as `resource.url` names it: percent-encoded, with its query and the seller's public origin. A backslash counts as two, because JSON doubles it. A longer URL gets 414 `url_too_long` before any terms go out or a payment is read. If a Mainnet buyer has already paid, because the terms came from a version without this limit, the buyer should contact the seller and not pay again. The receipt repeats the URL in `X-PQ402-RECEIPT`, and Node.js reads at most 16 KiB of headers by default, so a buyer couldn't read the paid answer for a much longer one.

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
- `paymentFlow` and `assetTransferMethod` in `extra` are reserved by x402 v2, section 6.1. The SDK's clients pay an offer whose `paymentFlow` is `authorization`, `upfront` or left out. They skip one with any other `paymentFlow`, such as `escrow`, or with an `assetTransferMethod` at all. They also skip a malformed one, whose `scheme`, `network`, `amount`, `asset` and `payTo` aren't all strings. If no offer is left, they refuse before anything is signed. A checkout has to answer with exactly one offer, so there they refuse instead of skipping. The offers keep the server's order: the clients don't prefer `authorization`, which x402 recommends, because that offer can cost more. A checkout for agent credits answers with its final terms after the payment is signed, and with such a field there, nothing is sent. PQ402's paywalls settle before the handler runs, which x402 calls `upfront`. They don't declare it yet: PQ402's servers send neither field.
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
3. Reserves the ID for 24 hours with an atomic claim, which holds a random ID of this attempt. If the store's answer is lost or says that the ID is taken, it reads the claim back once, and goes on only if the claim is its own. If the store can't be reached, it stops.
4. Asks the chain whether the ID has already landed.
5. Writes down a hash of the terms, tied to this claim. If the store can't keep it, it stops and frees the ID.
6. Sends the transaction, once, and waits for `confirmed`. A status request that fails is asked again until the attempts run out. If the answer to sending is lost, it asks for the status too, and counts the payment only if its slot is later than the one before sending. It stops at once if the node refuses the transaction or it failed on the chain.
7. Signs the receipt, keeps what is needed to [return it again](#when-a-receipt-is-lost), and answers. If keeping it fails, the payment still counts as settled.

A payment that certainly wasn't sent is released, so it can be tried again. If the store can't release it, it stays used until its claim ends, and its repeat gets `transaction_replayed`. If it might have been sent, the claim stays.

A facilitator with `autoAirdrop` asks the faucet for test SOL when it has less than 0.02 SOL. If the faucet fails, the payment goes on as long as the balance covers its fees.

In Bridge Mode, `/settle` sends nothing. It checks the transfer on Mainnet, then claims its signature in the same way, for at least two days, and signs the receipt.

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

### When a receipt is lost

From 0.10.0. A payment settles once, and its repeat gets `transaction_replayed` without a receipt. If the first answer never arrived, `POST /settle/recover` takes the same body as `/settle` and returns the receipt again:

```json
{ "recovered": true, "reissued": false, "receipt": { … }, "transaction": "0384a001…", "network": "solana-edgenet-pq" }
```

- **It settles nothing.** It never claims, co-signs or sends a payment. The answer has no `success`, so code that waits for a settlement can't take it for one. **Don't deliver again for a recovered receipt.** The paywalls of the SDK never call this route.
- **It needs the whole payment.** The request goes through the same signature checks as `/verify`, and every term has to be the one that was settled: network, amount, asset, `payTo`, splits, order, URL and authorization. In Bridge Mode that includes the ML-DSA-65 authorization, which isn't on the chain. The public Mainnet signature alone gets nothing, and no answer says what a payment was for. A request that doesn't match gets the same `receipt_not_found` as a payment that was never settled. The one exception is a checkout or paid Mainnet API whose saved receipt can't be read, as described below.
- **On Edgenet, the signed transaction is public** once it lands. Someone who copies it and knows the exact URL and terms, or guesses them, can get its receipt. They can also try out whether it paid for a certain URL. A URL that nobody can guess prevents that.
- **`reissued: false`** is the first receipt, byte for byte. With `reissued: true`, the facilitator had stopped before it kept the receipt, so it looked the payment up on the chain and signed another. Its `settledAt` is the time when the facilitator took the payment on Edgenet, or the time of the block on Mainnet, never the time of the request.
- **`settlement_unknown`** means that the chain couldn't say, or doesn't show the payment yet. Ask again later, and don't pay again. The facilitator doesn't send the transaction again.
- **One payment can have two receipts.** If the first one was handed out but not kept, a reissued one has another `settledAt`, and so another `hash`. Compare `fields.transaction` to tell whether two receipts are for the same payment, never `hash`.
- **Only the settlement that sent the payment counts.** On Edgenet, a signed transaction names no URL, so it can be offered for one thing, given up, and then pay for another. The record names the claim it was written under. The facilitator signs again only if the transaction's block isn't more than an hour older than the record, only while that claim stands after the chain has confirmed the payment, and only if it can save the receipt in place of the record it read.
- **A claim of version 0.9.2 names no terms.** On Mainnet, its receipt can be signed again if the price was exactly the amount that the payer signed. If the price was lower, the answer is `receipt_not_found`.

What is kept, under the transaction ID: a hash of the terms, the time, a random ID of the claim, and the receipt's signature and time. In Bridge Mode, the hash includes the authorization's `nonce`, and the signature is hidden with it, so whoever reads the store can't test guesses of the URL, unless the client left out the nonce or used a predictable one. On Edgenet nothing is secret, and they can. In Bridge Mode also the paying wallet, the amount and the hashes of the message, which are public on Mainnet. The URL, order, recipient and authorization aren't kept. The facilitator puts the receipt together from the request, and checks the signature with its own receipt key before it answers. After you change that key, receipts signed with the old one can't be recovered: the answer is `receipt_unreadable`.

**A record lasts as long as the claim:** 24 hours on Edgenet, and 48 hours on Mainnet, or 7 days on pq402.com. While the claim holds, a repeat is refused, and that is when a lost receipt is missed. A receipt that had to be signed again is kept for that long from then on.

In the SDK, `recoverReceipt(payment)` asks for the receipt of a `PreparedPayment` and checks it. It asks the facilitator that the payment was prepared with, which the payer chose. A facilitator that you run has `facilitator.recoverReceipt(request)`. `MemoryPaymentStore` and `RedisRestPaymentStore` keep records. All facilitators with the same keys have to share one store, and it must never evict keys to free memory (`noeviction` in Redis). A claim that is evicted lets its payment be used again. A store of your own that has only `claim` and `release` still works. Then `receiptRecovery` in `/status` is `false`, and recovery answers `recovery_unavailable`. If a store of your own keeps records, its `claim` has to keep the `holder` that it gets. If it ignores that, `receiptRecovery` is still `true` and saved receipts come back, but an Edgenet receipt that was never saved can't be signed again. The holder is new for each attempt. In Bridge Mode it is `terms:`, the hash of the terms, `:` and 32 random hex characters. Claims of 0.10.1 and earlier end after the hash, and recovery accepts both.

**[PQ402 Pay](#pay-a-checkout) and [paid APIs on Mainnet](#paid-apis-on-mainnet)** keep whole receipts themselves. If the facilitator finds nothing, the site's `/settle/recover` looks there too, with the same checks: every term has to be the same, the order's digest included, and on Mainnet also the authorization. The answer has the first receipt, and never the order's text, what was bought or details of the buyer. The receipt has to be signed with the current receipt key. While the saved receipt can't be read, a request with the right order digest gets `payment_store_unavailable`, even if another term is different, because the terms can't be compared. These receipts have no time limit, and `reissued` is always `false`. A payment that was sent but isn't final gets `settlement_unknown`. Recovery doesn't finish it, so to get everything that was bought, or to finish the payment, send the identical request to the checkout or API again.

[Sessions](#when-an-answer-is-lost) have only their own way: send the identical request again.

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

`canonical_json` is JSON with object keys sorted and no spaces. [The test vectors](../spec/README.md) define escaping and sort order exactly. A number that isn't finite, such as `1e999`, can't be signed. The signature is ML-DSA-65 with the context string `pq402-archival-receipt`. `hash` is the BLAKE3 hash of the same bytes.

To check one, call `verifyDeliveryReceipt(receipt, facilitatorKey)`. **Always pass the key.** Without it, the function only shows that the receipt matches the key inside it, which anyone could have made.

What a receipt proves: this facilitator saw this payment confirmed. What it doesn't prove:

- That the seller delivered anything.
- On Edgenet, the exact amount sent. `amount` is the price, and a payer [may send more](#whether-a-payment-may-exceed-the-price). In Bridge Mode, `amount` is what the transfer sent.
- The `resource`, beyond the word of whoever called `/settle`. The SDK's paywalls fill it in themselves and ignore what the payer wrote.

`verifyReceipt(receipt, options)`, from 0.8.0, has PQ402's key built in and makes no network call. It also refuses JSON in which a name comes twice, also inside the base64 of the header, base64 in any but its standard form, and a payment that doesn't match the options. With `payTo` and a split payment, the amounts count only that address's share.

## Access by receipt

From 0.8.0. A server can let someone in who has paid before. **Receipts are public, so a receipt alone proves nothing about who sent it.** The payer also signs a short-lived proof with the key that paid:

| Receipt | Key | How the receipt names it |
|---|---|---|
| Edgenet, `local-sim` | ML-DSA-44, the wallet | `payer` is its address |
| Mainnet Bridge | ML-DSA-65, the authorization key | `authorizationHash` is the hash of an authorization, whose `payerPublicKey` is the key |
| Bridge without `authorizationHash`, or another network | None | Refused with `payer_not_provable` |

The signed bytes, with the context string `pq402-receipt-proof`:

```text
"pq402-receipt-proof-v1" || 0x00 || canonical_json({ issuedAt, method, nonce, receipt, url })
```

- `method` is in capitals, and `url` is the full URL with its query and without a fragment.
- `receipt` is the receipt's `hash`.
- `issuedAt` is a time such as `2026-12-26T12:00:00.000Z`. `nonce` is 16 random bytes as base64url, 22 characters.

Two headers carry it. Each has three parts in base64url without padding, with a dot between them:

```text
X-PQ402-RECEIPT:       canonical_json(fields) . signature . publicKey
X-PQ402-RECEIPT-PROOF: canonical_json({ issuedAt, nonce, authorization }) . signature . publicKey
```

`authorization` is only for Bridge: the authorization's `fields` without `payerPublicKey`, because that is the last part. `method`, `url` and `receipt` aren't sent. The server fills in what it was asked for, so a proof for something else fails as a signature.

If the receipt is signed with the hosted facilitator's published key, `createReceiptProof` leaves out the first header's `publicKey`, and the server adds it. It is 2.6 KB, and with it a Bridge payment's headers could pass Node.js's 16 KB. The key still has to be one that the server trusts.

The server, all offline:

1. Refuses a path that isn't in its normalized form, because a router could read `/a/../b` differently.
2. Reads both headers, up to 16,000 characters each, and refuses a proof that is older than 60 seconds or more than 30 seconds ahead.
3. Checks the receipt: signature, signer, `payTo`, `network`, `asset`, `minAmount`, `resource`, and age and order if asked to.
4. Checks that the proof's key is the payer's, by the table above, and then its signature.
5. Claims the nonce in one step. A second use is refused, and if the store fails, nobody gets in.

The server takes the origin in `url` from its settings, never from the `Host` header. Otherwise another site could pass on a proof that a buyer made for it. If a framework or proxy takes a prefix off the path, as Next.js does with `basePath`, the server has to put it back with the option `basePath`. The proof doesn't cover the request's body.

## Encrypted responses

From 0.7.0. A buyer can ask for a paid answer that only the holder of one key can read. The buyer sends an ML-KEM-768 public key (FIPS 203), in base64, in `X-PQ402-KEM-Public-Key`. The seller settles the payment, encrypts the answer and returns this envelope:

```json
{
  "v": "pq402-kem1",
  "receiptId": "<the receipt's hash, 64 hex characters>",
  "kemCiphertext": "<base64, 1,088 bytes>",
  "iv": "<base64, 12 random bytes>",
  "ciphertext": "<base64, AES-256-GCM output with its 16-byte tag at the end>"
}
```

```text
shared_secret, kemCiphertext = ML-KEM-768.Encaps(publicKey)
key = HKDF-SHA256(ikm = shared_secret, salt = "pq402-kem1",
                  info = "aes-256-gcm" || SHA-256(kemCiphertext || publicKey), 32 bytes)
aad = "pq402-kem1" || 0x00 || receiptId
```

The key is bound to the KEM exchange, and the ciphertext to the receipt, so an envelope can't be moved to another one. Other fields, and base64 that isn't in its standard padded form, are refused.

**On the hosted API,** the answer keeps its shape, with `encrypted` in place of `result`. The plaintext is the JSON of `result`. Settle reasons and refusals aren't encrypted. A key that isn't valid is refused before anything is charged.

**Verify the receipt first,** then decrypt with its `hash`. The receipt shows that the payment was confirmed. Check that its `transaction` is your payment. It doesn't cover the ciphertext, and the envelope isn't signed, so anyone who knows the public key can make one. HTTPS is what shows that the answer came from the seller.

**Send the payment in the body.** The key fits in a header, at 1,580 characters. A payment in a header is over 20,000, and Node.js accepts 16 KiB for all headers together by default.

The request, headers, payment and receipt aren't encrypted, and the length of the answer shows.

## Sessions

From 0.7.0, on Edgenet with test SOL. A session replaces one transaction per call with one deposit and many signed vouchers.

**Vouchers are off-chain ML-DSA-65 claims, settled against the session deposit.** Solana doesn't see them, and no on-chain program holds the deposit or enforces the cap. The facilitator does both. See the [threat model](THREAT-MODEL.md#sessions).

1. **Ask.** `POST /sessions/open` with `{ "cap": "1000000" }` answers 402. `extra.session` in the terms has the limits, the server's time and the price of each endpoint.
2. **Open.** The agent signs an ordinary Edgenet payment of exactly `cap` to `payTo`, and an open request with the session's own ML-DSA-65 key. It sends both to `/sessions/open` as `{ "open": …, "paymentPayload": … }`.
3. **Call.** `POST /sessions/call` with `{ "endpoint": …, "input": …, "voucher": … }`. With `kemPublicKey`, the answer is [encrypted](#encrypted-session-calls).
4. **Close.** `POST /sessions/close` with `{ "close": … }` sends the unspent balance back to the address that paid the deposit, and returns a signed statement.

### Session messages

Each message is `{ "fields": …, "signature": … }`. The signed bytes are `domain || 0x00 || canonical_json(fields)`, signed with ML-DSA-65 and the message's own context. Missing and unknown fields are refused. Amounts are lamports, as strings.

| Message | Domain | Context | Signed by |
|---|---|---|---|
| Open | `pq402-session-open-v1` | `pq402-session-open` | Session key |
| Voucher | `pq402-session-voucher-v1` | `pq402-session-voucher` | Session key |
| Close | `pq402-session-close-v1` | `pq402-session-close` | Session key |
| Statement | `pq402-session-statement-v1` | `pq402-session-statement` | Facilitator's receipt key |

| Message | Fields |
|---|---|
| Open | `network`, `facilitator`, `sessionPublicKey`, `depositTransaction`, `cap`, `expiresAt` |
| Voucher | `network`, `sessionId`, `facilitator`, `nonce` (a number), `amount`, `endpoint`, `requestHash` |
| Close | `network`, `sessionId`, `facilitator` |
| Statement | `network`, `sessionId`, `facilitator`, `payer`, `cap`, `calls` (a number), `spent`, `refunded`, `depositTransaction`, `refundTransaction` or null, `finalVoucherHash` or null, `closedAt` |

- `sessionId` is BLAKE3 of the open request's signed bytes, in hex. So it can't be chosen, and only the holder of that key can use the deposit.
- `requestHash` is BLAKE3 of `"pq402-session-request-v1" || 0x00 || canonical_json({ "endpoint": …, "input": … })`. Without an input, `input` is `{}`. With an ML-KEM-768 key, the object also has `"kemPublicKey": …`, in base64.
- `amount` is everything spent so far, this call included. The newest voucher replaces all the others.

### Which vouchers are accepted

The signature, session and request are checked first. Then, in this order:

1. The session is open.
2. The last accepted voucher, sent again, returns the same answer and isn't charged. This works after the expiry too, until the session closes.
3. The session hasn't expired.
4. `nonce` is higher than the last accepted one.
5. `amount` is at most the cap, and exactly the last accepted amount plus the price of this call.

The work is done before the voucher is accepted, so a failed lookup costs nothing. Accepting it is one atomic step in the store, and it works only if the session hasn't changed since it was read. So calls that arrive together can't spend the same balance.

### When an answer is lost

Every refusal has `charged`. `false` means that this request cost nothing. `"unknown"` means that the server can't tell: **send the identical request again.** The one exception is `deposit_already_used`, below. The same deposit, voucher or close never counts twice. `createSessionClient` does this itself.

A deposit belongs to the first session that tries to settle it, for a day, even if that attempt fails. Send the identical request to try again. If the deposit never reached the network, the answer is `deposit_unconfirmed` at first. About two minutes later it is `deposit_expired`, and then nothing was paid. The API takes a new deposit at any time, but the old one may still be paid until then. `createSessionClient` signs a new one only after a refusal with `charged: false`, but not after a rate limit. Otherwise its next `open()` sends the same deposit again.

`deposit_already_used` has `charged: "unknown"` when the deposit is on the chain and no claim is left to say who used it. Sending it again gets the same answer. Look the transaction up before you sign another. The error of `createSessionClient` names the transaction, and every later `open()` of that client sends the same deposit and gets the same error. To give the deposit up, make a new client.

A deposit that `/sessions/open` refused with `invalid_expiry`, `deposit_expired` or `deposit_not_settled` can't be used on another route for five minutes.

### Refunds

- Closing stops new calls at once. The refund is signed and stored before it is sent, so sending the close again finishes the same refund. A new one is signed only when the first can no longer land.
- The facilitator pays the network fee. Less than 5,000 lamports isn't sent back.
- An expired session makes no more calls, but can be closed for 7 days after it expires. **After that it is deleted, and nobody can claim the balance.** Nothing is refunded without a close.
- If the refund would leave the payer's account below Solana's minimum balance, the answer is `refund_blocked`, with the lamports to add in `missingLamports`.

### Encrypted session calls

From 0.8.0. Send a new ML-KEM-768 public key as `kemPublicKey`, in base64, and sign the voucher over a `requestHash` that includes it. The answer then has `encrypted` instead of `result`: the same envelope as the paid APIs, with the voucher's hash as its `receiptId`. That hash is BLAKE3 of the voucher's signed bytes.

- The voucher covers the key, so nobody on the way can swap it. A repeated voucher needs the same key.
- A bad key is refused as `invalid_kem_public_key`, before anything is charged.
- Without the field, every message and hash is the same as in 0.7.0.
- `call(endpoint, input, { encrypt: true })` does all of this in the SDK.

The request, the price and the length of the answer aren't encrypted. The server makes the answer and keeps the last one until the session closes, so this protects it on the way, not from PQ402.

### Limits and prices

A cap is 1,000,000 to 10,000,000 lamports. A session lasts 60 seconds to an hour.

| Endpoint | Input | Lamports |
|---|---|---:|
| `edgenet/slot` | None | 10,000 |
| `txv2/size` | `signers`, `otherAccounts`, `instructions`, `accountRefs`, `dataBytes` | 10,000 |
| `mldsa44/address` | `publicKey`, in base64 | 20,000 |

## Paid MCP tools

From 0.8.0, on Edgenet with test SOL. `POST /api/v1/mcp` is an [MCP](https://modelcontextprotocol.io) server over Streamable HTTP. It sells the three session endpoints as the tools `edgenet_slot`, `txv2_size` and `mldsa44_address`, at the same prices and through the same code. Try it at [`/sandbox`](https://pq402.com/sandbox).

It follows revision 2026-07-28, which is stateless, and also answers clients of 2025-11-25 and 2025-06-18 that open with `initialize`. There is no stream and no MCP session, so GET and DELETE answer 405. Batches are refused. A browser on another site gets 403. A body is at most 16,384 bytes.

1. **List.** `tools/list` has each tool's input schema, and its price in `_meta["com.pq402/price"]`.
2. **Ask.** `tools/call` without a payment gets a result with `isError: true`. Its `structuredContent` is an x402 `PaymentRequired`, repeated as text in `content`. `accepts` asks for the smallest session deposit, and `extra.mcp` has the price of the call, `openUrl` and `closeUrl`.
3. **Open** a session at `openUrl`, as [above](#sessions).
4. **Call** again with these keys in `_meta`:

| Key | Value |
|---|---|
| `com.pq402/voucher` | The signed voucher, for the session endpoint and this input |
| `com.pq402/kem-public-key` | Optional: an ML-KEM-768 public key, for an [encrypted](#encrypted-session-calls) answer |

The result is in `structuredContent`, or its envelope is. `_meta["com.pq402/session"]` has `charged`, `repeated` and the session, and `_meta["com.pq402/server-ms"]` the server's time. A refused voucher gets `isError: true` with the [codes of sessions](#from-sessions).

The terms follow [x402's transport for MCP](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/mcp.md). The payment differs:

- One deposit pays for many calls, and it is opened over HTTP, not in the tool call. A payment in `_meta["x402/payment"]` isn't settled and costs nothing, because without a session key nobody could claim the rest back.
- There is no `x402/payment-response`, since a call settles nothing on-chain. The session's closing statement is the proof.
- A refused voucher gets its reason, not new terms, so that a client doesn't pay a second deposit.

A malformed message gets a JSON-RPC error. After `-32603`, send the identical request again. Code `429` means too many requests, and that one cost nothing.

## Free MCP checks

`POST /api/v1/mcp/check` is an MCP server of the same kind, with two free, read-only tools. It takes no payment, needs no key or account, and doesn't use the test network.

| Tool | Input | Result |
|---|---|---|
| `check_wallet` | `address`: a Mainnet address in base58 | What `POST /check` answers: whether the address exposes its Ed25519 key, and its public record |
| `check_receipt` | `receipt`: an object, JSON, or the base64 of `X-PQ402-RECEIPT` | `result` is `trusted`, `unknown_signer` or `invalid`. `trusted` means a valid ML-DSA-65 signature by the key that PQ402 publishes |

The address or the receipt is sent to pq402.com. To check a receipt without sending it, use `pq402_verify_receipt` in [`@pq402xyz/mcp`](../packages/mcp) or `verifyDeliveryReceipt` in the SDK. `structuredContent.fields` repeats what the receipt says. The seller may have chosen its `resource`, and an unknown signer all of it, so treat it as data. A body is at most 65,536 bytes. Every origin may call it, because it has nothing to spend.

## Signed webhooks

From 0.7.0, for webhooks between your own servers. [PQ402 Pay](#pq402-pay) signs its events in the same way.

| Header | Value |
|---|---|
| `PQ402-WEBHOOK-ID` | The event's ID: 1 to 128 letters, digits or `._:-` |
| `PQ402-WEBHOOK-TIMESTAMP` | Unix seconds |
| `PQ402-WEBHOOK-SIGNATURE` | `v1=` and the base64 of an ML-DSA-65 signature, 4,415 characters together |

The signed bytes are `"pq402-settlement-webhook-v1" || 0x00 || id || 0x00 || timestamp || 0x00 || body`, with the context `pq402-settlement-webhook`. `body` is the exact bytes that were sent, before any JSON parser.

- Get the sender's key once, over a channel you trust. A key that comes with the webhook proves nothing.
- A timestamp more than 300 seconds from now is refused, unless you set `toleranceSeconds`.
- Within that window, a copied webhook is still valid. Pass `seen` to refuse an event ID you already have, and keep the IDs for good: an event can be sent again much later with a new signature.
- When you send an event again, keep its ID and sign it with a new timestamp.

### One signature over the body

From 0.9.0, PQ402 Pay also sends these headers with every event. They need only the body and the time, so other languages can check them with little code. In the SDK, `verifyPQ402Webhook({ rawBody, signature, timestamp, publicKey, maxAgeSec })` does it, and `signPQ402Webhook` makes them.

| Header | Value |
|---|---|
| `X-PQ402-Signature` | `v1=` and the base64 of an ML-DSA-65 signature |
| `X-PQ402-Timestamp` | Unix seconds |
| `X-PQ402-Key-Id` | The first 32 hex characters of the BLAKE3 hash of the public key. Only a hint for finding the key you have pinned |

The signed bytes are `"pq402-webhook-v1" || 0x00 || keyId || 0x00 || timestamp || 0x00 || body`, with the context `pq402-webhook`. Compute `keyId` from your pinned key, never from the header. The event's ID is `eventId` in the body, so nothing signs it separately.

- **Get the key from `keys.webhook` in [`/.well-known/pq402.json`](https://pq402.com/.well-known/pq402.json) once, and keep your own copy.**
- An event is refused if it is older than `maxAgeSec`, 300 seconds unless you set it, or more than 60 seconds ahead of your clock.
- **Within that window a copied event is still valid.** Pass `seen` to refuse an `eventId` you already have.
- Both signatures come with each event and take about 9 KB of headers. Some servers accept only 8 KB in total: raise that limit there.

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

`expiresAt` is a real date and a time with its zone: `Z`, or an offset such as `+01:00`. The SDK writes UTC. Without a transfer, an authorization with anything else, such as `2026-12-24T22:00:00` or February 30, gets `authorization_expired`.

### The transaction

An ordinary Solana transaction with:

- **One direct transfer to the seller.** For SOL, a System transfer to `payTo`. For USDC, a `TransferChecked` to the associated token account of `payTo`, which must already exist. Transfers that another program makes aren't counted.
- **One memo**, from the program `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`, whose whole text is `pq402:` and the authorization's `hash`. One transfer pays for one authorization, so nothing else in the transaction may look like such a memo: not in another case, with spaces or invisible characters in it, for the first Memo program, or from inside another program. Otherwise the answer is `unexpected_transaction_contents`.

It may also set compute limits and fees. The payer pays the network fee. A transaction signature is public, so the memo is what stops other people from using it: a stranger can't make another authorization with the same hash.

### The digest of the exact transaction

From 0.8.0. The authorization can carry `transactionDigest`, which fixes every byte of the transaction's message. The memo holds the authorization's hash, so the authorization can't hold a plain hash of the final bytes. The digest therefore leaves out that hash, and nothing else:

```text
message           = the serialized message of the legacy transaction, which is what Ed25519 signs
slot              = the 64 hex characters after "pq402:" in the message's one PQ402 memo
transactionDigest = SHA-256("pq402-bridge-transaction-v1" || 0x00 || message with the slot set to 64 characters "0"), in hex
```

- **A PQ402 memo** is an instruction of the program `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` whose data starts with `pq402:`. There must be exactly one, and its data must be exactly those 6 bytes and 64 lowercase hex characters. With none, with two, even if they are the same, or with a malformed one, there is no digest and the transaction is refused.
- **Every other instruction is covered as it is**, including other memos, and so are the header, the accounts and their order, and the blockhash.
- **Legacy only.** The transaction has one signature and one signer. A versioned message, a length that isn't in its shortest form or leftover bytes have no digest.
- The Ed25519 signature isn't covered. It is checked against the message by itself.

Whoever checks a payment compares two things: the digest with `transactionDigest`, and the slot with the authorization's `hash`. The first fixes every byte outside the slot, and the second fixes the slot. So for one signed authorization there is exactly one message.

A client builds the transaction with 64 characters `0` in the slot, takes the digest, signs the authorization, puts its hash into the slot and compares the digest again. After the wallet has signed, it does so once more with the signed bytes. **If the wallet changed anything, nothing is sent.**

A payment with the field is refused with `transaction_digest_mismatch` if the transaction differs. A seller that [sends the transfer](#when-the-seller-sends-the-transfer) checks this before it sends, so nothing is paid. The finalized bytes are compared too. For a payment that the buyer sent, that is the only check a facilitator can make, and the money has moved by then.

The receipt repeats `transactionDigest`, and adds `messageSha256` and `messageBlake3`: SHA-256 and BLAKE3 of the final message, with the hash in its slot. Anyone who has the transaction can compare them without this format.

Without the field, nothing changes: the authorization, its hash and the receipt have the same bytes as before. A facilitator older than 0.8.0 ignores the field and leaves it out of its receipt, and the client then reports a receipt problem. [`bridge-transaction.json`](../spec/vectors/bridge-transaction.json) has test vectors, and `digestBridgeTransaction` in the SDK computes all of this.

### An optional review digest

From 0.7.0. With the optional integration with `@qavvi/capsules`, the authorization can carry `qavviCapsuleReview`, the digest of a review that passed. The authorization's signature covers it, and the receipt repeats it.

```text
challenge = the authorization's hash, computed without qavviCapsuleReview and qavviVerdict
digest    = SHA-256("pq402-qavvi-review-v1" || 0x00 || canonical_json(evidence)), in hex
```

The review names the challenge, and the authorization then names the review. So the final `hash`, which the memo and receipt hold, isn't the challenge. `verifyQavviReviewBinding` checks both links, and the exact transaction if it is given, with the evidence, which the buyer keeps private because it holds the payment in clear text.

From 0.8.0, a payment with a review always has a [`transactionDigest`](#the-digest-of-the-exact-transaction). The digest comes first, and the challenge covers it like every other field. So a review can't be used for another transaction, and PQ402 refuses other bytes. **That doesn't make it a review of those bytes.**

The digest shows which review the buyer relied on. The facilitator copies it, and doesn't run or check the review. Qavvi reviews the payment's terms through a stand-in transfer, not the exact signed transaction. A facilitator older than 0.7.0 leaves the digest out of its receipt, and the client then reports a receipt problem.

### What the review said

From 0.9.0, the authorization and the receipt can also hold `qavviVerdict`, so the result of the review can be checked offline. It needs `qavviCapsuleReview` and `transactionDigest` next to it, and has exactly four fields:

| Field | What it is |
|---|---|
| `verdictId` | The ID in the receipt that Qavvi's worker signs. With several recipients, SHA-256 of `pq402-qavvi-verdict-v1`, a zero byte and the canonical JSON of all the IDs |
| `policyHash` | SHA-256 of `pq402-qavvi-policy-v1`, a zero byte and the canonical JSON of the array of policies the worker enforced, one for each recipient. A policy names the Mainnet genesis hash, the sender, the recipient, the most that may be paid and, for USDC, the mint. All of it is in the receipt, so anyone can compute it again |
| `txDigest` | The same value as `transactionDigest` |
| `reviewedAt` | When the worker signed the review, by its own clock. With several recipients, the last of them |

The client decodes the whole transaction first: both compute budget instructions, every transfer, and the memo. It compares each with the terms, before the review and again before the wallet signs. `inspectBridgeTransaction` returns that list with the digests, and `checkBridgeInstructions` compares it. A split payment has one review for each recipient, all with the same challenge.

With a verdict, the facilitator and a seller that sends the transfer accept only the exact instructions above, with any priority fee that was authorized. They also check that the verdict fits the payment. Otherwise the answer is `qavvi_verdict_mismatch`. **They never see the review, so they can't tell whether Qavvi made it.** The payer's client checked the worker's signature and its Intel TDX quote through `@qavvi/capsules`. Someone who writes their own client can put invented values there. To check that, ask the payer for the evidence, and use `verifyQavviReviewBinding` and `@qavvi/capsules`.

A verdict isn't part of the challenge, like the review's digest. SDK 0.8.0 can verify the signatures of such an authorization and receipt, but its `verifyQavviReviewBinding` computes another challenge and refuses them. A facilitator up to 0.8.0 leaves the verdict out of its receipt, and the client then reports a receipt problem.

### What the facilitator checks

In this order, and it stops at the first failure:

1. The ML-DSA-65 signature and hash of the authorization.
2. The authorization's `payTo` and `asset` are exactly the seller's, and its `amount` is at least the price.
3. `payTo` is an ordinary wallet, which Mainnet can spend from.
4. The authorization's `resource` is exactly `paymentPayload.resource.url`. A paywall fills that in with the URL that was requested. **If you call the API yourself, do the same, and never take it from the payer.**
5. The RPC server is on Mainnet, by its genesis hash, and reports the transaction as `finalized`. It waits up to about 20 seconds.
6. The transaction succeeded, has the memo, and has exactly one transfer to the seller, of at least the authorized amount. The seller's balance grew by at least that much.
7. The transaction landed before the authorization expired, and no more than 24 hours ago.
8. If the authorization has a `transactionDigest`, the finalized bytes have [that digest](#the-digest-of-the-exact-transaction), and a valid Ed25519 signature.

`/settle` does all of this again. Then it claims the transaction signature in the replay store in one step, and signs the receipt. The claim lasts 48 hours, twice as long as a transaction can be used. On pq402.com it lasts 7 days, and checkouts and the [paid APIs](#paid-apis-on-mainnet) take a transfer with the same claim, in one step with the payment's record. So a transfer that was used at one of them is refused at all others. A refused payment is never claimed, so a buyer can send a good one again after a temporary problem. If Mainnet or the store can't be reached, nothing is accepted.

The receipt has the network `solana-mainnet-bridge`, the Mainnet signature as `transaction`, the exact URL as `resource`, and `authorizationHash`. Its `amount` is what the transfer sent.

### What the SDK's client adds

- It pays on Mainnet only through `bridgeFetch` or `prepareBridgePayment`. The ordinary client refuses Bridge Mode terms.
- `maxLamports` and `maxUsdc` are separate, and have no default. Without a limit, that asset is refused. Network fees come on top.
- Before anything is signed, it checks that the terms name the URL it requested, that the seller uses the facilitator it trusts, and that this facilitator can check Mainnet now. It also compares its own clock with the facilitator's, and refuses if its own is more than 5 minutes behind. The facilitator's time is `startedAt` plus `uptimeSeconds` in `/status`. If those are missing, it doesn't compare.
- `review` runs next, if there is one, and returns the [review digest](#an-optional-review-digest) for the authorization. Then `beforeSign` gets the terms, the authorization and the unsigned transaction. If either throws, nothing is signed.
- After the wallet signs, it checks that the transfer and memo are unchanged. Only then does it send the transaction.
- With `review` or `bindTransaction: true`, it puts the [digest of the exact transaction](#the-digest-of-the-exact-transaction) into the authorization, and then no byte may change. Without a review this is off by default, because some browser wallets add instructions of their own.
- It accepts a receipt only for this transaction, payer, seller, amount, asset, URL and authorization.

## Payments to several recipients

From 0.7.0. One transaction can pay two or three recipients, and either all of them are paid or none. The terms have the scheme `exact-split`:

```json
{
  "scheme": "exact-split",
  "network": "solana-mainnet-bridge",
  "amount": "1000003",
  "asset": "USDC",
  "payTo": "extra.splits",
  "maxTimeoutSeconds": 60,
  "extra": {
    "splits": [
      { "payTo": "<first wallet>", "bps": 9000, "amount": "900003" },
      { "payTo": "<second wallet>", "bps": 1000, "amount": "100000" }
    ]
  }
}
```

- `bps` are whole basis points that add up to 10,000. Each amount is `amount × bps / 10000`, rounded down, and what is left goes to the first recipient. The recipients are different, and no share is zero.
- `payTo` is the text `extra.splits` on purpose. It isn't an address, so a client that doesn't know this scheme refuses before it signs, instead of paying one wallet.
- **On Edgenet**, the transaction has one System transfer for each recipient, in this order, and is otherwise the same. The facilitator still co-signs only the message that is byte for byte the one it would build.
- **On Mainnet**, there is one transfer for each recipient. Each has to be exactly its share, all from the same wallet, and every recipient's balance has to grow by exactly that much. Nothing else in the transaction may name a recipient's wallet or USDC account.
- A recipient can't be the payer. On Edgenet it can't be the facilitator either.
- The Bridge Mode authorization and the receipt get the field `splits`, with the same entries. Their `payTo` is the first recipient, and their `amount` is the total. Without a split, the field is absent and nothing else changes.

## Orders

From 0.7.0. The terms can name the exact order that is paid for, with `extra.order`, the document, and `extra.orderDigest`:

```text
orderDigest = SHA-256("pq402-checkout-order-v1" || 0x00 || canonical_json(order)), in hex
```

The digest is the field `order` in the Bridge Mode authorization and in the receipt, so the receipt proves every line of the document. The client computes it again before it signs, and refuses if the document's total, asset, network or recipients aren't those of the terms. An unknown or missing field makes the document invalid.

The document never has the customer's details in clear text, only a commitment to them, with 32 random bytes of salt:

```text
customerCommitment = SHA-256("pq402-checkout-customer-v1" || 0x00 || salt || canonical_json(details)), in hex
```

An order with [instant access](#instant-access) has two more fields, always both: `fulfillmentKey` and `fulfillmentCommitment`. Without it they are absent, and the document is the same as before.

`details` can hold `email`, `reference` and `orderId`. Whoever has the salt can prove the details, and nobody else can guess them. An order with a discount always has a commitment, to `{}` if there are no details, so it is a new document each time it is priced.

The facilitator signs the digest that the seller's requirements name. It never sees the document, so a receipt shows that a payment was made for this order. It doesn't show that the wallet's owner agreed to sell it.

[`checkout.json`](../spec/vectors/checkout.json) has test vectors for splits, orders, commitments, transactions, authorizations and receipts.

### When the seller sends the transfer

Mainnet terms with `extra.submit: "server"` ask for the signed transaction instead of a finalized one. `extra.recentBlockhash` and `extra.lastValidBlockHeight` are then required, so the buyer needs no RPC server. The payload has one more field:

```json
{
  "mode": "solana-mainnet-bridge",
  "authorization": { "…": "as above" },
  "transaction": "<its signature, base58>",
  "signedTransaction": "<base64, at most 1,232 bytes>"
}
```

The seller checks the transaction, writes the attempt down, and only then sends it. **If the answer is lost or unclear, send the identical request again.** The same transaction can land only once. Until there is a valid receipt, treat the outcome as unknown, whatever the seller says: it still has a transaction that it could send until its blockhash expires.

`/verify` and `/settle` don't read `signedTransaction` and never send a Mainnet transaction.

### Paid APIs on Mainnet

`/paid/mainnet/quantum-audit?address=<wallet>` and `/paid/mainnet/solana-snapshot` sell the same data as [`/paid/quantum-audit` and `/paid/solana-snapshot`](#hosted-api) for real money. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

The 402 offers SOL, and USDC only while the receiving wallet can take it. Every offer has [`extra.submit: "server"`](#when-the-seller-sends-the-transfer) and an [order](#orders). The buyer needs no RPC server. The audited address is in the paid URL, so the authorization and the receipt name it. The query may hold nothing else.

For a new payment, in this order:

1. The authorization and the signed transaction are checked against the order, exactly as for a checkout.
2. Mainnet is asked whether the transaction is there already, and simulates it. A wallet that can't pay is refused here.
3. The data is made. If that fails, the transfer isn't sent.
4. The payment and its data are written down in one step.
5. The transfer is sent. Once it is finalized, the receipt is signed and the answer has the data.

A refusal with `charged: false` is final. Before that answer, the payment is written down as refused, and a refused payment is never sent. Sign a new one. If another request got there first, the answer is `"unknown"`. The prices are 0.0002 SOL or 0.02 USDC for the audit, and 0.0001 SOL or 0.01 USDC for the snapshot. New payments are counted in the shared store: 20 in a minute for each visitor once the signatures are right, and 120 in total once the simulation shows that the wallet can pay. A priority fee above 0.001 SOL is refused. If the test network can't be read, the snapshot is still sold: its `edgenet` is null and `note` says why.

**If the answer is lost, send the identical request again.** It gives the same data and receipt, with `repeated: true`, for a year. If the server stopped halfway, any later request finishes the payment from the record. The same signed transaction may be broadcast again if Mainnet doesn't show it, and it can land only once. The data is given only for the authorization that the transaction names, and only at its own URL.

`GET` with `?status` answers `{ "available": true, "assets": ["SOL"] }`, or `{ "available": false }`. Each asset is offered only if the recipient can receive it, which is checked for each by itself. Payments also need lasting receipt keys, a Mainnet RPC server that is healthy and on Mainnet, and a shared store that answers. Otherwise there are no terms, only a 503 with `mainnet_payments_unavailable`. A payment that was sent can be claimed in either asset, whatever is offered later. The recipient is `PQ402_AGENT_PAY_TO`, which has no default.

## PQ402 Pay

From 0.7.0. Payment links and checkouts for sellers, on the parts above. The site calls them [Checkout Links](https://pq402.com/pay). The money goes from the payer to the seller's wallets in one transaction. PQ402 never holds it, takes no protocol fee in beta and can't refund it.

A **link** (`pl_…`) can be paid any number of times. A **session** (`cs_…`) is for one order and expires. Both have a page, `https://pq402.com/pay/<id>`, and an endpoint that answers HTTP 402, `https://pq402.com/api/v1/pay/<id>`. Receipts are public and permanent at `/receipt/<receipt ID>`.

### Pay a checkout

1. `POST /pay/<id>` with `{ "promoCode"?, "customer"?, "credit"?, "kemPublicKey"? }`. The answer is 402 with one offer, for exactly this order: `extra.order`, `extra.orderDigest`, `extra.recentBlockhash` and `extra.lastValidBlockHeight`. With customer details or a promo code, `extra.customerSalt` opens the commitment. It is left out when the session has an `orderId`, which it would let others guess. The server computes every amount, so a client never sends a price.
2. Check the order, build the payment and sign it.
3. `POST /pay/<id>` with `{ "orderDigest", "paymentPayload" }`. PQ402 checks the payment, writes it down, sends it, waits and answers 200 with `{ ok, id, order, receipt, repeated }`, and `customerSalt` and `redirectUrl` if there are any.

**If the answer is lost, send the identical request again.** It gives the same receipt, never a second charge. An order can be paid for 15 minutes after it was priced. Once an order with a discount is paid, another wallet has to ask for terms of its own. If its transfer has landed anyway, it is a `duplicate`. A session waits for one payment at a time, and takes another only once the first can no longer land. If two payments for one order land anyway, both get a receipt, and the seller sees `duplicate: true` on the second and should send it back.

A plain `GET`, as other x402 clients send it, works if the checkout needs no customer details, review, credit or key.

### Instant access

From 0.8.0. A checkout can hold a secret for its buyer: `fulfillment: { kind, value, label? }`. `url` and `invite` are HTTPS addresses, `license` is one line and `text` can have several. Anyone sees `kind` and `label`. The value is released only once the payment has settled, and only encrypted to a key that the buyer made before paying. The payment, the receipt and its ID are public, so none of them is enough.

1. The buyer makes an [ML-KEM-768](#encrypted-responses) key pair and sends the public key as `kemPublicKey` when asking for the terms. Without it, the answer is `fulfillment_key_required`, before any payment. `extra.fulfillment` of the terms says `{ kind, label, requires: "kemPublicKey" }`.
2. The order names the key and the value:

   ```text
   fulfillmentKey        = SHA-256("pq402-checkout-fulfillment-key-v1" || 0x00 || the 1,184 bytes of the public key), in hex
   fulfillmentCommitment = SHA-256("pq402-checkout-fulfillment-v1" || 0x00 || canonical_json(document)), in hex
   document              = { v: 1, kind, label, value, salt }
   ```

   `salt` is 32 random bytes in hex, so nobody can guess a short value. **The buyer checks that `fulfillmentKey` is their own before signing.** Otherwise a server in between could have the buyer pay for what it gets.
3. The payment is tied to that order. On Mainnet, the ML-DSA-65 authorization names the order's digest, and the transfer names the authorization. An Edgenet transaction names no order, so the paying wallet signs one more message, sent as `fulfillmentClaim` next to `orderDigest`, in base64:

   ```text
   ML-DSA-44, context "pq402-fulfillment-claim", over
   "pq402-checkout-fulfillment-claim-v1" || 0x00 || canonical_json({ orderDigest, transaction })
   ```

   Whoever gets hold of the signed transaction first can't put another key to it. PQ402 checks the claim with the key that signed the transaction, before it co-signs or sends anything.
4. The paid answer has `fulfillment`, an [encrypted response](#encrypted-responses) bound to the receipt. Its content is the document, with spaces after it up to a multiple of 1,024 bytes. `GET /pay/receipts/<receipt ID>/fulfillment` returns the same envelope again. The buyer verifies the receipt, decrypts, and compares the commitment.

A QR code delivers to the key of the page that showed it, not to the phone. A second payment that moved money gets its own envelope.

PQ402 stores the value under AES-256-GCM. The key is in the server's environment, not in the store, and the ciphertext is bound to the checkout and the kind. Nobody can read a value back through the API. With the merchant token, `POST /pay/links/<id>` or `/checkout/sessions/<id>` with `{ fulfillment }` replaces it, or removes it with null. Whoever has paid keeps what they bought, and so does an order that was priced up to 15 minutes before. It can't be added to a checkout that was made without it.

**The key is the only way in.** If the buyer loses it, only the seller can help.

### Merchant accounts

There is no sign-up. The first link or session makes an account and returns its `merchantToken`: `pqm_` and 43 characters, shown once and stored only as a hash. Send it as `Authorization: Bearer`, never in an address. It reads the account's payments, pauses links and sends webhooks. It can't change where money goes: apart from a link's status and what a purchase unlocks, nothing about a checkout can be changed after it was made.

`Idempotency-Key` needs a token: for 24 hours, the same key and body give the same session. An `orderId` can be paid once for each account. A new session replaces an open one for the same order, and is refused while a payment is on its way.

Without a token, `GET /pay/dashboard?wallet=<address>` shows what is public anyway: links that pay the wallet, without invoices, and its settled payments. Anyone can create a link that pays any wallet, so being listed there proves nothing.

### Agent credits

Mode `agent-credits` sells prepaid credit for the seller's own API, on Edgenet. The first terms have no order, only `extra.credit: { facilitator, cap, lifetimeSeconds }`. The buyer signs the payment, and then a [session open](#session-messages) with these values, a new ML-DSA-65 key and the payment's transaction ID as `depositTransaction`. Sent as `credit`, it gives the final terms, whose order names the session in `creditSessionId`. Keep the signed transaction and send it with those.

The seller gets the signed open in the webhook and the dashboard. Its server accepts vouchers with `newSessionLedger`, `verifySessionVoucher` and `applySessionVoucher`. The money is already the seller's, so **the seller honors the credit**. PQ402 neither holds nor refunds it. The [hosted sessions](#sessions) are something else.

### QR codes

Mainnet only, and not with a required review. The authorization can't have a `transactionDigest`, because it is signed before the phone's wallet is known. A plain transfer link can't carry a split or an authorization, so the code is a Solana Pay transaction request.

1. The page asks for the terms and signs the authorization with its own ML-DSA-65 key.
2. `POST /pay/<id>/qr` with `{ orderDigest, authorization }` returns `{ attemptId, url, expiresAt }`. The code holds `url` and is good for up to 10 minutes.
3. The phone's wallet gets `{ label, icon }`, posts `{ account }` and gets the transaction: the ordinary [bridge transaction](#the-transaction), with a read-only reference address on the first transfer. One wallet at a time gets one.
4. The wallet signs it with Ed25519 and sends it to Mainnet itself.
5. `GET /pay/qr/<attemptId>/status` finds it by the reference, checks it and settles it. `state` is `waiting`, `processing`, `paid`, `expired` or `failed`.

### Webhook events

Each settled payment is sent to the checkout's `webhookUrl`, as a [signed webhook](#signed-webhooks) with the key that signs receipts:

```json
{
  "id": "evt_…",
  "eventId": "evt_…",
  "type": "payment.settled",
  "createdAt": "2026-12-26T12:00:00.000Z",
  "timestamp": "2026-12-26T12:00:00.000Z",
  "checkoutId": "cs_…",
  "network": "solana-edgenet-pq",
  "txId": "…",
  "amount": "2000000",
  "asset": "SOL",
  "payer": "…",
  "recipient": "…",
  "receipt": { "…": "the signed receipt" },
  "data": {
    "checkoutId": "cs_…",
    "orderId": "your own order, or null",
    "duplicate": false,
    "customer": { "email": "buyer@example.com", "salt": "…" },
    "order": { "…": "the order" },
    "receipt": { "…": "the signed receipt" },
    "credit": null
  }
}
```

The fields outside `data`, apart from `id`, `type` and `createdAt`, are new in 0.9.0 and repeat what `data` and the receipt say. `amount` is the total in the smallest unit. A split payment also has `splits`, and `recipient` is then the first of them. `qavviVerdict` is there only if the receipt has one: it is [what the payer's client reported](#what-the-review-said).

A test event has the type `webhook.test`, and no payment fields.

- **Match `checkoutId` with a checkout that you created.** Anyone can create a checkout with your URL, any `orderId` and a price of their own, and PQ402 signs that event too.
- **Deliver once.** The event can be sent again, always with the same `id`.
- **Answer with a 2xx status within 5 seconds.** There is one automatic attempt, and then `POST /pay/webhooks/retry` or the dashboard. A failed webhook doesn't undo a payment.
- **Only public servers.** HTTPS on port 443, no credentials in the address, and no redirects. The name is resolved once, every address it has must be public, and the connection goes to the one that was checked.

### The dialog on a seller's site

`embed.js` and `@pq402xyz/sdk/react` show `/pay/<id>?embed=1` in a frame. A strict Content Security Policy needs `frame-src https://pq402.com`, and `script-src https://pq402.com` for `embed.js`. Every other page of pq402.com refuses to be framed by another site. The frame says `ready`, the site answers `hello`, and then the frame sends `busy`, `success` and `close` to that origin only. `onSuccess` is for the interface only: whoever uses the browser can call it. Deliver when your server has the signed webhook or has verified the receipt.

## Errors

A paywall answers 402 with the reason in `error`. The hosted API answers 400.

### From settle

| Code | Meaning |
|---|---|
| `transaction_replayed` | Already used, or refused by [`/sessions/open`](#when-an-answer-is-lost) in the last five minutes. Sign a new payment, unless an earlier answer was lost or a Mainnet transfer has moved the money: then [get the receipt](#when-a-receipt-is-lost) |
| `payment_store_unavailable` | The replay store failed. The facilitator sent nothing. Send the same payment again. It can still be marked as used, if the claim was made late or couldn't be read back, and then its repeat gets `transaction_replayed`. On Edgenet, sign a new one then. On Mainnet the money has moved, so don't pay again: [get the receipt](#when-a-receipt-is-lost) or contact the seller |
| `settlement_failed` | Refused by the chain, or not confirmed. It may still land, so look up the transaction ID before paying again |

`settlement_failed` covers cases that the code doesn't tell apart:

- **Nothing was sent.** The facilitator couldn't look the payment up or fund itself, or the RPC server refused the transaction in its check before sending (JSON-RPC error -32002). The facilitator then frees the payment, so the seller can still settle the same one until its blockhash expires.
- **It may have been sent.** Any other error while sending, or no confirmation in time. The payment stays marked as used.
- **It failed on the chain.** The facilitator stops at the first error it sees, which may not be confirmed yet. Once the failure is confirmed, no money moved, and [receipt recovery](#from-receipt-recovery) answers `transaction_failed` if the facilitator keeps records.

`errorMessage` has the reason as text for people, and can change. A paywall's 402 has only the code, and the transaction ID in `X-PQ402-TRANSACTION`, so a buyer can't tell these cases apart and shouldn't pay again before looking the transaction up. Common causes are too little test SOL in the paying wallet, and a recipient that has never held SOL and would get less than Edgenet's rent minimum, 890,880 lamports.

For a [standard x402 payment](#standard-x402-payments), `settle` can also answer:

| Code | Meaning |
|---|---|
| `duplicate_settlement` | This payment was already settled, or it was sent and the request names other terms |
| `settlement_pending` | The payment was sent and isn't confirmed yet, or another request is checking it right now, and then `transaction` is empty. Send the same payment again to get the result, and don't make a new one |
| `invalid_exact_svm_transaction_simulation_failed` | The transaction would fail, so it wasn't sent. The usual reasons are too little money or an old blockhash |
| `invalid_exact_svm_transaction_failed` | The transaction failed on the chain, or expired before it got there, so no money moved. `transaction` names it |
| `solana_unavailable` | The facilitator's Solana RPC server gave no usable answer. This request sent nothing. Send the same payment again |
| `fee_budget_exhausted` | The facilitator has used up its budget for network fees for now. This request sent nothing |
| `rate_limited` | Too many payments for now: in all, or for this seller. This request sent nothing, but an earlier one may have |
| `other_payments_open` | Other payments by this wallet from this token account are on their way, and its balance doesn't cover this one too, a guard of a wallet checks the balance, or there are 100 already. This payment was never sent. Send the same one again shortly |
| `unexpected_settle_error` | An error of the facilitator that has no code of its own. It doesn't say whether the payment was sent. Send the same payment again |

### From receipt recovery

`/settle/recover` answers with these in `errorReason`, or with a code from [verify](#from-verify). Only `transaction_failed` says that a payment didn't go through.

| Code | Status | Meaning |
|---|---|---|
| `receipt_not_found` | 404 | No settlement with exactly these terms is on record. It was never settled here, its record has expired, or a term is different |
| `settlement_unknown` | 503 | The payment was taken, but the chain can't say yet whether it went through. Ask again later. Don't pay again |
| `receipt_unreadable` | 410 | The payment was settled, but the facilitator's receipt key can't open the saved receipt, for example after a key change. Asking again doesn't help. Look the transaction up, and don't pay again |
| `payment_store_unavailable` | 503 | The records can't be read right now. Ask again later |
| `transaction_failed` | 400 | The transaction failed on the chain, so no money moved. You can sign a new payment |
| `body_too_large` | 413 | Hosted API only: the body is over 65,536 bytes |
| `recovery_unavailable` | None | The facilitator's store keeps no records. pq402.com's does |

### From verify

| Code | Meaning |
|---|---|
| `invalid_payload` | Malformed or inconsistent request, such as an `amount` that isn't a string, unless a Mainnet transfer was already sent. `invalidMessage` says why |
| `invalid_json` | The hosted API couldn't read the body |
| `body_too_large` | Hosted API only: the body is over 131,072 bytes. Status 413 |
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
| `unexpected_transaction_contents` | Anything beyond the agreed transfers, or in Bridge Mode a second PQ402 memo |
| `split_mismatch` | A [split](#payments-to-several-recipients) that doesn't pay every recipient exactly its share |
| `order_mismatch` | A bridge authorization for another [order](#orders), or for none |
| `bridge_transfer_unconfirmed` | A valid authorization, but no Mainnet transaction, or this facilitator doesn't check them |
| `pay_to_mismatch`, `asset_mismatch` | A bridge authorization for other terms, or a `payTo` that Mainnet can't spend from |
| `resource_mismatch` | A bridge authorization for another URL, or it names none |
| `qavvi_verdict_mismatch` | The authorization's [`qavviVerdict`](#what-the-review-said) doesn't fit the payment, or the transaction has anything but the reviewed instructions |
| `transaction_digest_mismatch` | The transaction isn't, byte for byte, the one that the authorization names with [`transactionDigest`](#the-digest-of-the-exact-transaction) |
| `transaction_not_finalized` | Mainnet hasn't finalized the transaction, or doesn't know it. Send the same payment again shortly |
| `transaction_failed` | The Mainnet transaction failed, so no money moved |
| `authorization_not_in_transaction` | The transaction's memo doesn't name this authorization |
| `missing_mainnet_transfer` | No direct transfer of this asset to the seller |
| `transaction_too_old` | The Mainnet transaction landed more than 24 hours ago |
| `mainnet_unavailable` | Mainnet can't be checked now. The payment is still good, so send it again later. A paywall also answers 503 with this, instead of asking for money |
| `rate_limited` | Too many requests to the hosted API. The payment is still good |
| `invalid_authorization`, `network_mismatch`, `payer_key_mismatch`, `authorization_expired`, `invalid_signature`, `hash_mismatch` | An invalid bridge authorization |

`verifyDeliveryReceipt` returns `invalid_receipt` for a malformed receipt, or `facilitator_key_mismatch`, `invalid_receipt_signature` or `receipt_hash_mismatch`. `checkSignedBridgeTransaction` uses codes from this table, and `invalid_transfer_signature` if the wallet's Ed25519 signature is wrong.

### From sessions

| Code | Meaning |
|---|---|
| `invalid_json`, `invalid_request`, `body_too_large` | The body can't be read, has an unknown field or is too long |
| `invalid_cap`, `invalid_expiry` | Outside the [limits](#limits-and-prices) |
| `invalid_open`, `invalid_payment`, `invalid_voucher`, `invalid_close` | A missing or malformed message |
| `invalid_kem_public_key` | `kemPublicKey` isn't an ML-KEM-768 public key in base64 |
| `invalid_deposit` | The payment fails [verify](#from-verify). `reason` says why |
| `deposit_mismatch` | The open request names another deposit or amount |
| `deposit_not_settled`, `deposit_expired`, `deposit_failed` | The wallet can't pay the deposit, its blockhash is too old, or it failed on-chain. Nothing was paid |
| `deposit_already_used` | It paid for something else, belongs to another session, was sent outside this one, or settled more than a day ago without its session being stored |
| `deposit_unconfirmed` | Not confirmed yet, or not sent. [Send the identical request again](#when-an-answer-is-lost) |
| `network_mismatch`, `facilitator_mismatch`, `session_mismatch`, `endpoint_mismatch`, `request_mismatch` | Signed for something else |
| `invalid_signature` | Not signed by this session's key |
| `unknown_endpoint`, `invalid_input` | No such endpoint, or a wrong input for it |
| `session_not_found` | No such session, or it is no longer kept |
| `session_closed`, `session_expired` | It makes no more calls. An expired one can still be closed |
| `cap_exceeded` | The voucher claims more than the deposit |
| `voucher_replayed`, `nonce_not_increasing`, `amount_not_increasing`, `amount_mismatch` | The voucher isn't [next in line](#which-vouchers-are-accepted) |
| `resource_unavailable` | The lookup failed. The voucher wasn't used |
| `refund_blocked` | The payer's account needs more SOL first. See [refunds](#refunds) |
| `refund_pending` | The session is closed, and its refund isn't confirmed. Send the identical request again |
| `session_busy`, `session_store_unavailable`, `edgenet_unavailable`, `service_unavailable` | Send the identical request again |
| `rate_limited` | Too many requests. This one cost nothing |

`verifySessionStatement` returns `invalid_statement`, `facilitator_key_mismatch` or `invalid_signature`. `SessionError` also uses `outcome_unknown`, `invalid_answer`, `not_open` and `already_open`.

### From PQ402 Pay

Refusals have the form `{ "ok": false, "error", "message", "charged" }`. `charged` is `false` if the request certainly cost nothing. If it is `"unknown"`, send the identical request again: it can't pay twice.

A buyer can send a Mainnet transfer without PQ402, so a wrong request says nothing about the money. For a Mainnet checkout, a refused payment gets `false` only after Mainnet was asked and the transfer isn't there or failed. It is `"unknown"` if the transfer is on Mainnet, if the buyer sent it and it isn't visible yet, if Mainnet doesn't answer, or if the payment can't be read.

| Code | Meaning |
|---|---|
| `invalid_<field>` such as `invalid_status` and `invalid_idempotency_key`, `unknown_field`, `invalid_json`, `body_too_large` | The request is malformed or breaks a rule. `message` says which |
| `usdc_account_missing`, `share_too_small` | A recipient that couldn't be paid: it has no USDC account, or its share is below what a new account needs |
| `merchant_token_required`, `invalid_merchant_token` | The token is missing, malformed or unknown |
| `checkout_not_found`, `receipt_not_found`, `payment_not_found`, `qr_not_found` | No such thing, or it belongs to another account |
| `creation_limit`, `order_limit`, `too_many_links`, `rate_limited` | Too many checkouts, priced orders, links or requests |
| `idempotency_key_reused` | The key was used for another request |
| `link_paused`, `checkout_expired`, `checkout_replaced` | The checkout can't be paid any more |
| `order_already_paid`, `order_processing`, `payment_processing` | The order is paid, or another payment for it is on its way |
| `promo_code_invalid`, `customer_required`, `credit_required`, `fulfillment_key_required` | What the order still needs |
| `invalid_fulfillment_claim` | Edgenet: the paying wallet didn't sign that this payment is for this order. Nothing was paid |
| `fulfillment_not_configured`, `fulfillment_not_found` | The checkout has no instant access to replace, or no such payment unlocked anything |
| `fulfillment_unavailable` | This server has no key to store instant access with, or can't open it now. Nothing is sold then, and what was paid for is kept for later |
| `order_digest_required`, `order_expired` | Ask for the terms first, then pay with their `orderDigest` within 15 minutes |
| `qavvi_review_required` | The authorization names no review |
| `transaction_digest_required` | The seller requires a review, and the authorization names no `transactionDigest`. SDK 0.7.0 doesn't send one, so it gets this before anything is sent. Update to 0.8.0 |
| `invalid_credit`, `credit_mismatch` | The signed session doesn't fit this checkout, or is for another payment |
| `network_mismatch`, `amount_mismatch`, `transaction_mismatch`, `payer_is_recipient`, `invalid_transfer_signature` | The payment isn't the one in the terms. The codes from [verify](#from-verify) apply too |
| `payment_already_used` | It paid for something else, here or at `/settle` |
| `invalid_address` | The address in the URL isn't a Solana address in base58 |
| `address_required` | [Paid APIs on Mainnet](#paid-apis-on-mainnet): the URL names no wallet to audit |
| `mainnet_payments_unavailable` | Real payments aren't offered here now. Nothing was asked for |
| `lookup_busy` | The data can't be read now, so the payment wasn't sent. Sign a new one |
| `payment_refused` | This payment was refused before, for a reason that the first answer gave, and was never sent. Sign a new one |
| `priority_fee_too_high` | The transaction's priority fee is above 0.001 SOL or can't be read. It wasn't sent |
| `result_expired` | Paid and delivered more than a year ago. The answer still has the receipt |
| `payment_expired`, `blockhash_not_found` | It didn't land and no longer can. Sign a new one |
| `insufficient_funds`, `transaction_refused` | The network refused the transfer |
| `transaction_not_finalized` | Sent, but not final yet. Send the identical request again |
| `qr_not_available`, `authorization_expires_soon`, `qr_in_use`, `qr_limit`, `qr_expired` | The QR code can't be made or used. It needs Mainnet, no required review, and an authorization that is good for long enough |
| `webhook_not_configured` | The checkout has no webhook |
| `pay_store_unavailable`, `edgenet_unavailable`, `mainnet_unavailable`, `checkout_busy`, `service_unavailable` | Send the identical request again |

A webhook delivery has one of these in `problem`, or `null`:

- **The address is refused:** `url_malformed`, `url_too_long`, `url_not_https`, `url_has_port`, `url_has_credentials`, `url_host_not_public`, `host_not_public`.
- **It didn't arrive, or not with a 2xx answer:** `host_not_found`, `timeout`, `connection_failed`, `certificate_invalid`, `redirect_not_followed`, `http_status`.

In the SDK, `CheckoutError` has these codes, and also `invalid_answer`, `invalid_receipt`, `not_paid` and `outcome_unknown`. `verifyCheckoutReceipt` returns `invalid_order`, `order_mismatch` or `payment_mismatch`, besides the reasons of `verifyDeliveryReceipt`. `unlockFulfillment` returns these too, and `no_fulfillment`, `wrong_unlock_key`, `invalid_envelope`, `decryption_failed` or `fulfillment_mismatch`, which means that the value isn't the one in the order.

### From encrypted responses

The hosted API answers 400 with `invalid_kem_public_key`. In the SDK, `ResponseEncryptionError` has one of these codes: `invalid_kem_seed`, `invalid_kem_public_key`, `invalid_kem_secret_key`, `invalid_receipt_id`, `invalid_body`, `body_too_large` (over 16 MiB), `invalid_envelope`, `receipt_mismatch`, `webcrypto_unavailable`, or `decryption_failed` for a wrong key or changed data.

### From webhooks

`verifySettlementWebhook` returns `body_too_large`, `missing_header`, `invalid_header`, `timestamp_too_old`, `timestamp_in_future`, `invalid_signature`, `duplicate_event`, or `duplicate_check_failed` if `seen` throws. `verifyPQ402Webhook` has the same reasons, and `invalid_body` for a signed body without a valid `eventId`.

### From the drop-in paywalls

| Status and code | Meaning |
|---|---|
| 502 `facilitator_unreachable` | No clear answer from the facilitator, or none in time. The payment may have settled, so look it up before paying again. If it was `/settle`, or `/verify` on Mainnet, `X-PQ402-TRANSACTION` has the buyer's transaction |
| 500 `handler_failed` | Your handler threw after the payment settled. `/next` answers with this, and so do `nextPaywall`, `withPq402Paywall` and `createPaywall` for a [standard x402 payment](#standard-x402-payments). Hono and Express send their own error page. With `/next`, Hono and Express, `X-PQ402-RECEIPT` has the receipt of a PQ402 payment. A standard payment has none, and its transaction is in `PAYMENT-RESPONSE` |
| 500 `payment_body_unreadable` | Hono and Express: something read the body before the paywall, so it read no payment. A Mainnet buyer may have paid already, and should contact the seller and not pay again |
| 413 `payment_too_large` | Express only: the body is over 102,400 bytes, so the paywall read no payment. A Mainnet buyer who has already paid should contact the seller and not pay again |
| 400 `invalid_request` | Express only: the address or method is invalid |
| 414 `url_too_long` | Every paywall: the [URL](#how-long-a-paid-url-can-be) is over 2,048 characters. The paywall showed no price and read no payment |

A paywall waits up to 90 seconds for each answer from a remote facilitator. Unless `/verify` says `isValid: true`, nothing is settled. `/settle` has to say `success: true`, or `success: false` with an `errorReason`. After anything else, the result is unknown. In Bridge Mode the buyer has usually paid before `/verify`, so there it has to say `isValid: true`, or `isValid: false` with an `invalidReason`, and anything else is unknown too. Then the handler doesn't run, and the paywall doesn't ask again.

Every paywall works out the transaction ID from the payment that the buyer sent: the BLAKE3 message ID on Edgenet, or the Mainnet signature in the payload. If the facilitator's `/settle` answer names another transaction, the handler doesn't run, and the answer is 502 `receipt_not_verified`, with the buyer's transaction in `X-PQ402-TRANSACTION`. If the payment holds no ID, the header has the one that the facilitator named, if it is in one of these forms. An answer without an ID or with one in another form, and a payment without one, are refused only by `withPQ402` and `pq402Middleware`: on Edgenet, such a payment gets 402 `invalid_payload` before it is settled. In Bridge Mode it is refused only after `/settle`, so a facilitator that sends the transfer itself may already have moved the money.

`withPQ402` and `pq402Middleware` can also answer with these. The first is before anyone pays, and the next three before the payment is settled:

| Status and code | Meaning |
|---|---|
| 502 `facilitator_key_mismatch` | The facilitator names another receipt key than the one that the server expects. This request took no payment |
| 403 `qavvi_review_required` | `requireQavvi` is on, and the authorization names no review or no verdict |
| 403 `transaction_digest_required` | `requireQavvi` is on, and the authorization names no `transactionDigest` |
| 403 `qavvi_verdict_mismatch` | The verdict doesn't fit this payment |
| 502 `receipt_not_verified` | The facilitator took the payment, but its answer doesn't prove it: the receipt fails a check, or it or `settle.transaction` names another transaction than the buyer's. Don't pay again. Look up the transaction |

On Mainnet the buyer has already sent the transfer when a server answers 403. Terms with `requireQavvi` therefore have `extra.submit: "client-reviewed"`, which the SDK's client from 0.7.0 refuses before it signs, unless it has the review. A client that ignores it can still lose the money to the seller.

### From access by receipt

`requireReceipt` answers with `{ error, message }`, and `reason` for `receipt_not_accepted`:

| Status and code | Meaning |
|---|---|
| 401 `receipt_required`, `proof_required` | The receipt or the proof is missing |
| 401 `invalid_receipt` | The receipt can't be read |
| 401 `invalid_proof` | The proof can't be read, or isn't for this method, URL and receipt |
| 401 `proof_expired`, `proof_replayed` | Make a new proof for each request |
| 403 `receipt_not_accepted` | `reason` says what doesn't match |
| 403 `not_the_payer` | Another key than the payer's signed the proof |
| 403 `payer_not_provable` | The receipt names no key that could prove who paid |
| 400 `invalid_request` | The path isn't in its normalized form |
| 503 `nonce_store_unavailable` | The nonce couldn't be recorded |
| 431, without JSON | The HTTP server refused the headers as too large before `requireReceipt` ran. A Bridge receipt and its proof take about 13 to 15 KB, and 2.7 bytes more for each character of the paid URL. Node.js accepts 16 KB unless it is started with `--max-http-header-size=32768` |

`verifyReceipt` gives the reasons of `verifyDeliveryReceipt` and `verifyCheckoutReceipt`, and also `receipt_too_large`, `network_mismatch`, `asset_mismatch`, `pay_to_mismatch`, `insufficient_amount`, `amount_mismatch`, `resource_mismatch`, `order_required` (a checkout's ID can be checked only with its order), `checkout_mismatch`, `receipt_too_old` or `receipt_in_future`.

### From the agent tools

`Pq402AgentError` and the tool's result use these codes. `paid` says whether money moved.

- **Refused before anything was signed:** `invalid_arguments`, `invalid_url`, `origin_not_allowed`, `method_not_allowed`, `body_not_supported`, `redirect_refused`, `unsupported_terms`, `checkout_needs_more`, `mainnet_not_enabled`, `over_call_limit`, `review_failed`.
- **Refused before anything was sent:** `over_budget`. On Edgenet and the local simulator, the payment has been signed on your computer by then, but the seller never gets it. On Mainnet, the ML-DSA-65 authorization has been signed, but the wallet hasn't signed the transfer. With `mainnet.review`, versions from 0.12.0 check the budget before the review, so nothing has been signed and the reviewer never gets the terms.
- **Refused by a spending policy, from 0.11.0:** `over_day_limit`, `over_seller_limit`, `policy_stopped`, `policy_frozen`, `policy_expired`, `policy_unavailable`. Nothing was sent. The policy checks the price before the wallet signs, and checks for a stop, a freeze and the end date again right before the payment is sent, so it can also refuse one that was signed. With a policy, `over_budget` comes before the wallet signs on every network.
- **Failed without a payment:** `request_failed`, `payment_not_made`.
- **After a payment was sent:** `payment_outcome_unknown`, which still counts against the budget, and `paid_without_answer`.

### From a review check

`verifyQavviReviewBinding` returns `invalid_evidence`, `invalid_authorization`, `invalid_receipt`, `authorization_mismatch`, `no_review_digest`, `review_digest_mismatch`, `review_challenge_mismatch`, `no_transaction_digest` if the authorization, the receipt or both leave out what is compared, `transaction_digest_mismatch`, or `verdict_mismatch` if the `qavviVerdict` isn't what the evidence says or doesn't fit the payment.

`checkQavviVerdict`, which needs no evidence, returns `null` or one of `invalid_verdict`, `no_review_digest`, `no_transaction_digest`, `transaction_digest_mismatch` and `policy_mismatch`.

`createQavviEdgenetGuard` throws a `QavviPolicyError` with the code `qavvi_policy_refused` and the policy's own `reason`, before anything is signed.

### From batch checks

`/check/batch` answers `invalid_json`, `addresses_required`, `too_many_addresses` with `max` and `received`, `invalid_addresses` with their `positions`, or 413 `body_too_large`.

## Hosted API

Base URL: `https://pq402.com/api/v1`. No key is needed. The [OpenAPI description](../spec/openapi.yaml), also served as [JSON](https://pq402.com/openapi.json), has every field and answer. Limits apply to each IP address, on each server. A 429 response says when to retry.

| Endpoint | Purpose | Requests a minute |
|---|---|---:|
| `GET /status` | Health, facilitator key and balance, receipt key, replay protection. Cached for 10 seconds | 60 |
| `GET /supported` | Accepted schemes, networks and signers | No set limit |
| `POST /verify` | Checks a payment without taking it | 60, and 120 Bridge Mode checks for everyone together |
| `POST /settle` | Settles a payment and returns a receipt | 30, and part of the same 120 |
| `POST /settle/recover` | Returns the [receipt of a settled payment](#when-a-receipt-is-lost) again. Settles nothing | 30, and 60 Bridge Mode requests with a valid authorization for everyone together |
| `POST /pay/links`, `/checkout/sessions` | A [payment link or checkout](#pq402-pay) | 60. In an hour also 600 for each visitor, 600 for each account, 20 new accounts for each visitor and 5,000 in total |
| `GET /pay/links/<id>`, `/checkout/sessions/<id>` | The public part of a checkout | 120, for everything of PQ402 Pay that is read |
| `POST /pay/links/<id>`, `/checkout/sessions/<id>` | Pauses or resumes a link, or replaces what a checkout unlocks, with the merchant token | Shared with reading |
| `GET`, `POST /pay/<id>` | The terms of a checkout, and its payment | 60, together with QR codes, and 600 Mainnet requests for everyone together. In an hour also 200 orders with a promo code, customer details or a key, together with QR codes |
| `POST /pay/<id>/qr` | A QR code for a phone wallet | Shared with `/pay/<id>` |
| `GET`, `POST /pay/qr/<attempt>`, `GET /pay/qr/<attempt>/status` | What the phone wallet asks for, and whether it paid | Shared with reading |
| `GET /pay/receipts/<id>` | A public receipt with its order | Shared with reading |
| `GET /pay/receipts/<id>/fulfillment` | What a payment unlocked, encrypted to its buyer | Shared with reading |
| `GET /pay/dashboard` | An account's links, sessions and payments, or a wallet's public ones | Shared with reading |
| `POST /pay/webhooks/test`, `/pay/webhooks/retry` | Sends a test event, or an event again | 30 |
| `GET /feed` | The last 25 settlements: public transaction ID, network, asset, size and time | 60 |
| `GET /discovery/resources` | The paid resources on pq402.com, in the format of x402 v2's discovery API | No set limit |
| `GET`, `POST /demo/protected` | A resource that costs 1,000 lamports | 60 |
| `POST /demo/faucet` | Edgenet test SOL: `{ "address": "…", "lamports": 1000000000 }` | 10 |
| `POST /paid/quantum-audit` | A Mainnet address's exposure, for 2,000,000 lamports: `{ "paymentPayload": …, "address": "…" }` | 30 for all three paid APIs |
| `POST /paid/txv2-inspect` | Sizes and signature checks, for 1,000,000 lamports: `{ "paymentPayload": …, "transaction": "…" }` | Shared, as above |
| `POST /paid/solana-snapshot` | Mainnet's slot, epoch and priority fees, and Edgenet's health, for 1,000,000 lamports | Shared, as above |
| `GET`, `POST /paid/mainnet/quantum-audit?address=…` | The same audit [for real money](#paid-apis-on-mainnet), 0.0002 SOL. `GET` with `?status` says whether it is offered | 60, together with the next one, and 20 new payments for all servers together. `?status`: shared with reading |
| `GET`, `POST /paid/mainnet/solana-snapshot` | The same snapshot for real money, 0.0001 SOL | Shared, as above |
| `POST /agent-policy/execute` | A payment under an owner-signed spending limit | 30 |
| `GET`, `POST /agent/chat` | The chat on [/agent](https://pq402.com/agent), only for this site's own pages. It never takes a payment. `GET` says whether a model is set up and whether the day's budget for it is spent | 30, and 30 messages an hour |
| `POST /sessions/open`, `/sessions/call`, `/sessions/close` | A [prepaid session](#sessions) on Edgenet | 20, 300 and 20 |
| `POST /mcp` | The session endpoints as [paid MCP tools](#paid-mcp-tools) | 300. Asking for terms: 20, shared with `/sessions/open` |
| `POST /mcp/check` | [Free checks](#free-mcp-checks) of a wallet or a receipt, as MCP tools | 120. Wallet checks also share the limits of `/check` |
| `POST /check/batch` | Exposure and grades for up to 25 Mainnet addresses: `{ "addresses": […] }` | 5 full batches, shared with `/check` |
| `POST /check` | Whether a Mainnet address exposes its Ed25519 key: `{ "address": "…", "history": true }` | 20, and 120 for all visitors together |
| `GET /treasury` | The SOL balances of PQ402's public treasury and reserve wallets, or `not_set` | No set limit |
| `GET /buybacks` | What PQ402's public buyback reserve received, bought and burned, or `not_set` | No set limit |
| `POST /readiness/scan` | A [readiness scan](READINESS-SCAN.md#on-pq402com) of a public GitHub repository: `{ "repo": "owner/name" }` | 30. New scans: 10 in 10 minutes, and 120 an hour for all visitors together |
| `GET /readiness/badge?repo=owner/name` | An SVG badge with the latest score. It never starts a scan | 60 |

- **`/status`:** one reading serves everyone for 10 seconds, so values can be that old. `modes` lists `solana-mainnet-bridge` only while Mainnet payments can be checked, and pq402.com drops `solana-edgenet-pq` from it once the test network has ended. `replayProtection.store` is `redis` when servers share a store, or `memory` when payments are tracked on one server only. `receiptRecovery` says whether the store keeps records of [receipts](#when-a-receipt-is-lost).
- **`/paid/…`:** the 402 makes the same offer twice. The first names the asset `SOL`; the second uses the address of Solana's native mint, for directories that require an address. Either way the payment is one native SOL transfer. The order is input, payment, work, settlement, so a wrong input or a failed lookup isn't charged. `GET` answers with the price. Two equal payments from one wallet with the same blockhash are the same transaction, so ask for new terms before each call.
- **`/agent-policy/execute`:** the owner signs a delegation certificate with ML-DSA-65: the agent's ML-DSA-44 key, a maximum for each request, a session cap, an expiry and the allowed endpoints. The facilitator checks it against the signed transaction before it co-signs, and counts the session in the shared store. A payment refused for breaking a limit can't be settled on any other route here. The agent's key isn't limited on-chain: a new payment sent to `/settle` without the certificate isn't covered. `mainnet/quantum-audit` and `mainnet/snapshot` read live Mainnet data for a fixed price in test SOL. Before that lookup, the payment is counted in the session and simulated on Edgenet: one that can't settle gets a 402 with `settlement_failed` and `reservationHeld: false`, and one that already settled gets `transaction_replayed`. If the lookup fails, nothing is paid and the amount is given back. The audited address is part of the resource URL, so the receipt names it.
- **`/feed`:** lists every payment with PQ402's own schemes that was settled through this API, on Edgenet and Mainnet, newest first. Standard x402 payments aren't in it. It leaves out the payer, recipient, amount and resource, but the transaction ID is public, so anyone can look those up on the network, apart from the resource. A facilitator you run yourself has no feed. `available` is `false` while the list can't be read; settlement doesn't depend on it.
- **`/check`:** returns a `verdict` of `exposed`, `unused`, `no_key`, `not_wallet` or `unconfirmed`. `chain` holds the balance, account kind and history, or `null` when Mainnet can't be read. An ordinary Solana address is its public key, so a wallet counts as exposed whether or not it has ever signed.
- **`/check/batch`:** a batch counts against the limits of `/check` as `ceil((1 + addresses) / 7)` checks, repeats left out. If Mainnet can't be read, the answer is still 200, with `complete: false`. The addresses aren't cached, stored or logged.
- **`/readiness/scan`:** a static heuristic check of one commit, not an audit. Refusals have `error` and `message`: `invalid_json`, `invalid_repo`, `body_too_large`, `repo_not_found` for a private or missing repository, `repo_too_large`, `nothing_to_scan`, `rate_limited`, `scanner_busy` or `github_unavailable`.
- **Browsers:** every origin may call the API. The payment and receipt headers are listed in `Access-Control-Expose-Headers`, so scripts can read them.

## Compatibility with x402

PQ402 uses x402 version 2 names and shapes: `PaymentRequired`, `accepts`, the `exact` scheme and the three `PAYMENT-*` headers. Its own payments differ in four ways:

- The networks are PQ402's own.
- Payments travel in the body.
- The receipt is an addition.
- The price is [a minimum](#whether-a-payment-may-exceed-the-price) for a payment to one recipient.

A client of standard x402 can't make these payments, because it knows neither TransactionV2 nor the authorization of Bridge Mode. `@x402/svm` 2.35.0 accepts versions 0 and 1. A seller can take its payments too, as follows.

### Standard x402 payments

A paywall can also take payments of x402's own [`exact` scheme on Solana](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_svm.md), which standard x402 clients with an ordinary wallet can make. It is off unless the seller sets it, and it works from 0.12.0. PQ402's own payments don't change.

**A standard payment is an ordinary Ed25519 transfer. It has no ML-DSA authorization and gets no PQ402 receipt.** Nothing about it is post-quantum. `withPQ402` and `pq402Middleware` promise a receipt, so they don't offer it.

**Not tested with real money.** Standard x402 payments have been tested only on an offline Solana chain. No payment with real money or on devnet has been made with this code yet, and it has had no independent audit. Start with small amounts.

The seller adds an offer from `@pq402xyz/sdk/x402`:

```ts
import { nextPaywall, PQ402_API_BASE } from "@pq402xyz/sdk";
import { NETWORK_SOLANA_MAINNET, standardExact } from "@pq402xyz/sdk/x402";

const payTo = "YOUR_MAINNET_WALLET"; // it needs a USDC account already
const x402FacilitatorUrl = "https://facilitator.example"; // your x402 facilitator

const handler = nextPaywall(async () => Response.json({ report: "paid content" }), {
  networks: ["solana-mainnet-bridge"], priceUsdc: 10_000, payTo, facilitatorUrl: PQ402_API_BASE,
  exact: standardExact({ network: NETWORK_SOLANA_MAINNET, amount: 10_000, payTo, facilitatorUrl: x402FacilitatorUrl }),
});

export { handler as GET, handler as POST };
```

It comes last in `accepts`:

```json
{
  "scheme": "exact",
  "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  "amount": "10000",
  "asset": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "payTo": "<the seller's wallet>",
  "maxTimeoutSeconds": 60,
  "extra": { "feePayer": "<from the facilitator's /supported>", "transactionVersions": [0], "paymentFlow": "upfront" }
}
```

- **The network's name tells the two apart.** Standard offers use CAIP-2 names, and PQ402's networks have names of their own.
- **Real and test money stay apart.** Next to PQ402's own offers, a standard Mainnet offer needs `solana-mainnet-bridge`, and a devnet offer needs a test network. With `networks: []`, either works alone. To try it without real money, use `NETWORK_SOLANA_DEVNET` with `networks: []`, a facilitator for devnet, and `exactFetch`. `createPq402Fetch` and `createPq402Tool` pay standard sellers only on Mainnet.
- **The payment travels in the `PAYMENT-SIGNATURE` header**, so the request keeps its method and body. It settles before the handler runs, and the result is in `PAYMENT-RESPONSE`, also after a refusal. For browsers on another origin, CORS has to allow `PAYMENT-SIGNATURE` and `Content-Type` and expose `PAYMENT-REQUIRED` and `PAYMENT-RESPONSE`, on every answer.
- **The facilitator is the seller's choice.** Any that settles the scheme works. pq402.com settles standard payments only if its `/supported` lists the network, and this is off by default. If the facilitator can't be reached or doesn't list the network, the standard offer is left out. An offer that was good in the last 10 minutes stays if the facilitator takes more than 2 seconds to confirm it. Without the offer, the others stay, and the paywall logs nothing. A route with only that offer then answers 503 `facilitator_unreachable`.
- **The reverse isn't true.** If PQ402's facilitator can't be reached or Mainnet can't be checked, a route with `solana-mainnet-bridge` answers 503 `mainnet_unavailable` and makes no offer, not even the standard one. For sales that don't depend on it, use a route with `networks: []`.
- **The standard offer alone:** with `networks: []` and `exact`, a route makes no other offer. Tools that check every network against CAIP-2 refuse a whole 402 that also lists a PQ402 network, so directories may need such a route.

`createExactFacilitator` settles these payments, alone or as the `exact` option of `createFacilitator`. It is off by default, also in the site's own facilitator, whose settings are in [`.env.example`](../.env.example). Whoever runs it pays the network fees, and never holds the money. It checks:

1. The scheme, network, amount, asset and recipient are the same in the payment and in the seller's terms. The asset is on its list, the amount is at least the smallest one for it, and the seller is on its list, if it has one. The buyer isn't the seller.
2. The transaction is version 0, at most 1,232 bytes, without address lookup tables, and has two signers: the fee payer first, then the buyer, whose signature is valid.
3. No instruction names the fee payer, except a guard as described below, and neither its own token account nor the seller's is the source.
4. The instructions are a compute limit, a compute price, one `TransferChecked` and optional memos, in this order. The limit and the price are at most 200,000 units and 50,000 millionths of a lamport by default. Up to six [guards of a wallet](#guards-that-wallets-add) may stand between them. Anything else is refused.
5. The transfer goes from the buyer to the seller's token account, for exactly the price.
6. No memo starts with `pq402:`. Bridge Mode reads such a memo as its own, so one transfer could otherwise count twice. The paywall checks this too, whatever facilitator it uses.
7. The seller's token account exists, and a simulation of the transaction succeeds.

#### Guards that wallets add

Before they sign, Phantom and Solflare can add instructions of the Lighthouse program to a payment. These only read, and make the transaction fail if something isn't as the wallet showed it. x402's spec allows nearly all of them. But one that reads the clock, or an account that others keep changing, can pass the simulation and fail a moment later, and then the fee payer has paid for nothing. So this facilitator reads each guard to its last byte, and accepts only what wallets were seen to use:

| A guard on | May check |
|---|---|
| The buyer's wallet | Its SOL, its owner and the length of its data |
| The token account that pays | Any field of a token account, its owner, and the length and hash of its data |
| The token account of `payTo` | The same, except the amount and the hash, because other payments change them |
| The fee payer | Only that its owner is the System program and that it has no data |

Only the instructions 5, 6, 9 and 10 can do this, each for one account. Another one, or another account, gives `invalid_exact_svm_payload_guard_not_allowed`, and more than six guards give `invalid_exact_svm_payload_guard_count_exceeded`. Both codes are PQ402's own.

**The guard on the fee payer is a deliberate exception.** x402's spec keeps the fee payer out of every instruction. Phantom adds this guard to payments whose fee someone else pays, so without the exception its users couldn't pay. It can't cost the fee payer anything: Lighthouse only reads the account, both facts stay true, and every other instruction that names the fee payer is still refused. Lighthouse gets the fee payer as a writable signer, so this also depends on the program never changing. On Mainnet it has no upgrade authority, read on 2026-12-29, and was last deployed in slot 294179293 on 2024-10-07, so nobody can replace it. The rules were compared with its source, but not whether the deployed program was built from exactly that source. x402 has a [proposal](https://github.com/x402-foundation/x402/pull/4447) to allow it too.

**Where the rules come from:** Lighthouse's source, captured transactions and reports to x402. No payment with them has gone through this code on a real network yet. A wallet that adds other guards is refused, and nothing is sent.

#### How it settles

In short: a payment is checked, then recorded in the store, then sent. It is settled at most once, a refusal is final, and only the chain decides whether a payment that was sent went through. The details follow.

Before the last check it claims the message's hash in its store, so only one of several copies is simulated. The others wait, and can then send the same signed transaction again, which Solana takes only once. Payments that one wallet makes from one token account go on together only if its balance covers all of them, and at most 100 at a time, because they stand in one record. If the balance doesn't even cover this one, it is refused at once. A second wallet that may spend from the account has a record of its own, so that nobody can hold up someone else's payments. Two such payments can go out with money for one, and then one fails and costs its fee. If a [guard](#guards-that-wallets-add) checks what the paying account holds, or a delegate's allowance, each other payment from that account changes that. Then this payment waits until no other is open, and later ones wait for it. After about 5 seconds, a payment that still waits looks up the ten oldest of the others. It stops counting those that landed, failed or can't be sent any more, for example because their server stopped. If the balance still doesn't cover it, the answer is `other_payments_open`, and it was never sent.

**A refusal is final.** A seller answers one like a failed simulation with a new 402, and the buyer pays again. So the old payment must never be sent after that, even if the refusal had a passing reason, such as an RPC server that didn't know the blockhash yet. The refusal takes the place of the claim in the store for an hour, longer than the blockhash can last. `settle` and `verify` on every server then give the same refusal, without another look at the chain. While another request is still checking the payment, `verify` waits for up to 25 seconds, and then answers `isValid: false` with `settlement_pending`: ask again. If another request has settled the payment by then, the answer is `duplicate_settlement`. x402's own server answers every failed `verify` with a 402, so a client that got no answer to a payment should look it up before it pays again. It also says so, with `payment_store_unavailable`, while the store takes no records. If it can't be recorded, the answer is `payment_store_unavailable`, and the paywall asks for no new payment. Refusals that don't blame the payment, such as `rate_limited`, `solana_unavailable` or `other_payments_open`, aren't recorded, and the same payment can be sent again. Nor are those that are about the request, such as another `memo` or an unknown payment flow, because anyone can send a payment with other terms. The one exception is a `settle` for another amount, token or seller than the payment was made for. A paywall sends that after a change of its price, and then asks for a new payment.

Then it adds the most that the payment can cost to `feeBudget`, writes a pending record, adds the fee payer's signature and sends the transaction. It sends nothing if the record can't be written. A payment that expires without landing gives its part of the budget back. One that fails on the chain doesn't, because it has cost its fee. Whatever the RPC server answers to that, only the transaction's status on the chain decides. A payment that isn't confirmed in time gives `settlement_pending` with the transaction's signature. The same request can then be sent again, also to another server with the same store or after a crash, and one request gets the success.

Once a payment is on the chain, anyone can see it and send a copy. So until the request that sent it has its answer, only that one can have the success. Its place lasts for `confirmTimeoutMs` and 40 seconds more, by the clocks of both servers. So set the same `confirmTimeoutMs` on all servers that share a store. Others wait, and get `settlement_pending` once their `settle` has waited for `confirmTimeoutMs` and 15 seconds in all. No call waits longer than that, whatever it waits for. In the paywall, a copy also waits for the first request with the same payment.

If the answer is `settlement_pending`, or the facilitator gives none, `standardExact` asks again with the same `attempt`, which renews its place. By default the whole request ends after 115 seconds at most, before PQ402's buyers stop waiting at 120. By then a payment has usually landed or expired, and the buyer doesn't have to come back for it. The time counts from the request's arrival, also for a copy that waits for another one, and a question that is still open at the end is given up. It asks again only if a question as long as the longest so far still fits into `pendingTimeoutMs`. A low `pendingTimeoutMs` doesn't shorten the first question, which can take `confirmTimeoutMs` and 15 seconds more, 45 seconds by default. If your host ends requests earlier, lower both. If you raise `confirmTimeoutMs` above 40 seconds, raise `pendingTimeoutMs` to at least twice `confirmTimeoutMs` plus 35 seconds, or a buyer who comes back after a crash can get a 502 for a payment that landed. After that time, whoever sends the payment first gets the success: see [what can go wrong](THREAT-MODEL.md#standard-x402-payments).

The record comes before any setting: a payment that was sent gets its result also after the fee payer's key, the smallest amount, the lists or the caps have changed. If the record itself was lost and a setting now refuses the payment, it first looks for the transaction on the chain, and answers `duplicate_settlement` if it landed. It can't find one that was sent with another fee payer's key. If the request then names other terms than the payment pays, the answer is `duplicate_settlement` with the transaction, never a success.

A pending payment counts as failed once its blockhash has expired at `finalized` and the transaction isn't found, by an RPC server that has seen that slot and has the history since the payment was recorded. `transaction` is set in every answer about a payment that was sent, also when it failed.

On Mainnet, `createExactFacilitator` needs a `SettlementStore` that isn't in memory, `assets` with the smallest payment for each token, and a `feeBudget`. Keep at least 0.001 SOL (1,000,000 lamports) on the fee payer. Below that, `isReady()` is false, and `standardExact` makes no offer if the facilitator runs in the same process. `supported()` alone doesn't check this, so an HTTP service should ask `isReady()` before it lists the network.

**For Redis**, turn eviction off (`noeviction`), because it would also drop the fee budget and the records of used payments. Keep the database near your servers: one payment takes several commands, one after the other. Read regions don't help, because `RedisRestPaymentStore` reads where the writes go. It needs the normal token, which may write and run `EVAL`. Use a paid plan for real payments: a free one can have a monthly limit of commands, and once it is reached, nothing settles.

**When the answer of `/settle` gets lost.** `/supported` has `attempts: true` in `extra` for this facilitator. A seller can then send a secret string `attempt` next to `paymentRequirements`. The same request with the same `attempt` gets the success again, and any other gets `duplicate_settlement`. `standardExact` does this by itself, with a secret in memory. So if a seller runs several processes, a buyer whose answer got lost and who comes back to another process gets 409, although the payment is good. The same happens everywhere if the process stops after the payment was marked as delivered and before your handler has answered: the buyer has paid, and gets 409 with the transaction from then on. `attempts: true` also promises that the facilitator looks for a record of the payment before it refuses it. It is an addition to x402, and `standardExact` doesn't send it to a facilitator that doesn't announce it.

**What the paywall answers** when a standard payment isn't served:

| Status | When | What the buyer should do |
|---|---|---|
| 402 | The refusal proves that nothing was sent, or that the payment failed for good. The refusals that only a facilitator with records can prove count if the payment names the fee payer that this facilitator offers now | May pay again. The buyer can't check the proof, so `exactFetch` still says `unknown`: wait about three minutes, until the blockhash has expired, and look at the wallet's latest transactions first |
| 409 `duplicate_settlement` | The payment was used already | Not pay again. Look up `transaction`, if the answer has it |
| 503 `other_payments_open` | A facilitator with records says so of a payment to its own fee payer: it was never sent | Send the same payment again shortly, not a new one |
| 503 `facilitator_unreachable`, or the refusal's code | The route makes only the standard offer, and the facilitator can't settle for now. A payment that was signed before is still passed on, so one that landed is served | Come back later |
| 502, with the facilitator's code or `facilitator_unreachable` | Anything else: `settlement_pending`, limits, errors of the store or of the RPC server, an unknown code, or no clear answer | Not make a new payment. The same one can be sent again |
| 500 `handler_failed`, or the error page of Hono or Express | The payment settled, and the handler threw. The transaction is in `PAYMENT-RESPONSE` | Not pay again |

From another facilitator, only refusals that the payment's own bytes decide give 402, and none does after an answer got lost. A failed simulation, a missing account or a refusal because of a setting gives 502, because it may say that of a payment that has landed. If the seller has changed its terms since the buyer paid, the paywall first asks a facilitator with `attempts: true` whether the payment was used. With any other facilitator, it answers 502.

Not supported: version 1 of x402, transactions of version 1, address lookup tables, smart wallets, splits, and creating the seller's token account.

**Paying standard sellers.** `exactFetch` pays an offer of the scheme, up to a `maxAmount`. `createPq402Fetch` does it only with `mainnet.standardExact: true`, in USDC, within the same limits and policy as its other Mainnet payments, and only if the seller makes no PQ402 offer. Both build the transaction themselves and refuse one that the wallet changed, so wallets that add instructions don't work. A payment counts as made only if the buyer's own RPC server shows exactly the signed message as confirmed. If no answer comes after it was sent, `exactFetch` throws an `ExactPaymentError` with the signed payment, which can be sent again without paying twice. An ID that the seller gives counts only if it is the fee payer's signature over the payment's message.

If a seller always asks for the same `memo`, two payments made at once with the same terms and the same blockhash are the same transaction. Then there is one transfer, and the buyer's client reports both as paid. A seller that needs one transfer for each request must leave `memo` out or make it different each time.

The client ignores `extra.recentBlockhash` and asks the buyer's own RPC server for one. With the seller's, a payment meant for devnet could land on Mainnet. An empty `memo`, and `null` for `splits` or `paymentFlow`, count as absent, as in x402's own packages.

### Codes of standard payments

The codes are those of x402's reference code, which start with `invalid_exact_svm_`, `split_` or `unsupported_`, and `invalid_payment_requirements` for terms that the facilitator can't settle or the payment doesn't accept, and `invalid_x402_version`. PQ402 adds the two for [guards](#guards-that-wallets-add) and the next five. `pay_to_not_allowed` means that the facilitator doesn't pay the fees for this seller, and `amount_below_minimum` that it doesn't for so small a payment. `fee_budget_exhausted` means that its budget for fees is used up for now. `solana_unavailable` means that its RPC server gave no usable answer. `other_payments_open` means that the payment waits for others from the same account. After any of these, this request sent nothing. `unexpected_verify_error` and `unexpected_settle_error` are x402's codes for errors of the facilitator that have no code of their own. They don't say whether the payment was sent.

### Whether a payment may exceed the price

Yes, if it has one recipient. The facilitator and the paywalls take the price as a minimum, and nothing is refunded. x402's [`exact` scheme on Solana](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_svm.md) is stricter: a payment from a standard wallet has to equal the price, and only its optional path for smart wallets takes more.

| Payment | More than the price | `amount` in the receipt |
|---|---|---|
| Edgenet, one recipient | Accepted | The price |
| Bridge Mode, one recipient | Accepted. The authorization names at least the price, and the transfer sends at least what the authorization names | What the transfer sent |
| Bridge Mode with a `transactionDigest` | Only the exact transaction that was authorized | What the transfer sent |
| [Several recipients](#payments-to-several-recipients), on both networks | Refused with `split_mismatch` | The price |
| A deposit for a [session](#sessions) | Refused with `deposit_mismatch`, because it has to be exactly the cap | |
| [Checkout Links](#pq402-pay) and [paid APIs on Mainnet](#paid-apis-on-mainnet) | Refused before anything is sent. A Mainnet transfer that the buyer has already sent counts if its authorization names exactly the price and the request leaves out `signedTransaction`. A QR payment has to be exactly the price | What the transfer sent |

A [standard x402 payment](#standard-x402-payments) has to be exactly the price.

The SDK's clients always pay exactly the price.
