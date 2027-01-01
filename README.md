<p align="center">
  <a href="https://pq402.com"><img src="apps/web/public/og/home.png" width="100%" alt="PQ402. Post-quantum payments for AI agents. A wallet, a spending limit and a way to pay on Solana."></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@pq402xyz/sdk"><img src="https://img.shields.io/npm/v/@pq402xyz/sdk?label=%40pq402xyz%2Fsdk&color=ff4b1f" alt="@pq402xyz/sdk on npm"></a>
  <a href="https://crates.io/crates/pq402-wire"><img src="https://img.shields.io/crates/v/pq402-wire?label=pq402-wire&color=ff4b1f" alt="pq402-wire on crates.io"></a>
  <a href="https://github.com/pq402/pq402/actions/workflows/ci.yml"><img src="https://github.com/pq402/pq402/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/pq402/pq402"><img src="https://api.scorecard.dev/projects/github.com/pq402/pq402/badge" alt="OpenSSF Scorecard"></a>
  <a href="https://www.bestpractices.dev/projects/19040"><img src="https://www.bestpractices.dev/projects/19040/badge" alt="OpenSSF Best Practices"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-ff4b1f" alt="MIT license"></a>
</p>

**Post-quantum payments for AI agents on Solana.** PQ402 is a TypeScript SDK, an MCP server and a hosted API for HTTP 402 payments. An agent pays for an API within the limit you set, and gets a receipt signed with ML-DSA-65 for each PQ402 payment. Sellers can accept SOL and USDC on Solana Mainnet.

