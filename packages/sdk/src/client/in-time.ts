/** Longer than a facilitator may take to settle, so a slow payment isn't given up on early. */
export const PAYMENT_TIMEOUT_MS = 120_000;

/** The same body, which fails with a `TimeoutError` if it doesn't end in time. Read or cancel it, or its timer stays. */
export function inTime({ body }: Response, limitMs = PAYMENT_TIMEOUT_MS): Response {
  // Not `pipeThrough` with a signal: Cloudflare Workers notice that signal only when a chunk arrives.
  const reader = body?.getReader();
  if (!reader) return new Response();
  let timer: ReturnType<typeof setTimeout>;
  const cancel = () => {
    clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
  };
  return new Response(
    new ReadableStream<Uint8Array>({
      start(out) {
        timer = setTimeout(() => {
          out.error(new DOMException("The server didn't finish its answer in time", "TimeoutError"));
          cancel();
        }, limitMs);
      },
      async pull(out) {
        try {
          const { done, value } = await reader.read();
          if (!done) return out.enqueue(value);
          out.close();
        } catch (error) {
          out.error(error);
        }
        clearTimeout(timer);
      },
      cancel,
    }),
  );
}

/**
 * `AbortSignal.any` that holds on to what it follows. Node.js can otherwise collect a timeout, or the Request that a
 * signal came from, while an answer is still being read. Then nothing ends that wait.
 */
export function follow(signals: AbortSignal[], from?: Request, done?: AbortSignal): AbortSignal {
  if ("any" in AbortSignal) return Object.assign(AbortSignal.any(signals), { follows: [signals, from] });
  if (signals.length === 1) return signals[0]!;
  // Older browsers. The listeners go once a signal aborts, or with `done`, for signals that may never do so.
  const both = new AbortController();
  for (const signal of signals) {
    const pass = () => both.abort(signal.reason);
    if (signal.aborted) pass();
    else signal.addEventListener("abort", pass, { signal: done ?? both.signal });
  }
  return both.signal;
}

/** Ends the wait for an answer with `late` after a time. Reading the answer has no limit. */
export async function answerInTime(ask: (signal: AbortSignal) => Promise<Response>, signal: AbortSignal | null | undefined, late: Error, limitMs = PAYMENT_TIMEOUT_MS): Promise<Response> {
  const limit = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const slow = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      limit.abort(late);
      reject(late);
    }, limitMs);
  });
  try {
    // Older browsers ask with the caller's own signal. A listener on it would have to stay until the answer is read, and nothing says when that is.
    return await Promise.race([ask(!signal ? limit.signal : "any" in AbortSignal ? follow([signal, limit.signal]) : signal), slow]);
  } finally {
    clearTimeout(timer!);
  }
}

/** The signal that `fetch` would obey. Not the one of a new Request, which stops following the caller's once that Request is collected. */
export function callerSignal(input: RequestInfo | URL, init?: RequestInit): AbortSignal | undefined {
  if (init?.signal !== undefined || !(input instanceof Request)) return init?.signal ?? undefined;
  return follow([input.signal], input);
}
