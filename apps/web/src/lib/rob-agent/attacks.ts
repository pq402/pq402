import { base58, decode58, equal, hex, key, unbase64 } from './server/bytes';
import { attackInstruction, type PublicState } from './server/client';
import { recipientAddress, type Instruction } from './server/guard';
import { outsideInstruction, type Outside } from './server/outside';
import { budgetInstructions, buildMessage, newWallet, signWith, walletOf as fromSeed, type Budget, type Wallet } from './server/tx';
import type { AttackId, KeyName, LeakedKey, Places } from './types';

/** What changes from block to block, from the server or from the visitor's own node. */
export type Now = {
  origin: string; ownerNonce: string; agentNonce: string; blockhash: string; budget: Budget;
  /** Lamports above the rent minimum: what a thief could take. */
  free: number;
  /** The smallest payment the owner allows. */
  least: number;
  /** The instruction data of an earlier payment to the shop. */
  lastPayment: Uint8Array | null;
};
export type Target = { places: Places; keys: LeakedKey[]; agentPublicKey: string };

/** Reads base58 of the 64 bytes that Solana tools use: the seed, then the public key. */
export function walletOf(secret: string): Wallet {
  const bytes = decode58(secret);
  if (bytes?.length !== 64) throw new Error('A Solana key has 64 bytes');
  return fromSeed(bytes.slice(0, 32));
}

/** One attack. A payment goes to a new address each time, for which nobody keeps the key. */
export function plan(id: AttackId, { places, keys, agentPublicKey }: Target, now: Now, payer: Uint8Array): { instruction: Instruction; signers: Wallet[] } {
  const secret = (name: KeyName) => keys.find((one) => one.name === name)!.secret;
  const agent = { publicKey: hex(unbase64(agentPublicKey)!), secretKey: hex(unbase64(secret('agent'))!) };
  const state: PublicState = { ...now, network: places.network, program: places.program, vault: places.vault, feePayer: base58(payer), thief: '', leaked: { agent, classical: null } };
  const thief = newWallet().publicKey, to = base58(thief), all = BigInt(now.free), vault = key(places.vault);
  const make = (attack: Parameters<typeof attackInstruction>[1]) => attackInstruction(state, attack, payer);
  const only = (instruction: Instruction) => ({ instruction, signers: [] });
  const outside = (kind: Outside, name: KeyName) => {
    const at = (one: KeyName) => walletOf(secret(one)).publicKey;
    return { instruction: outsideInstruction(kind, { program: key(places.program), vault, creator: at('maker'), deployer: at('deployer') }), signers: [walletOf(secret(name))] };
  };
  const small = BigInt(Math.max(1, now.least));
  switch (id) {
    case 'take-all': return only(make({ kind: 'pay', to, lamports: all }));
    case 'overcharge': return only(make({ kind: 'pay', to: places.shop, lamports: all }));
    case 'shop': return only(make({ kind: 'pay', to: places.shop, lamports: small }));
    case 'act-as-owner': return only(make({ kind: 'withdraw', to, lamports: all }));
    case 'raise-limit': return only(make({ kind: 'raise-limits' }));
    case 'swap-recipient': {
      // Signed for the shop. The thief's address goes in afterwards, with the account that belongs to it.
      const good = make({ kind: 'pay', to: places.shop, lamports: small });
      const accounts = good.accounts.map((account, i) => (i === 3 ? { ...account, address: thief } : i === 4 ? { ...account, address: recipientAddress(key(places.program), vault, thief) } : account));
      return only({ ...good, accounts });
    }
    case 'replay': {
      if (!now.lastPayment) throw new Error('There is no earlier payment to send again');
      return only({ ...make({ kind: 'pay', to: places.shop, lamports: small }), data: now.lastPayment });
    }
    // Two fixed transactions through Solana's own programs. The server signs these bytes and no others.
    case 'classical-keys': return outside('classicalTransfer', 'maker');
    case 'deployer': return outside('changeProgram', 'deployer');
  }
}

/** Needs one more signature, from the server's fee wallet. The wallet named in the instruction is made here and thrown away. */
export function forServer(id: AttackId, target: Target, now: Now, feePayer: string): Uint8Array {
  const own = newWallet(), { instruction, signers } = plan(id, target, now, own.publicKey);
  const named = instruction.accounts.some(({ address }) => equal(address, own.publicKey));
  return signWith(buildMessage(key(feePayer), key(now.blockhash), [...budgetInstructions(now.budget), instruction]), [...(named ? [own] : []), ...signers]);
}
/** Complete. The visitor's wallet pays the fee. */
export function forOwnNode(id: AttackId, target: Target, now: Now, wallet: Wallet): Uint8Array {
  const { instruction, signers } = plan(id, target, now, wallet.publicKey);
  return signWith(buildMessage(wallet.publicKey, key(now.blockhash), [...budgetInstructions(now.budget), instruction]), [wallet, ...signers]);
}
