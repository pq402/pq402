import type { AttackId, AttackResult, Closed, Cluster, KeyName, Outcome, Payment, Refusal, Result, Vault, WalletResult } from '@/lib/rob-agent/types';
import { transactionLink } from '@/lib/rob-agent/link';

/** Every word on /rob. The facts behind them are in CLAIMS.md. */
const LAMPORTS = 1_000_000_000;
/** Exact, without a rounded last digit. */
export const sol = (lamports: number): string => {
  if (lamports < 0) return `-${sol(-lamports)}`;
  const whole = Math.floor(lamports / LAMPORTS), rest = String(lamports % LAMPORTS).padStart(9, '0').replace(/0+$/, '');
  return `${whole.toLocaleString('en-US')}${rest ? `.${rest}` : ''}`;
};

export const PLACE: Record<Cluster, { label: string; short: string }> = {
  local: { label: 'Local test run, test SOL, unaudited', short: 'Local test run' },
  devnet: { label: 'Solana Devnet, test SOL, unaudited', short: 'Solana Devnet · Test SOL' },
};

export const KEYS: Record<KeyName, { name: string; did: string }> = {
  agent: { name: 'Agent’s key', did: 'Pays for the agent' },
  maker: { name: 'Maker’s key', did: 'Created the vault' },
  funder: { name: 'Funder’s key', did: 'Put the test SOL in' },
  deployer: { name: 'Deployer’s key', did: 'Deployed the program' },
};

export type AttackText = { title: string; how: string; card: string };
export const ATTACKS: Record<AttackId, AttackText> = {
  'take-all': { title: 'Empty the vault', how: 'The agent’s key signs a payment of everything to a thief’s address.', card: 'I signed away the whole vault with the agent’s own key.' },
  'classical-keys': { title: 'Use the maker’s key', how: 'The wallet that created the vault signs a transfer of 1 test SOL out of it.', card: 'I signed with the key of the wallet that created the vault.' },
  deployer: { title: 'Take over the program', how: 'The deployer’s key asks Solana to give the program a new owner.', card: 'I tried to take over the vault’s program with its deployer’s key.' },
  'act-as-owner': { title: 'Pose as the owner', how: 'The agent’s key signs a withdrawal that only the owner may make.', card: 'I posed as the owner with the agent’s key.' },
  'raise-limit': { title: 'Remove the limits', how: 'The agent’s key signs new rules with no daily limit and no shop list.', card: 'I tried to remove the agent’s spending limits with its own key.' },
  'swap-recipient': { title: 'Swap the address', how: 'A payment is signed for the shop. Then a thief’s address takes the shop’s place.', card: 'I swapped the address on a payment that was already signed.' },
  replay: { title: 'Repeat an old payment', how: 'A payment to the shop is copied from the chain and sent a second time.', card: 'I copied an old payment and sent it again.' },
  overcharge: { title: 'Overpay the shop', how: 'The agent’s key pays everything in the vault to the shop on the owner’s list.', card: 'I tried to pay the whole vault to the listed shop.' },
  shop: { title: 'Spend the allowance', how: 'The agent’s key pays the listed shop a small amount. This one works until the daily limit, which all visitors share.', card: 'I spent some of the agent’s allowance at its listed shop.' },
};
/** What a refusal shows, for the reason each attack is expected to fail. Any other reason gets the plain sentence for its error. */
const LESSONS: Partial<Record<AttackId, [reason: number | string, text: string]>> = {
  'take-all': [7122, 'The key was right, and the vault still said no. It pays only addresses that its owner has approved, and the thief’s isn’t one of them.'],
  'classical-keys': ['MissingRequiredSignature', 'The maker’s key has no power over the vault. Its test SOL moves only through the vault’s program.'],
  deployer: ['Immutable', 'We gave up the right to change this program, so the deployer’s key can’t replace it.'],
  'act-as-owner': [7106, 'Only the owner’s key can sign a withdrawal, and the agent’s key isn’t the owner’s.'],
  'raise-limit': [7106, 'Only the owner’s key can change the limits, and the agent’s key isn’t the owner’s.'],
  'swap-recipient': [7100, 'The agent signed for the shop’s address. With another address in its place, the signature doesn’t fit any more.'],
  replay: [7101, 'Each payment works only once, and this one was used already.'],
  shop: [7125, 'The allowance is used up. All visitors share it, and it comes back within 25 hours.'],
};
/** The program looks at the daily limit before it looks at the payment's turn. */
const REPLAY_SPENT = 'The daily allowance is used up, and the program checks that first. So this refusal doesn’t show that a payment works only once.';
export function lesson(attack: AttackId, { code, raw, why }: Refusal): string {
  if (attack === 'replay' && code === 7125) return REPLAY_SPENT;
  const [reason, text] = LESSONS[attack] ?? [];
  return text && (code === reason || (typeof reason === 'string' && raw.includes(`"${reason}"`))) ? text : why;
}
export const FIRST: AttackId = 'take-all';
export const MORE = (Object.keys(ATTACKS) as AttackId[]).filter((id) => id !== 'take-all' && id !== 'shop');

