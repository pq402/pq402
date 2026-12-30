// A shop and a client for trying the limits offline. Nothing here can pay: the client signs nothing and has no wallet.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { HookContext, HookDecision, HookRequirements } from "./limit-payments.js";

/** Asks for USDC on Mainnet, at the price in the path: `/40000` costs 0.04 USDC. */
export async function startShop() {
  const server = createServer((request, response) => {
    if (request.headers["payment-signature"]) return void response.end("Paid content");
    const accepts = [{
      scheme: "exact", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amount: request.url!.slice(1), payTo: "7cVfgArCheMR6Cs4t6vz5rfnqd56vZq4ndaBrY5xkxXy", maxTimeoutSeconds: 60, extra: { feePayer: "2wKupLR9q6wXYppw8Gr2NvWxKBUqm4PPJKkQfoxHDBg4" },
    }];
    const terms = Buffer.from(JSON.stringify({ x402Version: 2, accepts })).toString("base64");
    response.writeHead(402, { "PAYMENT-REQUIRED": terms }).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { port: (server.address() as AddressInfo).port, close: () => server.close() };
}

/** Calls the hook where `x402-solana` 3.0.1 does: after the price is known, and before anything is signed. */
export function standInClient(beforePayment: (requirements: HookRequirements, context: HookContext) => Promise<HookDecision>) {
  let signed = 0;
  return {
    signed: () => signed,
    async fetch(requestUrl: string, signal?: AbortSignal): Promise<Response> {
      const answer = await fetch(requestUrl, { signal });
      if (answer.status !== 402) return answer;
      const { accepts } = JSON.parse(Buffer.from(answer.headers.get("PAYMENT-REQUIRED")!, "base64").toString()) as { accepts: HookRequirements[] };
      const decision = await beforePayment(accepts[0]!, { requestUrl, responseUrl: answer.url, signal });
      signal?.throwIfAborted();
      if (decision.abort) throw new Error(`Payment aborted by beforePayment hook: ${decision.reason}`);
      signed += 1;
      return fetch(requestUrl, { headers: { "PAYMENT-SIGNATURE": "stand-in" }, signal });
    },
  };
}
