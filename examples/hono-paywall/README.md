# Hono paywall

Charges for a Hono route with a post-quantum Solana payment. The code is in [`src/server.ts`](src/server.ts).

`paywall` is ordinary Hono middleware. For other servers built on the standard `Request` and `Response`, use `withPq402Paywall` from `@pq402xyz/sdk`.

Runs on Solana Edgenet, a test network whose SOL has no value.

## Run it

You need Node.js 20.19 or later, and a Solana address to be paid at. You can make one in the [wallet generator](https://pq402.com/wallet).

```bash
npm install
PQ402_PAY_TO=<your address> npm start
```

Ask for the price:

```bash
curl -i http://localhost:3002/report
```

That returns `402 Payment Required` with the terms. To pay, run the [agent example](https://github.com/pq402/pq402/tree/main/examples/agent-client) in another terminal:

```bash
npm start -- http://localhost:3002/report
```

## Good to know

- **The price is 0.001 SOL.** An address that has never held SOL can't receive less than 890,880 lamports, so a lower price fails until yours is funded.
- **Accept both `GET` and `POST`.** The payment is too large for a header, so it arrives as a JSON body.
- **Your code runs after the payment settles.** If it throws, the buyer has still paid. The error response keeps the receipt, so they can prove it. Be ready to deliver later.
- **Behind a proxy, set `origin`** to the public address, such as `https://example.com`. The receipt names it.
- **Put CORS middleware before the paywall.** `OPTIONS` never reaches your code through it.
- **PQ402's hosted facilitator settles the payment.** It never holds your money. Set `FACILITATOR_URL` to use your own.

Uses `@pq402xyz/sdk` 0.7.0 or later. [How the protocol works](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md)