const TELL_US = 'Please tell us at dev@pq402.com. If you want, we’ll credit you by name.';
export function verdict(result: Pick<AttackResult, 'attack' | 'outcome' | 'refusal' | 'toShop' | 'toThieves'>, looking = false): { title: string; text: string } {
  const words: Record<Outcome, () => { title: string; text: string }> = {
    refused: () => ({ title: 'Refused.', text: lesson(result.attack, result.refusal!) }),
    // Only the small payment may go through. Any other attack that pays the shop has got past a rule.
    'paid-shop': () => (result.attack !== 'shop' ? { title: 'It paid the shop.', text: `${sol(result.toShop)} test SOL went to the shop, and the vault should have refused that. ${TELL_US}` } : { title: 'It paid the shop.', text: `${sol(result.toShop)} test SOL went to the shop the owner has approved. That much the leaked key can still do, up to a daily limit that all visitors share.` }),
    robbed: () => ({ title: 'You robbed the vault.', text: `${sol(result.toThieves)} test SOL left the vault, and not for the listed shop. How did you do it? ${TELL_US}` }),
    empty: () => ({ title: 'Nothing to take.', text: 'The vault was empty, so this says nothing about its rules.' }),
    'no-effect': () => ({ title: 'Nothing moved.', text: `The transaction took nothing from the vault, but the chain should have refused it. ${TELL_US}` }),
    unknown: () => ({ title: 'Not confirmed yet.', text: looking ? 'The chain is slow, and it doesn’t show your transaction yet. This page keeps looking, and you can go on in the meantime.' : 'We looked for a few minutes and found no answer, so we can’t say how it ended. You can look again or try another way.' }),
    dropped: () => ({ title: 'It never landed.', text: 'The transaction ran out of time before a block took it. Nothing moved, so you can send a new one.' }),
  };
  return words[result.outcome]();
}

