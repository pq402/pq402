# The standard x402 `exact` scheme on Solana

A summary for people who work on PQ402's support for it. Everything up to the last section describes the x402 Foundation's spec and reference code, read at commit `b8fa6bdbdc8ccca63cad0d6c33305551dce9cbae` of [x402-foundation/x402](https://github.com/x402-foundation/x402). The spec wins over this page.

Short names for the files cited, with line numbers:

- **SVM**: `specs/schemes/exact/scheme_exact_svm.md`
- **EXACT**: `specs/schemes/exact/scheme_exact.md`
- **V2**: `specs/x402-specification-v2.md`
- **HTTP**: `specs/transports-v2/http.md`
- **REF**: `typescript/packages/mechanisms/svm/src`

## Messages

- The terms are ordinary v2 `PaymentRequirements`. `asset` is the token's mint and `payTo` the seller's wallet (SVM:74-75). `extra.feePayer` is the sponsor, and may be `payTo` itself (SVM:76).
- Optional in `extra`: `memo`, at most 256 bytes (SVM:77), `recentBlockhash` and `lastValidBlockHeight`, which are only hints (SVM:78-79, 84), `splits` (SVM:80), `ataCreationRequired` (SVM:81) and `transactionVersions` (SVM:82).
- The payload is `{ "transaction": "<base64>" }`: a serialized, partially signed transaction (SVM:86-96). The buyer signs, and the sponsor's signature is still missing (SVM:38).
- The answer has `success`, `transaction` in base58, `network` and `payer` (SVM:126-137).
- Over HTTP, the terms, the payment and the result travel in the `PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE` and `PAYMENT-RESPONSE` headers, as JSON in base64 (HTTP:177-179). `PAYMENT-REQUIRED` should stay at or under 8,190 bytes (HTTP:57).
- Networks are CAIP-2 names (V2:493). The reference has Mainnet, `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, devnet, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`, and testnet (REF/constants.ts:107-109).

## The transaction

- **Versions**: the set accepted is `[0]` unless `extra.transactionVersions` says otherwise. Entries are only the integers 0 and 1 (SVM:209-215). A sponsor must refuse other versions before it reads any instruction (SVM:230-233). It may still accept legacy messages (SVM:217-221). Legacy and version 0 are limited to 1,232 bytes, version 1 to 4,096 (SVM:234-235).
- **Signers**: no required signature besides the buyer's and the sponsor's (SVM:306-308).
- **Fee payer isolation**: the fee payer must not be in any instruction's accounts or be called as a program (SVM:282), nor be the authority, source or delegate of a transfer (SVM:283). The one exception is sponsored token account creation (SVM:289-294).
- **Lookup tables**: a sponsor that can't resolve them must refuse the transaction (SVM:296-298).
- **Outcome**: exactly one matching transfer of the right mint, to the associated token account of `payTo` (SVM:149-154, 189-192). On Path 1 the amount must equal the price (SVM:196).
- **Token programs**: SPL Token or Token-2022, with `TransferChecked` (SVM:152-154).

## Path 1, for ordinary wallets

- In this order: `SetComputeUnitLimit`, `SetComputeUnitPrice`, `TransferChecked`, then an optional memo. A repeated or misplaced one is refused, and so is a memo before the transfer. Memos after it may repeat unless `extra.memo` is set (SVM:393).
- Lighthouse assertions, whose first data byte is 2 to 17, may be anywhere and in any number, if they don't name the fee payer. Other Lighthouse instructions are refused (SVM:394).
- Any other program is refused (SVM:395).
- **Memo**: without `extra.memo`, the buyer adds a random nonce of at least 16 bytes in hex (SVM:396). With it, there must be exactly one memo and it must match (SVM:397).
- **Caps**: a sponsor should limit compute and accept only discriminators 2 and 3 (SVM:320). The defaults are 400,000 units and 5,000,000 microlamports for each unit (SVM:326-327).
- Path 2 is for smart wallets. It checks a simulation instead of the layout, and is opt-in (SVM:374, 427-436).

## Verify and settle

- A sponsor should simulate and refuse what fails (SVM:363). The reference simulates last, after every static check (REF/exact/facilitator/scheme.ts:1486-1490).
- `/verify` is read-only (V2:309). Its place depends on the payment flow.
- **Flows**: `authorization` serves the resource before it settles. `upfront` settles first, and then a failed handler leaves the buyer charged (EXACT:18-20). Terms must name any flow but `authorization` in `extra.paymentFlow` (V2:291). `upfront` doesn't include `/verify`: settling establishes validity (V2:298, 309). The reference supports both flows and defaults to `authorization` (REF/exact/server/scheme.ts:38-41).
- To settle, the sponsor adds its signature and sends the transaction (SVM:45). The reference then waits for confirmation (REF/exact/facilitator/scheme.ts:606-663).
- If the transaction was sent but can't be confirmed, `settlement_pending` is allowed. It isn't final, and must carry the transaction and the network (V2:613).
- **Duplicates**: Solana runs a transaction once, but its RPC says "success" to everyone who sends it, so one payment could be served twice (SVM:636-638). The SVM spec recommends a cache that keeps each payment for 120 seconds and answers `duplicate_settlement` (SVM:642-647). The general spec is stricter: such methods must deduplicate atomically across every process that serves `/settle`, until the payment can no longer land (EXACT:42). The reference uses the SHA-256 hash of the message as its key (REF/utils.ts:75-76) and keeps it for 120 seconds (REF/constants.ts:97).

## Splits and `/supported`

- Up to eight more recipients can share a payment (SVM:475). A sponsor that doesn't advertise `maxSplits` must refuse any (SVM:574). It pays for new token accounts only if it advertises `ataCreationSponsored` (SVM:575, 586).
- `/supported` returns `kinds`, `extensions` and `signers` (V2:483-485). Each kind has `x402Version`, `scheme`, `network` and an optional `extra` (V2:491-494), which here holds `feePayer` (SVM:557-565). `signers` maps a pattern such as `solana:*` to an array of addresses (V2:472-475).

## Where PQ402 departs from the spec

- A Lighthouse assertion may name the fee payer, if all it checks is that the System program owns it and that it has no data. SVM:282 and SVM:394 forbid it. Phantom adds this one to sponsored payments (x402 issues 4437 and 3318), and x402's PR 4447 would allow it. It only reads, so it can't cost the fee payer anything.

## Where PQ402 is stricter

This is the policy of PQ402's implementation, not the spec. The spec lets a sponsor refuse a valid payment and set stricter limits (SVM:272, 367-368).

- Only version 0. No legacy and no version 1.
- No address lookup tables, even if they could be resolved.
- No Path 2, so no smart wallets.
- No splits and no sponsored token accounts. The seller's token account has to exist.
- `TransferChecked` has exactly four accounts, which leaves out multisig owners and transfer hooks.
- Only mints on an allowlist. The default is USDC.
- Lower caps on compute units and their price, a smallest amount for each token, and a budget for all fees together.
- Lighthouse assertions: only discriminators 5, 6, 9 and 10, at most six, each on one account of the payment and on nothing that other transactions change.
- The fee payer's own token account can't be the source, even for a buyer who may spend from it.
- Payments are recorded for a day instead of 120 seconds, before they are sent, and the chain decides what became of them. The record is read before any setting applies.
- A memo that starts with `pq402:` is refused. Bridge Mode finds its payments by that memo, so one Mainnet transfer must not count as both.
