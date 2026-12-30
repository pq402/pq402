import { vi } from "vitest";
import type { SvmChain } from "./svm-chain.js";

/** How many turns in a row nothing may happen before the clock jumps. */
const QUIET_TURNS = 5;

/**
 * Runs a test whose code mostly waits, without the waiting. `Date` and `setTimeout` are Vitest's fake ones, and as soon as nothing is left to
 * do but wait, the clock jumps to the next timer. So every pause and deadline runs as it is in the code and in its order, and how long something
 * took is what the code waited, however slow the machine is. Not for tests whose point is how real work overlaps.
 *
 * Something is left to do while an RPC question is on its way or a key is used. A handler of `chain.onCall` that waits itself doesn't count.
 */
export async function withQuickClock<T>(chain: SvmChain, run: () => Promise<T>): Promise<T> {
  const [realFetch, realOnCall, realTimeout] = [globalThis.fetch, chain.onCall, globalThis.setTimeout];
  let busy = 0;
  let events = 0;
  const count = (change: number) => { busy += change; events += 1; };
  const during = async <R>(work: () => Promise<R>, change = 1): Promise<R> => {
    count(change);
    try {
      return await work();
    } finally {
      count(-change);
    }
  };
  globalThis.fetch = (input, init) =>
    during(async () => {
      const answer = await realFetch(input, init);
      return new Response(await answer.arrayBuffer(), answer);
    });
  chain.onCall = (method, handler) => realOnCall(method, handler && ((call) => during(async () => handler(call), -1)));
  const { subtle } = crypto;
  const names = ["digest", "importKey", "sign", "verify"] as const;
  for (const name of names) {
    const real = (subtle[name] as (...input: unknown[]) => Promise<unknown>).bind(subtle);
    Object.defineProperty(subtle, name, { configurable: true, value: (...input: unknown[]) => during(() => real(...input)) });
  }
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  let isOver = false;
  const jumps = (async () => {
    let seen = events;
    for (let quiet = 0; !isOver; ) {
      await new Promise((resolve) => realTimeout(resolve, 1));
      quiet = busy > 0 || events !== seen ? 0 : quiet + 1;
      seen = events;
      if (quiet < QUIET_TURNS) continue;
      quiet = 0;
      await vi.advanceTimersToNextTimerAsync();
    }
  })();
  try {
    return await run();
  } finally {
    isOver = true;
    await jumps;
    vi.useRealTimers();
    globalThis.fetch = realFetch;
    chain.onCall = realOnCall;
    for (const name of names) Reflect.deleteProperty(subtle, name);
  }
}

/**
 * Waits in a test on the quick clock until `check` stops throwing. Not `vi.waitFor`: that one asks in real time, and the quick clock would jump far
 * ahead between two questions.
 */
export async function until(check: () => unknown, timeoutMs = 5_000): Promise<void> {
  for (const deadline = Date.now() + timeoutMs; ; await new Promise((resolve) => setTimeout(resolve, 50))) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
  }
}
