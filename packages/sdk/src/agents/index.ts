import { createPayer, type BudgetLine, type Pq402FetchOptions } from "./payer.js";

export {
  Pq402AgentError,
  type AgentErrorCode,
  type AgentPayment,
  type BudgetLine,
  type MainnetSpending,
  type Pq402FetchOptions,
  type Pq402MainnetOptions,
} from "./payer.js";
export { createPq402Tool, type Pq402Tool, type Pq402ToolOptions, type Pq402ToolResult } from "./tool.js";

export type Pq402AgentFetch = typeof fetch & {
  /** What was spent or reserved, and what is left. */
  budget(): BudgetLine[];
};

/**
 * A `fetch` that pays 402 answers by itself, only at the allowed origins and within a hard budget. Throws a
 * `Pq402AgentError` whose `paid` says whether money may have moved. The budget is kept in memory: a new
 * object, or a restart, starts from zero.
 */
export function createPq402Fetch(options: Pq402FetchOptions): Pq402AgentFetch {
  const payer = createPayer(options);
  const pay: typeof fetch = async (input, init) => {
    const source = new Request(input, init);
    const { url, method, headers, body, signal, redirect } = source;
    // Node.js forgets the caller's signal if these are collected during a long review.
    const request = { url, method, headers: new Headers(headers), signal, redirect, keep: [input, init, source] };
    if (!body) return (await payer.request(request)).response;
    return (await payer.request({ ...request, body: await new Response(body).arrayBuffer() })).response;
  };
  return Object.assign(pay, { budget: payer.budget });
}
