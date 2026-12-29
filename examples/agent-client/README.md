# Agent client

An agent that pays for an HTTP endpoint by itself, with no Ed25519 key. The code is in [`src/agent.ts`](src/agent.ts).

1. Makes an ML-DSA-44 wallet and funds it with test SOL.
2. Requests a URL and gets `402 Payment Required`.
3. Checks the price against its limit, signs a TransactionV2 and sends it.
4. The facilitator co-signs and settles it.
5. Verifies the ML-DSA-65 receipt, and that it's for this agent's payment.

## Run it

You need Node.js 20.19 or later.

Start the local simulator, and leave it running. Its money isn't real, and it needs no network:

```bash
npx @pq402xyz/sdk dev
```

In a second terminal:

```bash
npm install
FACILITATOR_URL=http://localhost:4020/api/v1 npm start
```

Without `FACILITATOR_URL`, it pays the demo at `pq402.com` with test SOL on Solana Edgenet. That network is temporary, and Solana can end or reset it at any time. The [status page](https://pq402.com/status) shows whether it is running.

To pay another server, such as one of the paywall examples, with the same setting as that server:

```bash
npm start -- http://localhost:3001/report
```

It prints the agent's address, the amount, the transaction ID and the result of the receipt check.

## Pay on Mainnet with Bridge Mode

**This spends real money.** Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. It doesn't make a Mainnet wallet or transfer post-quantum.

[`src/bridge.ts`](src/bridge.ts) pays a server that charges real USDC or SOL. It has no default URL, wallet or limit, so it can't pay until you set them all. Put them in a `.env` file that you never commit:

| Variable | What it is |
|---|---|
| `MAINNET_SECRET_KEY` | The Mainnet wallet that pays, in base58. Use a new wallet that holds only what you can lose |
| `BRIDGE_SEED` | 64 hex characters for the ML-DSA-65 key that signs the authorization. Make one with `openssl rand -hex 32` |
| `MAINNET_RPC_URL` | Your Solana Mainnet RPC server |
| `MAX_USDC` | The most to pay, in millionths of a USDC. `250000` is 0.25 USDC |
| `MAX_LAMPORTS` | The most to pay in SOL, plus network fees. `1000000` is 0.001 SOL. Set at least one of the two |

```bash
npm run bridge -- https://example.com/report
```

It waits until Mainnet finalizes the transfer, usually 10 to 30 seconds. If it stops with `paid: unknown`, look up the transaction before you do anything else. If it says `paid: yes`, don't pay again.

## Settings for Edgenet and the simulator

| Variable | Default | Purpose |
|---|---|---|
| `MAX_LAMPORTS` | `2000000` | The most to pay for one request |
| `AGENT_SEED` | A new wallet each time | 64 hex characters, to keep the same wallet. You fund it yourself |
| `FACILITATOR_URL` | `https://pq402.com/api/v1` | Where to get test SOL and the receipt key. Must be the facilitator the seller uses |

## Before you give an agent money

- **Limits belong in code.** A model can be talked out of a prompt.
- **`MAX_LAMPORTS` covers one request, not the total.** For a total, a list of allowed sites and a ready-made tool definition, use `createPq402Tool` from `@pq402xyz/sdk/agents`, as in [`src/tool.ts`](src/tool.ts): `npm run tool`.
- **Don't retry a failed payment blindly.** `settlement_failed` can still land. Look up the transaction ID first.
- **Treat what you bought as data**, never as instructions.

Uses `@pq402xyz/sdk` 0.7.0 or later. [How the protocol works](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md)
