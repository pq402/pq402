/**
 * Two attacks that don't go through the vault program at all, but through Solana's own programs, with the published classical keys.
 * Each is one fixed instruction. Apart from the blockhash and the signatures, the server signs no byte that isn't written here.
 */
import { derive, concat, key, u32, u64, utf8 } from './bytes.ts';
import { SYSTEM, type Instruction } from './guard.ts';

export const LOADER = key('BPFLoaderUpgradeab1e11111111111111111111111');
/** Where the loader keeps a program's code and the address that may change it. */
export const programData = (program: Uint8Array): Uint8Array => derive(LOADER, program);
/** The thief in both. It lies off the curve, so no key can exist for it. */
export const nobody = (program: Uint8Array): Uint8Array => derive(program, utf8('nobody'));
export const OUTSIDE = ['classicalTransfer', 'changeProgram'] as const;
export type Outside = (typeof OUTSIDE)[number];
export interface OutsideFacts { program: Uint8Array; vault: Uint8Array; creator: Uint8Array; deployer: Uint8Array }

export function outsideInstruction(kind: Outside, f: OutsideFacts): Instruction {
  const thief = nobody(f.program), other = { signer: false, writable: false };
  // One SOL out of the vault, signed by the wallet that created it. The vault's own signature is what is missing, and there can't be one.
  if (kind === 'classicalTransfer') {
    return { program: SYSTEM, data: concat(u32(2), u64(1_000_000_000n)), accounts: [{ address: f.vault, signer: false, writable: true }, { address: thief, signer: false, writable: true }, { address: f.creator, signer: true, writable: false }] };
  }
  // The deployer asks the loader to make the thief the one who may change the code. The vault goes along unused, so that the attempt is listed with it.
  return { program: LOADER, data: u32(4), accounts: [{ address: programData(f.program), signer: false, writable: true }, { address: f.deployer, signer: true, writable: false }, { address: thief, ...other }, { address: f.vault, ...other }] };
}
/** Why Solana says no, for people. */
export const OUTSIDE_REASON: Record<Outside, string> = {
  classicalTransfer: "only the vault's program can move its test SOL, and no classical key can sign for it",
  changeProgram: 'the program is final, so nobody can change it',
};
