# PQ402 specification files

Fixed inputs and outputs that any implementation of PQ402 should reproduce, and a description of the hosted API. The rules themselves are in [WIRE-FORMAT.md](../docs/WIRE-FORMAT.md), for the transaction, and [PROTOCOL.md](../docs/PROTOCOL.md), for the messages, receipts and reason codes.

PQ402 is unaudited. Native payments run only on Solana Edgenet, a temporary test network. Bridge Mode runs on Mainnet: Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. The vectors cover Edgenet payments, and Bridge Mode authorizations with unsigned transactions, which aren't payments.

| File | What it covers | Needs | Run by |
|---|---|---|---|
| [`transaction-v2.json`](vectors/transaction-v2.json) | Bytes, addresses and signatures of a payment | ML-DSA-44, SHA-256, BLAKE3, the Ed25519 curve check | SDK, Rust crate |
| [`transaction-id.json`](vectors/transaction-id.json) | Transaction IDs and index keys | BLAKE3, base58 | SDK, Rust crate |
| [`receipt.json`](vectors/receipt.json) | Signed receipts | ML-DSA-65, BLAKE3 | SDK, Rust crate |
| [`facilitator.json`](vectors/facilitator.json) | Whole `/verify` and `/settle` requests | A facilitator | SDK |
| [`checkout.json`](vectors/checkout.json) | Splits, orders, customer commitments, and the transactions, authorizations and receipts that carry them | SHA-256, ML-DSA-44, ML-DSA-65, BLAKE3 | SDK |
| [`bridge-transaction.json`](vectors/bridge-transaction.json) | The digest that ties a Bridge Mode authorization to one exact transaction | SHA-256, BLAKE3, ML-DSA-65 | SDK |
| [`x402-jws`](x402-jws/README.md) | Offers and receipts of x402 as JWS, one file for each case. Not PQ402's format | ML-DSA-65 | Tests, RustCrypto's `ml-dsa` |
| [`x402-http-signatures`](x402-http-signatures/README.md) | Signed HTTP messages of x402, 18 cases in one file. Not PQ402's format | ML-DSA-65 | Its own script, with `@noble/post-quantum` and `node:crypto` |
| [`openapi.yaml`](openapi.yaml) | Every route under `https://pq402.com/api/v1` | | Site |

An implementation that only reads and checks bytes can use the first three. `facilitator.json` also needs a price, a recipient, the facilitator's keys and a record of used payments.

## Conventions

- Names that end in `Hex`, seeds, hashes and transaction IDs are lowercase hex. Addresses and index keys are base58. Requests in `facilitator.json` use base64, as the API does.
- Amounts are decimal strings, because they can be larger than a JSON number holds exactly.
- `format` is 1. It changes if a field changes its meaning.
- The seeds are public. Never use them for a real wallet.
- ML-DSA signing is deterministic here: FIPS 204 with 32 zero bytes of randomness. Real signatures are randomized, so compare signatures only when you sign the same way. Otherwise verify them.

An implementation passes if it accepts every `valid` case and refuses every `invalid` and `replay` case with the error or reason given.

## `transaction-v2.json`

