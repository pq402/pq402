import { forOwnNode, type Now, type Target } from './attacks';
import { inTurn } from './in-turn';
import { accountsOf, noResult, readPay, readResult } from './outcome';
import { RobProblem } from './problem';
import { readTransaction, rpc, RpcRefusal, type Rpc } from './rpc';
import { base58, base64, decode58, hex, unbase64 } from './server/bytes';
import { LENGTH, readVault } from './server/guard';
import type { Wallet } from './server/tx';
import type { AttackId, AttackResult, Result } from './types';

/** An attack that needs nothing of ours: the visitor's own test wallet pays, and it goes to the node they name. */
export type OwnNode = { url: string; wallet: Wallet };
/** Like the server's, so that both send the same kind of transaction. */
const BUDGET = { units: 300_000, microLamports: 1_000, dataBytes: 1_048_576 };
/** Four signatures and the rest of the fee, for the dearest attack. */
export const LEAST_FEE = 25_000;
const CONFIRMED = { commitment: 'confirmed' };
const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

export function ownNode(target: Target, { url, wallet }: OwnNode, call: Rpc = rpc(url), /** Throws once nothing may be sent any more. Asked right before each attack goes out. */ check: () => void = () => undefined) {
  const { places } = target;
  async function rightNetwork() {
    if (await call<string>('getGenesisHash') !== places.network) throw new RobProblem('wrong_network');
  }
  const balance = async () => (await call<{ value: number }>('getBalance', [base58(wallet.publicKey), CONFIRMED])).value;

  /** The latest payment to the shop that the node still shows. */
  async function lastPayment(): Promise<Uint8Array | null> {
    const listed = await call<{ signature: string; err: unknown }[]>('getSignaturesForAddress', [places.vault, { limit: 1000, ...CONFIRMED }]);
    for (const { signature } of listed.filter(({ err }) => !err).slice(0, 10)) {
      const tx = await readTransaction(call, signature), accounts = tx ? accountsOf(tx) : [];
      for (const ix of tx?.transaction.message.instructions ?? []) {
        const data = decode58(ix.data);
        if (data && accounts[ix.programIdIndex] === places.program && readPay(ix.accounts.map((i) => accounts[i]), data)?.to === places.shop) return data;
      }
    }
    return null;
  }
  async function now(id: AttackId): Promise<Now & { last: number }> {
    const [account, rent, hash] = await Promise.all([
      call<{ value: { lamports: number; owner: string; data: [string, string] } | null }>('getAccountInfo', [places.vault, { encoding: 'base64', ...CONFIRMED }]),
      call<number>('getMinimumBalanceForRentExemption', [LENGTH.vault]),
      call<{ value: { blockhash: string; lastValidBlockHeight: number } }>('getLatestBlockhash', [CONFIRMED]),
    ]);
    const data = account.value && unbase64(account.value.data[0]), vault = data && account.value!.owner === places.program ? readVault(data) : null;
    if (!vault) throw new RobProblem('vault_missing');
    return {
      origin: hex(vault.origin), ownerNonce: String(vault.nonce), agentNonce: String(vault.agentNonce), free: Math.max(0, account.value!.lamports - rent), least: Number(vault.rules.minPayment),
      blockhash: hash.value.blockhash, last: hash.value.lastValidBlockHeight, budget: BUDGET, lastPayment: id === 'replay' ? await lastPayment() : null,
    };
  }
  /** The last block that can take a transaction, for each one sent here. */
  const lasts = new Map<string, number>();
  /** Follows a transaction that was sent. It sends nothing. */
  async function follow(signature: string, ms = 45_000): Promise<Result> {
    const last = lasts.get(signature);
    for (const end = Date.now() + ms; ;) {
      try {
        const tx = await readTransaction(call, signature);
        if (tx?.meta) return readResult(signature, tx, places);
        if (last && await call<number>('getBlockHeight', [CONFIRMED]) > last) {
          const { value } = await call<{ value: (object | null)[] }>('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]);
          if (value[0] === null) return noResult(signature, 'dropped');
        }
      } catch (error) { if (!(error instanceof RobProblem) && !(error instanceof RpcRefusal)) throw error; }
      if (Date.now() >= end) return noResult(signature, 'unknown');
      await wait(1_000);
    }
  }
  async function attackOnce(id: AttackId, onSent?: (signature: string) => void): Promise<AttackResult> {
    await rightNetwork();
    if (await balance() < LEAST_FEE) throw new RobProblem('own_empty');
    const state = await now(id);
    if (state.free === 0) throw new RobProblem('vault_empty');
    if (id === 'replay' && !state.lastPayment) throw new RobProblem('no_payment_yet');
    const bytes = forOwnNode(id, target, state, wallet), signature = base58(bytes.slice(1, 65));
    check();
    try {
      // Without a preflight, or the node would keep a refused attack to itself and it would never be on the chain.
      await call('sendTransaction', [base64(bytes), { encoding: 'base64', skipPreflight: true, maxRetries: 5 }]);
    } catch (error) {
      if (error instanceof RpcRefusal) throw new RobProblem('node_refused');
      // Too many requests: the node didn't take it. No answer: it may have been sent, so it is looked up and never sent again.
      if (!(error instanceof RobProblem) || error.code === 'node_busy') throw error;
    }
    lasts.set(signature, state.last);
    onSent?.(signature);
    return { attack: id, ...await follow(signature) };
  }
  return {
    balance, follow,
    /** Whether this node and this wallet can send an attack. */
    async check(): Promise<number> { await rightNetwork(); return balance(); },
    /** Only a local chain gives test SOL to anyone. */
    async fill(): Promise<void> {
      await call('requestAirdrop', [base58(wallet.publicKey), 10_000_000]);
      for (let i = 0; i < 40 && await balance() === 0; i++) await wait(500);
    },
    attack: (id: AttackId, onSent?: (signature: string) => void) => inTurn(id, () => attackOnce(id, onSent)),
  };
}
