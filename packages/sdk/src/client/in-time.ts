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
export function follow(signals: AbortSignal[], from?: Request): AbortSignal {
  return Object.assign(AbortSignal.any(signals), { follows: [signals, from] });
}

/** The signal that `fetch` would obey. Not the one of a new Request, which stops following the caller's once that Request is collected. */
export function callerSignal(input: RequestInfo | URL, init?: RequestInit): AbortSignal | undefined {
  if (init?.signal !== undefined || !(input instanceof Request)) return init?.signal ?? undefined;
  // Older browsers have no `AbortSignal.any`, and `createPq402Client` needs it for nothing else.
  return "any" in AbortSignal ? follow([input.signal], input) : input.signal;
}
