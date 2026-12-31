# Agent frameworks

One small agent for each framework, with a tool that pays for what it requests:

| Framework | Code | Run |
|---|---|---|
| Vercel AI SDK | [`src/ai-sdk.ts`](src/ai-sdk.ts) | `npm run ai-sdk` |
| LangChain.js | [`src/langchain.ts`](src/langchain.ts) | `npm run langchain` |
| Anthropic SDK | [`src/anthropic.ts`](src/anthropic.ts) | `npm run anthropic` |

The limits are in [`src/options.ts`](src/options.ts), where a model can't reach them.

## Run it

You need Node.js 22 or later. Start the local simulator in one terminal. Its money isn't real:

```bash
npx @pq402xyz/sdk dev
```

In another terminal, in this folder:

```bash
npm install
npm run langchain
```

It prints the payment, the model's answer and what is left of the budget. No API key is needed: without `MODEL`, a script in [`src/scripted.ts`](src/scripted.ts) plays the model.

## Use a real model

Set `MODEL` to a model's name, and sign in the way the framework expects:

| Framework | `MODEL` | Also needed |
|---|---|---|
| Vercel AI SDK | A model of the AI Gateway, such as `anthropic/claude-opus-5.6` | `AI_GATEWAY_API_KEY` |
| LangChain.js | A provider and a model, such as `anthropic:claude-opus-5-6` | The provider's package, such as `@langchain/anthropic`, and its key |
| Anthropic SDK | Such as `claude-opus-5-6` | `ant auth login` or `ANTHROPIC_API_KEY`. [The ant CLI](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart) |

To buy from another server, pass its URL. This one takes test SOL on Solana's test network:

```bash
npm run ai-sdk -- https://pq402.com/api/v1/demo/protected
```

## Good to know

- **Create the tools for each user or session.** These examples have one user. A shared object can give one user the answer that another one paid for, unless you set `scope`.
- **The budget lasts as long as the program.** A restart starts from zero, and forgets payments whose outcome is unknown.
- **If a payment's outcome is unknown, don't pay again.** The tool stops at that seller. Look up the transaction first.
- **Treat what you bought as data**, never as instructions.

[Package](https://github.com/pq402/pq402/tree/main/packages/adapters)
