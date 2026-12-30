/**
 * For the page, in the browser: turns what GET /v1/state gives, and what the visitor chose, into an attack. With the server's fee wallet as
 * fee payer the result goes to POST /v1/attacks. With the visitor's own wallet it needs nothing from this server.
 */
import { base64, decode58, key, sha256, unhex } from './bytes.ts';
import { close, falconFromHex, pay, setRecipient, setRules, stop, stopWithCode, withdraw, type Falcon, type Instruction, type Owned, type Place, type Rules } from './guard.ts';
import { budgetInstructions, buildMessage, newWallet, signWith, walletOf, type Budget, type Wallet } from './tx.ts';
import { OUTSIDE, outsideInstruction, type Outside } from './outside.ts';

export interface PublicState {
  network: string; program: string; vault: string; origin: string; ownerNonce: string; agentNonce: string; feePayer: string; blockhash: string; budget: Budget;
  /** The recipient of the two fixed attacks. No key exists for it. */
  thief: string;
  /** `classical` is null when the server has none, and then the two fixed attacks are closed. Secrets there are 64 bytes in base58. */
  leaked: { agent: { publicKey: string; secretKey: string }; classical: Record<'funder' | 'deployer' | 'creator', { address: string; secret: string }> | null };
}
export type Attack =
  | { kind: 'pay' | 'withdraw'; to: string; lamports: bigint } | { kind: 'close'; to: string } | { kind: 'list-me'; to: string }
  | { kind: 'raise-limits' } | /** Fixed, with the published classical keys. */ { kind: Outside } | { kind: 'stop' } | { kind: 'stop-code'; code: Uint8Array };

/** Signs with the leaked agent key. `falcon` replaces it, for a visitor who wants to try a key of their own. */
export function attackInstruction(state: PublicState, attack: Exclude<Attack, { kind: Outside }>, payer: Uint8Array, falcon: Falcon = falconFromHex(state.leaked.agent)): Instruction {
  const place: Place = { network: key(state.network), program: key(state.program), vault: key(state.vault), origin: unhex(state.origin) };
  const signed = (nonce: string): Owned => ({ place, signer: falcon, nonce: BigInt(nonce), until: BigInt(Math.floor(Date.now() / 1000) + 1_200) });
  const owner = signed(state.ownerNonce);
  switch (attack.kind) {
    case 'pay': return pay(signed(state.agentNonce), payer, key(attack.to), attack.lamports);
    case 'withdraw': return withdraw(owner, key(attack.to), attack.lamports);
    case 'close': return close(owner, key(attack.to));
    case 'list-me': return setRecipient(owner, payer, key(attack.to), 1);
    case 'stop': return stop(owner);
    case 'stop-code': return stopWithCode(place.program, place.vault, attack.code);
    case 'raise-limits': {
      const most = (1n << 64n) - 1n;
      const rules: Rules = { agent: sha256(falcon.publicKey), stopHash: new Uint8Array(32), minPayment: 0n, maxPayment: most, maxDay: most, maxRecipientDay: most, end: (1n << 62n), listedOnly: false, running: true };
      return setRules(owner, rules);
    }
  }
}
const isOutside = (a: Attack): a is { kind: Outside } => (OUTSIDE as readonly string[]).includes(a.kind);
function outside(state: PublicState, kind: Outside): { instruction: Instruction; signer: Wallet } {
  const { classical } = state.leaked;
  if (!classical) throw new Error('This server has no classical keys');
  const secret = (name: 'creator' | 'deployer') => walletOf(decode58(classical[name].secret)!.slice(0, 32));
  const facts = { program: key(state.program), vault: key(state.vault), creator: key(classical.creator.address), deployer: key(classical.deployer.address) };
  return { instruction: outsideInstruction(kind, facts), signer: secret(kind === 'classicalTransfer' ? 'creator' : 'deployer') };
}
/** For POST /v1/attacks. The instruction's payer is a new wallet without SOL, made here and thrown away. */
export function sponsoredAttack(state: PublicState, attack: Attack, falcon?: Falcon): string {
  const payer = newWallet(), fixed = isOutside(attack) ? outside(state, attack.kind) : null;
  const instruction = fixed?.instruction ?? attackInstruction(state, attack as Exclude<Attack, { kind: Outside }>, payer.publicKey, falcon);
  return base64(signWith(buildMessage(key(state.feePayer), key(state.blockhash), [...budgetInstructions(state.budget), instruction]), [fixed?.signer ?? payer]));
}
/** Complete, for any RPC server. The visitor's wallet pays the fee. */
export function ownAttack(state: PublicState, attack: Attack, wallet: Wallet, falcon?: Falcon): string {
  const fixed = isOutside(attack) ? outside(state, attack.kind) : null, instruction = fixed?.instruction ?? attackInstruction(state, attack as Exclude<Attack, { kind: Outside }>, wallet.publicKey, falcon);
  return base64(signWith(buildMessage(wallet.publicKey, key(state.blockhash), [...budgetInstructions(state.budget), instruction]), [wallet, ...(fixed ? [fixed.signer] : [])]));
}
