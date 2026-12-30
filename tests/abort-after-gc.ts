// Run by agent-review-example.test.ts with V8 flags that make lost references show. Aborts a review that never ends.
import { createPq402Fetch, type Pq402AgentError } from "@pq402xyz/sdk/agents";
import { samplePayment } from "../examples/qavvi-capsule-bridge/check.js";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The caller keeps only its controller, as real callers do. */
function start(asRequest: boolean) {
  const { url, fetch, mainnet } = samplePayment();
  const abort = new AbortController();
  const state = { reviewing: false, timer: undefined as NodeJS.Timeout | undefined };
  const review = () => new Promise<never>((_, reject) => {
    state.reviewing = true;
    state.timer = setTimeout(reject, 5_000, new Error("waited too long"));
  });
  const pay = createPq402Fetch({ allowedOrigins: [new URL(url).origin], maxPerCall: 0n, budget: 0n, fetch, mainnet: { ...mainnet, review } });
  const { signal } = abort;
  const refused = (asRequest ? pay(new Request(url, { signal })) : pay(url, { signal })).then(() => "paid", (error: Pq402AgentError) => `${error.code} ${(error.cause as Error).name}`);
  return { abort, state, refused };
}

for (const asRequest of [false, true]) {
  const { abort, state, refused } = start(asRequest);
  while (!state.reviewing) await pause(1);
  for (let round = 0; round < 3; round += 1) {
    await pause(5);
    globalThis.gc!();
  }
  abort.abort();
  console.log(await Promise.race([refused, pause(500).then(() => "the abort was lost")]));
  clearTimeout(state.timer);
}