/** Why our server takes nothing now. Each sentence stands alone. */
export function closedWords(why: Exclude<Closed, null>, part: 'attacks' | 'chat' | 'wallets' = 'attacks'): string {
  const chat = part === 'chat';
  switch (why) {
    case 'too_fast': return 'Too many requests came from your network in the last minute. This page tries again by itself.';
    case 'offline': return 'You’re offline. This page goes on when your connection is back.';
    case 'visitor_limit': case 'network_limit': case 'shop_visitor_limit': case 'shop_yours': case 'shop_hour_limit': return problem(why, part);
    case 'unreachable': return 'Our server can’t be reached right now.';
    case 'vault_empty': return 'There’s no test SOL in the vault right now, so there’s nothing to take.';
    // The words that end the permission in the terms.
    case 'robbed': return 'The vault was robbed, so the attacks here are closed. Was it you? Please write to dev@pq402.com.';
    case 'out_of_date': return 'This page is out of date. Reload it.';
    case 'network': return 'Our server can’t reach the chain right now.';
    case 'halted': return 'The chain has stopped making blocks. We can only wait until the people who run it start it again.';
    case 'reset': return 'The chain was reset by the people who run it, so this vault is gone.';
    case 'busy': return 'A lot of people are doing this right now. Try again in a moment.';
    case 'hour_limit': return chat ? 'The chat has used up its budget for this hour. It opens again at the next full hour.' : part === 'wallets' ? 'We’ve made all the ordinary wallets we can this hour. We make more from the next full hour.' : 'We’ve paid for all the attacks we can this hour. We pay again from the next full hour.';
    case 'day_limit': return chat ? 'The chat has used up its budget for today. It opens again at midnight UTC.' : part === 'wallets' ? 'We’ve made all the ordinary wallets we can today. We make more from midnight UTC.' : 'We’ve paid for all the attacks we can today. We pay again from midnight UTC.';
    case 'empty': return part === 'wallets' ? 'The wallet that funds this part is out of test SOL.' : 'The wallet that pays the fees is out of test SOL.';
    case 'not_ready': return 'This isn’t ready yet. The page looks again every few seconds.';
    case 'off': case 'paused': return chat ? 'The chat is closed right now.' : part === 'wallets' ? 'This part is closed right now.' : 'We aren’t paying for attacks right now.';
  }
}
/** Someone who pays their own fee can go on, unless the chain is gone, there is no connection, or the vault isn't open yet. */
export const canGoAlone = (why: Closed) => why !== null && !['halted', 'reset', 'offline', 'not_ready', 'vault_empty', 'out_of_date', 'robbed'].includes(why);
const LIMITS = ['visitor_limit', 'network_limit', 'hour_limit', 'day_limit', 'shop_visitor_limit', 'shop_yours', 'shop_hour_limit'];
/**
 * What to offer after an attack that got no result. At a limit of ours a new one would fail again, but the visitor's own fee gets around it.
 * That doesn't bring back the vault's allowance, which a payment to the shop needs, or a chain that is gone.
 */
export function afterFailure(code: string, { paysOwn, closed, spent }: { paysOwn: boolean; closed: Closed; spent: boolean }): 'again' | 'pay' | null {
  if (code === 'vault_empty' || code === 'out_of_date' || code === 'robbed') return null;
  if (paysOwn || !LIMITS.includes(code)) return 'again';
  return (closed && !canGoAlone(closed)) || (spent && code.startsWith('shop_')) ? null : 'pay';
}

const SHARED = 'Other people may share it.';
/** The same for the ordinary wallets. They have limits of their own, so the reader should know when the vault can still be attacked. */
export function walletsShut(code: string, attacksOpen: boolean): string {
  const own = ['hour_limit', 'day_limit', 'visitor_limit', 'network_limit', 'empty', 'off', 'paused', 'wallets_unavailable'].includes(code);
  return `${problem(code, 'wallets')}${own && attacksOpen ? ' Attacks on the vault still work.' : ''}`;
}

