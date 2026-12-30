import { getEventListeners } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerInTime, follow, inTime, PAYMENT_TIMEOUT_MS } from "../src/client/in-time.js";

const unhandled = vi.fn();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  process.on("unhandledRejection", unhandled);
});
afterEach(async () => {
  vi.useRealTimers();
  await new Promise((resolve) => setTimeout(resolve, 5));
  process.off("unhandledRejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});

const bytes = new TextEncoder().encode("abc");
function source(start: (out: ReadableStreamDefaultController<Uint8Array>) => void, cancel: () => Promise<void> = async () => undefined) {
  const cancelled = vi.fn(cancel);
  return { cancelled, response: new Response(new ReadableStream({ start, cancel: cancelled })) };
}

it.each<[string, () => Promise<void>]>([
  ["closes", async () => undefined],
  ["never closes", () => new Promise(() => undefined)],
  ["fails to close", () => Promise.reject(new Error("cancel failed"))],
])("ends a silent body at the deadline, without a signal that Cloudflare Workers would miss, if the source %s", async (_, cancel) => {
  const pipe = ReadableStream.prototype.pipeThrough;
  // Workers notice this signal only when a chunk arrives.
  const spy = vi.spyOn(ReadableStream.prototype, "pipeThrough").mockImplementation(function (this: ReadableStream, pair) {
    return pipe.call(this, pair) as never;
  });
  const { response, cancelled } = source((out) => out.enqueue(bytes), cancel);
  const failed = vi.fn();
  void inTime(response).text().catch(failed);
  // An ordinary timer, so that Node.js doesn't exit before the caller has the payment.
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(PAYMENT_TIMEOUT_MS - 1);
  expect(failed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(failed).toHaveBeenCalledWith(expect.objectContaining({ name: "TimeoutError", message: "The server didn't finish its answer in time" }));
  expect(cancelled).toHaveBeenCalledTimes(1);
  spy.mockRestore();
});

it("leaves no timer behind when the body ends, fails, is cancelled or is missing", async () => {
  const good = source((out) => {
    out.enqueue(bytes);
    out.close();
  });
  expect(await inTime(good.response).text()).toBe("abc");
  await expect(inTime(source((out) => out.error(new Error("reset"))).response).text()).rejects.toThrow("reset");
  const dropped = source(() => undefined);
  await inTime(dropped.response).body!.cancel();
  expect(dropped.cancelled).toHaveBeenCalledTimes(1);
  expect(await inTime(new Response(null)).text()).toBe("");
  expect(vi.getTimerCount()).toBe(0);
});

describe("without AbortSignal.any, as in Safari before 17.4", () => {
  const any = Object.getOwnPropertyDescriptor(AbortSignal, "any")!;
  beforeEach(() => void Reflect.deleteProperty(AbortSignal, "any"));
  afterEach(() => void Object.defineProperty(AbortSignal, "any", any));
  const listeners = (...from: AbortController[]) => from.map(({ signal }) => getEventListeners(signal, "abort").length);

  it("follows each signal, also one that is already aborted, and then listens to none", () => {
    for (const first of [0, 1]) {
      const pair = [new AbortController(), new AbortController()];
      const signal = follow(pair.map((item) => item.signal));
      expect(signal.aborted).toBe(false);
      const reason = new Error("stop");
      pair[first]!.abort(reason);
      expect(signal.reason).toBe(reason);
      expect(listeners(...pair)).toEqual([0, 0]);
      const late = new AbortController();
      for (const signals of [[late.signal, pair[first]!.signal], [pair[first]!.signal, late.signal]]) expect(follow(signals).reason).toBe(reason);
      expect(listeners(late)).toEqual([0]);
    }
  });

  it("piles up no listeners on a signal that lives long", async () => {
    const [caller, other, done] = [new AbortController(), new AbortController(), new AbortController()];
    follow([caller.signal]);
    follow([caller.signal, other.signal], undefined, done.signal);
    expect(listeners(caller, other)).toEqual([1, 1]);
    done.abort();
    await answerInTime(async () => new Response(), caller.signal, new Error("late"));
    expect(listeners(caller, other)).toEqual([0, 0]);
  });

  it("still ends the wait for an answer in time", async () => {
    const waiting = answerInTime(() => new Promise(() => undefined), new AbortController().signal, new Error("late"), 1_000).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await waiting).toEqual(new Error("late"));
    expect(vi.getTimerCount()).toBe(0);
  });
});
