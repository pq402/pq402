/**
 * The vault program's addresses, signed messages, instructions and errors. Written from guard/program/src. No network, no files.
 * The page can import this file as it is.
 */
import { falcon512padded } from '@noble/post-quantum/falcon.js';
import { concat, derive, equal, key, readU64, sha256, u32, u64, unhex, utf8 } from './bytes.ts';

export const LENGTH = { publicKey: 897, signature: 666, rules: 106, vault: 432, keyAccount: 5168, recipient: 288 } as const;
export const SYSTEM = new Uint8Array(32);
export const COMPUTE_BUDGET = key('ComputeBudget111111111111111111111111111111');
export const DEVNET = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const MAINNET = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const DOMAIN = concat(utf8('pq402-guard/v1'), new Uint8Array(10));

export const TAG = {
  addKey: 0, create: 1, setRules: 2, setRecipient: 3, withdraw: 4, close: 5, stop: 6, stopWithCode: 7, resume: 8, pay: 9, request: 10, approve: 11, clearRequest: 12, deposit: 13,
} as const;
export type Action = keyof typeof TAG;
export const actionOf = (tag: number | undefined): Action | null => (Object.keys(TAG) as Action[]).find((name) => TAG[name] === tag) ?? null;
/** The number inside a signed message. */
const SIGNED = { setRules: 1, setRecipient: 2, withdraw: 3, close: 4, stop: 5, resume: 6, pay: 16 } as const;

const S = 8 + 8 + LENGTH.signature;
/** What the program expects of each instruction that can be an attack: its exact data length, its accounts, where the vault and a payer are. */
export const SHAPE: Partial<Record<Action, { data: number; accounts: number; vault: number; payer: number | null; writable: number[] }>> = {
  setRules: { data: 1 + LENGTH.rules + S, accounts: 3, vault: 0, payer: null, writable: [0] },
  setRecipient: { data: 1 + 33 + S, accounts: 5, vault: 1, payer: 0, writable: [0, 1, 3] },
  withdraw: { data: 1 + 8 + S, accounts: 3, vault: 0, payer: null, writable: [0, 2] },
  close: { data: 1 + S, accounts: 3, vault: 0, payer: null, writable: [0, 2] },
  stop: { data: 1 + S, accounts: 2, vault: 0, payer: null, writable: [0] },
  stopWithCode: { data: 1 + 32, accounts: 1, vault: 0, payer: null, writable: [0] },
  resume: { data: 1 + 32 + S, accounts: 2, vault: 0, payer: null, writable: [0] },
  pay: { data: 1 + 8 + 32 + S, accounts: 6, vault: 1, payer: 0, writable: [0, 1, 3, 4] },
};

// Addresses

export const keyHash = (publicKey: Uint8Array): Uint8Array => sha256(publicKey);
export const keyAddress = (program: Uint8Array, hash: Uint8Array) => derive(program, utf8('key'), hash);
export const vaultAddress = (program: Uint8Array, owner: Uint8Array, index: number) => derive(program, utf8('guard'), owner, u32(index));
export const recipientAddress = (program: Uint8Array, vault: Uint8Array, to: Uint8Array) => derive(program, utf8('to'), vault, to);

// Accounts

export interface Rules { agent: Uint8Array; stopHash: Uint8Array; minPayment: bigint; maxPayment: bigint; maxDay: bigint; maxRecipientDay: bigint; end: bigint; listedOnly: boolean; running: boolean }
export const rulesBytes = (r: Rules): Uint8Array =>
  concat(r.agent, r.stopHash, u64(r.minPayment), u64(r.maxPayment), u64(r.maxDay), u64(r.maxRecipientDay), u64(r.end), Uint8Array.of(Number(r.listedOnly), Number(r.running)));
