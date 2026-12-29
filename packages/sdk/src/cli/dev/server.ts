import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  agentFromKeypair,
  AIRDROP_LAMPORTS_DEFAULT,
  AIRDROP_LAMPORTS_MAX,
  base58Encode,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  Facilitator,
  NETWORK_LOCAL_SIM,
  nextPaywall,
  randomWalletSeed,
  RpcError,
  type FacilitatorKeys,
  type FacilitatorOptions,
  type FacilitatorRequest,
  type SettleResult,
} from "../../index.js";
import { LocalLedger } from "./ledger.js";

const PRICE_LAMPORTS = 1_000;
/** The most the hosted API's platform accepts. A payment is about 25 KB. */
const MAX_BODY_BYTES = 4_500_000;
const HEADER_NETWORK = "X-PQ402-NETWORK";
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
/** As on the hosted API, without its MCP headers and with the simulator's own X-PQ402-NETWORK. */
const CORS_HEADERS = {
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, PAYMENT-SIGNATURE, X-PAYMENT, PAYMENT-REQUIRED, X-PQ402-KEM-Public-Key, Idempotency-Key",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, PAYMENT-SIGNATURE, X-PQ402-RECEIPT, X-PQ402-TRANSACTION, X-PQ402-NETWORK, Retry-After",
};

export interface SimulatorOptions {
  /** 0 picks a free port. */
  port: number;
  /** Receives one line for each payment that was settled or refused. */
  log?: (line: string) => void;
  /** The chain's clock, in milliseconds. */
  now?: () => number;
}

export interface Simulator {
  origin: string;
  close(): Promise<void>;
}

type Route = (request: Request) => Response | Promise<Response>;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}

/** Every JSON object the simulator writes names its network. A 402 answer names it in its terms. */
const json = (body: object, status = 200, headers?: HeadersInit) => Response.json({ ...body, network: NETWORK_LOCAL_SIM }, { status, headers });

/** Like the hosted route. What isn't here is wrong with the request itself: 400. */
const RECOVER_STATUS: Record<string, number> = { receipt_not_found: 404, receipt_unreadable: 410, settlement_unknown: 503, payment_store_unavailable: 503 };

/** New for each run and never read from the environment, which may hold a hosted facilitator's keys. */
function temporaryKeys(): FacilitatorKeys {
  const keypair = deriveMlDsa44Keypair(randomWalletSeed());
  return {
    mldsa44: { ...agentFromKeypair(keypair), keypair },
    mldsa65: deriveMlDsa65Keypair(randomWalletSeed()),
    ephemeral: true,
  };
}

class LoggingFacilitator extends Facilitator {
  private readonly log: (line: string) => void;
  constructor(options: FacilitatorOptions, log: (line: string) => void) {
    super(options);
    this.log = log;
  }

  override async settle(request: FacilitatorRequest): Promise<SettleResult> {
    const result = await super.settle(request);
    this.log(
      result.success
        ? `settled ${result.amount} lamports of simulated SOL, transaction ${result.transaction}`
        : `refused ${result.errorReason}${result.errorMessage ? `: ${result.errorMessage}` : ""}`,
    );
    return result;
  }
}

