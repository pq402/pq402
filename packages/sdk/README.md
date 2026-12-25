# @pq402xyz/sdk

Quantum-safe Solana transactions for Node.js and the browser. Create ML-DSA-44 wallets, build and check TransactionV2 (`0x82`), and pay or charge for HTTP requests.

**Beta.** It has had no independent security audit. Quantum-safe settlement runs on Solana Edgenet, a temporary test network whose SOL has no value. [Bridge Mode](#mainnet-bridge-mode) takes real payments on Mainnet: Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

```bash
npm install @pq402xyz/sdk
```

Requires Node.js 20.19 or later.

**Verify provenance:** from 0.3.1, GitHub Actions publishes each version with a signed record of the commit it was built from. In a project that has the SDK installed, `npm audit signatures` checks it.

## Command line

```bash
npx @pq402xyz/sdk pay https://pq402.com/api/v1/demo/protected --receipt receipt.json
npx @pq402xyz/sdk verify receipt.json
```

The first command pays 1,000 lamports of test SOL from a temporary wallet, checks the receipt and prints the response. The second checks the saved receipt offline. Once the package is installed, the command is `pq402`.

| Command | What it does |
|---|---|
| `pq402 keygen` | Creates an ML-DSA-44 wallet in a file that only you can read |
| `pq402 check <mainnet-address>` | Shows whether a Mainnet address exposes its Ed25519 key. Sends the address to pq402.com |
| `pq402 pay <url>` | Requests a URL and pays if the server answers 402. Pays at most 0.01 SOL, or `--max-lamports` |
| `pq402 verify <receipt>` | Checks a receipt offline: its signature, and that the signer is the facilitator at pq402.com or your `--key` |
| `pq402 status` | Shows whether the facilitator is up |
| `pq402 dev` | Runs a local simulator, to build and test offline. `--port` changes the port from 4020 |

Every command has `--help`, and all but `dev` have `--json`. `pay` never retries a payment.

| Exit code | Meaning |
|---:|---|
| 0 | Success |
| 1 | The check failed, or a server gave an error or no answer |
| 2 | Wrong usage, or a file or input that can't be used |
| 3 | Valid receipt signature, but an unknown signer |
| 4 | Not paid: refused or failed before the payment was sent |
| 5 | Payment sent, but not proven or not followed by a good answer |

## Build offline

```bash
npx @pq402xyz/sdk dev
npx @pq402xyz/sdk pay http://localhost:4020/protected
```

`pq402 dev` runs a facilitator and a simulated chain on your computer. It contacts no other server, so it keeps working if Edgenet is paused. Leave it running and pay from another terminal. Ctrl+C stops it and forgets everything.

It checks real ML-DSA-44 signatures, the 8,192-byte limit, blockhash expiry, replay and balances, charges the real fee, and signs real ML-DSA-65 receipts. The money is simulated: every payment, answer and receipt says `local-sim`, and a receipt proves no real payment.

To test your own server, start its paywall with the simulator as facilitator:

```ts
import { nextPaywall } from "@pq402xyz/sdk";

export const POST = nextPaywall(async () => Response.json({ report: "paid content" }), {
  priceLamports: 1_000_000,
  payTo: "YOUR_SOLANA_ADDRESS",
  networks: ["local-sim"],
  facilitatorUrl: "http://localhost:4020/api/v1",
});
export const GET = POST;
```

Then pay it with `pq402 pay http://localhost:3000/report --api http://localhost:4020/api/v1`. A paywall takes `local-sim` only when you name it, and only from a simulator on localhost. Before you deploy, remove `networks` and set `facilitatorUrl` to a real facilitator.

**Not simulated:** consensus, rent, compute limits, priority fees, programs other than System transfers, and confirmation times. Payments confirm at once, every request gets a new blockhash, and a new address can receive any amount, which it can't on Edgenet. Test there too before you rely on it.

## Settle a transaction

```ts
import {
  agentFromKeypair,
  base58Encode,
  createPq402Client,
  deriveMlDsa44Keypair,
  PQ402_API_BASE,
  randomWalletSeed,
} from "@pq402xyz/sdk";

const agent = agentFromKeypair(deriveMlDsa44Keypair(randomWalletSeed()));

// Fund the new wallet with test SOL.
await fetch(`${PQ402_API_BASE}/demo/faucet`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ address: base58Encode(agent.address) }),
});

const client = createPq402Client({ keys: { agent } });
const response = await client.fetch(`${PQ402_API_BASE}/demo/protected`);
console.log(response.status, await response.json());
```

Save the 32-byte seed if you want to reuse the wallet. Anyone who has it can spend from it.

The client pays at most 0.01 SOL for a request, and throws `PaymentLimitError` above that. Change it with `maxLamports`.

## Charge for a route

```ts
import { nextPaywall, PQ402_API_BASE } from "@pq402xyz/sdk";

const handler = nextPaywall(async () => Response.json({ report: "paid content" }), {
  priceLamports: 1_000_000,
  payTo: "YOUR_SOLANA_ADDRESS",
  facilitatorUrl: PQ402_API_BASE,
});

export const GET = handler;
export const POST = handler;
```

Use `expressPaywall` for Express, and `withPq402Paywall` for any server built on `Request` and `Response`.

An address that has never held SOL can't receive less than 890,880 lamports, so price above that or fund the address first.

## Mainnet Bridge Mode

**Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.** Bridge Mode does not make a Mainnet wallet or transfer quantum-safe. It moves real money, and payments can't be reversed. Start with small amounts.

To charge in SOL, USDC or both:

```ts
import { nextPaywall, PQ402_API_BASE } from "@pq402xyz/sdk";

const handler = nextPaywall(async () => Response.json({ report: "paid content" }), {
  networks: ["solana-mainnet-bridge"],
  payTo: "YOUR_MAINNET_WALLET",
  priceUsdc: 250_000, // 0.25 USDC
  priceLamports: 1_000_000, // or 0.001 SOL
  facilitatorUrl: PQ402_API_BASE,
  origin: "https://example.com",
});

export const GET = handler;
export const POST = handler;
```

`payTo` must be an ordinary Mainnet wallet, and for USDC it must already have a USDC account. Set `origin` behind a proxy that changes the host or protocol, because the buyer signs the exact URL.

To pay, with a limit for each asset. Without a limit, that asset is refused:

```ts
import {
  base58Decode, bridgeFetch, deriveMlDsa65Keypair, hexToBytes,
  MainnetRpc, mainnetWalletFromSecretKey,
} from "@pq402xyz/sdk";

// Real money. Mainnet transfers settle with Ed25519 today; ML-DSA-65
// signs the payment authorization and archival receipt.
const { response, receipt, receiptProblem } = await bridgeFetch(
  "https://example.com/report",
  undefined,
  {
    wallet: mainnetWalletFromSecretKey(base58Decode(process.env.MAINNET_SECRET_KEY!)),
    authorizationKey: deriveMlDsa65Keypair(hexToBytes(process.env.BRIDGE_SEED!)),
    rpc: new MainnetRpc({ url: process.env.MAINNET_RPC_URL! }),
    maxUsdc: 500_000n, // at most 0.50 USDC
    maxLamports: 2_000_000n, // or at most 0.002 SOL, plus network fees
  },
);

console.log(response.status, receipt?.fields.transaction, receiptProblem);
```

`bridgeFetch` waits until Mainnet finalizes the transfer, usually 10 to 30 seconds. It pays at most once. If something fails after signing, it throws a `BridgePaymentError`:

| `paid` | Meaning |
|---|---|
| `no` | No money reached the seller. You can start again |
| `unknown` | Look up `payment.transaction` first. `broadcastBridgePayment(payment, rpc)` can safely send the same transaction again |
| `yes` | Don't pay again. `sendPayment(payment)` shows the proof again, for up to 24 hours |

Use `onSigned` to save the payment before it is sent. For a browser or hardware wallet, pass your own `{ address, signTransaction }`.

Use `beforeSign` for a check of your own. It gets the terms and the unsigned transaction before the wallet does, and nothing is signed if it throws.

### Optional: a review by Qavvi

[`@qavvi/capsules`](https://www.npmjs.com/package/@qavvi/capsules) is a separate open-source package. Its Intel TDX worker can review a payment's terms before your wallet signs. PQ402 doesn't need it or install it, and it needs Node.js 22.13 or later:

```bash
npm install @qavvi/capsules
```

```ts
import { bridgeFetch, type BridgePaymentOptions } from "@pq402xyz/sdk";
import { createQavviBridgeGuard } from "@pq402xyz/sdk/qavvi";

// Your options hold your wallet, authorization key, RPC server and limits.
export const payReviewed = (url: string, options: BridgePaymentOptions) =>
  bridgeFetch(url, undefined, {
    ...options,
    // The wallet signs only if Qavvi's review of the same terms passes.
    beforeSign: createQavviBridgeGuard(),
  });
```

- **It reviews the terms, not the transaction.** Qavvi accepts only a bare transfer, and a PQ402 transaction also has fee instructions and a memo. So it reviews a stand-in with the same payer, recipient, amount and blockhash. PQ402 checks the signed transaction itself.
- **The two are tied together.** The review's challenge is the hash of the PQ402 authorization, which the transaction's memo and the receipt also name.
- **It fails closed.** If the review fails or Qavvi can't be reached, nothing is signed.
- **It sends the terms**, encrypted for the worker, to `qavvi.xyz`. You trust Qavvi's package to check the worker. PQ402 hasn't audited it.

`createQavviBridgeGuard({ onReview })` hands you each review that passed. `reviewBridgeSolPaymentWithQavvi` and `reviewBridgeUsdcPaymentWithQavvi` do one review without paying. A review's `evidence` holds the payment in clear text, so keep it out of logs. The transfer still settles with Ed25519.

To check Mainnet payments with your own facilitator, give it an RPC server you trust and a store that survives a restart: `createFacilitator({ mainnetRpc: new MainnetRpc({ url }), store })`.

## Run your own facilitator

`createFacilitator()` returns `verify`, `settle`, `getSupported` and `getStatus`. If you run more than one server, give them a shared `store`, such as `RedisRestPaymentStore`. Otherwise, the same payment could be used on two servers at once.

## More

- [Examples](https://github.com/pq402/pq402/tree/main/examples): Express, Hono, Next.js and an autonomous agent
- [Protocol](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md) and [wire format](https://github.com/pq402/pq402/blob/main/docs/WIRE-FORMAT.md)
- [Threat model](https://github.com/pq402/pq402/blob/main/docs/THREAT-MODEL.md) and [security policy](https://github.com/pq402/pq402/blob/main/SECURITY.md)
- [Changelog](https://github.com/pq402/pq402/blob/main/CHANGELOG.md)
- [pq402.com](https://pq402.com)

MIT license.