export interface Vault { nonce: bigint; agentNonce: bigint; owner: Uint8Array; origin: Uint8Array; rules: Rules; latest: bigint; window: { newest: bigint; amounts: bigint[] } }
export function readVault(d: Uint8Array): Vault | null {
  if (d.length !== LENGTH.vault || !equal(d.slice(0, 8), utf8('PQGUARD1'))) return null;
  const r = d.slice(88, 88 + LENGTH.rules);
  return {
    latest: readU64(d, 200), window: { newest: readU64(d, 208), amounts: Array.from({ length: 25 }, (_, i) => readU64(d, 216 + 8 * i)) },
    nonce: readU64(d, 8), agentNonce: readU64(d, 16), owner: d.slice(24, 56), origin: d.slice(56, 88),
    rules: {
      agent: r.slice(0, 32), stopHash: r.slice(32, 64), minPayment: readU64(r, 64), maxPayment: readU64(r, 72), maxDay: readU64(r, 80),
      maxRecipientDay: readU64(r, 88), end: readU64(r, 96), listedOnly: r[104] === 1, running: r[105] === 1,
    },
  };
}

/** What the agent can still spend: this hour and the 24 before it count, as in the program. */
export function leftToday(v: Vault, now: bigint): bigint {
  const hour = (now > v.latest ? now : v.latest) / 3600n, { newest, amounts } = v.window;
  const spent = amounts.reduce((sum, amount, place) => { const of = newest - (((newest - BigInt(place)) % 25n) + 25n) % 25n; return of < hour - 24n ? sum : sum + amount; }, 0n);
  return spent >= v.rules.maxDay ? 0n : v.rules.maxDay - spent;
}

// Signatures

export interface Falcon { publicKey: Uint8Array; secretKey: Uint8Array }
export const newFalcon = (): Falcon => falcon512padded.keygen();
export interface Place { network: Uint8Array; program: Uint8Array; vault: Uint8Array; origin: Uint8Array }
function sign(action: keyof typeof SIGNED, place: Place, signer: Falcon, nonce: bigint, until: bigint, body: Uint8Array): Uint8Array {
  const digest = sha256(concat(DOMAIN, Uint8Array.of(SIGNED[action]), place.network, place.program, place.vault, place.origin, keyHash(signer.publicKey), u64(nonce), u64(until), sha256(body)));
  return concat(u64(nonce), u64(until), falcon512padded.sign(digest, signer.secretKey));
}

// Instructions

export interface Meta { address: Uint8Array; signer: boolean; writable: boolean }
export interface Instruction { program: Uint8Array; accounts: Meta[]; data: Uint8Array }
const w = (address: Uint8Array): Meta => ({ address, signer: false, writable: true });
const r = (address: Uint8Array): Meta => ({ address, signer: false, writable: false });
const p = (address: Uint8Array): Meta => ({ address, signer: true, writable: true });
const make = (program: Uint8Array, action: Action, accounts: Meta[], ...parts: Uint8Array[]): Instruction => ({ program, accounts, data: concat(Uint8Array.of(TAG[action]), ...parts) });

export const addKey = (program: Uint8Array, payer: Uint8Array, publicKey: Uint8Array) =>
  make(program, 'addKey', [p(payer), w(keyAddress(program, keyHash(publicKey))), r(SYSTEM)], publicKey);
export const create = (program: Uint8Array, payer: Uint8Array, network: Uint8Array, owner: Uint8Array, index: number) =>
  make(program, 'create', [p(payer), w(vaultAddress(program, owner, index)), r(keyAddress(program, owner)), r(SYSTEM)], network, owner, u32(index));
export const deposit = (program: Uint8Array, from: Uint8Array, vault: Uint8Array, amount: bigint) => make(program, 'deposit', [p(from), w(vault), r(SYSTEM)], u64(amount));