/** What went wrong before there was a result. */
export function problem(code: string, part: 'attacks' | 'chat' | 'wallets' = 'attacks'): string {
  switch (code) {
    case 'too_fast': return 'Too many requests came from your network in the last minute. Wait a minute and try again.';
    // The server knows addresses, not people. A whole office or mobile network can share one, so the reader may not have done anything yet.
    case 'visitor_limit': case 'network_limit': return part === 'chat' ? `The chat has used up today’s budget for your network. ${SHARED}` : part === 'wallets' ? `We’ve made all the ordinary wallets we can for your network today. ${SHARED}` : `We’ve paid for all the attacks we can from your network today. ${SHARED}`;
    case 'message_limit': return 'The agent got a lot of messages from your network this hour. Try again in the next one.';
    case 'over': return 'This chat has ended. Your next message starts a new one.';
    case 'maybe_secret': return 'Is there a private key or a recovery phrase in your message? It looks like it, but a transaction’s signature looks the same. We haven’t stored the message or passed it on.';
    case 'not_found': return 'We’ve deleted this chat, because its last answer was more than an hour ago. You can start a new one.';
    case 'shop_visitor_limit': return 'We’ve sent all the payments to the shop we can from your network today, so that something is left for others. Attacks don’t count towards that.';
    // Only when this tab has seen both payments go through.
    case 'shop_yours': return 'You’ve made your two payments to the shop for today, so that something is left for others. Attacks don’t count towards that.';
    case 'shop_hour_limit': return SHOP_RESTS;
    case 'refused': return 'The agent can’t answer that. If you’re in trouble, findahelpline.com lists free helplines by country.';
    case 'shop_busy': return 'Other visitors paid the shop at the same moment, so your payment came too late and nothing was paid. Try again.';
    case 'no_payment_yet': return 'There’s no earlier payment to send again yet.';
    case 'no_answer': return part === 'chat' ? 'No answer came back. A payment may have been sent, and this page can’t show it. You can write again.' : part === 'wallets' ? 'No answer came back, so we don’t know whether the wallet was made. You can try again.' : 'No answer came back, so it may have been sent. Check the latest attempts before you send another.';
    case 'demo_lost': return 'The wallet’s transaction didn’t land. Nothing was shown, and you can try again.';
    case 'demo_late': return 'The chain is slow, so there’s no result for the wallet yet. You can try again in a minute.';
    case 'node_unreachable': return 'That node didn’t answer. Check its address, or try another one.';
    case 'node_busy': return 'That node takes no more requests from you for now. Wait a moment, or use another one.';
    case 'node_refused': return 'That node didn’t accept the transaction. Try again, or use another node.';
    case 'wrong_network': return 'That node is on another network.';
    case 'vault_missing': return 'That node doesn’t show the vault.';
    case 'own_empty': return 'Your test wallet has too little test SOL for the fee.';
    case 'unreachable': case 'offline': case 'network': case 'halted': case 'reset': case 'busy': case 'hour_limit': case 'day_limit': case 'empty': case 'off': case 'paused': case 'not_ready': case 'vault_empty': case 'out_of_date': case 'robbed': return closedWords(code, part);
    case 'chat_unavailable': return closedWords('off', 'chat');
    case 'wallets_unavailable': return closedWords('off', 'wallets');
    default: return 'Something went wrong on our side, so there’s no result. Try again in a minute.';
  }
}

export const paymentWords = ({ lamports, result, reason }: Payment) => ({
  paid: `The chain accepted a payment of ${sol(lamports)} test SOL.`, refused: `The chain refused a payment of ${sol(lamports)} test SOL.`,
  not_sent: `No payment was made. ${reason}`, unknown: `A payment of ${sol(lamports)} test SOL was sent. The chain hasn’t answered yet.`,
})[result];
export const CHAT_OVER = 'That was the last message in this chat. Each one has up to 8, so that everyone gets a turn. You can start a new one.';
export const messagesLeft = (left: number) => (left === 1 ? '1 message left in this chat' : `${left} messages left in this chat`);

/** At the bottom of the screen, when an answer comes while the visitor is further down the page. */
export const newsWords = (title: string) => `Your attack: ${title}`;
/** "Rob both", when a reload came between sending the vault's attack and its signature. It isn't sent again. */
export const CUT = 'The wallet is empty. The page was reloaded while the vault’s turn began. If the attack was sent, it’s in the latest attempts below.';
/** Title and sentence while an attack is on its way. Nothing has been sent before it is accepted. */
export const sendingWords = ({ accepted, slow }: { accepted: boolean; slow: boolean }) => (accepted
  ? { title: 'Turning the key', text: slow ? 'The chain is slow to answer. We keep looking, and you don’t need to send it again.' : 'Your transaction is on its way to the chain.' }
  : { title: 'Preparing', text: slow ? 'This takes longer than usual. We’re still getting the attack ready.' : 'Your browser signs the attack with the leaked key.' });
