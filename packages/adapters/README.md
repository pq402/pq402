# @pq402xyz/adapters

Give an existing AI agent a way to pay for APIs with [PQ402](https://pq402.com), within limits that the model can't change. For the Vercel AI SDK, LangChain.js and the Anthropic SDK's tool runner.

**Beta.** It has had no independent security audit. Payments run on Solana's test network, whose SOL has no value, unless you turn on Mainnet.

**It pays sellers that accept PQ402.** It doesn't pay other x402 sellers yet: the `standardExact` option of the SDK is refused here.

```bash
npm install @pq402xyz/adapters @pq402xyz/sdk
```

It uses the framework that your project already has: `ai` 7.0.4, `@langchain/core` 1.1.29 or `@anthropic-ai/sdk` 1.0.0, or a later version with the same major. Requires Node.js 20.19 or later, and the Vercel AI SDK needs 22.

## Use it

```ts
import { createPayTools } from "@pq402xyz/adapters/ai-sdk"; // or /langchain or /anthropic

// One for each user or session. To share one, set `scope`: calls of one object share answers.
const pay = createPayTools({
  allowedOrigins: ["https://pq402.com"],
  maxPerCall: 2_000_000n, // lamports of test SOL
  budget: 20_000_000n, // in total, for all calls of this object
  onPayment: ({ paid, transaction, receipt }) => console.log(paid, transaction, receipt),
});
```

| Framework | Pass the tool on |
|---|---|
| Vercel AI SDK | `generateText({ tools: { ...pay.tools }, … })` |
| LangChain.js | `createAgent({ tools: [...pay.tools], … })` |
| Anthropic SDK | `client.beta.messages.toolRunner({ tools: [...pay.tools], … })` |

**Make one object for each user or session.** Calls of one object share their answers. If two users share it, one can get an answer that the other paid for: when both ask for the same URL at once, when the first gave up before the answer came, or when their tool calls have the same ID. They also share the budget and the holds. Each object has a budget of its own, so set it to what one user may spend, and keep only what all of them may spend in the wallet.

**To share one object on purpose, set `scope`.** It returns whose call it is, such as the user's ID, and only calls with the same scope share answers:

```ts
const user = new AsyncLocalStorage<string>(); // from node:async_hooks
const pay = createPayTools({ ...options, scope: () => user.getStore()! });
await user.run(userId, () => generateText({ tools: { ...pay.tools }, … }));
```

Await inside `user.run`. The Anthropic SDK's runner starts only when it is awaited, so write `user.run(userId, async () => await client.beta.messages.toolRunner({ … }))`. Awaited elsewhere, its calls belong to whoever is the user there.

It is asked once, when a call starts. If it throws, or returns anything but text, the call is refused with `scope_unavailable` and nothing is requested. So let it fail when there is no user: a fixed name would make strangers share answers. The budget, the wallet, the `headers` and the holds stay shared, so one user can use up the budget or put a seller on hold for everybody.

## What it does for you

- **Limits in code.** The model passes a URL and a method. It can't raise a limit, pick a wallet or see a secret.
- **Only the sellers you name.** `allowedOrigins` is required. `allowedRecipients` also fixes which addresses can be paid.
- **One budget for parallel calls.** Money is reserved before a payment is sent.
- **No second payment by accident.** A repeated call gets the first answer. After an unknown result, nothing more is requested from that origin until your code calls `pay.resume(origin)`. `pay.unresolved()` lists the payments to look up.
  Another origin on your list can still be paid, even if the same seller runs it.
- **Untrusted text is labelled.** What a seller returns is in `untrustedServerResponse`.
- **Receipts for you, not the model.** `onPayment` gets each payment and its signed receipt.

An answer that nobody waited for is kept until the same request comes again, however long that takes, so it can be old. It has `repeated: true`, and the request after it buys a new one.

If a seller answers with an error and a valid receipt, the payment went through and nothing is on hold. The model is told that asking again pays again, but only the limits stop it from doing so.

The budget, the holds and the remembered answers are kept in memory. A restart or a new object forgets them all, so an agent that then repeats a call can pay again. Save what `onPayment` gives you, and keep only what the agent may spend in its wallet.

## Limits for each day

Pass a `policy` from [`createSpendingPolicy`](https://github.com/pq402/pq402/tree/main/packages/sdk#add-a-spending-policy) to add limits for any 24 hours, an end date, a stop and an automatic freeze. This program applies them, not the blockchain: whoever has the wallet's key can ignore them.

## Real money

Off unless you set `mainnet`, with limits of its own and an `approve` function that is asked about each payment. Show the payment to a person there. Anything but `true` refuses it. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.

## More

- [Example](https://github.com/pq402/pq402/tree/main/examples/agent-frameworks): an agent for each framework that runs offline, without an API key
- [`@pq402xyz/sdk`](https://github.com/pq402/pq402/tree/main/packages/sdk): the same tool for any other framework, as `createPq402Tool`
- [Security policy](https://github.com/pq402/pq402/blob/main/SECURITY.md) and [changelog](https://github.com/pq402/pq402/blob/main/CHANGELOG.md)

MIT license.
