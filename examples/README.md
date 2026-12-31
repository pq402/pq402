# Examples

Each folder in the table is a complete program with its own `package.json`. Copy one out and it works on its own:

```bash
git clone --depth 1 https://github.com/pq402/pq402
cp -R pq402/examples/express-paywall my-app
cd my-app && npm install
```

| Example | What it shows |
|---|---|
| [express-paywall](express-paywall) | Charge for an Express route |
| [hono-paywall](hono-paywall) | Charge for a Hono route, or any `Request`/`Response` server |
| [nextjs-402-route](nextjs-402-route) | Charge for a Next.js route handler |
| [agent-client](agent-client) | An agent that pays, and checks the receipt. Also has a Mainnet Bridge Mode script |
| [agent-frameworks](agent-frameworks) | A payment tool for an agent of the Vercel AI SDK, LangChain.js or the Anthropic SDK. Runs offline with a scripted model |
| [qavvi-capsule-bridge](qavvi-capsule-bridge) | A Mainnet payment that is signed only after `@qavvi/capsules`, a separate package, has reviewed its terms. Also as a payment tool for an agent, with a check that spends nothing |
| [qavvi-edgenet-agent](qavvi-edgenet-agent) | An agent that buys from a paid route on Solana Edgenet, with the same review before its ML-DSA-44 wallet signs. Free test SOL only |
| [x402-solana-limits](x402-solana-limits) | A spending policy for payments made with `x402-solana`, a separate client. Runs offline with a stand-in shop. Those are ordinary Ed25519 payments, not post-quantum |

[payment-channel-sizes](payment-channel-sizes) is different: a Rust program that measures ML-DSA-44 payment channel transactions. It runs only inside this repository, with `cargo run --package payment-channel-sizes`.

The others need `@pq402xyz/sdk` 0.7.0 or later, qavvi-edgenet-agent and x402-solana-limits need 0.11.0, and agent-frameworks needs `@pq402xyz/adapters`, which is new after 0.12.0 and has to be on npm first. To run them against the SDK in this repository instead:

```bash
pnpm install
pnpm --filter @pq402xyz/sdk build
pnpm --filter @pq402/example-agent-client start
```

The three paywalls and agent-client run in the local simulator, which needs no network, or on Solana Edgenet, a temporary test network whose SOL has no value. Solana can end or reset Edgenet at any time, so start with the simulator. qavvi-edgenet-agent runs only on Edgenet. The exceptions are `npm run bridge` in agent-client and qavvi-capsule-bridge, except its `npm run agent:check`, which spend real money on Mainnet: Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.