function createRoutes(origin: string, { log = () => undefined, now }: SimulatorOptions): Record<string, Record<string, Route>> {
  const apiBase = `${origin}/api/v1`;
  const ledger = new LocalLedger({ url: `${origin}/rpc`, now });
  // A sample seller of its own, so the money visibly moves to someone other than the facilitator.
  const seller = agentFromKeypair(deriveMlDsa44Keypair(randomWalletSeed()));
  const facilitator = new LoggingFacilitator(
    {
      network: NETWORK_LOCAL_SIM,
      keys: temporaryKeys(),
      rpc: ledger,
      apiBase,
      payTo: base58Encode(seller.address),
      autoAirdrop: true,
    },
    log,
  );

  const paid = (withReceipt: boolean): Record<string, Route> => {
    const route = nextPaywall(
      (_request, { settle }) =>
        json({
          ok: true,
          resource: "pq402-local-demo",
          simulated: true,
          message: "Simulated payment accepted by pq402 dev. No real network, SOL or value was involved.",
          transaction: settle.transaction,
          ...(withReceipt && { receipt: settle.receipt }),
        }),
      { priceLamports: PRICE_LAMPORTS, description: "PQ402 local simulator demo resource", facilitator },
    );
    return { GET: route, POST: route };
  };

  return {
    "/": {
      GET: () =>
        json({
          message: "PQ402 local simulator, started by pq402 dev. No real network, SOL or value.",
          protected: `${origin}/protected`,
          api: apiBase,
          rpc: ledger.url,
        }),
    },
    "/protected": paid(false),
    "/rpc": { POST: async (request) => answerRpc(ledger, await readJson(request)) },
    "/api/v1/status": {
      GET: async () => json({ ...(await facilitator.getStatus()), replayProtection: { store: "memory", ready: true } }),
    },
    "/api/v1/supported": { GET: () => json(facilitator.getSupported()) },
    "/api/v1/verify": {
      POST: async (request) => {
        const body = await readJson(request);
        if (body === undefined) return json({ isValid: false, invalidReason: "invalid_json" }, 400);
        const result = await facilitator.verify(body as FacilitatorRequest);
        return json(result, result.isValid ? 200 : 400);
      },
    },
    "/api/v1/settle": {
      POST: async (request) => {
        const body = await readJson(request);
        if (body === undefined) return json({ success: false, errorReason: "invalid_json", transaction: "" }, 400);
        const result = await facilitator.settle(body as FacilitatorRequest);
        return json(result, result.success ? 200 : 400);
      },
    },
    "/api/v1/settle/recover": {
      POST: async (request) => {
        const body = await readJson(request);
        if (body === undefined) return json({ recovered: false, errorReason: "invalid_json", transaction: "" }, 400);
        const result = await facilitator.recoverReceipt(body as FacilitatorRequest);
        const status = result.recovered ? 200 : (RECOVER_STATUS[result.errorReason] ?? 400);
        return json(result, status, status === 503 ? { "Retry-After": "5" } : undefined);
      },
    },
    "/api/v1/demo/faucet": {
      POST: async (request) => {
        const body = (await readJson(request)) as { address?: string; lamports?: number } | null | undefined;
        if (body === undefined) return json({ error: "invalid_json" }, 400);
        if (!body?.address) return json({ error: "address is required" }, 400);
        const lamports = body.lamports ?? AIRDROP_LAMPORTS_DEFAULT;
        if (!Number.isInteger(lamports) || lamports <= 0 || lamports > AIRDROP_LAMPORTS_MAX) {
          return json({ error: `lamports must be an integer between 1 and ${AIRDROP_LAMPORTS_MAX}` }, 400);
        }
        try {
          return json(await facilitator.faucet(body.address, lamports));
        } catch (error) {
          return json({ error: (error as Error).message }, 400);
        }
      },
    },
    "/api/v1/demo/protected": paid(true),
  };
}

/** Returns undefined, which JSON can't express, if the body isn't JSON. */
async function readJson(request: Request): Promise<unknown> {
  return request.json().catch(() => undefined);
}

async function answerRpc(ledger: LocalLedger, body: unknown): Promise<Response> {
  const { id = null, method, params } = (body ?? {}) as { id?: unknown; method?: unknown; params?: unknown };
  const answer = (outcome: object) => json({ jsonrpc: "2.0", id, ...outcome });
  if (body === undefined) return answer({ error: { code: -32700, message: "Parse error" } });
  if (typeof method !== "string" || (params !== undefined && !Array.isArray(params))) {
    return answer({ error: { code: -32600, message: "Invalid request" } });
  }
  try {
    return answer({ result: await ledger.call(method, params) });
  } catch (error) {
    const { code = -32603, message } = error as RpcError;
    return answer({ error: { code, message } });
  }
}

