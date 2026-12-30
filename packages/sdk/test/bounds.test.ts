import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair,
  base58Encode,
  base64ToBytes,
  createPq402Client,
  deriveMlDsa44Keypair,
  EdgenetRpc,
  encodeHeaderJson,
  HEADER_PAYMENT_REQUIRED,
  preparePayment,
  sendPayment,
  type PreparedPayment,
} from "../src/index.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const signer = agentFromKeypair(deriveMlDsa44Keypair(fill(3)));
const url = "https://shop.example/report";
const terms = {
  x402Version: 2,
  resource: { url },
  accepts: [{ scheme: "exact", network: "solana-edgenet-pq", amount: "99000000", asset: "SOL", payTo: base58Encode(fill(7)), maxTimeoutSeconds: 60 }],
};

/** A body that never ends. Counts what is read of it. */
function endless() {
  const seen = { bytes: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      seen.bytes += 8192;
      controller.enqueue(new Uint8Array(8192).fill(32));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { seen, body };
}

describe("a 402 answer of any length", () => {
  const readers: Array<[string, (answer: Response) => Promise<unknown>]> = [
    ["preparePayment", (answer) => preparePayment(url, answer, { signer })],
    ["createPq402Client", (answer) => createPq402Client({ keys: { agent: signer }, fetch: async () => answer }).fetch(url)],
  ];

  it.each(readers)("%s stops reading a body after 64 KB", async (_name, read) => {
    const { seen, body } = endless();
    await expect(read(new Response(body, { status: 402 }))).rejects.toThrow("no payment terms");
    expect(seen.cancelled).toBe(true);
    expect(seen.bytes).toBeLessThan(100_000);
  });

  // The price is over the limit, which shows that the terms were read.
  it.each(readers)("%s reads terms from a short body, or from the header alone", async (_name, read) => {
    await expect(read(Response.json(terms, { status: 402 }))).rejects.toThrow("asked for 99000000");
    const { seen, body } = endless();
    const headers = { [HEADER_PAYMENT_REQUIRED]: encodeHeaderJson(terms) };
    await expect(read(new Response(body, { status: 402, headers }))).rejects.toThrow("asked for 99000000");
    expect(seen.cancelled).toBe(true);
  });
});

describe("a server that never answers", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const silent: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason as Error)));
  const payment = { url, payload: {} } as PreparedPayment;

  it("ends sendPayment after two minutes, or when the caller says so", async () => {
    vi.useFakeTimers();
    const sent = expect(sendPayment(payment, { fetch: silent, signal: new AbortController().signal })).rejects.toThrow("didn't answer in time");
    await vi.advanceTimersByTimeAsync(119_000);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    const caller = new AbortController();
    const stopped = expect(sendPayment(payment, { fetch: silent, signal: caller.signal })).rejects.toThrow("stop");
    caller.abort(new Error("stop"));
    await stopped;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("doesn't cut off a long answer that has started", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | null | undefined;
    await sendPayment(payment, {
      fetch: async (_input, init) => {
        signal = init?.signal;
        return new Response("a long report");
      },
    });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(signal?.aborted).toBe(false);
  });

  it("ends an RPC call after 20 seconds", async () => {
    const timeout = new AbortController();
    const spy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    const call = expect(new EdgenetRpc({ fetch: silent }).getHealth()).rejects.toThrow("too slow");
    timeout.abort(new Error("too slow"));
    await call;
    expect(spy).toHaveBeenCalledWith(20_000);
  });
});

describe("base64 from parsed JSON", () => {
  it.each([[{ length: 8 }], [[1, 2, 3]], [{ type: "Buffer", data: [1] }], [8], [null], [undefined]])("refuses %j, which isn't text", (value) => {
    expect(() => base64ToBytes(value as unknown as string)).toThrow(TypeError);
  });

  it("still reads text", () => {
    expect(base64ToBytes("AQID")).toEqual(new Uint8Array([1, 2, 3]));
    expect(base64ToBytes("")).toEqual(new Uint8Array());
  });
});