`valid` holds signed payments: the seeds, addresses and bumps of both signers, the recipient, amount and blockhash, and then the message, the full wire bytes, the transaction ID and the index key. Wallet keys come from the seeds as described under [Address](../docs/WIRE-FORMAT.md#address).

`invalid` holds transactions that must be refused. If a case has `wireHex`, those are the bytes. If not, build them from the `valid` entry named in `from`: apply every `patch` (replace the bytes at `offset` with `hex`), then `truncateTo` (keep that many bytes), then `append` (`hex`, repeated `repeat` times).

`error` is the first rule broken, checking in this order:

1. `too_large`: more than 8,192 bytes. This comes before anything is parsed.
2. `malformed`: any of these.
   - The bytes don't parse as TransactionV2, or some are left over.
   - The message breaks a limit in SIMD-0385: at most 12 signers, 64 addresses and 64 instructions; a writable fee payer; at least as many addresses as the signers and read-only unsigned accounts together; no address twice; every program and account index in range; no instruction that runs the fee payer as its program; no unknown config bit; both halves of a priority fee or neither; a heap size from 32 KiB to 256 KiB, in whole KiB.
   - The number of signers isn't two. Such a transaction can be valid on Solana, but it isn't a PQ402 payment.
3. `ed25519_signer`: a signer uses Ed25519.
4. `address_mismatch`: a signer's address isn't derived from its key and bump, or the derived address is on the Ed25519 curve. Accept any bump that gives the right address off the curve, not only the largest.
5. `invalid_signature`: an ML-DSA-44 signature doesn't verify.

Finish each rule for every signer before you start the next. If signer 1 has a wrong address and signer 0 a wrong signature, the error is `address_mismatch`.

## `transaction-id.json`

```text
transactionId = BLAKE3(prefixHex || messageHex)
indexKey      = base58(transactionId || 32 bytes of 0xff)
```

Every entry in `wireHex` is a signed transaction with the same message, so all of them have the same ID. `same-message-signed-twice` has two sets of valid signatures. `one-lamport-more` changes only the amount, and its ID is different.

`confirmed-on-edgenet` is a real transaction, listed in [edgenet-live-results.md](../docs/edgenet-live-results.md). It has one signer, so it isn't a PQ402 payment. Parse it without the two-signer rule.

## `receipt.json`

The key pair is `ML-DSA-65.KeyGen(keySeedHex)`. The seed is used as it is, without the prefix that wallet keys have. For each `valid` receipt:

```text
signedBytesHex = domainHex || UTF-8(canonicalJson)
signatureHex   = ML-DSA-65.Sign(key, signedBytesHex, ctx = contextHex)
hash           = BLAKE3(signedBytesHex)
```

`domainHex` ends with the zero byte. `canonicalJson` is `fields` written like this:

- Keys are sorted by their characters' code values, so capitals come first: `payTo` is before `payer`.
- There are no spaces or line breaks.
- Numbers are written as JavaScript writes them. PQ402's own messages hold only whole numbers up to 2^53 - 1.
- In strings, only these are escaped: `"` and `\` with a backslash; backspace, tab, line feed, form feed and carriage return as `\b`, `\t`, `\n`, `\f` and `\r`; other characters below U+0020 as `\u` and four lowercase hex digits. Everything else is written as it is, including `/`, `<`, `&`, U+007F, U+2028 and all non-ASCII text.
- Text is not normalized. `é` as one character and `e` with a combining accent are different.

This is what `JSON.stringify` does in JavaScript once the keys are sorted. Many other libraries escape more by default.

The SDK departs from the sort order in one case. In an object with names that are whole numbers without leading zeros, below 2^32 - 1, it writes those first and in numeric order: `{"9":2,"10":1,"!":3}`. No field of a PQ402 message has such a name. The input of a [session](../docs/PROTOCOL.md#sessions) call or the evidence of a review could, and to match the SDK's hash you have to write it like that.

An `invalid` entry is the `valid` one named in `from`, with every field that is present replaced. When `fields` is replaced, `signedBytesHex` holds the new signed bytes, for implementations that don't build them. Check in this order:

1. `facilitator_key_mismatch`: the receipt's public key isn't the one you trust. That is `pinnedPublicKeyHex`, or without it the `valid` entry's `publicKeyHex`.
2. `invalid_receipt_signature`: the signature doesn't verify, or has the wrong length.
3. `receipt_hash_mismatch`: `hash` isn't the hash of the signed bytes.

`signed-by-another-key` is a genuine receipt from someone else. Only step 1 catches it.

`requirements` holds what someone who takes a receipt can ask of it: the `options` of the SDK's `verifyReceipt`, with the `valid` receipt named in `from`. The signature is right in every case, so a signature check alone accepts them all. `reason` is the answer, or null if the receipt fits. `at` is the verifier's time in milliseconds. A receipt may be up to 60 seconds ahead of it. No option compares the transaction: compare `fields.transaction` with your payment yourself.

## `facilitator.json`

Set up a facilitator with the ML-DSA-44 wallet seed `facilitatorSeedHex` and the ML-DSA-65 receipt seed `receiptKeySeedHex`, and an empty record of used payments for each case. `request` is the JSON body for `/verify` and `/settle`. It leaves out `accepted.extra`, which both endpoints read only for a split or an order.

- `valid`: `/verify` answers with `payer`, `transactionId` and `feeLamports`. `/settle` succeeds if the network takes the transaction.
- `invalid`: `/verify` gives `reason` as `invalidReason`, and `/settle` gives it as `errorReason`. Nothing is sent to the network.
- `replay`: settle the `valid` payment named in `first`, and then `request`. `/verify` accepts the second one, because it doesn't detect reuse. `/settle` refuses it with `reason`. In `signed-again`, the payer has signed the same message again, so the bytes differ and the ID doesn't.

You don't need Edgenet for this. A stand-in that says every transaction it gets is confirmed is enough.

The reasons are explained under [Errors](../docs/PROTOCOL.md#errors), and the order of the checks under [Verify and settle](../docs/PROTOCOL.md#verify-and-settle).

## `checkout.json`

The rules are under [Payments to several recipients](../docs/PROTOCOL.md#payments-to-several-recipients) and [Orders](../docs/PROTOCOL.md#orders).

- `splits`: a `total` and `shares`, and the exact `splits` they give.
- `orders`: `digest` is SHA-256 of `orderDomainHex` and the UTF-8 bytes of `canonicalJson`, in hex.
- `commitments`: `commitment` is SHA-256 of `customerDomainHex`, the salt and the UTF-8 bytes of `canonicalJson`.
- `edgenetTransactions` and `mainnetTransactions`: the bytes for one, two or three recipients. The Mainnet ones are unsigned.
- `authorization` and `receipts`: signed messages with the fields `order` and `splits`, as in `receipt.json`.

## `bridge-transaction.json`

The rule is under [The digest of the exact transaction](../docs/PROTOCOL.md#the-digest-of-the-exact-transaction). `messageHex` is the message of a legacy Mainnet transaction, without signatures.

- `valid`: `slotOffset` is where the 64 characters of `authorization.hash` start in the message. `transactionDigest` is SHA-256 of `domainHex` and the message with 64 characters `0` there. `authorization.fields` has the same digest and is signed with the key from `authorizationKeySeedHex`. `messageSha256` and `messageBlake3` are of the message as it is.
- `invalid`: messages that have no digest, because they don't have exactly one PQ402 memo or aren't a legacy message with one signer.

## Checks

```bash
pnpm vectors                       # write the vectors from spec/generate.ts
pnpm vectors --check               # fail if they differ from what the code produces
pnpm --filter @pq402/tests test    # conformance, fuzz and OpenAPI tests
```

The fuzz tests use a fixed seed, so a failure can be repeated. `FUZZ_SEED=123` tries other inputs, and `FUZZ_SCALE=20` makes 20 times as many runs.
