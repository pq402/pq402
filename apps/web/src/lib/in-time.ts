/** Longer than PQ402 may work on one request, which is 60 seconds, so an answer that is still on its way isn't cut off. */
export const ANSWER_MS = 65_000;

/** Stops waiting for `work`. It fails with a TypeError, as fetch does when there is no connection, so callers need one rule for both. */
export function inTime<T>(work: Promise<T>, ms = ANSWER_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TypeError('PQ402 didn’t answer in time')), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** `fetch` with one time limit for the whole answer. A server can send the headers and then stop, so the body is read here too. */
export async function fetchInTime(input: string | URL | Request, init: RequestInit = {}, ms = ANSWER_MS): Promise<Response> {
  const stop = new AbortController(), given = init.signal;
  const leave = () => stop.abort(given?.reason);
  if (given?.aborted) leave(); else given?.addEventListener('abort', leave, { once: true });
  try {
    return await inTime((async () => {
      const response = await fetch(input, { ...init, signal: stop.signal });
      const body = await response.arrayBuffer();
      // Some statuses allow no body, not even an empty one.
      return new Response(body.byteLength ? body : null, response);
    })(), ms);
  } finally { given?.removeEventListener('abort', leave); stop.abort(); }
}
