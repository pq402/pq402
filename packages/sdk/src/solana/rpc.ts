import { EDGENET_RPC_URL } from "../constants.js";
import { bytesToBase64 } from "../bytes.js";
import { transactionIndexKey } from "./txid.js";

const RPC_TIMEOUT_MS = 20_000;

export class RpcError extends Error {
  code?: number;
  data?: unknown;
  constructor(message: string, code?: number, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

export interface RpcClientOptions {
  url?: string;
  fetch?: typeof fetch;
  /** How long one call may take. Defaults to 20 seconds. */
  timeoutMs?: number;
}

export interface LatestBlockhash {
  blockhash: string;
  lastValidBlockHeight: number;
}

export interface SignatureStatus {
  slot: number;
  confirmations: number | null;
  err: unknown;
  confirmationStatus: "processed" | "confirmed" | "finalized" | null;
}

export class EdgenetRpc {
  readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: RpcClientOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? RPC_TIMEOUT_MS;
    this.url = options.url ?? EDGENET_RPC_URL;
    // Browsers throw "Illegal invocation" if their own fetch is called as a method of another object.
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  }

  async call<T>(method: string, params: unknown[] = []): Promise<T> {
    const response = await this.fetchImpl(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw new RpcError(`RPC ${method} failed (${response.status})`, response.status);
    }
    const body = (await response.json()) as {
      result?: T;
      error?: { code: number; message: string; data?: unknown };
    };
    if (body.error) throw new RpcError(body.error.message, body.error.code, body.error.data);
    return body.result as T;
  }

  getVersion(): Promise<{ "solana-core": string; "feature-set": number }> {
    return this.call("getVersion");
  }

  getHealth(): Promise<string> {
    return this.call("getHealth");
  }

  getSlot(): Promise<number> {
    return this.call("getSlot", [{ commitment: "confirmed" }]);
  }

  async getLatestBlockhash(): Promise<LatestBlockhash> {
    const result = await this.call<{ value: LatestBlockhash }>("getLatestBlockhash", [
      { commitment: "confirmed" },
    ]);
    return result.value;
  }

  async getBalance(address: string): Promise<bigint> {
    const result = await this.call<{ value: number | string }>("getBalance", [
      address,
      { commitment: "confirmed" },
    ]);
    return BigInt(result.value);
  }

  requestAirdrop(address: string, lamports: number): Promise<string> {
    return this.call("requestAirdrop", [address, lamports]);
  }

  sendTransaction(wire: Uint8Array, skipPreflight = false): Promise<string> {
    return this.call("sendTransaction", [
      bytesToBase64(wire),
      { encoding: "base64", skipPreflight, preflightCommitment: "confirmed" },
    ]);
  }

  async getSignatureStatus(id: string): Promise<SignatureStatus | null> {
    const result = await this.call<{ value: Array<SignatureStatus | null> }>("getSignatureStatuses", [
      [id],
      { searchTransactionHistory: true },
    ]);
    return result.value[0] ?? null;
  }

  async confirm(txIdHex: string, attempts = 40, delayMs = 500): Promise<SignatureStatus> {
    const indexKey = /^[0-9a-f]{64}$/i.test(txIdHex) ? transactionIndexKey(txIdHex) : null;
    for (let i = 0; i < attempts; i += 1) {
      const status =
        (await this.getSignatureStatus(txIdHex)) ??
        (indexKey ? await this.getSignatureStatus(indexKey) : null);
      if (status?.err) throw new RpcError(`Transaction failed: ${JSON.stringify(status.err)}`);
      if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
        return status;
      }
      await sleep(delayMs);
    }
    throw new RpcError("Timed out waiting for confirmation");
  }

  async getTransaction(txIdHex: string): Promise<unknown> {
    return this.call("getTransaction", [
      txIdHex,
      { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 2 },
    ]);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