[Website](https://pq402.com) · [Docs](https://pq402.com/docs) · [Examples](examples) · [Protocol](docs/PROTOCOL.md) · [Wire format](docs/WIRE-FORMAT.md) · [Version 2 guide](docs/TRANSACTION-V2.md) · [OpenAPI](spec/openapi.yaml) · [Threat model](docs/THREAT-MODEL.md) · [Changelog](CHANGELOG.md)

> **Beta, with no independent security audit.** Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. Transfers signed with ML-DSA-44 don't settle on Mainnet yet. They run in the local simulator, and on Solana Edgenet while that temporary test network is up. Its SOL has no value.

## Quickstart

Pay for a request with simulated SOL. You need Node.js 20.19 or later, and no account or wallet. Start the simulator, then pay from another terminal:

```bash
npx @pq402xyz/sdk dev
```

```bash
npx @pq402xyz/sdk pay http://localhost:4020/protected
```

It makes a temporary wallet, funds it, pays, checks the receipt and prints the answer, which is shortened here:

```text
No --key given. Funding a temporary wallet with simulated SOL: SbU9hBwTSe6hQsMsgB7JBSdCfjGD4qTxV1gYry5wGde
paying       1000 lamports of simulated SOL to 9nUWZ9SnwWF4yh1k73LA81HXiP5dfEsdEMbB7Fnekytp
transaction  e814f6ce67ca69577b86ebf0c5dcf2fb0e87ee55e54cbce9316f1e19a65070d3
response  HTTP 200
receipt   valid, signed by the local simulator for this payment
note      simulated: no real network, SOL or value
{"ok":true,"resource":"pq402-local-demo","simulated":true,…}
```

The [local simulator](#build-offline) makes real signatures and receipts on your computer, with simulated money. Payments to pq402.com with test SOL need Solana's test network, which is temporary. Solana can end or reset it at any time, and [pq402.com/status](https://pq402.com/status) shows whether it is running.

Charge for a route of your own:

```ts
// app/api/report/route.ts
import { nextPaywall, PQ402_API_BASE } from "@pq402xyz/sdk";

const handler = nextPaywall(async () => Response.json({ report: "paid content" }), {
  priceLamports: 1_000_000, // 0.001 SOL
  payTo: "YOUR_SOLANA_ADDRESS",
  facilitatorUrl: PQ402_API_BASE,
});

export const GET = handler;
export const POST = handler;
```

`npx @pq402xyz/sdk keygen` makes an address for the test network and saves its seed in `pq402-key.json`. Don't commit that file. An ordinary Solana address works there too, and Mainnet needs one.

[API paywalls](https://pq402.com/docs/paywalls) has the code for Next.js, Hono and Express.

## Documentation

The full guide is at [pq402.com/docs](https://pq402.com/docs). Add `.md` to the address of any page to get it as Markdown.

| To do this | Read |
|---|---|
| Start | [Quickstart](https://pq402.com/docs/quickstart) · [How PQ402 works](https://pq402.com/docs/how-it-works) · [Networks](https://pq402.com/docs/networks) · [Go-live checklist](https://pq402.com/docs/go-live) |
| Accept payments | [Checkout links](https://pq402.com/docs/checkout) · [Embed and React](https://pq402.com/docs/embed) · [Webhooks](https://pq402.com/docs/webhooks) · [API paywalls](https://pq402.com/docs/paywalls) · [Bridge Mode](https://pq402.com/docs/bridge) |
| Give an agent a wallet | [Agent payments](https://pq402.com/docs/agents) · [MCP server](https://pq402.com/docs/mcp) · [Agent Skill](https://pq402.com/docs/agent-skill) · [Sessions and credits](https://pq402.com/docs/sessions) · [Encrypted responses](https://pq402.com/docs/encryption) |
| Build and test | [Local simulator](https://pq402.com/docs/local) · [Verify receipts](https://pq402.com/docs/receipts) · [Command line](https://pq402.com/docs/cli) · [SDK reference](https://pq402.com/docs/sdk) |
| Look something up | [API reference](https://pq402.com/docs/api) · [Errors](https://pq402.com/docs/errors) |

## Accept payments

[Checkout Links](https://pq402.com/pay) are payment pages for people and AI agents. The money goes straight to your wallet, and PQ402 never holds it. There is no sign-up, and no protocol fee in beta.

```ts
import { createPaymentLink } from "@pq402xyz/sdk";

const { url, merchantToken } = await createPaymentLink({
  mode: "product",
  merchantName: "Example Shop",
  title: "Quarterly report",
  network: "solana-edgenet-pq", // or "solana-mainnet-bridge" for real SOL or USDC
  asset: "SOL",
  payTo: "YOUR_SOLANA_ADDRESS",
  lineItems: [{ description: "Report, PDF", quantity: 1, unitAmount: "2000000" }],
});
```

It also has single-use checkouts for an order, splits between up to three wallets, promo codes, signed webhooks, a dialog for your own site, and public receipts that prove each line of the order. [Guide for sellers](https://pq402.com/docs/checkout) · [What to trust](docs/THREAT-MODEL.md#pq402-pay)

## Try it in the browser

<p align="center">
  <a href="https://signer.pq402.com"><img src="docs/assets/pq402-signer.png" width="520" alt="The PQ402 signer: a handheld whose screen generates an ML-DSA-44 keypair, builds a Solana TransactionV2, signs it twice and verifies both signatures, entirely in a browser tab on the Edgenet test network."></a>
</p>

<p align="center"><a href="https://signer.pq402.com"><b>Try the live signer</b></a>: press A and ML-DSA-44 generates a keypair and signs a Solana TransactionV2 in your browser, then verifies both signatures. The key never leaves the tab.</p>

| Page | What it does |
|---|---|
| [Signer](https://signer.pq402.com) | Generate an ML-DSA-44 keypair and sign a Solana TransactionV2 in your browser, then verify both signatures. Test network, nothing is broadcast |
| [Checkout Links](https://pq402.com/pay) | Create a checkout link, pay it with test SOL, and see its receipt. The [dashboard](https://pq402.com/pay/dashboard) lists payments and webhook deliveries |
| [Run an Agent](https://pq402.com/agent) | Give an agent a task and a limit, and it buys live Solana data. Pay in SOL on Mainnet, approving each payment in your own wallet, or try it free with test SOL. ML-DSA-65 signs the authorization and the receipt; Mainnet transfers settle with Ed25519. Mainnet is offered only while its wallet and RPC are available. [How it works](https://pq402.com/docs/agent-chat) |
| [Agent Sessions](https://pq402.com/agent) | Sign a spending limit for an AI agent with ML-DSA-65, then watch one payment settle and an overspend get blocked. Or open a prepaid session and pay for each call with a signed voucher. PQ402's facilitator enforces both limits; they aren't on-chain. Uses test SOL |
| [Agent Sandbox](https://pq402.com/sandbox) | One program buys a tool call from another over MCP: x402 terms, a prepaid session, an ML-DSA-65 voucher and an ML-KEM-768 encrypted result. Shows every request with its measured time. Uses test SOL |
| [Paid APIs](https://pq402.com/directory) | Three APIs that charge test SOL over HTTP 402, with code to copy. All three are listed on [402 Index](https://402index.io), where pq402.com is a verified domain |
| [Quantum Risk Score](https://pq402.com/check) | Grades a Mainnet address from A to F by whether its Ed25519 public key is exposed and how much SOL it holds. Read-only, and the page shows the whole rubric |
| [Solana 3.0 Readiness](https://pq402.com/readiness) | Scans a public GitHub repository for code that Solana's larger transactions or TransactionV2 will break, and lists scores of known ones by commit. A static heuristic check, not an audit |
| [Receipt Verifier](https://pq402.com/verify) | Checks a receipt's ML-DSA-65 signature in your browser, from JSON, a file or a pq402.com receipt link. Once the page has loaded, JSON and files work offline |

## Command line

`npm install -g @pq402xyz/sdk` installs the command as `pq402`:

| Command | What it does |
|---|---|
| `pq402 keygen [--out file]` | Saves the seed of a new ML-DSA-44 wallet in `pq402-key.json`, or in `file`, and prints its address. Don't commit the file |
| `pq402 pay <url> [--max-lamports n] [--key file] [--receipt file]` | Requests a URL and pays if it answers 402. Without `--key` it uses a temporary wallet |
| `pq402 verify <receipt> [--pay-to address] [--min-amount n] [--max-age s] …` | Checks a receipt file or JSON offline, and what you require of the payment. Exits with 0 if it is valid, matches and the signer is trusted, 1 if it is invalid or doesn't match, 2 for wrong usage, 3 if the signer is unknown |
| `pq402 check <address> [--json]` | Reports whether a Mainnet address exposes its Ed25519 public key |
| `pq402 audit <address...> [--json]` | Grades up to 25 Mainnet addresses, for scripts and CI. From 0.7.0 |
| `pq402 scan [path] [--format f] [--fail-under n]` | Looks for code that Solana's larger transactions, TransactionV2 or ML-DSA-44 wallets will break. Works offline. [Rules, score and GitHub Action](docs/READINESS-SCAN.md). From 0.8.0 |
| `pq402 status [--json]` | Shows the health of the hosted facilitator |
| `pq402 dev [--port n]` | Runs a local simulator, so you can build and test offline |

## Build offline

`pq402 dev` runs a facilitator and a simulated ledger on your computer. Nothing leaves it, so it keeps working if the test network isn't running.

```bash
npx @pq402xyz/sdk dev
```

In another terminal:

```bash
npx @pq402xyz/sdk pay http://localhost:4020/protected
```

The signatures, size limit, transaction IDs, replay protection and receipts are real. The ledger and its money are simulated, and every payment and receipt is labeled `local-sim`. The [SDK guide](packages/sdk/README.md) covers testing your own paywall and what the simulator leaves out.

## Use it from Claude or Cursor

[`@pq402xyz/mcp`](packages/mcp) is a Model Context Protocol server with five tools: check a wallet, show the facilitator's status, make a wallet, verify a receipt and pay a URL.

Add this to `claude_desktop_config.json` for Claude Desktop, or `~/.cursor/mcp.json` for Cursor:

```json
{
  "mcpServers": {
    "pq402": {
      "command": "npx",
      "args": ["-y", "@pq402xyz/mcp"]
    }
  }
}
```

It pays with test SOL only, and at most 0.01 SOL for each payment. The model can lower that cap but not raise it.

## MCP server on Glama

[PQ402 on Glama](https://glama.ai/mcp/servers/pq402/pq402) is the listing for `@pq402xyz/mcp` in Glama's directory of MCP servers.

## Use the SDK

```bash
npm install @pq402xyz/sdk
```

Save this as `pay.mjs`:

```js
import {
  agentFromKeypair, base58Encode, createPq402Client,
  deriveMlDsa44Keypair, PQ402_API_BASE, randomWalletSeed,
} from "@pq402xyz/sdk";

// A new ML-DSA-44 wallet, funded with Edgenet test SOL.
const agent = agentFromKeypair(deriveMlDsa44Keypair(randomWalletSeed()));
await fetch(`${PQ402_API_BASE}/demo/faucet`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ address: base58Encode(agent.address) }),
});

// Works like fetch. A 402 is paid on Solana Edgenet and the request is retried.
const client = createPq402Client({ keys: { agent } });
const response = await client.fetch(`${PQ402_API_BASE}/demo/protected`);
console.log(response.status, (await response.json()).transaction);
```

```bash
node pay.mjs
```

It prints `200` and a transaction ID. Paste the ID into the [verifier](https://pq402.com/verify) to check it.

## How it works

```mermaid
flowchart LR
    P["<b>Payer</b><br/>signs with ML-DSA-44"]
    S["<b>Your server</b><br/>SDK paywall"]
    F["<b>Facilitator</b><br/>pq402.com/api/v1 or your own"]
    E["<b>Solana Edgenet</b><br/>TransactionV2, 0x82"]
    R[("Replay store")]
    P -- "1. request" --> S
    S -- "2. HTTP 402 and price" --> P
    P -- "3. signed payment" --> S
    S -- "4. verify and settle" --> F
    F -- "5. reserve the ID" --> R
    F -- "6. co-sign with ML-DSA-44, send" --> E
    F -- "7. ML-DSA-65 receipt" --> S
    S -- "8. resource and receipt" --> P
```

- **The payer** signs one exact transfer. Nobody else can change it.
- **The facilitator** pays the network fee. It signs only that transfer, and each payment is used once.
- **The seller** is paid directly on-chain. The facilitator holds money only for a [session](docs/THREAT-MODEL.md#sessions), whose deposit it keeps until the session closes.

HTTP 402 is one way to use it. The SDK's wallet, transaction and receipt functions also work on their own.

| Works today | Doesn't yet |
|---|---|
| Dual ML-DSA-44 payments in the local simulator, and on a test network that takes TransactionV2 | Post-quantum transfers on Mainnet, which doesn't accept TransactionV2 |
| ML-DSA-65 receipts | Tokens other than SOL on the test network |
| [Encrypted answers](docs/PROTOCOL.md#encrypted-responses), with ML-KEM-768 | Encrypted requests or payments |
| [Agent sessions](docs/PROTOCOL.md#sessions) on such a test network: off-chain vouchers settled against a deposit | An on-chain program that holds the deposit |
| Paywalls for Next.js, Hono, Express and web-standard servers | Mainnet payments from the command line or the MCP server |
| [Checkout Links](docs/PROTOCOL.md#pq402-pay): links, checkouts and receipts on both networks | Agent credits on Mainnet |
| [Bridge Mode](#mainnet-bridge-mode): Mainnet SOL and USDC, sent with Ed25519 | Tokens other than SOL and USDC on Mainnet |
| [Standard x402 payments](docs/PROTOCOL.md#standard-x402-payments) in USDC, if the seller turns them on: Ed25519 only, with no ML-DSA authorization and no receipt. Nothing about them is post-quantum. From 0.12.0 | Standard x402 payments from smart wallets, or split between sellers |

## Mainnet Bridge Mode

**Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.** Bridge Mode does not make a Mainnet wallet or transfer post-quantum.

It wraps a real SOL or USDC payment in post-quantum proof, so an app can adopt this HTTP 402 flow now and move to native ML-DSA-44 transactions when Mainnet accepts them. The buyer signs what the payment is for before it is sent. The facilitator signs a receipt after Mainnet finalizes it. One transaction unlocks one request, for one exact URL.

It is off unless you name it: `networks: ["solana-mainnet-bridge"]` for a seller, and `bridgeFetch` with a limit for a buyer. See the [SDK guide](packages/sdk/README.md#mainnet-bridge-mode), the [protocol](docs/PROTOCOL.md#mainnet-bridge-mode) and [what can go wrong](docs/THREAT-MODEL.md#bridge-mode-on-mainnet).

Before the wallet signs, a buyer can add a check of their own, or an [optional review](packages/sdk/README.md#optional-a-review-by-qavvi) by `@qavvi/capsules`, a separate open-source package. With `bindTransaction: true`, and always with a review, the authorization also names the [digest of the exact transaction](docs/PROTOCOL.md#the-digest-of-the-exact-transaction), and PQ402 refuses any other bytes.

### Test it with one small payment

`scripts/mainnet-bridge-smoke.mjs` pays 0.0005 SOL from your own burner wallet to another wallet of yours, checks the receipt and finds the payment in the public feed. By default it's a dry run: your Mainnet key signs nothing.

```bash
PQ402_MAINNET_KEYPAIR="$(cat burner.json)" PQ402_SMOKE_RECIPIENT=YOUR_OTHER_WALLET pnpm smoke:mainnet
```

Add `--send` to pay with real SOL. It refuses more than 0.005 SOL and never pays twice for one run. If the outcome is unknown, it says how to finish with `--resume`. `--qavvi` adds a review through the optional integration with `@qavvi/capsules`, in a dry run too, and prints every instruction and the verdict.

## For coding agents

[llms.txt](llms.txt), also at [pq402.com/llms.txt](https://pq402.com/llms.txt), is a short guide for an AI agent adding PQ402 to a project. [AGENTS.md](AGENTS.md) is for one working on this repository.

The [agent skill](skills/pq402/SKILL.md) teaches a coding agent to pay, charge and verify receipts, with limits and safety rules. To add it to Claude Code:

```bash
curl -fsSL --create-dirs -o ~/.claude/skills/pq402/SKILL.md https://pq402.com/skill.md
```

[Agent Skill](https://pq402.com/docs/agent-skill) has the steps for other agents.

## Hosted API

No key needed, except a merchant token to manage your own checkout links:

```bash
curl -s https://pq402.com/api/v1/status
curl -s https://pq402.com/api/v1/supported
curl -i https://pq402.com/api/v1/demo/protected
```

The last one returns `402 Payment Required` and its price. The [OpenAPI spec](spec/openapi.yaml) describes the API, and the [protocol](docs/PROTOCOL.md#hosted-api) lists its limits.

## Examples

Starter templates that each work on their own. [How to copy one](examples/README.md)

| Template | What it shows |
|---|---|
| [express-paywall](examples/express-paywall) | Charge for an Express route |
| [hono-paywall](examples/hono-paywall) | Charge for a Hono route, or any `Request`/`Response` server |
| [nextjs-402-route](examples/nextjs-402-route) | Charge for a Next.js App Router endpoint |
| [agent-client](examples/agent-client) | An agent that pays with ML-DSA-44 and checks the receipt. Also pays on Mainnet with Bridge Mode |
| [qavvi-capsule-bridge](examples/qavvi-capsule-bridge) | A Bridge Mode payment that is signed only after the separate `@qavvi/capsules` package has reviewed its terms |
| [x402-solana-limits](examples/x402-solana-limits) | Spending limits for the separate `x402-solana` client. Those are ordinary Ed25519 payments, not post-quantum |

If you run your own facilitator on more than one server, give them a shared store such as `RedisRestPaymentStore`. If the store is down, payments are refused. [Set up Redis for it](docs/PROTOCOL.md#how-it-settles): no eviction, near your servers, and a plan without a monthly limit of commands.

## Cross-verification

The TypeScript SDK and a separate Rust crate, [`pq402-wire`](https://crates.io/crates/pq402-wire), run against the same [test vectors](spec). CI runs both.

| What is checked | TypeScript SDK | Rust crate |
|---|:---:|:---:|
| TransactionV2 (`0x82`) parsing | Yes | Yes |
| 8,192-byte limit | Yes | Yes |
| No Ed25519 signers | Yes | Yes |
| BLAKE3 transaction ID | Yes | Yes |
| Signer addresses match their ML-DSA-44 keys | Yes | Yes |
| ML-DSA-44 signatures | Yes | Yes |
| ML-DSA-65 receipts | Yes | Yes |
| Amount and recipient | Yes | No |
| Replay | Yes | No |

The Rust crate reads and verifies. It doesn't sign, pay or settle, so a transaction it accepts isn't proof of the right payment. Neither implementation has been audited.

## Benchmarks

The post-quantum cryptography is pure JavaScript, from `@noble/post-quantum` 0.8.1.

<!-- bench:times -->
| Operation | Median (ms) | Mean (ms) | 95th percentile (ms) | Per second |
|---|---:|---:|---:|---:|
| ML-DSA-44 keygen | 0.10 | 0.10 | 0.11 | 10,112 |
| ML-DSA-44 sign | 0.24 | 0.29 | 0.60 | 3,498 |
| ML-DSA-44 verify | 0.10 | 0.10 | 0.10 | 10,162 |
| ML-DSA-65 keygen | 0.18 | 0.19 | 0.19 | 5,386 |
| ML-DSA-65 sign | 0.38 | 0.45 | 0.98 | 2,218 |
| ML-DSA-65 verify | 0.16 | 0.16 | 0.16 | 6,281 |
| TransactionV2: parse and verify both signatures | 0.37 | 0.38 | 0.39 | 2,646 |

Measured on Apple M4 Max, darwin arm64, Node.js v24.10.0, one thread, 2,000 samples each after 300 warm-up runs, 2026-12-25.
<!-- /bench:times -->

Signing time varies because ML-DSA retries until a signature fits its limits. Expect other numbers on other hardware. These times don't include the network.

<!-- bench:sizes -->
| Object | Bytes |
|---|---:|
| ML-DSA-44 typed signature (scheme, bump, key, signature) | 3,734 |
| Two typed signatures | 7,468 |
| Payment message, facilitator is the recipient | 164 |
| Payment message, separate recipient | 196 |
| **Whole transaction, facilitator is the recipient** | 7,632 |
| **Whole transaction, separate recipient** | 7,664 |
| The same transaction in base64 | 10,220 |
| Example payment request body (JSON) | 12,566 |
| The same payment as a base64 header | 16,732 |
| Example receipt header (base64) | 9,984 |
<!-- /bench:sizes -->

The test network's limit is 8,192 bytes for a transaction. Reproduce the tables with `pnpm bench`. [`benchmarks`](benchmarks) has a smaller script and the full byte budget.

## Development

You need Node.js 22.18 or later, or 24, and pnpm 10.

```bash
pnpm install
pnpm build
pnpm test
```

`pnpm test:live` sends a real payment on the test network. [Contributing](CONTRIBUTING.md) covers the Rust setup and every check.

| Path | What it is |
|---|---|
| [`packages/sdk`](packages/sdk) | `@pq402xyz/sdk`: the library, for Node.js and the browser, and the `pq402` command |
| [`packages/mcp`](packages/mcp) | `@pq402xyz/mcp`: the MCP server for AI apps |
| [`packages/adapters`](packages/adapters) | `@pq402xyz/adapters`: the payment tool for the Vercel AI SDK, LangChain.js and the Anthropic SDK |
| [`skills/pq402`](skills/pq402) | The agent skill, also served at [pq402.com/skill.md](https://pq402.com/skill.md) |
| [`crates/pq402-wire`](crates/pq402-wire) | Rust parser and verifier for transactions and receipts |
| [`spec`](spec) | Test vectors and the OpenAPI spec |
| [`tests`](tests) | Conformance, fuzz and OpenAPI tests |
| [`apps/web`](apps/web) | pq402.com and the hosted facilitator |
| [`examples`](examples) | Standalone programs |
| [`benchmarks`](benchmarks) | ML-DSA-44 timings and the byte budget of a payment |
| [`docs`](docs) | Protocol, wire format and threat model |

The SDK holds all the payment logic. The command, the MCP server, the site and the examples are built on it. The Rust crate shares no code with it, only the vectors.

### Run the site and facilitator

```bash
cp .env.example apps/web/.env.local
pnpm --filter @pq402xyz/sdk build
pnpm dev
```

Without `PQ402_MLDSA44_SEED` and `PQ402_MLDSA65_SEED`, the facilitator makes temporary keys and logs a warning. [`.env.example`](.env.example) lists every setting. The agent chat needs an `ANTHROPIC_API_KEY`; without one, `/agent` runs only its preset tasks. Its Mainnet payments need `PQ402_AGENT_PAY_TO`, a Mainnet RPC and the shared store; without them, it offers only test SOL.

If buyers reach your server at an address of its own, set `PQ402_PUBLIC_URL`, for example to `https://pay.example.com`. Set it before you take payments. Payment links, the terms and receipts of every paid route, and `/status` name it. Without it, payment links, checkouts and paid Mainnet APIs name `localhost` or `https://pq402.com`, because they don't trust the `Host` header, which a visitor could forge. `/status` names `https://pq402.com`, and the other paid routes use the request's own address. It has to be HTTPS without a path, or HTTP on localhost. With a mistake in it, the server refuses requests and logs why.

A copy on Vercel without the shared store below can't look up checkout payments. Its `/settle/recover` answers a payment that it doesn't know with 503 `payment_store_unavailable`, not 404. A single server of your own keeps them in memory and answers 404.

To deploy on Vercel, set the root directory to `apps/web` and use:

- **Install:** `cd ../.. && pnpm install`
- **Build:** `cd ../.. && pnpm --filter @pq402xyz/sdk build && pnpm --filter @pq402/web build`
- **Store:** connect an Upstash-compatible Redis. The app reads `KV_REST_API_URL` and `KV_REST_API_TOKEN`.

## Security

Please report vulnerabilities to [dev@pq402.com](mailto:dev@pq402.com), not in a public issue. See the [security policy](SECURITY.md).

## License

[MIT](LICENSE)