export interface Owned { place: Place; signer: Falcon; nonce: bigint; until: bigint }
const keyOf = (o: Owned) => keyAddress(o.place.program, keyHash(o.signer.publicKey));
export function setRules(o: Owned, rules: Rules): Instruction {
  const body = rulesBytes(rules);
  return make(o.place.program, 'setRules', [w(o.place.vault), r(keyOf(o)), r(keyAddress(o.place.program, rules.agent))], body, sign('setRules', o.place, o.signer, o.nonce, o.until, body));
}
export function setRecipient(o: Owned, payer: Uint8Array, to: Uint8Array, status: 0 | 1 | 2): Instruction {
  const body = concat(to, Uint8Array.of(status));
  return make(o.place.program, 'setRecipient', [p(payer), w(o.place.vault), r(keyOf(o)), w(recipientAddress(o.place.program, o.place.vault, to)), r(SYSTEM)], body, sign('setRecipient', o.place, o.signer, o.nonce, o.until, body));
}
export const withdraw = (o: Owned, to: Uint8Array, amount: bigint) =>
  make(o.place.program, 'withdraw', [w(o.place.vault), r(keyOf(o)), w(to)], u64(amount), sign('withdraw', o.place, o.signer, o.nonce, o.until, concat(to, u64(amount))));
export const close = (o: Owned, to: Uint8Array) => make(o.place.program, 'close', [w(o.place.vault), r(keyOf(o)), w(to)], sign('close', o.place, o.signer, o.nonce, o.until, to));
export const stop = (o: Owned) => make(o.place.program, 'stop', [w(o.place.vault), r(keyOf(o))], sign('stop', o.place, o.signer, o.nonce, o.until, new Uint8Array()));
export const resume = (o: Owned, stopHash: Uint8Array) => make(o.place.program, 'resume', [w(o.place.vault), r(keyOf(o))], stopHash, sign('resume', o.place, o.signer, o.nonce, o.until, stopHash));
export const stopWithCode = (program: Uint8Array, vault: Uint8Array, code: Uint8Array) => make(program, 'stopWithCode', [w(vault)], code);
/** `payer` signs and would pay the rent of a new recipient account. Give it a wallet without SOL, never the fee wallet. */
export function pay(o: Owned, payer: Uint8Array, to: Uint8Array, amount: bigint, reference = new Uint8Array(32)): Instruction {
  return make(o.place.program, 'pay', [p(payer), w(o.place.vault), r(keyOf(o)), w(to), w(recipientAddress(o.place.program, o.place.vault, to)), r(SYSTEM)],
    u64(amount), reference, sign('pay', o.place, o.signer, o.nonce, o.until, concat(to, u64(amount), reference)));
}

/** The program's own words for each refusal (guard/program/src/error.rs). A test compares them. */
export const REFUSALS: Record<number, string> = {
  7100: 'the Falcon signature is not by the right key for exactly this action',
  7101: 'this signature was used already, or something else was signed first',
  7102: 'the signature is out of date',
  7103: "the signature's end date is too far ahead",
  7104: 'an account is not at the address derived for it',
  7105: 'this account is not a vault of this program',
  7106: 'this key account does not hold the key that has to sign',
  7107: 'this account is not a request to this vault',
  7108: 'this account exists already',
  7109: 'these bytes are not a Falcon-512 public key',
  7110: 'the vault does not hold that much above its rent minimum',
  7111: 'the amount is zero',
  7112: 'this address cannot be paid',
  7113: 'the payment is too small for an account that is still empty',
  7114: 'this program was built for a different network',
  7115: 'an account that has to be writable is read-only',
  7116: 'a counter cannot go any higher',
  7117: 'these rules contradict themselves',
  7118: 'the vault is stopped',
  7119: 'the vault is stopped already',
  7120: "this is not the vault's stop code",
  7121: "the agent's end date has passed",
  7122: 'the owner has not listed this recipient',
  7123: "the payment is under the owner's minimum per payment",
  7124: "the payment is over the owner's limit per payment",
  7125: "the payment would go over the owner's limit for 24 hours",
  7126: "the payment would go over the owner's limit for this recipient in 24 hours",
  7127: 'this request was paid already',
  7128: 'this request has not run out yet',
  7129: 'the rent goes back only to the wallet that paid it',
};
export const falconFromHex = (k: { publicKey: string; secretKey: string }): Falcon => ({ publicKey: unhex(k.publicKey), secretKey: unhex(k.secretKey) });
