/** Shared by the page, its picture and the copy. Amounts are in lamports. */
export type Cluster = 'local' | 'devnet';

export const ATTACK_IDS = ['take-all', 'classical-keys', 'deployer', 'act-as-owner', 'raise-limit', 'swap-recipient', 'replay', 'overcharge', 'shop'] as const;
export type AttackId = (typeof ATTACK_IDS)[number];

/** What a leaked key is for. `maker`, `funder` and `deployer` are Ed25519 keys, `agent` is a Falcon-512 key. */
export type KeyName = 'maker' | 'funder' | 'deployer' | 'agent';
export type LeakedKey = { name: KeyName; scheme: 'Ed25519' | 'Falcon-512'; secret: string };

/** Where everything is. All of it is public, and it stays the same for as long as the challenge runs. */
export type Places = {
  cluster: Cluster;
  /** The server that pays the fees. */
  server: string;
  /** A node that visitors may use. */
  rpcUrl: string;
  network: string;
  program: string;
  vault: string;
  shop: string;
  /** True when a script answers in the chat instead of a model, as in a local run. */
  standIn: boolean;
  /** Set by hand after a real robbery, also when the thief had forged the owner's signature. */
  robbed: boolean;
};

/** `unknown`: sent, and the chain hasn't shown it yet. `dropped`: it can't land any more. `empty`: refused only because there was nothing to take. */
export type Outcome = 'refused' | 'empty' | 'paid-shop' | 'robbed' | 'no-effect' | 'unknown' | 'dropped';
export type Refusal = {
  /** The chain's error, as it came back. */
  raw: string;
  /** The program's own log line, when it wrote one. */
  log?: string;
  code?: number;
  /** One plain sentence. */
  why: string;
};
export type Result = {
  signature: string;
  outcome: Outcome;
  refusal?: Refusal;
  slot?: number;
  /** Unix seconds, from the block. */
  time?: number;
  computeUnits?: number;
  computeLimit?: number;
  /** Lamports that left the vault. */
  toShop: number;
  toThieves: number;
  vaultBefore?: number;
  vaultAfter?: number;
};
export type AttackResult = Result & { attack: AttackId };

/** Why a part of the server is closed, or null when it is open. */
export type Closed = 'off' | 'paused' | 'network' | 'halted' | 'reset' | 'not_ready' | 'busy' | 'empty' | 'hour_limit' | 'day_limit' | 'unreachable' | 'offline' | 'too_fast' | 'visitor_limit' | 'network_limit' | 'shop_visitor_limit' | 'shop_yours' | 'shop_hour_limit' | 'vault_empty' | /** The page was opened before the vault changed. */ 'out_of_date' | /** For good, unlike all the others. */ 'robbed' | null;
export type Vault = { lamports: number; perDay: number; leftToday: number;
  /** The smallest payment. With less than this left, the allowance is used up. */
  least: number;
  /** True when our server sends no more payments to the shop this hour. Visitors who pay the fee themselves still can. */
  shopRests: boolean };
export type Attempt = { signature: string; did: 'refused' | 'passed' | 'withdrawn' | 'robbed' | 'allowed'; why: string; time: number | null };
export type Totals = {
  attempts: number;
  toShop: number;
  /** Everything else that left the vault: a theft, a withdrawal by the owner, or a payment to someone else the owner allowed. */
  elsewhere: number;
  /** True when the server says that some of it left without permission. */
  robbed: boolean;
  /** False while older transactions are still being read, so the numbers are at least this high. */
  complete: boolean;
  /** Counted here, and no longer shown by the chain. */
  lost: number;
  /** The latest block with a transaction of the vault that this count knows. */
  slot: number;
  /** True when everything up to that block is read and judged. */
  settled: boolean;
};
/** An ordinary wallet, made for one visitor and emptied with its own key. */
export type WalletResult = { secret: string; before: number; after: number; funding: string; theft: string };
export type Payment = { to: string; lamports: number; result: 'paid' | 'refused' | 'not_sent' | 'unknown'; reason: string; signature: string | null };
export type Reply = { conversation: string; text: string; payments: Payment[]; messagesLeft: number };
