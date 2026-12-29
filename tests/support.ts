import { readFileSync } from "node:fs";
import {
  base58Encode,
  computeTransactionId,
  createFacilitator,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  EdgenetRpc,
  MAX_TX_V2_BYTES,
  parseTransactionV2,
  SCHEME_ML_DSA_44,
  signerFromKeypair,
  typedSignerAddressAtBump,
  verifyTypedSignature,
  base64ToBytes,
  equalBytes,
} from "@pq402xyz/sdk";

export const readVectors = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`../spec/vectors/${name}`, import.meta.url), "utf8")) as T;

export const fill = (n: number) => new Uint8Array(32).fill(n);
export const wallet = (n: number) => signerFromKeypair(deriveMlDsa44Keypair(fill(n)));

export type WireError = "too_large" | "malformed" | "ed25519_signer" | "address_mismatch" | "invalid_signature";

/** What docs/WIRE-FORMAT.md tells SDK users to call, without the checks that `checkTransaction` repeats. */
export function sdkAccepts(wire: Uint8Array): boolean {
  let tx: ReturnType<typeof parseTransactionV2>;
  try {
    tx = parseTransactionV2(wire);
  } catch {
    return false;
  }
  return tx.signatures.every((_, i) => verifyTypedSignature(tx, i));
}

/** The first rule in spec/README.md that the bytes break, or null for a valid two-signer transaction. */
export function checkTransaction(wire: Uint8Array): WireError | null {
  if (wire.length > MAX_TX_V2_BYTES) return "too_large";
  let tx: ReturnType<typeof parseTransactionV2>;
  try {
    tx = parseTransactionV2(wire);
  } catch {
    return "malformed";
  }
  if (tx.signatures.length !== 2) return "malformed";
  if (tx.signatures.some((s) => s.scheme !== SCHEME_ML_DSA_44)) return "ed25519_signer";
  const owned = tx.signatures.every((s, i) => {
    try {
      return equalBytes(typedSignerAddressAtBump(s.publicKey!, s.bump!), tx.addresses[i] ?? new Uint8Array());
    } catch {
      return false; // The address would be on the Ed25519 curve.
    }
  });
  if (!owned) return "address_mismatch";
  return tx.signatures.every((_, i) => verifyTypedSignature(tx, i)) ? null : "invalid_signature";
}

/** Edgenet's JSON-RPC in memory. `sent` holds every transaction that was broadcast. */
export function fakeEdgenet() {
  const sent: Uint8Array[] = [];
  const landed = new Set<string>();
  const state = { sent, healthy: true, rentMinimum: 890_880, blockhashValid: true };
  const answer = (method: string, params: unknown[]): unknown => {
    switch (method) {
      case "getHealth":
        return "ok";
      case "getVersion":
        return { "solana-core": "5.0.0-alpha.2", "feature-set": 1495167912 };
      case "getSlot":
        return 675454;
      case "getBlockTime":
        return Math.floor(Date.now() / 1000);
      case "getEpochInfo":
        return { absoluteSlot: 675454, blockHeight: 675000, epoch: 75, slotIndex: 454, slotsInEpoch: 9000, transactionCount: 12 };
      case "getBalance":
        return { value: 1_000_000_000 };
      case "getLatestBlockhash":
        return { value: { blockhash: base58Encode(fill(5)), lastValidBlockHeight: 1 } };
      case "getSignatureStatuses": {
        const known = landed.has((params[0] as string[])[0]!);
        return { context: { slot: 675454 }, value: [known ? { slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" } : null] };
      }
      case "getBlockHeight":
        return 675000;
      case "getMultipleAccounts":
        return { value: (params[0] as string[]).map(() => ({ lamports: 1_000_000, owner: "11111111111111111111111111111111" })) };
      case "isBlockhashValid":
        return { value: state.blockhashValid };
      case "getMinimumBalanceForRentExemption":
        return state.rentMinimum;
      case "requestAirdrop": {
        const signature = base58Encode(new Uint8Array(64).fill(8));
        landed.add(signature);
        return signature;
      }
      case "sendTransaction": {
        const wire = base64ToBytes(params[0] as string);
        const id = computeTransactionId(wire);
        sent.push(wire);
        landed.add(id);
        return id;
      }
      default:
        throw new Error(`Unexpected Edgenet call ${method}`);
    }
  };
  const fetchImpl: typeof fetch = async (_url, init) => {
    if (!state.healthy) return new Response(null, { status: 503 });
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    return Response.json({ jsonrpc: "2.0", id: 1, result: answer(method, params) });
  };
  return Object.assign(state, { fetch: fetchImpl });
}

/** The facilitator the vectors were made for, with an empty record of used payments. */
export function vectorFacilitator(chain = fakeEdgenet()) {
  const keypair = deriveMlDsa44Keypair(fill(1));
  const facilitator = createFacilitator({
    keys: { mldsa44: { ...signerFromKeypair(keypair), keypair }, mldsa65: deriveMlDsa65Keypair(fill(3)), ephemeral: false },
    rpc: new EdgenetRpc({ fetch: chain.fetch }),
    autoAirdrop: false,
  });
  return { facilitator, chain };
}

/** The Redis commands that the site uses, in memory. The two scripts are known by their text, and do the same here. */
export function fakeRedis(scripts: { commit: string; count: string }) {
  const values = new Map<string, string>();
  const sets = new Map<string, Map<string, number>>();
  const sorted = (key: string) => [...(sets.get(key) ?? [])].sort((a, b) => a[1] - b[1]);
  const flat = (entries: Array<[string, number]>, count: string) => entries.slice(0, Number(count)).flatMap(([member, score]) => [member, String(score)]);
  const run = ([name, ...args]: string[]): unknown => {
    const key = args[0]!;
    switch (name) {
      case "MGET":
        return args.map((item) => values.get(item) ?? null);
      case "SET":
        if (args.includes("NX") && values.has(key)) return null;
        values.set(key, args[1]!);
        return "OK";
      case "INCR":
        values.set(key, String(Number(values.get(key) ?? 0) + 1));
        return Number(values.get(key));
      case "DEL":
        return values.delete(key) ? 1 : 0;
      case "EVAL": {
        const keys = args.slice(2, 2 + Number(args[1]));
        const rest = args.slice(2 + keys.length);
        if (key === scripts.count) return keys.map((item) => sets.get(item)?.size ?? 0);
        if (key !== scripts.commit) return "OK";
        const changes = Number(rest[0]);
        for (let i = 0; i < changes; i += 1) if (rest[1 + 3 * i] !== "*" && (values.get(keys[i]!) ?? "") !== rest[1 + 3 * i]) return i + 1;
        for (let i = 0; i < changes; i += 1) {
          if (rest[2 + 3 * i] === "") values.delete(keys[i]!);
          else values.set(keys[i]!, rest[2 + 3 * i]!);
        }
        keys.slice(changes).forEach((item, i) => {
          const [score, member] = rest.slice(1 + 3 * changes + 2 * i) as [string, string];
          const set = sets.get(item) ?? new Map<string, number>();
          if (score === "") set.delete(member);
          else set.set(member, Number(score));
          sets.set(item, set);
        });
        return 0;
      }
      case "ZREVRANGEBYSCORE":
        return flat(sorted(key).reverse().filter(([, score]) => args[1] === "+inf" || score < Number(args[1]!.slice(1))), args[6]!);
      case "ZRANGEBYSCORE":
        return flat(sorted(key).filter(([, score]) => score <= Number(args[2])), args[6]!);
      default:
        return 1; // Lifetimes and trimming, which no test here waits for.
    }
  };
  return { run, values, sets };
}