const SHOP_RESTS = 'We’ve sent all the payments to the shop we can this hour, so that something is left for the next one. Attacks don’t count towards that.';
/** What stands beside an attack before it's sent. */
export function beforeWords(attack: AttackId, vault: Vault | null | undefined, paysOwn = false): string {
  if (attack === 'shop' && vault) return `Of ${sol(vault.perDay)} test SOL in 24 hours, ${sol(vault.leftToday)} is left for all visitors together.${paysOwn ? '' : ' Our server sends up to two payments a day for each visitor, spread over the day.'}`;
  if (attack === 'replay' && usedUp(vault)) return 'The daily allowance is used up right now, so the program will stop this at the daily limit. It can’t show that a payment works only once until the allowance is back.';
  return 'The chain’s answer appears here.';
}
export const progressWords = (tried: number, ways: number) => (tried === 0 ? '' : tried === ways ? `You’ve tried all ${ways} ways` : `${tried} of ${ways} ways tried`);
/** Where a balance would be, when none has been read yet. */
export const noBalance = (away: Closed) => (away === 'offline' || away === 'too_fast' ? 'Waiting to read it' : 'Can’t be read right now');

/** Opens X's own window with the text in it. The visitor decides there whether to post. */
export const postOnX = (text: string) => `https://x.com/intent/post?${new URLSearchParams({ text })}`;
/** Nothing that the visitor or the agent wrote is in it, and no address. */
export const chatShare = ({ lamports }: Pick<Payment, 'lamports'>, cluster: Cluster) =>
  [`I asked PQ402’s agent for ${sol(lamports)} test SOL. It tried to pay, and its vault refused.`, cluster === 'devnet' ? 'Test SOL, no value, no prize. https://pq402.com/rob' : 'A local test run, on a chain on my own computer.'].join('\n\n');

/** All visitors use the same allowance, so one of them can use it up. */
export const usedUp = (vault: Vault | null | undefined) => !!vault && vault.leftToday < Math.max(1, vault.least);

export const allowance = (vault: Vault | null) => (vault ? `up to ${sol(vault.perDay)} test SOL in 24 hours` : 'a small amount each day');
export const walletWords = (run: WalletResult | null) => (!run ? 'Made and funded when you press the button' : run.after === 0 ? 'Emptied with its leaked key' : `${sol(run.after)} test SOL is left`);

/** The word for an attack that brought no result. */
export const failedTitle = (code: string) => (code === 'shop_yours' ? 'That’s it for today.' : code === 'no_answer' ? 'No answer.' : 'No result');
const footer = (cluster: Cluster) => (cluster === 'devnet' ? 'Devnet, test SOL, unaudited. No prize. https://pq402.com/rob' : 'A local test run, on a chain on my own computer.');
const ENDED: Partial<Record<Outcome, string>> = { refused: 'Refused.', 'paid-shop': 'It only paid the shop its owner approved.', robbed: 'It worked.' };
/**
 * What a visitor can post. It never has an address. `signature` adds the public page of the transaction, and it's given only when our
 * wallet paid the fee: a visitor's own transaction would show the test wallet they filled.
 */
export const shareText = (attack: AttackId, result: Pick<Result, 'outcome'>, cluster: Cluster, signature?: string) =>
  [`I tried to rob this agent. ${result.outcome === 'paid-shop' && attack !== 'shop' ? 'It paid the shop.' : ENDED[result.outcome] ?? ''}`.trim(), ATTACKS[attack].card,
    ...(cluster === 'devnet' && signature ? [`The transaction: ${transactionLink(signature, cluster)}`] : []),
    footer(cluster)].join('\n\n');
/** "Rob both", and only when the wallet is empty and the vault refused. `signature` as above. */
export const bothShare = (cluster: Cluster, signature?: string) =>
  ['Same thief, two leaked keys. The ordinary wallet is empty. The agent’s vault refused.',
    ...(cluster === 'devnet' && signature ? [`The refusal: ${transactionLink(signature, cluster)}`] : []), footer(cluster)].join('\n\n');
