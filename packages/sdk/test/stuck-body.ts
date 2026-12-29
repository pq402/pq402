import { createServer, get, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { vi } from "vitest";

const realSetTimeout = globalThis.setTimeout;

/** Answers whose body can't be cancelled cleanly: `cancel()` never settles, or it rejects. */
export const stuckBodies: Array<[string, (init: ResponseInit) => Response]> = [
  ["never settles", (init) => new Response(new ReadableStream({ cancel: () => new Promise<void>(() => undefined) }), init)],
  ["rejects", (init) => new Response(new ReadableStream({ cancel: () => Promise.reject(new Error("cancel failed")) }), init)],
  [
    "rejects because something else reads the body",
    (init) => {
      const response = new Response(new ReadableStream(), init);
      response.body!.getReader();
      return response;
    },
  ],
];

/** A real server that sends a status, headers and part of a body, and then nothing until it is told to finish. */
export async function stallingServer() {
  const open = new Set<ServerResponse>();
  const server = createServer((req, res) => {
    const { status, headers } = JSON.parse(String(req.headers["x-answer"])) as { status: number; headers: Record<string, string> };
    open.add(res);
    res.on("close", () => open.delete(res));
    res.writeHead(status, { "content-type": "application/json", ...headers }).write('{"error":');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    /** Answers that the client is still waiting for. */
    open,
    // Not with `fetch`: in Node.js 22, its own limit for a body runs on the fake clock too, and ends too early.
    answer: async ({ status = 200, headers = {} }: { status?: number; headers?: Record<string, string> }) => {
      const res = await new Promise<IncomingMessage>((resolve, reject) =>
        get({ port, host: "127.0.0.1", agent: false, headers: { "x-answer": JSON.stringify({ status, headers }) } }, resolve).on("error", reject));
      return new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, headers: res.headers as Record<string, string> });
    },
    /** Needs fake timers. Time runs fast while an answer is stalled and slowly otherwise, so that no other limit is reached. */
    async wait<T>(work: Promise<T>, finish?: { afterMs: number; body: string }): Promise<T> {
      let settled = false;
      const done = () => void (settled = true);
      work.then(done, done);
      for (let stalledMs = 0; !settled; await new Promise((resolve) => realSetTimeout(resolve, 5))) {
        const ms = open.size > 0 ? 5_000 : 50;
        if (open.size > 0) stalledMs += ms;
        if (finish && stalledMs > finish.afterMs) for (const res of open) res.end(finish.body);
        else await vi.advanceTimersByTimeAsync(ms);
      }
      return work;
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
