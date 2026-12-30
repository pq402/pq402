# Hono paywall

Charges for a Hono route with a post-quantum Solana payment. The code is in [`src/server.ts`](src/server.ts).

`paywall` is ordinary Hono middleware. For other servers built on the standard `Request` and `Response`, use `withPq402Paywall` from `@pq402xyz/sdk`.

Runs in the local simulator, or on Solana Edgenet, a temporary test network whose SOL has no value.

## Run it

You need Node.js 22.12 or later, because `@hono/node-server` does, and a Solana address to be paid at. `npx @pq402xyz/sdk keygen` makes one and saves its seed in `pq402-key.json`. Don't commit that file.

Start the simulator, and leave it running. Its money isn't real, and it needs no network:

```bash
npx @pq402xyz/sdk dev
```

In a second terminal, start the example:

```bash
npm install
PQ402_LOCAL_SIM=1 PQ402_PAY_TO=<your address> npm start
```

Ask for the price:

```bash
curl -i http://localhost:3002/report
```

That returns `402 Payment Required` with the terms. Pay it:

```bash
npx @pq402xyz/sdk pay http://localhost:3002/report --api http://localhost:4020/api/v1
```

## Run it on Edgenet

Leave out `PQ402_LOCAL_SIM=1` and `--api http://localhost:4020/api/v1`. The payment then settles on Edgenet with test SOL. Solana can end or reset that network at any time, and the [status page](https://pq402.com/status) shows whether it is running. The [agent example](https://github.com/pq402/pq402/tree/main/examples/agent-client) can pay too.

## Good to know

- **The price is 0.001 SOL.** An address that has never held SOL can't receive less than 890,880 lamports, so a lower price fails until yours is funded.
- **Accept both `GET` and `POST`.** The payment is too large for a header, so it arrives as a JSON body.
- **Your code runs after the payment settles.** If it throws, the buyer has still paid. The error response keeps the receipt, so they can prove it. Be ready to deliver later.
- **Behind a proxy, set `origin`** to the public address, such as `https://example.com`. The receipt names it.
- **Put CORS middleware before the paywall.** `OPTIONS` never reaches your code through it.
- **PQ402's hosted facilitator settles the payment.** It never holds your money. Set `FACILITATOR_URL` to use your own. With `PQ402_LOCAL_SIM=1`, the simulator does it.
- **Never set `PQ402_LOCAL_SIM` on a public server.** Simulated money would unlock the route. The example prints a warning when it is on, and stops if `NODE_ENV` is `production`.

Uses `@pq402xyz/sdk` 0.7.0 or later. [How the protocol works](https://github.com/pq402/pq402/blob/main/docs/PROTOCOL.md)
