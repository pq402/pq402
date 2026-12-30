// Shows each limit against a stand-in shop on this computer. No network, no wallet, no money.
import { createSpendingPolicy } from "@pq402xyz/sdk/agents";
import { limitPayments } from "./limit-payments.js";
import { standInClient, startShop } from "./stand-in.js";

const shop = await startShop();
const origin = `http://localhost:${shop.port}`;

const policy = createSpendingPolicy({
  mainnet: { perDay: { usdc: 1_000_000n }, perSellerPerDay: { usdc: 100_000n } }, // 1 USDC and 0.10 USDC in any 24 hours
  freezeAfter: 3, // refused payments in a row
});
const client = standInClient(limitPayments({ policy, buyer: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", maxPerPayment: 50_000n, allowedOrigins: [origin] }));

async function buy(what: string, url: string) {
  const result = await client.fetch(url).then((response) => response.text(), (error: Error) => error.message.replace(/^.*hook: /, "Refused: "));
  console.log(`${what}\n  ${result}`);
}

await buy("0.04 USDC", `${origin}/40000`);
await buy("0.04 USDC again", `${origin}/40000`);
await buy("0.04 USDC a third time, above the seller's 0.10", `${origin}/40000`);
await buy("The same seller under another name", `http://127.0.0.1:${shop.port}/40000`);
await buy("0.06 USDC, above the limit for one payment", `${origin}/60000`);
await buy("0.01 USDC after three refusals", `${origin}/10000`);
await policy.resume(); // only for a person, never for a model
await buy("0.01 USDC after resume()", `${origin}/10000`);
await policy.stop();
await buy("0.01 USDC after stop()", `${origin}/10000`);

const { state, limits } = await policy.status();
console.log(`Policy ${state}. Signed ${client.signed()} times. Counted ${limits[0]!.used} of ${limits[0]!.limit} millionths of a USDC.`);
shop.close();
