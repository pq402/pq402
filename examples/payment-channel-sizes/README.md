# Payment channel sizes

Builds the metered settlement transactions of [solana-foundation/payment-channels#115](https://github.com/solana-foundation/payment-channels/pull/115) with ML-DSA-44 signatures, tries other ways to carry the two vouchers, and prints the size of each next to the 8,192-byte limit.

```bash
cargo run --package payment-channel-sizes
```

It needs Rust 1.88 or later and no network once the dependencies are downloaded. It sends nothing, and the output is the same every time:

```text
settleMetered with both vouchers inline: 8,927 bytes, 735 over the limit of 8,192

 Offset  Length  Field
      0       1  version
      1       1  signer count
      2       1  read-only signer count
      3       1  read-only unsigned count
      4       4  config mask
      8      32  recent blockhash
     40       1  instruction count
     41       1  address count
     42      32  address 0: fee payer
     74      32  address 1: channel
    106      32  address 2: client key account
    138      32  address 3: operator key account
    170      32  address 4: payment channels program
    202       4  compute unit limit
    206       4  loaded account limit
    210       1  instruction 0: program index
    211       1  instruction 0: account count
    212       2  instruction 0: data length
    214       3  instruction 0: account indexes
    217       2  instruction 0: tag and mode
    219      82  instruction 0: cap: magic, channel, amount, expiry, operator
    301       1  instruction 0: cap: scheme
    302   2,420  instruction 0: cap: voucher signature
  2,722      50  instruction 0: claim: magic, channel, amount, expiry
  2,772       1  instruction 0: claim: scheme
  2,773   2,420  instruction 0: claim: voucher signature
  5,193       1  signer 0: scheme
  5,194       1  signer 0: bump
  5,195   1,312  signer 0: ML-DSA-44 public key
  6,507   2,420  signer 0: ML-DSA-44 signature
  8,927          end

Bytes per transaction, and the margin to the limit

                                                           No extra signer  Separate fee payer
In the pull request
  settleMetered, both vouchers inline                        8,927    -735                same
  storeMeteredCap                                            6,489  +1,703      10,255  -2,063
  settleMetered, stored cap                                  6,424  +1,768                same
  settleMetered, stored cap + closeMeteredCap                6,432  +1,760                same
  storeMeteredCap + settleMetered in one transaction         9,001    -809                same
  settleAndSeal, both vouchers inline                        8,928    -736      12,694  -4,502
  settleAndSeal, stored cap                                  6,425  +1,767      10,191  -1,999
  settleAndSeal, stored cap + closeMeteredCap                6,433  +1,759      10,199  -2,007
Other transactions with the pull request's instructions
  settleAndSeal, no voucher + closeMeteredCap                3,928  +4,264       7,694    +498
  settleMetered, inline, Ed25519 fee payer                               -       5,258  +2,934
  settleAndSeal, inline, Ed25519 fee payer                               -       9,025    -833
  settleAndSeal, stored cap + close, Ed25519 fee payer                   -       6,530  +1,662
Tried by the author on Edgenet, not in the pull request
  Inline cap, payee signs the amount                         6,473  +1,719      10,239  -2,047
  Stored cap, payee signs the amount + closeMeteredCap       3,978  +4,214       7,744    +448
Needs a new instruction
  Client and operator sign the transaction, no vouchers      7,663    +529      11,429  -3,237
Hypothetical: Solana has no ML-DSA-44 precompile
  Cap through a precompile, claim inline                    10,290  -2,098                same

Over the 12,288 bytes that SIMD-0791, a draft, proposes

 12,694  settleAndSeal, both vouchers inline

Why both signatures can't be inline with an ML-DSA-44 fee payer

  8,574  the fee payer's typed signature and two raw voucher signatures, and nothing else
  8,767  settleMetered inline without any account address
  7,615  settleMetered inline without the fee payer's public key, which SIMD-0759 requires
```

[FIELDS.txt](FIELDS.txt) has the offset and length of every field in every one of these transactions. `cargo run --package payment-channel-sizes -- --fields` prints it.

"No extra signer" is a transaction whose fee payer has to sign anyway. "Separate fee payer" adds one that has no other role. For `settleMetered` they are the same: nobody but the fee payer signs, and it can be anyone.

## What the numbers say

- **Moving bytes within a transaction saves nothing.** The limit covers the whole transaction, so a second instruction adds a header and indexes. The fee payer's typed signature and two raw voucher signatures already take 8,574 bytes.
- **A stored cap fits.** That is the pull request's layout. The client's cap goes into a 116-byte account in one transaction, and each claim is a second one.
- **A stored cap also fits a close with a separate fee payer, in one more transaction.** Send `settleMetered` with the claim, wait until it is confirmed, then send `settleAndSeal` without a voucher. The payee has to wait, because `settleAndSeal` locks whatever amount is settled at that point. It works only while the channel is open: `settleMetered` refuses a closing channel, and `settleAndSeal` with a claim doesn't.
- **An Ed25519 fee payer takes 65 bytes instead of 3,734.** SIMD-0759 allows it in a TransactionV2. The vouchers still need ML-DSA-44, so whoever breaks the fee payer's key can't settle a false amount, but can drain the fee payer. We haven't tried this on Edgenet.
- **A signature on the transaction replaces a voucher only if its signer is online.** A transaction signature covers one message with a recent blockhash. A voucher can be signed off line and used later, by anyone.

## What isn't possible

| Idea | Why not |
|---|---|
| An ML-DSA-44 precompile | There is none. [Agave](https://github.com/anza-xyz/agave/blob/3e2d2a39374b71f33cffdc3f4217edda50b5e43a/precompiles/src/lib.rs) has Ed25519, secp256k1 and secp256r1. The size above uses the data layout of [SIMD-0152](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0152-precompiles.md). Precompiles don't load accounts, so the key would be in the transaction too |
| Address lookup tables | TransactionV2 has the format of [SIMD-0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md), which "notably does not include address lookup tables". A table holds 32-byte addresses, not a 1,312-byte key |
| Voucher keys by reference | They already are. The keys are in accounts, and each takes a 32-byte address and an index |
| The fee payer's key by reference | [SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) puts it in the signature, and rejected keys in accounts so that a signature can be checked without account state |

The 8,192-byte limit is from [SIMD-0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md), a draft that Edgenet already uses. Mainnet's limit is 4,096. [SIMD-0791](https://github.com/solana-foundation/solana-improvement-documents/pull/791), an open pull request, would raise it to 12,288.

## How it is checked

`cargo test --package payment-channel-sizes` checks every number above and FIELDS.txt, and:

- [`pq402-wire`](../../crates/pq402-wire) parses each transaction within the limit and verifies its ML-DSA-44 signers. It refuses Ed25519 signers, but only after it has checked everything else.
- A second reader in the test checks the larger ones in the same way.
- `edgenet/` holds the two transactions that the pull request links to, as Edgenet returned them. `storeMeteredCap` and `settleAndSeal` have the same accounts, limits and data layout here.

The accounts and data are from [the pull request at `0187525`](https://github.com/beriktassuly/payment-channels/blob/0187525e64ff30799a41cf7e65e5498c33711ab8/docs/pq-metered-settlement.md). The keys are made for this example, and the Ed25519 signature is 64 zero bytes. The example measures bytes. It doesn't run the program or count compute units.
