import { afterAll, beforeAll, expect, it } from "vitest";
import { createPq402Fetch, createSpendingPolicy, Pq402AgentError } from "../src/agents/index.js";
import { startSimulator, type Simulator } from "../src/cli/dev/server.js";

let simulator: Simulator;
beforeAll(async () => {
  simulator = await startSimulator({ port: 0 });
});
afterAll(() => simulator.close());

function failing(thrown: Error, withPolicy: boolean) {
  let state: string | null = null;
  const store = { read: async () => state, write: async (next: string) => void (state = next) };
  let sent = 0;
  const pay = createPq402Fetch({
    allowedOrigins: [simulator.origin],
    maxPerCall: 1_000n,
    budget: 1_000_000n,
    ...(withPolicy && { policy: createSpendingPolicy({ store, test: { perDay: { lamports: 1_000_000n } } }) }),
    fetch: (input, init) => {
      if (init?.body && String(input).endsWith("/protected")) sent += 1;
      return fetch(input, init);
    },
    beforeEdgenetSign: () => Promise.reject(thrown),
  });
  return pay(`${simulator.origin}/protected`).then(() => null, (error: unknown) => ({ error, sent }));
}

it.each([true, false])("passes on a payment that beforeEdgenetSign itself made, with a policy: %s", async (withPolicy) => {
  for (const paid of ["unknown", "yes"] as const) {
    const own = new Pq402AgentError("payment_outcome_unknown", { paid });
    expect(await failing(own, withPolicy)).toEqual({ error: own, sent: 0 });
  }
});

it("says that nothing was paid if beforeEdgenetSign refuses for another reason", async () => {
  for (const thrown of [new Error("no"), new Pq402AgentError("over_budget")]) {
    expect(await failing(thrown, false)).toMatchObject({ error: { code: "payment_not_made", paid: "no", cause: thrown }, sent: 0 });
  }
});
