import { fetchInTime } from '../in-time';
import { noAnswer, RobProblem } from './problem';

/** One call to a Solana node. An answer that isn't one, or none in time, is `node_unreachable`. */
export type Rpc = <T>(method: string, params?: unknown[]) => Promise<T>;
export class RpcRefusal extends Error {
  constructor(readonly code: number, message: string) { super(message); this.name = 'RpcRefusal'; }
}

const CALL_MS = 8_000;
export function rpc(url: string, ms = CALL_MS): Rpc {
  return async <T>(method: string, params: unknown[] = []) => {
    let body: { result?: T; error?: { code: number; message: string } };
    try {
      const response = await fetchInTime(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), cache: 'no-store' }, ms);
      if (response.status === 429) throw new RobProblem('node_busy');
      body = await response.json() as typeof body;
    } catch (error) {
      if (error instanceof RobProblem) throw error;
      // Never the cause: it can hold the node's address, and that can hold an access token.
      throw new RobProblem(noAnswer('node_unreachable'));
    }
    if (body?.error) throw new RpcRefusal(body.error.code, body.error.message);
    if (!body || !('result' in body)) throw new RobProblem('node_unreachable');
    return body.result as T;
  };
}

export type TxError = null | string | { InstructionError?: [number, string | { Custom: number }] } & Record<string, unknown>;
type RawInstruction = { programIdIndex: number; accounts: number[]; data: string };
export type Transaction = {
  slot: number;
  blockTime: number | null;
  transaction: { signatures: string[]; message: { accountKeys: string[]; instructions: RawInstruction[] } };
  meta: {
    err: TxError; preBalances: number[]; postBalances: number[]; logMessages?: string[] | null; computeUnitsConsumed?: number;
    innerInstructions?: { index: number; instructions: RawInstruction[] }[] | null; loadedAddresses?: { writable: string[]; readonly: string[] };
  } | null;
};
export const readTransaction = (call: Rpc, signature: string) => call<Transaction | null>('getTransaction', [signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }]);
