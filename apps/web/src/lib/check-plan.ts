import type { Exposure, Verdict } from './exposure';

/** The "Solana 3.0 Migration Plan". Sources for every fact: CLAIMS.md. It tells the reader what they can do, and never that they must hurry. */
export type Step = { title: string; body: string; link?: { href: string; text: string } };
export type Plan = { summary: string; stages: { when: string; steps: Step[] }[] };

export const PLAN_TITLE = 'Solana 3.0 Migration Plan';
export const OFFICIAL = 'https://solana.com/upgrades/post-quantum-transaction-signing';

const NOTHING_TODAY = 'Mainnet doesn’t accept post-quantum signatures yet. Until it does, your funds can stay where they are: moving to a fresh Ed25519 address doesn’t fix it, because that address is a public key too.';

const list: Step = { title: 'List your wallets and who controls them', body: 'Include hardware wallets, multisig members, and any wallet that controls stake, tokens or a program.' };
const able: Step = { title: 'Keep every key and signer able to act', body: 'Moving funds later will take a signature from today’s key. Test your backups, and don’t lock funds where you couldn’t move them.' };
const practice: Step = { title: 'Try an ML-DSA-44 wallet on the test network', body: 'Solana test network · Test SOL. See how a post-quantum wallet signs and pays. It doesn’t protect a Mainnet wallet.', link: { href: '/wallet', text: 'Generate a wallet' } };
const watch: Step = { title: 'Follow Solana’s official page', body: 'Solana targets February 2027 for Solana 3.0. The date can change, and the Mainnet feature gate isn’t assigned yet.', link: { href: OFFICIAL, text: 'Post-quantum signing on solana.com' } };
const backup: Step = { title: 'Register backup keys', body: 'Solana’s registry records a fingerprint of your post-quantum keys. Your address stays the same, and the small deposit is refundable. Use your wallet’s own feature or Solana’s official tool, and never type a seed phrase into a website.', link: { href: 'https://github.com/solana-program/pq-key-registry', text: 'The registry’s source code' } };
const OPENS = 'When Solana’s key registry opens';
const move: Step = { title: 'Move funds to an ML-DSA address', body: 'Create it in a wallet you trust, back it up, and send a small test first. Check that you can spend from it before you move the rest.' };
const retire: Step = { title: 'Stop using the old address', body: 'Its key stays public, so anything sent there later would be exposed again.' };
const beware: Step = { title: 'Beware of anyone selling a “quantum-safe upgrade” today', body: 'Mainnet transactions still need an Ed25519 signature. Some programs are testing post-quantum approvals. Never share a seed phrase or secret key, and don’t sign a “migration” that someone sends you.' };

const ACTIVATED = 'When Mainnet activates it';
const always = { when: 'At any time', steps: [beware] };
const wallet = (first: Step[], after: Step[]) => [{ when: 'Now', steps: [...first, list, able, practice, watch] }, { when: OPENS, steps: [backup] }, { when: ACTIVATED, steps: after }, always];

const plans: Record<Verdict, Plan> = {
  exposed: { summary: `This wallet’s Ed25519 key is public. ${NOTHING_TODAY}`, stages: wallet([], [move, retire]) },
  unused: {
    summary: `Mainnet has no record of this address, but it’s still an Ed25519 public key. ${NOTHING_TODAY}`,
    stages: wallet(
      [{ title: 'Know what the first transaction does', body: 'Sending or receiving anything publishes the key. Anyone you gave the address to has the key already.' }],
      [{ title: 'Start with an ML-DSA address instead', body: 'If this address is still unused, there’s nothing to move. If you’ve used it by then, move its funds, with a small test first.' }],
    ),
  },
  no_key: {
    summary: 'Only a program can control this address, so there’s no wallet key to migrate here. The plan is for the wallets behind that program. Mainnet doesn’t accept post-quantum signatures yet, so they move when it does.',
    stages: [
      { when: 'Now', steps: [
        { title: 'Find who controls it', body: 'Look up the program, then its multisig members or upgrade authority. Check each of those wallets here.' },
        { title: 'Ask how the program will migrate', body: 'Its developers decide that. You can’t move these funds with a wallet key.' },
        able, watch,
      ] },
      { when: ACTIVATED, steps: [{ title: 'Follow the program’s own process', body: 'Replace each controlling wallet with an ML-DSA one if the program supports it. Test with a small amount first.' }] },
      always,
    ],
  },
  not_wallet: {
    summary: 'This plan is for the wallet that controls this account. Mainnet doesn’t accept post-quantum signatures yet, so that wallet moves when it does.',
    stages: [
      { when: 'Now', steps: [
        { title: 'Find the wallet that controls it', body: 'That’s the owner of a token account, the authority of a stake account or mint, or the upgrade authority of a program. Check that wallet here.' },
        able, practice, watch,
      ] },
      { when: ACTIVATED, steps: [{ title: 'Hand control to an ML-DSA address', body: 'Change the owner or authority, or move the contents to a new account, whichever the program allows. Test with a small amount first.' }] },
      always,
    ],
  },
  unconfirmed: {
    summary: `Mainnet’s record couldn’t be read, so check again before you rely on this plan. ${NOTHING_TODAY}`,
    stages: wallet([{ title: 'Check this address again', body: 'It’s an Ed25519 public key. Until its record is read, assume that the key is public.' }], [move, retire]),
  },
};

/** Once the registry is open, its step moves to "Now", or goes if this wallet has registered. */
export function planFor(verdict: Verdict, backupKey?: Exposure['backupKey']): Plan {
  const plan = plans[verdict];
  if (!backupKey || backupKey === 'not_open' || backupKey === 'unread') return plan;
  const stages = plan.stages.filter(({ when }) => when !== OPENS);
  return { ...plan, stages: stages.map((stage, i) => (i === 0 && backupKey === 'none' ? { ...stage, steps: [backup, ...stage.steps] } : stage)) };
}
