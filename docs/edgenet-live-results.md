# Live Edgenet results

Official PQ402 origin: `https://pq402.com`

Recorded 2026-12-23 against `https://edgenet.solana.com`. These identifiers are confirmed on-chain values from this run.

## Cluster probe

- `getHealth`: `ok`
- `getVersion`: `solana-core` `5.0.0-alpha.2`, `feature-set` `1495167912`
- `getLatestBlockhash` succeeded
- `getRecentBlockhash`: method not found
- `getSupply`: method not found

## Reference v2 packet already on chain

- Slot: `106761`
- Hex transaction id: `941da7845a160243b8036109a0ce925b4ead1c72cda742a789a0fee32b60373c`
- Index key: `3xkr7jyn1S8Ng9PeWQDZYc9QJzeJhLcab8DNGgCson1DFvN9nBMmA3yN48RZNcNiiTo9irPhhc6WBtdKiqmuJPEE`
- Wire length: `4732`
- Version byte: `0x82`
- Typed signature: scheme `0x01`, bump `255`, length `3734`
- Fee payer: `A61tYkwbRSLFH3q9J54zSJ8CTCRMLttbwAJGcmjEhfP4`
- BLAKE3(`solana-tx-message-v1` || message) matched the hex id

## PQ402 dual-signer payment

SDK live smoke:

- Agent: `2TWjDFJ661Hmgrzu6714BE73vtavg9dXMBboahYCujJY`
- Agent airdrop signature: `2kk8yV8opYrww4pQZA3f8FneUog1o9pkXEVDdxUW2hCcn9MxPtuQkfqi6R94CNscNrjvnbQXDGqwGHvLvLYfCyVM`
- Facilitator fee payer: `3aWmd9tq2uUL4hM2W9pBiuCZbZPP544fURcaSVtL3ThN`
- Transaction id: `c6044160bd4d6a4d77a77bc98fef9e23f81bc997816cf6327797ac150e8abe21`
- Index key: `4xd2nAeki1wrTwrVz7L8LXwJxRNFqCjbh45QeWo9gDQyX99VBUFdsTF1kELWusjxwc4oveeTkGaGQ2AxgaawCg1C`
- Slot: `108874`
- Status: finalized, `err: null`
- Fee: `10000` lamports
- Wire length: `7632` bytes, version `130`, `2` typed signatures
- Balances: fee payer `1000000000` → `999991000`, agent `1000000000` → `999999000`

Hosted `/api/v1/demo/protected` flow:

- Agent: `AbTTdKwHfXn6qmxVcesUk3g8pyeo3TZsu7zP4wVKyQ9h`
- Faucet signature: `5E6wAgNDQTahhmcKc7ECjAwwPBSU8f8fN2APQSbYpYUWUF9hmjNjGcobxmpB5Eje9a4A1dyqo2SmMTCheE8MC1ga`
- Unpaid response: HTTP `402`
- Paid response: HTTP `200`
- Transaction id: `0b442889b48c4ebba3e8ab969b7be70b88dbdb64b4d2ba8345712abfbc157c52`
- Slot: `109464`, finalized, fee `10000`, wire length `7632`, version `2`
- Facilitator fee payer: `Dcvy1mwCRRKutnZvGdavjdXZSWsZJbdswPWpCSkqtN5f`
- Receipt hash: `8c0f2fb40f2a8e79b16ffdf885402048790a105297119ab5904cbd9a2e11c7fa`
- ML-DSA-65 receipt verification: valid

## Transport constraints found while testing

- A base64 `PAYMENT-SIGNATURE` header carrying a dual ML-DSA-44 TransactionV2 payload exceeds Node's request header limit (`431` / header overflow). PQ402 sends that payload in the JSON body with `PAYMENT-SIGNATURE: body`.
- Returning both a full `PAYMENT-RESPONSE` and a full `X-PQ402-RECEIPT` exceeded Node's 16 KiB response header limit. `PAYMENT-RESPONSE` is a compact settlement summary; `X-PQ402-RECEIPT` carries the signed receipt once.
