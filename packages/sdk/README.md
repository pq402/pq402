# @pq402xyz/sdk

Post-quantum Solana transactions for Node.js and the browser. Create ML-DSA-44 wallets, build and check TransactionV2 (`0x82`), and pay or charge for HTTP requests.

**Beta.** It has had no independent security audit. Post-quantum settlement runs only on Solana Edgenet, a temporary test network whose SOL has no value. [Bridge Mode](#mainnet-bridge-mode) takes real payments on Mainnet: Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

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

Edgenet can end or be reset at any time. If it isn't running, `pay` stops before it pays. [Build offline](#build-offline) shows the same payment in the local simulator, which needs no network.

| Command | What it does |
|---|---|
| `pq402 keygen` | Creates an ML-DSA-44 wallet and saves its seed in `pq402-key.json`, which only you can read. Don't commit that file |
| `pq402 check <mainnet-address>` | Shows whether a Mainnet address exposes its Ed25519 key. Sends the address to pq402.com |
| `pq402 audit <address...>` | Grades up to 25 Mainnet addresses, for scripts and CI. Sends them to pq402.com. Exits with 0 if all were read, whatever their grades, and 1 if any wasn't. From 0.7.0 |
| `pq402 pay <url>` | Requests a URL and pays if the server answers 402. Pays at most 0.01 SOL, or `--max-lamports` |
| `pq402 verify <receipt>` | Checks a receipt offline: its signature, and that the signer is the facilitator at pq402.com or your `--key`. From 0.8.0 also what you require of the payment, such as `--pay-to`, `--min-amount`, `--resource` or `--max-age` |
| `pq402 scan [path]` | Looks for code that TransactionV2, larger transactions or ML-DSA-44 wallets will break, with a file, a line and what to do. Works offline and never runs the code. Not an audit. [Rules, score and GitHub Action](https://github.com/pq402/pq402/blob/main/docs/READINESS-SCAN.md). From 0.8.0 |
| `pq402 status` | Shows whether the facilitator is up |
| `pq402 dev` | Runs a local simulator, to build and test offline. `--port` changes the port from 4020 |

Every command has `--help`, and all but `dev` have `--json`, which is `--format json` for `scan`. `pay` never retries a payment. From 0.10.0, it asks the facilitator once for a receipt that didn't arrive.

| Exit code | Meaning |
|---:|---|
| 0 | Success |
| 1 | The check failed, a score is under its limit, or a server gave an error or no answer |
| 2 | Wrong usage, or a file or input that can't be used |
| 3 | Valid receipt signature, but an unknown signer |
| 4 | Not paid: refused or failed before the payment was sent |
| 5 | Payment sent, but not proven or not followed by a good answer |

## Build offline

```bash
npx @pq402xyz/sdk dev
npx @pq402xyz/sdk pay http://localhost:4020/protected
```

`pq402 dev` runs a facilitator and a simulated chain on your computer. It contacts no other server, so it keeps working if Edgenet isn't running. Leave it running and pay from another terminal. Ctrl+C stops it and forgets everything.

It checks real ML-DSA-44 signatures, the 8,192-byte limit, blockhash expiry, replay and balances, charges the real fee, and signs real ML-DSA-65 receipts. The money is simulated: every payment, answer and receipt says `local-sim`, and a receipt proves no real payment.

To test your own server, start its paywall with the simulator as facilitator:

```ts
import { withPQ402 } from "@pq402xyz/sdk/next";

const handler = withPQ402({
  price: "0.001",
  asset: "SOL",
  recipient: "YOUR_SOLANA_ADDRESS",
  // Simulated money. Use it only in development.
  network: "local-sim",
  facilitatorUrl: "http://localhost:4020/api/v1",
}, () => Response.json({ report: "paid content" }));

export { handler as GET, handler as POST };
```

Then pay it with `pq402 pay http://localhost:3000/report --api http://localhost:4020/api/v1`. `nextPaywall` and the other longer versions take `networks: ["local-sim"]` instead. A paywall takes `local-sim` only when you name it, and only from a simulator on localhost. Before you deploy, remove `local-sim` and set `facilitatorUrl` to a real facilitator.

**Not simulated:** consensus, rent, compute limits, priority fees, programs other than System transfers, and confirmation times. Payments confirm at once, every request gets a new blockhash, and a new address can receive any amount, which it can't on Edgenet. While Edgenet is running, test there too before you rely on it.

## Settle a transaction

```ts
import {
  agentFromKeypair, base58Encode, createPq402Client,
  deriveMlDsa44Keypair, HEADER_PQ402_RECEIPT, HEADER_PQ402_TRANSACTION,
  PQ402_API_BASE, randomWalletSeed, verifyReceipt,
} from "@pq402xyz/sdk";

// A new wallet. Save the seed if you want to use it again.
const agent = agentFromKeypair(deriveMlDsa44Keypair(randomWalletSeed()));

// Fund it with test SOL.
await fetch(`${PQ402_API_BASE}/demo/faucet`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ address: base58Encode(agent.address) }),
});

// Works like fetch. A 402 is paid and the request is retried.
const client = createPq402Client({ keys: { agent } });
const response = await client.fetch(`${PQ402_API_BASE}/demo/protected`);
console.log(response.status, response.headers.get(HEADER_PQ402_TRANSACTION));

// Check the receipt on your computer. PQ402's key is built in.
const checked = verifyReceipt(response.headers.get(HEADER_PQ402_RECEIPT), {
  network: "solana-edgenet-pq", asset: "SOL", minAmount: 1_000,
});
console.log(checked.valid ? "The receipt is valid" : checked.reason);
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

`npx @pq402xyz/sdk keygen` makes an address for Edgenet and saves its seed in `pq402-key.json`. Don't commit that file. An ordinary Solana address works there too, and Mainnet needs one.

Use `withPq402Paywall` for any server built on `Request` and `Response`. From 0.7.0 there are also drop-in versions, whose handlers get the settled payment and its receipt. For Express, use the one below, not the older `expressPaywall`:

| Import | Use |
|---|---|
| `withPaywall(options, handler)` from `@pq402xyz/sdk/next` | Next.js route handler. The payment is in the second argument. Export it as `GET` and `POST` |
| `paywall(options)` from `@pq402xyz/sdk/hono` | Hono middleware. The payment is `c.get("payment")` |
| `paywall(options)` from `@pq402xyz/sdk/express` | Express middleware, with or without `express.json()`. The payment is `res.locals.payment`. Put it on the route itself: `app.all("/report", paywall(options), handler)` |

From 0.9.0, three lines are enough. The same options work in `pq402Middleware` from `@pq402xyz/sdk/hono` and `/express`:

```ts
import { withPQ402 } from "@pq402xyz/sdk/next";
const handler = withPQ402({ price: "0.001", asset: "SOL", recipient: "YOUR_SOLANA_ADDRESS" }, () => Response.json({ report: "paid content" }));
export { handler as GET, handler as POST };
```

- `price` is a string in whole SOL or USDC, or a bigint in the smallest unit. Numbers are refused, because floats round.
- `network` is Edgenet unless you set it, and `facilitatorUrl` is PQ402's hosted API. Receipts are checked against its key before your handler runs. For a facilitator of your own, set `receiptKey`.
- `requireQavvi: true` is for Mainnet, and takes only payments that name a review by the optional integration with `@qavvi/capsules`. PQ402 doesn't check Qavvi's signature.
- They take one payment for each request. For prepaid calls, sell [agent credits](https://pq402.com/docs/sessions#credits).

`OPTIONS` and `HEAD` never charge in `withPQ402`, `withPaywall`, `pq402Middleware` and `paywall`. `nextPaywall`, `withPq402Paywall` and `expressPaywall` treat them like any other method, so one that carries a payment is charged. Put CORS middleware before the paywall: the last three answer a preflight with 402, which browsers take as a refusal. Set `origin` behind a proxy. If your `next.config` has a `basePath`, give the paywall and `requireReceipt` the same `basePath`. [Code to copy](https://pq402.com/docs/paywalls)

A paid URL can have up to 2,048 characters, percent-encoded and with its query. A longer one gets 414 `url_too_long` before the paywall shows a price or reads a payment. The receipt repeats the URL in a header, and Node.js reads only 16 KB of headers.

An address that has never held SOL can't receive less than 890,880 lamports, and a smaller payment is refused with `settlement_failed`. Price above that or fund the address first. [See why a payment was refused](https://pq402.com/docs/paywalls#refusals).

## Access by receipt

From 0.8.0. Someone who has paid can come back without an account or a second payment, and your server checks the receipt offline.

```ts
import { requireReceipt } from "@pq402xyz/sdk/express"; // or /hono, or /next with a handler as second argument

app.get("/download", requireReceipt({
  origin: "https://shop.example", // this server, as buyers see it
  payTo: "YOUR_SOLANA_ADDRESS",
  network: "solana-edgenet-pq",
  asset: "SOL",
  minAmount: 1_000_000,
  resource: "https://shop.example/report", // what they paid for. The default is the requested URL
}), (req, res) => res.sendFile("/srv/report.pdf"));

// The buyer
const url = "https://shop.example/download";
await fetch(url, { headers: createReceiptProof({ receipt, key: agent, url }), redirect: "error" });
```

**Receipts are public, so a copied one opens nothing.** `createReceiptProof` signs the method, URL, receipt, time and a random nonce with the key that paid. The proof works once, within 60 seconds.

- **Edgenet:** `key` is the ML-DSA-44 wallet that the receipt names as payer.
- **Mainnet Bridge:** `key` is your ML-DSA-65 `authorizationKey`. Also pass the `authorization` you paid with, `payment.payload.payload.authorization`, so save both. A receipt that names no authorization can't be used here.
- **Set the price.** Whoever paid chose the `resource` in the receipt, so `minAmount` has to be the price of what the route opens. With a split payment, it counts only your share.
- **Several servers** need a shared `nonceStore`, such as `RedisRestPaymentStore`. The default remembers proofs in one process.
- **Bodies aren't covered** by the proof, and neither is what the handler does. The middleware never reads the body.
- **Headers** are about 11 KB on Edgenet and 13 KB with Bridge, or 15 KB for a split payment with a review. Each character of the paid URL adds about 1.3 bytes on Edgenet and 2.7 with Bridge. A facilitator of your own adds 2.6 KB for its key. Node.js accepts 16 KB in all and answers 431 above that, before your code runs. Raise it for every Bridge route: `node --max-http-header-size=32768`, or `createServer({ maxHeaderSize: 32768 }, app)`. You can also check once, then set your own session cookie.
- **`allowBearer: true`** drops the proof. Then anyone who finds a buyer's receipt gets in, so use it only for what you would show to anyone.

The handler finds `{ receipt, payerProven }` in `res.locals.receiptAccess`, `c.get("receiptAccess")` or `context.receiptAccess`. [Status codes](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#from-access-by-receipt)

`verifyReceipt(input, options)` only checks. It takes any PQ402 receipt, as an object, JSON or header value, and makes no network call:

```ts
const checked = verifyReceipt(untrusted, { payTo, network: "solana-edgenet-pq", asset: "SOL", minAmount: 1000 });
if (checked.valid) use(checked.receipt); // else checked.reason
```

The signer has to be pq402.com's published key, or one of your `trustedKeys`. An option that is `undefined` throws, so a missing setting can't switch a check off.

## Payment links and checkouts

From 0.7.0. [Checkout Links](https://pq402.com/pay) hosts the page, and the money goes straight to your wallet. On your server:

```ts
import { createCheckoutSession } from "@pq402xyz/sdk";

export async function startCheckout(orderId: string) {
  const { session, url } = await createCheckoutSession({
    mode: "product",
    merchantName: "Example Shop",
    title: "Quarterly report",
    network: "solana-edgenet-pq",
    asset: "SOL",
    payTo: "YOUR_SOLANA_ADDRESS",
    lineItems: [{ description: "Report, PDF", quantity: 1, unitAmount: "2000000" }],
    orderId,
    webhookUrl: "https://shop.example/api/pq402",
  }, { merchantToken: process.env.PQ402_MERCHANT_TOKEN! });
  return { checkoutId: session.id, url };
}
```

| Function | Use |
|---|---|
| `createPaymentLink(input, options)` | A link that can be paid any number of times. Without `merchantToken`, the answer has a new one, shown once |
| `createCheckoutSession(input, options)` | A checkout for one order. `idempotencyKey` makes a repeat safe |
| `getCheckout(idOrUrl)` | What anyone may see of a checkout |
| `payCheckout(idOrUrl, options)` | Pays one, and checks the order before signing and the receipt after. Mainnet needs `wallet`, `authorizationKey` and a limit |
| `setFulfillment(idOrUrl, fulfillment, options)` | Replaces what a checkout unlocks, or removes it with `null` |
| `getFulfillment(purchase, unlockKey)` | Opens a purchase again |
| `verifyCheckoutReceipt(record, publicKey)` | Whether a receipt was signed for exactly this order |
| `Pq402CheckoutButton`, `openCheckout` from `@pq402xyz/sdk/react` | A button that opens the checkout in a dialog. React 18 or later |

- **Instant access**, from 0.8.0: with `fulfillment: { kind, value, label }`, the buyer gets a private link (`url`), an `invite`, a `license` key or a `text` once the payment has settled. `payCheckout` returns it decrypted, with the `unlockKey` that opens it again. Save that key: without it, only the seller can help. The value is the seller's own text, so treat it as data.
- **Deliver after the signed webhook**, not after `onSuccess`, which anyone in the browser can call. Match its `checkoutId` with a checkout that you created: anyone can create one with your URL.
- **A strict Content Security Policy** needs `frame-src https://pq402.com`.
- **Errors** are a `CheckoutError` with a `code`, and `paid`: `no` or `unknown`. If it is `unknown`, look up `payment` before you pay again.

[Code to copy](https://pq402.com/docs/checkout) · [Protocol](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#pq402-pay)

## Give an agent a payment tool

From 0.7.0, in `@pq402xyz/sdk/agents`:

```ts
import { createPq402Tool } from "@pq402xyz/sdk/agents";

export const tool = createPq402Tool({
  allowedOrigins: ["https://pq402.com"],
  maxPerCall: 2_000_000n, // lamports of test SOL
  budget: 20_000_000n, // in total, until this process restarts
});
```

Give the model `tool.anthropic`, `tool.openai` (Responses API) or `tool.openaiChat` (Chat Completions), and run what it asks for with `tool.execute(args)`, which never throws. `createPq402Fetch` takes the same limits and returns a `fetch` that pays.

- The model picks a URL and a method. The origins, limits and wallet are in your code.
- Pass `signer` to pay from your own ML-DSA-44 wallet. Without it, each payment uses a temporary wallet with free test SOL.
- Only `GET` is allowed unless you set `allowedMethods`. Mainnet payments are refused unless you set `mainnet`, with its own limits and an optional [`review`](#optional-a-review-by-qavvi).
- A payment whose outcome is unknown counts against the budget, and the SDK never sends it again. The tool reports `payment_outcome_unknown` with the payment, and `createPq402Fetch` throws it. Don't pay again: look up its transaction. For standard x402, an ID that isn't found proves nothing, so look at the wallet's latest transactions.
- On Deno, `fetch` can repeat a paid request by itself if the answer is lost. It is the same transaction, so it can't be charged twice, but `createPq402Client` and `sendPayment` then return a 402 with `transaction_replayed`. The first copy probably paid, so don't pay again.
- To test with `pq402 dev`: a `local-sim` payment trusts the facilitator at the seller's own origin. For your own server, set `api: "http://localhost:4020/api/v1"`. The tool doesn't say why a payment failed. `createPq402Fetch` has the reason in `error.cause`.
- Treat what comes back as data, not instructions.

### Add a spending policy

From 0.11.0. A policy adds limits for any 24 hours, an end date, a stop and an automatic freeze:

```ts
import { createPq402Tool, createSpendingPolicy } from "@pq402xyz/sdk/agents";

export const policy = createSpendingPolicy({
  test: {
    perDay: { lamports: 10_000_000n }, // in any 24 hours, to everyone together
    perSellerPerDay: { lamports: 5_000_000n },
  },
  expiresAt: "2027-12-31T00:00:00Z", // no payment from this time on
  freezeAfter: 3, // blocked payments in a row
});

export const tool = createPq402Tool({
  allowedOrigins: ["https://pq402.com"],
  maxPerCall: 2_000_000n, // lamports of test SOL
  budget: 1_000_000_000n, // in total until a restart, not per day
  policy,
});
```

From your own code, never from a tool that the model has:

```ts
await policy.stop(); // blocks every payment that hasn't left yet
console.log(await policy.status()); // the state, and what is used and left
await policy.resume(); // ends a stop or a freeze
```

Without a `store`, a restart forgets what was spent, and also a stop or a freeze. To keep them, add `store: fileStore("/var/lib/my-agent/policy.json")` to the policy:

```ts
import { readFile, rename, writeFile } from "node:fs/promises";
import type { PolicyStore } from "@pq402xyz/sdk/agents";

/** Keeps a policy in a file: always the same absolute path, used by one process at a time, where the model can't write. */
export function fileStore(path: string): PolicyStore {
  return {
    async read() {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; // the first start
        throw error;
      }
    },
    async write(state) {
      await writeFile(`${path}.new`, state, { mode: 0o600 });
      await rename(`${path}.new`, path);
    },
  };
}
```

- Without `policy`, no policy applies. `policy: undefined` throws, so a missing setting can't switch the limits off.
- `maxPerCall` and `budget` still apply. `budget` is a total until a restart, not per day. Once it is used up, every payment is refused and counts towards a freeze, and `resume` doesn't help.
- `status()` gives `state` (`active`, `stopped`, `frozen` or `expired`), `expiresAt`, `blocked` (in a row), `freezeAfter` and `limits`, each with `network`, `asset`, `seller` (null for everyone together), `limit`, `used` and `remaining`. Amounts are text.
- `onEvent` gets `{ type: "blocked", reason, payment }`, or a `type` of `frozen`, `stopped` or `resumed`. `payment` has `seller`, `network`, `asset` and `amount` as text. Errors in `onEvent` are ignored.
- `stop`, `resume` and `status` throw if the store fails. A stop that couldn't be saved lasts until a restart. Call `stop` in the agent's own process: from another one with the same store, it only blocks payments that start later.
- Once you set a daily limit, a network or asset without one is refused. So this example refuses real money, whose limits go in `mainnet`.
- Each refusal has a code, such as `over_day_limit`, and nothing was paid. If the store fails, every payment is refused. If the process ends during a payment, a store counts that payment for 48 hours instead of 24.
- A stop can't call back a payment that already left. `resume` restores no money.
- Use one policy object in one process. `payCheckout`, `bridgeFetch`, sessions and the `pq402` command don't use it.
- The rules run in your program, not on the blockchain. Whoever has the wallet's key can ignore them, so keep little in the wallet. [All rules](https://pq402.com/docs/agents) and [what they don't cover](https://github.com/pq402/pq402/blob/main/docs/THREAT-MODEL.md#spending-policies).

## Encrypt a paid answer

From 0.7.0. A buyer sends an ML-KEM-768 public key (FIPS 203) in `X-PQ402-KEM-Public-Key`, and the seller encrypts the answer to it with AES-256-GCM:

- `generateKemKeypair()` makes the buyer's key. Use a new one for each request.
- `await encryptPaidResponse({ publicKey, receiptId, body })` is for the seller. `body` is text or bytes.
- `await decryptPaidResponse({ secretKey, receiptId, envelope })` is for the buyer, and returns bytes. It throws `ResponseEncryptionError` for a wrong key, a changed envelope or another receipt.

`receiptId` is the receipt's `hash`. Verify the receipt first, and check that its `transaction` is your payment. It shows that the payment was confirmed, not who encrypted the answer: anyone who knows the public key can encrypt to it. HTTPS is what shows that the answer came from the seller. The paid APIs on pq402.com accept the header, and return the envelope as `encrypted`. Send the payment in the body, as `createPq402Client` does, because it is too large for most servers' headers. [Code to copy](https://pq402.com/docs/encryption)

## Pay by session

From 0.7.0, on Edgenet with test SOL. One deposit, then a signed voucher for each call instead of a transaction:

```ts
import { createSessionClient, type TxV2Signer } from "@pq402xyz/sdk";

export async function readSlot(wallet: TxV2Signer) {
  const session = createSessionClient({ wallet });
  await session.open({ cap: 1_000_000n }); // the deposit, in lamports
  try {
    return (await session.call("edgenet/slot")).result;
  } finally {
    await session.close(); // sends the unspent balance back to the wallet
  }
}
```

Vouchers are off-chain ML-DSA-65 claims, settled against the session deposit. The facilitator holds that deposit and enforces the cap, so you trust it for up to the cap.

- **Always close.** The session key is in memory unless you pass `sessionKey`. Without it, nobody can claim the unspent balance.
- After `outcome_unknown`, make the same call again. It sends the same signed request, which can't be charged twice.
- `session.call(endpoint, input, { encrypt: true })` gets the answer encrypted to a new ML-KEM-768 key, which the voucher covers. From 0.8.0.
- `lifetimeMs` is 15 minutes by default, and at most an hour. An expired session can still be closed for 7 days.

[Endpoints, prices and messages](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#sessions)

## Sign webhooks

From 0.7.0, for webhooks between your own servers, and for the ones that Checkout Links sends. `signSettlementWebhook({ body, secretKey })` returns the headers to send, signed with ML-DSA-65. `await verifySettlementWebhook({ body, headers, publicKey, seen })` returns `{ valid: true, eventId, timestamp }`, or `valid: false` with a `reason`.

Pin the sender's key and pass the exact body text. A timestamp more than five minutes off is refused. `seen` is where you record each event ID, because a webhook can arrive twice. [Code to copy](https://pq402.com/docs/webhooks)

From 0.9.0, `verifyPQ402Webhook({ rawBody, signature, timestamp, publicKey, maxAgeSec })` checks the `X-PQ402-Signature` and `X-PQ402-Timestamp` headers that Checkout Links sends too. The key is `keys.webhook.publicKey` in [`/.well-known/pq402.json`](https://pq402.com/.well-known/pq402.json): copy it once, and keep it on your server.

## Mainnet Bridge Mode

**Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.** Bridge Mode does not make a Mainnet wallet or transfer post-quantum. It moves real money, and payments can't be reversed. Start with small amounts.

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
| `no` | No money reached the seller. Delete what `onSigned` saved, then you can start again |
| `unknown` | Look up `payment.transaction` first. `broadcastBridgePayment(payment, rpc)` can safely send the same transaction again |
| `yes` | Don't pay again. `sendPayment(payment)` shows the proof again, for up to 24 hours |

Use `onSigned` to save the payment before it is sent. To send an old saved payment again, use an RPC server with the full history, because one without it can't find an old transfer. For a browser or hardware wallet, pass your own `{ address, signTransaction }`.

Use `beforeSign` for a check of your own. It gets the terms and the unsigned transaction before the wallet does, and nothing is signed if it throws.

With `bindTransaction: true`, the authorization also names the [digest of the exact transaction](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#the-digest-of-the-exact-transaction). If the wallet changes one byte, nothing is sent, and the facilitator refuses any other transaction. The receipt then holds `transactionDigest`, `messageSha256` and `messageBlake3`, and `digestBridgeTransaction(transaction)` computes them again. It is off by default, because some browser wallets add instructions of their own. It needs version 0.8.0, also for the facilitator.

### Optional: a review by Qavvi

[`@qavvi/capsules`](https://www.npmjs.com/package/@qavvi/capsules) is a separate open-source package. Its Intel TDX worker can review a payment's terms before your wallet signs. PQ402 doesn't need it or install it, and it needs Node.js 22.13 or later:

```bash
npm install @qavvi/capsules
```

```ts
import { bridgeFetch, type BridgePaymentOptions } from "@pq402xyz/sdk";
import { createQavviBridgeReview } from "@pq402xyz/sdk/qavvi";

// Your options hold your wallet, authorization key, RPC server and limits.
export const payReviewed = (url: string, options: BridgePaymentOptions) =>
  bridgeFetch(url, undefined, {
    ...options,
    // Runs before anything is signed. Its digest goes into the authorization and receipt.
    review: createQavviBridgeReview(),
  });
```

- **It reviews the terms, not the transaction.** Qavvi accepts only a bare transfer, and a PQ402 transaction also has fee instructions and a memo. So it reviews a stand-in with the same payer, recipient, amount and blockhash. PQ402 checks the signed transaction itself: it decodes every instruction (both fee settings, each transfer and the memo) and compares it with the terms, before the review and again before signing. `onReview` gets the list as `review.inspection.instructions`.
- **The two are tied together.** The review names the hash of the authorization's fields. The ML-DSA-65 authorization and receipt then name the review's digest, so neither can be swapped later.
- **It fits one transaction only.** From 0.8.0, those fields include the digest of the exact transaction, as with `bindTransaction`. So the review can't be used for another one, and PQ402 refuses any other bytes. Qavvi still sees only the stand-in.
- **PQ402's facilitator doesn't check the review.** It copies the digest. `verifyQavviReviewBinding({ evidence, authorization, receipt, receiptKey, transaction })` checks the link and, if you pass the signed `transaction`, that it is the authorized one, and `verifySolanaReview` from `@qavvi/capsules` checks the review itself.
- **The receipt holds the result.** From 0.9.0, `qavviVerdict` in the signed receipt has the review's ID, the hash of its policy, the transaction's digest and the time. `checkQavviVerdict(receipt.fields)` compares them with the payment offline, and `pq402 verify` shows them. It is what the payer's client reported: only the evidence proves it.
- **Split payments** get one review for each recipient.
- **It fails closed.** If the review fails or Qavvi can't be reached, nothing is signed. From 0.12.0, the agent tools then answer `review_failed`.
- **It sends the terms**, encrypted for the worker, to `qavvi.xyz`. You trust Qavvi's package to check the worker. PQ402 hasn't audited it.

`createQavviEdgenetGuard({ maxLamports })` is the same idea for test payments on Edgenet, as `beforeEdgenetSign` in `preparePayment` and `createSessionClient`. It refuses a payment above `maxLamports` with a `QavviPolicyError` before anything is signed.

`review` needs version 0.7.0. Without it, `beforeSign: createQavviBridgeGuard()` runs the same review and names it nowhere. Both take `onReview`, which hands you each review that passed. `reviewBridgeSolPaymentWithQavvi` and `reviewBridgeUsdcPaymentWithQavvi` do one review without paying. A review's `evidence` holds the payment in clear text, so keep it out of logs. The transfer still settles with Ed25519.

To check Mainnet payments with your own facilitator, give it an RPC server you trust and a store that survives a restart: `createFacilitator({ mainnetRpc: new MainnetRpc({ url }), store })`.

## Standard x402 payments

From 0.12.0. With `exact`, a paywall also takes USDC payments on Solana from standard x402 clients with an ordinary wallet. It is off by default.

**Not tested with real money.** Standard x402 payments have been tested only on an offline Solana chain. No payment with real money or on devnet has been made with this code yet, and it has had no independent audit. Start with small amounts. Phantom and Solflare can add guards to a payment, which are extra safety checks. The [ones they were seen to add](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#guards-that-wallets-add) are accepted by `createExactFacilitator`.

```ts
import { nextPaywall, PQ402_API_BASE } from "@pq402xyz/sdk";
import { NETWORK_SOLANA_MAINNET, standardExact } from "@pq402xyz/sdk/x402";

const payTo = "YOUR_MAINNET_WALLET"; // it needs a USDC account already

const handler = nextPaywall(async () => Response.json({ report: "paid content" }), {
  networks: ["solana-mainnet-bridge"], // real money
  priceUsdc: 10_000, // 0.01 USDC
  payTo,
  facilitatorUrl: PQ402_API_BASE,
  exact: standardExact({
    network: NETWORK_SOLANA_MAINNET,
    amount: 10_000,
    payTo,
    facilitatorUrl: "https://facilitator.example", // your x402 facilitator
  }),
});

export { handler as GET, handler as POST };
```

These are ordinary Ed25519 payments. Nothing about them is post-quantum. They have no ML-DSA authorization and no receipt, so `withPQ402` and `pq402Middleware` don't offer them.

The facilitator is your choice. pq402.com settles standard payments only if its `/supported` lists `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, and this is off by default. If your facilitator doesn't list the network, the paywall leaves the standard offer out and logs nothing.

To pay standard x402 sellers, set `mainnet.standardExact: true` in `createPq402Fetch`, or use `exactFetch` with a `maxAmount`. Both also run in browsers with `AbortSignal.timeout` (Chrome and Edge 103, Firefox 100, Safari 16; only Chromium was tested), if the seller and your RPC server allow your page with [CORS](https://pq402.com/docs/paywalls#cors). Visitors can read a key in the RPC server's URL. To survive a reload, call `prepareExactPayment`, and before you call `sendExactPayment`, save the payment with `JSON.stringify`, together with the request's method, headers and body. Send the saved payment again with the same ones. If the seller has served it already, you get the proof that you paid, but not the content again. `createPq402Fetch` and `createPq402Tool` give you no moment to save a standard payment before it is sent, so a reload loses track of it. `createExactFacilitator` settles standard payments, and its key pays the network fees. On Mainnet it needs a shared `store`, the smallest payment for each token in `assets`, and a `feeBudget`. Keep at least 0.001 SOL on the key. Below that, `isReady()` is false. To run it as an HTTP service, [copy this server](https://pq402.com/docs/sdk#exact-facilitator-server). [How it works and what isn't supported](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#standard-x402-payments) · [Risks](https://github.com/pq402/pq402/blob/main/docs/THREAT-MODEL.md#standard-x402-payments)

## Run your own facilitator

`createFacilitator()` returns `verify`, `settle`, `recoverReceipt`, `getSupported` and `getStatus`. If you run more than one server, give them a shared `store`, such as `RedisRestPaymentStore`. Otherwise, the same payment could be used on two servers at once. The Redis database must never evict keys (`noeviction`): an evicted claim lets a payment be used again. Set `apiBase` to your own address, which `/status` and `/supported` report. For the whole site with payment links, set [`PQ402_PUBLIC_URL`](https://github.com/pq402/pq402#run-the-site-and-facilitator).

From 0.10.0, `recoverReceipt(request)` returns the receipt of a settled payment again, to whoever sends the same payment and terms as `settle` got. It settles nothing, so never deliver again for it. A receipt that had to be signed again has another `hash`, so compare `fields.transaction` to recognize a payment. `MemoryPaymentStore` and `RedisRestPaymentStore` keep what it needs for as long as the payment counts as used. A store of your own with only `claim` and `release` works as before, without recovery. [How it works](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md#when-a-receipt-is-lost).

## More

- [Documentation](https://pq402.com/docs): guides, and the [SDK reference](https://pq402.com/docs/sdk)
- [Examples](https://github.com/pq402/pq402/tree/main/examples): Express, Hono, Next.js and an autonomous agent
- [Protocol](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md) and [wire format](https://github.com/pq402/pq402/blob/main/docs/WIRE-FORMAT.md)
- [What version 2 transactions change in client code](https://github.com/pq402/pq402/blob/main/docs/TRANSACTION-V2.md)
- [Threat model](https://github.com/pq402/pq402/blob/main/docs/THREAT-MODEL.md) and [security policy](https://github.com/pq402/pq402/blob/main/SECURITY.md)
- [Changelog](https://github.com/pq402/pq402/blob/main/CHANGELOG.md)
- [pq402.com](https://pq402.com)

MIT license.