async function readBody(req: IncomingMessage): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(req.headers["content-length"]) > MAX_BODY_BYTES) throw new HttpError(413, "body_too_large");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "body_too_large");
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

async function handle(routes: Record<string, Record<string, Route>>, hosts: Set<string>, req: IncomingMessage): Promise<Response> {
  const host = req.headers.host?.toLowerCase() ?? "";
  // A website can point its own domain at 127.0.0.1 and call this server as if it were its own.
  if (!hosts.has(host)) throw new HttpError(403, "invalid_host");
  const { origin } = req.headers;
  // A browser names the page that sent the request. Only a page on this computer may call the simulator.
  if (origin !== undefined && !LOCAL_ORIGIN.test(origin)) throw new HttpError(403, "invalid_origin");
  const method = req.method === "HEAD" ? "GET" : (req.method ?? "");
  const url = `http://${host}${req.url}`;
  if (!URL.canParse(url)) throw new HttpError(400, "invalid_url");
  const { pathname } = new URL(url);
  if (!Object.hasOwn(routes, pathname)) throw new HttpError(404, "not_found");
  if (method === "OPTIONS" && origin !== undefined) return new Response(null, { status: 204 });
  const route = routes[pathname]![method];
  if (!route) throw new HttpError(405, "method_not_allowed");

  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) headers.set(name, String(value));
  const body = method === "GET" ? undefined : await readBody(req);
  return route(new Request(url, { method, headers, body }));
}

async function respond(res: ServerResponse, response: Response, origin = ""): Promise<void> {
  res.writeHead(response.status, {
    ...Object.fromEntries(response.headers),
    ...(LOCAL_ORIGIN.test(origin) && { ...CORS_HEADERS, "Access-Control-Allow-Origin": origin, Vary: "Origin" }),
    [HEADER_NETWORK]: NETWORK_LOCAL_SIM,
  });
  res.end(Buffer.from(await response.arrayBuffer()));
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

/** `localhost` can mean either address, so the simulator answers on both. */
async function listenOnLoopback(port: number): Promise<{ servers: Server[]; port: number }> {
  const v4 = createServer();
  const chosen = await listen(v4, port, "127.0.0.1");
  const v6 = createServer();
  try {
    await listen(v6, chosen, "::1");
    return { servers: [v4, v6], port: chosen };
  } catch (error) {
    // A computer without IPv6 has no other use for the name.
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") return { servers: [v4], port: chosen };
    v4.close();
    // The free port the system picked was taken on the other address only.
    if (port === 0) return listenOnLoopback(0);
    throw error;
  }
}

/** Starts the facilitator and its chain on this computer only. Nothing here contacts another one. */
export async function startSimulator(options: SimulatorOptions): Promise<Simulator> {
  const { servers, port } = await listenOnLoopback(options.port);
  const origin = new URL(`http://localhost:${port}`).origin;
  const hosts = new Set(["localhost", "127.0.0.1", "[::1]"].map((name) => new URL(`http://${name}:${port}`).host));
  const routes = createRoutes(origin, options);

  for (const server of servers) {
    server.on("request", (req, res) => {
      handle(routes, hosts, req)
        .catch((error: unknown) => {
          // Part of the request may be unread, so the connection can't be used again.
          res.setHeader("connection", "close");
          const known = error instanceof HttpError;
          return json({ error: known ? error.message : "internal_error" }, known ? error.status : 500);
        })
        .then((response) => respond(res, response, req.headers.origin))
        .catch(() => res.destroy());
    });
  }
  return {
    origin,
    async close() {
      await Promise.all(
        servers.map((server) => {
          const closed = new Promise<void>((resolve) => server.close(() => resolve()));
          server.closeAllConnections();
          return closed;
        }),
      );
    },
  };
}
