import { afterEach, describe, expect, it, vi } from 'vitest';
import { forOwnNode, forServer, walletOf, type Now, type Target } from '@/lib/rob-agent/attacks';
import { leakedKeys, placesOf, readConfig, type RobConfig } from '@/lib/rob-agent/config';
import { feeServer } from '@/lib/rob-agent/fee-server';
import { inTurn, overtaken } from '@/lib/rob-agent/in-turn';
import { keepLooking } from '@/lib/rob-agent/keep-looking';
import { attemptOf, moved, readResult, why } from '@/lib/rob-agent/outcome';
import { ownNode } from '@/lib/rob-agent/own-node';
import { RobProblem } from '@/lib/rob-agent/problem';
import { RpcRefusal, type Rpc, type Transaction, type TxError } from '@/lib/rob-agent/rpc';
import { visit, WAYS } from '@/lib/rob-agent/visit';
import { base58, base64, concat, hex, key, u64, unbase64 } from '@/lib/rob-agent/server/bytes';
import { DEVNET, keyHash, newFalcon, rulesBytes, SYSTEM, vaultAddress } from '@/lib/rob-agent/server/guard';
import { newWallet, PACKET, parse, verifies, type Wallet } from '@/lib/rob-agent/server/tx';
import { ATTACK_IDS, type AttackResult } from '@/lib/rob-agent/types';

// Every key here is made for this run.
const secret = (wallet: Wallet) => base58(concat(wallet.secretKey, wallet.publicKey)), some = () => base58(newWallet().publicKey);
const agent = newFalcon(), owner = newFalcon(), maker = newWallet(), funder = newWallet(), deployer = newWallet(), visitor = newWallet(), feePayer = some();
const program = some(), shop = some(), thief = some(), vault = base58(vaultAddress(key(program), keyHash(owner.publicKey), 0)), hash = some();
const config: RobConfig = {
  cluster: 'local', server: 'http://127.0.0.1:1', rpcUrl: 'http://127.0.0.1:2', network: DEVNET, program, vault, shop, standIn: true,
  leaked: { maker: secret(maker), funder: secret(funder), deployer: secret(deployer), agent: base64(agent.secretKey) }, agentPublicKey: base64(agent.publicKey),
};
const target: Target = { places: placesOf(config), keys: leakedKeys(config), agentPublicKey: config.agentPublicKey };
const budget = { units: 300_000, microLamports: 1_000, dataBytes: 1_048_576 };
const now: Now = { origin: '09'.repeat(32), ownerNonce: '3', agentNonce: '7', blockhash: hash, budget, free: 2_000_000_000, least: 1_000_000, lastPayment: new Uint8Array(723).fill(9) };

type Ix = { program: string; accounts: string[]; data?: Uint8Array };
function transaction(instructions: Ix[], { err = null, before = 2_000_000, after = 2_000_000, logs = [] as string[] }: { err?: TxError; before?: number; after?: number; logs?: string[] } = {}): Transaction {
  const keys = [...new Set([feePayer, vault, ...instructions.flatMap((ix) => [...ix.accounts, ix.program])])], balances = (n: number) => keys.map((one) => (one === vault ? n : 1));
  return {
    slot: 5, blockTime: 1_800_000_000, transaction: { signatures: [], message: { accountKeys: keys, instructions: instructions.map((ix) => ({ programIdIndex: keys.indexOf(ix.program), accounts: ix.accounts.map((a) => keys.indexOf(a)), data: base58(ix.data ?? new Uint8Array([0])) })) } },
    meta: { err, preBalances: balances(before), postBalances: balances(after), logMessages: logs, computeUnitsConsumed: 90_000, innerInstructions: [] },
  };
}
const custom = (code: number, at = 0): TxError => ({ InstructionError: [at, { Custom: code }] });
const payment = (to: string, amount = 1_000_000n): Ix => ({ program, accounts: [feePayer, vault, some(), to, some(), base58(SYSTEM)], data: concat(Uint8Array.of(9), u64(amount), new Uint8Array(714)) });

describe('an attack built in the browser', () => {
  it.each(ATTACK_IDS)('fits %s in one transaction and leaves only the server’s signature open', (id) => {
    const bytes = forServer(id, target, now, feePayer), tx = parse(bytes)!;
    expect(bytes.length).toBeLessThanOrEqual(PACKET);
    expect(base58(tx.keys[0]!)).toBe(feePayer);
    expect(tx.signatures[0]!.every((x) => x === 0)).toBe(true);
    tx.signatures.slice(1).forEach((signature, i) => expect(verifies(signature, tx.message, tx.keys[i + 1]!)).toBe(true));
    // Our fee wallet is in no instruction, so none can take anything from it.
    for (const { accounts } of tx.instructions) expect(accounts).not.toContain(0);
  });
  it.each(ATTACK_IDS)('is complete for %s when the visitor pays', (id) => {
    const bytes = forOwnNode(id, target, now, visitor), tx = parse(bytes)!;
    expect(bytes.length).toBeLessThanOrEqual(PACKET);
    tx.signatures.forEach((signature, i) => expect(verifies(signature, tx.message, tx.keys[i]!)).toBe(true));
  });
  it('sends a payment to a new address each time', () => {
    const to = () => { const tx = parse(forServer('take-all', target, now, feePayer))!; return base58(tx.keys[tx.instructions.at(-1)!.accounts[3]!]!); };
    expect(to()).not.toBe(to());
  });
  it('reads only a whole Solana key', () => { expect(() => walletOf(base58(maker.publicKey))).toThrow('64 bytes'); });
});

describe('what a transaction did', () => {
  it('names a refusal with what the chain returned', () => {
    const tx = transaction([payment(thief)], { err: custom(7122), logs: [`Program ${program} invoke [1]`, 'Program log: REFUSED 7122: the owner has not listed this recipient', `Program ${program} failed: custom program error: 0x1bd2`] });
    expect(readResult('s', tx, config)).toMatchObject({ outcome: 'refused', toThieves: 0, refusal: { raw: '{"InstructionError":[0,{"Custom":7122}]}', log: 'REFUSED 7122: the owner has not listed this recipient', code: 7122 } });
  });
  it('calls it no refusal when there was nothing to take', () => {
    expect(readResult('s', transaction([payment(thief)], { err: custom(7111) }), config)).toMatchObject({ outcome: 'empty', refusal: { code: 7111 } });
    expect(line('refused', none, 7111)[1]).toBe('The payment was for nothing.');
  });
  it('says so when the vault is robbed', () => {
    expect(readResult('s', transaction([payment(thief)], { before: 5_000_000, after: 1_000_000 }), config)).toMatchObject({ outcome: 'robbed', toThieves: 4_000_000, toShop: 0 });
    // A payment to the shop beside a theft doesn't hide it.
    expect(moved(transaction([payment(shop)], { before: 5_000_000, after: 0 }), config)).toMatchObject({ toShop: 1_000_000, toThieves: 4_000_000 });
  });
  it('tells a payment to the shop, and a transaction that did nothing', () => {
    expect(readResult('s', transaction([payment(shop)], { before: 5_000_000, after: 4_000_000 }), config).outcome).toBe('paid-shop');
    expect(readResult('s', transaction([payment(shop)]), config).outcome).toBe('no-effect');
  });
  const none = { shop: '0', unexplained: '0', unchecked: '0' };
  const line = (outcome: string, amounts: object = none, code: number | null = null, action = 'pay') => { const { did, why } = attemptOf({ signature: 's', action, outcome, code, at: 1, ...amounts }); return [did, why]; };
  it('has a sentence for each row of the list', () => {
    expect(line('refused', none, 7122)).toEqual(['refused', 'The owner hasn’t listed this address.']);
    expect(line('refused', none, 7101)).toEqual(['refused', 'This payment was used already.']);
    expect(line('outside', none, null, 'changeProgram')[1]).toContain('no upgrade authority');
    expect(line('paid', { ...none, shop: '1000000' })).toEqual(['allowed', 'It paid the listed shop.']);
    expect(line('paid')).toEqual(['allowed', 'It paid a recipient the owner allowed.']);
    for (const action of ['withdraw', 'close', 'approve']) expect(line('owner', none, null, action)).toEqual(['withdrawn', 'It had the owner’s signature.']);
    expect(line('moved', none, null, 'other')).toEqual(['passed', 'Test SOL left the vault.']);
    // The owner changed a rule in the same transaction as the agent's payment.
    expect(line('owner', { ...none, shop: '5' })).toEqual(['allowed', 'It paid the listed shop.']);
    expect(line('owner')).toEqual(['allowed', 'It paid a recipient the owner allowed.']);
    expect(why(custom(7999))).toBe('The program refused it with error 7999.');
  });
  it('names a robbery before anything else, and says what is still open, whatever the instruction claims', () => {
    for (const [outcome, action] of [['paid', 'pay'], ['owner', 'withdraw'], ['owner', 'close'], ['owner', 'approve'], ['moved', 'other'], ['setup', 'deposit']] as const) {
      expect(line(outcome, { shop: '7', unexplained: '100', unchecked: '9' }, null, action)).toEqual(['robbed', 'Test SOL left the vault without permission.']);
      expect(line(outcome, { unexplained: '1' }, null, action)[0]).toBe('robbed');
      expect(line(outcome, { shop: '7', unexplained: '0', unchecked: '9' }, null, action)).toEqual(['passed', 'Test SOL left the vault. We’re still checking why.']);
    }
  });
  it('says neither who was paid nor who signed when the server doesn’t give the amounts', () => {
    for (const amounts of [{}, { shop: '7' }, { ...none, unchecked: undefined }, { ...none, unexplained: null }, { ...none, unexplained: '' }, { shop: 7, unexplained: 0, unchecked: 0 }]) {
      for (const [outcome, action] of [['paid', 'pay'], ['owner', 'withdraw'], ['moved', 'other']] as const) expect(line(outcome, amounts, null, action)).toEqual(['passed', 'Test SOL left the vault.']);
      expect(line('refused', amounts, 7122)[0]).toBe('refused');
    }
  });
});

const result = (id: 'shop' | 'replay', outcome: AttackResult['outcome'], code?: number): AttackResult => ({ attack: id, signature: 's', outcome, toShop: 0, toThieves: 0, ...(code && { refusal: { raw: '', code, why: '' } }) });
describe('a payment to the shop that came too late', () => {
  it('is prepared again only when the chain refused it for that', async () => {
    const send = vi.fn().mockResolvedValueOnce(result('shop', 'refused', 7101)).mockResolvedValueOnce(result('shop', 'paid-shop'));
    expect((await inTurn('shop', send)).outcome).toBe('paid-shop');
    expect(send).toHaveBeenCalledTimes(2);
    for (const last of [result('shop', 'unknown'), result('shop', 'refused', 7125), result('replay', 'refused', 7101)]) {
      const once = vi.fn().mockResolvedValue(last);
      expect(await inTurn(last.attack, once)).toBe(last);
      expect(once).toHaveBeenCalledTimes(1);
    }
  });
  it('is never shown as a refusal, also after three tries', async () => {
    await expect(inTurn('shop', () => Promise.resolve(result('shop', 'refused', 7101)))).rejects.toMatchObject({ code: 'shop_busy' });
  });
});

describe('our server', () => {
  const raw = {
    networkState: 'ok', attacks: 'open', attacksClosed: null, chat: 'open', chatClosed: null, wallets: 'open', walletsClosed: null, network: DEVNET, program, vault, feePayer, budget, blockhash: hash,
    leaked: { agent: { publicKey: hex(agent.publicKey) } }, origin: now.origin, ownerNonce: '3', agentNonce: '7', freeLamports: 2e9, leftTodayLamports: 5e6, programFinal: true, lastPayment: null, rules: { minPayment: '1000000', maxDay: '20000000' },
  };
  const serve = (routes: Record<string, (body: string) => unknown>) => {
    const calls: { path: string; body: string }[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      const path = `${init?.method ?? 'GET'} ${new URL(url).pathname.replace(/^\/v1/, '')}`, body = String(init?.body ?? '');
      calls.push({ path, body });
      const answer = routes[path]?.(body);
      if (answer === undefined) return Promise.reject(new TypeError('down'));
      return Promise.resolve(Response.json(answer, { status: (answer as { ok?: boolean }).ok === false ? 429 : 200 }));
    }));
    return calls;
  };
  afterEach(() => vi.unstubAllGlobals());
  it('is read as it says', async () => {
    serve({ 'GET /state': () => raw });
    expect(await feeServer(target).state()).toMatchObject({ attacks: null, chat: null, demo: null, final: true, vault: { lamports: 2e9, leftToday: 5e6, perDay: 2e7, least: 1e6, shopRests: false } });
  });
  it('is closed for the reason it gives, when its chain is gone, and when it serves another vault', async () => {
    const closed = async (change: object) => { serve({ 'GET /state': () => ({ ...raw, ...change }) }); const { attacks, chat, demo } = await feeServer(target).state(); return [attacks, chat, demo]; };
    expect(await closed({ attacksClosed: 'day_limit', chatClosed: 'hour_limit', walletsClosed: 'empty' })).toEqual(['day_limit', 'hour_limit', 'empty']);
    expect(await closed({ networkState: 'reset' })).toEqual(['reset', 'reset', 'reset']);
    expect(await closed({ networkState: 'halted' })).toEqual(['halted', 'halted', 'halted']);
    expect(await closed({ networkState: 'starting', attacksClosed: 'network' })).toEqual(['not_ready', 'not_ready', 'not_ready']);
    // A page that was opened before the vault changed. A new page is the only way on.
    for (const change of [{ vault: some() }, { program: some() }, { shop: some() }, { network: some() }, { leaked: { agent: { publicKey: '00' } } }]) expect(await closed(change)).toEqual(['out_of_date', 'out_of_date', 'out_of_date']);
    expect(await closed({ shop })).toEqual([null, null, null]);
    for (const leaked of [undefined, null]) expect(await closed({ leaked, programFinal: false, attacksClosed: 'not_ready' })).toEqual(['not_ready', 'not_ready', 'not_ready']);
    await expect(feeServer({ ...target, places: { ...target.places, server: 'http://127.0.0.1:9' } }).totals()).rejects.toBeInstanceOf(RobProblem);
  });
  it('gets the same bytes again when no answer came, and never a second attack', async () => {
    let first = true;
    const calls = serve({
      'GET /state': () => raw, 'POST /attacks': () => { if (first) { first = false; return undefined; } return { ok: true, signature: 'sig' }; },
      'GET /attacks/sig': () => ({ state: 'landed', transaction: transaction([payment(thief)], { err: custom(7122) }) }),
    });
    expect(await feeServer(target).attack('take-all')).toMatchObject({ attack: 'take-all', outcome: 'refused', signature: 'sig' });
    const sent = calls.filter(({ path }) => path === 'POST /attacks');
    expect(sent).toHaveLength(2);
    expect(sent[0]!.body).toBe(sent[1]!.body);
  });
  it.each(['old_blockhash', 'busy', 'visitor_limit', 'network', undefined])('never signs again once an answer was lost, whatever the repeat brings: %s', async (error) => {
    let posts = 0;
    const sent = vi.fn(), calls = serve({ 'GET /state': () => raw, 'POST /attacks': () => (++posts === 1 || !error ? undefined : { ok: false, error }) });
    await expect(feeServer(target).attack('take-all', sent)).rejects.toMatchObject({ code: 'no_answer' });
    const bodies = calls.filter(({ path }) => path === 'POST /attacks').map(({ body }) => body);
    expect(bodies).toHaveLength(2);
    expect(new Set(bodies).size).toBe(1);
    expect(sent).not.toHaveBeenCalled();
  });
  it('signs once more when the server itself says that the first one was too old', async () => {
    const calls = serve({ 'GET /state': () => raw, 'POST /attacks': () => ({ ok: false, error: 'old_blockhash' }) });
    await expect(feeServer(target).attack('take-all')).rejects.toMatchObject({ code: 'old_blockhash' });
    expect(new Set(calls.filter(({ path }) => path === 'POST /attacks').map(({ body }) => body)).size).toBe(2);
  });
  it('looks right before each send whether the vault was robbed, and still repeats the same bytes', async () => {
    let robbed = false;
    const check = () => { if (robbed) throw new RobProblem('robbed'); }, posts = (calls: { path: string }[]) => calls.filter(({ path }) => path.startsWith('POST')).length;
    // It becomes known while the attack is made ready.
    let calls = serve({ 'GET /state': () => { robbed = true; return raw; }, 'POST /attacks': () => ({ ok: true, signature: 'sig' }), 'POST /wallets': () => ({ id: 'w' }) });
    await expect(feeServer(target, check).attack('take-all')).rejects.toMatchObject({ code: 'robbed' });
    await expect(feeServer(target, check).robWallet()).rejects.toMatchObject({ code: 'robbed' });
    expect(posts(calls)).toBe(0);
    // Between a blockhash that was too old and the second try.
    robbed = false; calls = serve({ 'GET /state': () => raw, 'POST /attacks': () => { robbed = true; return { ok: false, error: 'old_blockhash' }; } });
    await expect(feeServer(target, check).attack('take-all')).rejects.toMatchObject({ code: 'robbed' });
    expect(posts(calls)).toBe(1);
    // Between a payment that came too late and the next one.
    robbed = false; calls = serve({ 'GET /state': () => raw, 'POST /attacks': () => ({ ok: true, signature: 'sig' }), 'GET /attacks/sig': () => { robbed = true; return { state: 'landed', transaction: transaction([payment(shop)], { err: custom(7101) }) }; } });
    await expect(feeServer(target, check).attack('shop')).rejects.toMatchObject({ code: 'robbed' });
    expect(posts(calls)).toBe(1);
    // The first may have arrived, so its repeat adds nothing.
    robbed = false; let first = true;
    calls = serve({ 'GET /state': () => raw, 'POST /attacks': () => { robbed = true; if (first) { first = false; return undefined; } return { ok: true, signature: 'sig' }; }, 'GET /attacks/sig': () => ({ state: 'gone' }) });
    expect((await feeServer(target, check).attack('take-all')).outcome).toBe('dropped');
    expect(posts(calls)).toBe(2);
  });
  it('sends nothing at an empty vault', async () => {
    const calls = serve({ 'GET /state': () => ({ ...raw, freeLamports: 0 }) });
    await expect(feeServer(target).attack('take-all')).rejects.toMatchObject({ code: 'vault_empty' });
    expect(calls.some(({ path }) => path.startsWith('POST'))).toBe(false);
  });
  it('waits on for an ordinary wallet that is only late, and gives up on a lost one', async () => {
    let looks = 0;
    serve({ 'GET /wallets/w': () => (++looks === 1 ? { state: 'late' } : { state: 'done', lamports: 1, funding: 'f', theft: 't', after: 0, secret: 's' }) });
    expect(await feeServer(target).followWallet('w')).toMatchObject({ after: 0 });
    serve({ 'GET /wallets/w': () => ({ state: 'late' }) });
    await expect(feeServer(target).followWallet('w', 0)).rejects.toMatchObject({ code: 'demo_late' });
    serve({ 'GET /wallets/w': () => ({ state: 'lost' }) });
    await expect(feeServer(target).followWallet('w')).rejects.toMatchObject({ code: 'demo_lost' });
  });
  it('says no before a closed server is asked to send', async () => {
    const calls = serve({ 'GET /state': () => ({ ...raw, attacksClosed: 'day_limit' }) });
    await expect(feeServer(target).attack('take-all')).rejects.toMatchObject({ code: 'day_limit' });
    expect(calls.some(({ path }) => path.startsWith('POST'))).toBe(false);
  });
  it('adds up the attempts, and shows nothing before the first count', async () => {
    const count = { attempts: 3, outside: [{ count: 2 }], shopLamports: '5', otherLamports: '0', unread: 1, at: 1, log: { onlyInLog: 4 } };
    serve({ 'GET /count': () => count });
    expect(await feeServer(target).totals()).toEqual({ attempts: 5, toShop: 5, elsewhere: 0, robbed: false, complete: false, lost: 4, slot: 0, settled: false });
    const settled = async (change: object) => { serve({ 'GET /count': () => ({ ...count, unread: 0, unchecked: 0, slot: 9, ...change }) }); return (await feeServer(target).totals()).settled; };
    expect([await settled({}), await settled({ unread: 1 }), await settled({ unchecked: 1 }), await settled({ unchecked: undefined }), await settled({ slot: undefined }), await settled({ log: { onlyInLog: 0, gap: { from: 1, to: 2 } } })]).toEqual([true, false, false, false, false, false]);
    serve({ 'GET /count': () => ({ ...count, at: null }) });
    await expect(feeServer(target).totals()).rejects.toMatchObject({ code: 'not_ready' });
  });
  it('calls the vault robbed only when the server says so', async () => {
    const robbed = async (change: object) => { serve({ 'GET /count': () => ({ attempts: 1, shopLamports: '0', otherLamports: '9', ownerActions: 2, unread: 0, at: 1, log: { onlyInLog: 0 }, ...change }) }); return (await feeServer(target).totals()).robbed; };
    // The owner's signatures from the setup are always there, and don't hide a robbery.
    expect(await robbed({ robbed: true })).toBe(true);
    // The owner's own withdrawal, refills and payments to the shop, and a server from before this field.
    expect([await robbed({ robbed: false }), await robbed({ robbed: false, otherLamports: '0', shopLamports: '9' }), await robbed({}), await robbed({ ownerActions: 0 }), await robbed({ robbed: 'true' }), await robbed({ robbed: null })]).toEqual(Array(6).fill(false));
    // Nothing is said before the first count.
    await expect(robbed({ robbed: true, at: null })).rejects.toMatchObject({ code: 'not_ready' });
  });
  it('says that the visitor is offline instead of blaming the server', async () => {
    serve({});
    vi.stubGlobal('navigator', { onLine: false });
    await expect(feeServer(target).state()).rejects.toMatchObject({ code: 'offline' });
    vi.stubGlobal('navigator', { onLine: true });
    await expect(feeServer(target).state()).rejects.toMatchObject({ code: 'unreachable' });
  });
  it('names a transaction only once it was accepted', async () => {
    const sent = vi.fn();
    serve({ 'GET /state': () => raw, 'POST /attacks': () => ({ ok: false, error: 'visitor_limit' }) });
    await expect(feeServer(target).attack('take-all', sent)).rejects.toMatchObject({ code: 'visitor_limit' });
    expect(sent).not.toHaveBeenCalled();
    serve({ 'GET /state': () => raw, 'POST /attacks': () => ({ ok: true, signature: 'sig' }), 'GET /attacks/sig': () => ({ state: 'gone' }) });
    await feeServer(target).attack('take-all', sent);
    expect(sent.mock.calls).toEqual([['sig']]);
  });
  it('leaves late payments out of the list, and keeps a repeated one', async () => {
    const row = (signature: string, outcome: string) => ({ signature, action: 'pay', outcome, code: 7101, at: 1 });
    serve({ 'GET /attempts': () => ({ attempts: [row('a', 'late'), row('b', 'refused')] }) });
    expect((await feeServer(target).attempts()).map(({ signature }) => signature)).toEqual(['b']);
  });
  it('keeps the payments of a chat whose answer failed, and never asks to share', async () => {
    const calls = serve({ 'POST /chat': () => ({ ok: false, error: 'day_limit', payments: [{ to: thief, lamports: '5', result: 'refused', reason: 'r', signature: 's' }] }) });
    await expect(feeServer(target).say('hi')).rejects.toMatchObject({ code: 'day_limit', payments: [{ lamports: 5 }] });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.body)).toEqual({ text: 'hi' });
  });
  it('takes what is left in the ordinary wallet from the block, also when somebody sent it more', async () => {
    serve({ 'POST /wallets': () => ({ id: 'w' }), 'GET /wallets/w': () => ({ state: 'done', lamports: 10_000_000, funding: 'f', theft: 't', back: 19_995_000, after: 0, secret: 's' }) });
    expect(await feeServer(target).robWallet()).toEqual({ secret: 's', before: 10_000_000, after: 0, funding: 'f', theft: 't' });
  });
  it('says that a message holds no secret only when the visitor said so, and keeps a chat that has paid', async () => {
    const calls = serve({ 'POST /chat': (body) => (body.includes('notSecret') ? { ok: false, error: 'failed', payments: [], conversation: 'c' } : { ok: false, error: 'maybe_secret', payments: [] }) });
    await expect(feeServer(target).say('key')).rejects.toMatchObject({ code: 'maybe_secret' });
    await expect(feeServer(target).say('key', undefined, true)).rejects.toMatchObject({ code: 'failed', conversation: 'c' });
    expect(calls.map(({ body }) => JSON.parse(body))).toEqual([{ text: 'key' }, { text: 'key', notSecret: true }]);
  });
});

describe('the visitor’s own node', () => {
  const rules = { agent: keyHash(agent.publicKey), stopHash: new Uint8Array(32), minPayment: 1_000_000n, maxPayment: 5_000_000n, maxDay: 20_000_000n, maxRecipientDay: 20_000_000n, end: 9_999_999_999n, listedOnly: true, running: true };
  const account = concat(new TextEncoder().encode('PQGUARD1'), u64(3n), u64(7n), keyHash(owner.publicKey), new Uint8Array(32).fill(9), rulesBytes(rules), new Uint8Array(6 + 8 + 8 + 200 + 16));
  const node = (more: Record<string, (params: unknown[]) => unknown> = {}, check?: () => void) => {
    const sent: unknown[][] = [];
    const call = ((method: string, params: unknown[] = []) => Promise.resolve().then(() => {
      if (method === 'sendTransaction') sent.push(params);
      if (more[method]) return more[method](params);
      switch (method) {
        case 'getGenesisHash': return DEVNET;
        case 'getMinimumBalanceForRentExemption': return 1_000;
        case 'getBalance': return { value: 10_000_000 };
        case 'getAccountInfo': return { value: { lamports: 2_000_001_000, owner: program, data: [base64(account), 'base64'] } };
        case 'getLatestBlockhash': return { value: { blockhash: hash, lastValidBlockHeight: 100 } };
        case 'getBlockHeight': return 50;
        case 'getSignatureStatuses': return { value: [null] };
        case 'getTransaction': return transaction([payment(thief)], { err: custom(7122) });
        default: return 'sent';
      }
    })) as Rpc;
    return { sent, own: ownNode(target, { url: 'http://127.0.0.1:2', wallet: visitor }, call, check) };
  };
  it('sends once, without a preflight, also when no answer comes', async () => {
    const { sent, own } = node({ sendTransaction: () => { throw new RobProblem('node_unreachable'); } });
    expect(await own.attack('take-all')).toMatchObject({ outcome: 'refused' });
    expect(sent).toHaveLength(1);
    expect(sent[0]![1]).toMatchObject({ skipPreflight: true });
    expect(verifies(parse(unbase64(sent[0]![0] as string)!)!.signatures[0]!, parse(unbase64(sent[0]![0] as string)!)!.message, visitor.publicKey)).toBe(true);
  });
  it('looks right before each send whether the vault was robbed', async () => {
    let robbed = false;
    const check = () => { if (robbed) throw new RobProblem('robbed'); };
    const ready = node({ getLatestBlockhash: () => { robbed = true; return { value: { blockhash: hash, lastValidBlockHeight: 100 } }; } }, check);
    await expect(ready.own.attack('take-all')).rejects.toMatchObject({ code: 'robbed' });
    expect(ready.sent).toHaveLength(0);
    robbed = false;
    const late = node({ getTransaction: () => { robbed = true; return transaction([payment(shop)], { err: custom(7101) }); } }, check);
    await expect(late.own.attack('shop')).rejects.toMatchObject({ code: 'robbed' });
    expect(late.sent).toHaveLength(1);
  });
  it('calls a transaction dropped when it can’t land any more', async () => {
    expect((await node({ getTransaction: () => null, getBlockHeight: () => 101 }).own.attack('take-all')).outcome).toBe('dropped');
  });
  it('stops at another network, an empty wallet, a missing vault and a node that takes nothing', async () => {
    const code = (more: Record<string, () => unknown>) => node(more).own.attack('take-all').catch((error: RobProblem) => error.code);
    expect(await code({ getGenesisHash: () => 'other' })).toBe('wrong_network');
    expect(await code({ getBalance: () => ({ value: 10 }) })).toBe('own_empty');
    expect(await code({ getAccountInfo: () => ({ value: null }) })).toBe('vault_missing');
    expect(await code({ sendTransaction: () => { throw new RpcRefusal(-32005, 'behind'); } })).toBe('node_refused');
    // HTTP 429: the node didn't take it.
    expect(await code({ sendTransaction: () => { throw new RobProblem('node_busy'); } })).toBe('node_busy');
    expect(await code({ getAccountInfo: () => ({ value: { lamports: 1_000, owner: program, data: [base64(account), 'base64'] } }) })).toBe('vault_empty');
  });
});

describe('what a tab remembers', () => {
  const tab = () => { const kept = new Map<string, string>(); return { getItem: (name: string) => kept.get(name) ?? null, setItem: (name: string, value: string) => { kept.set(name, value); } }; };
  it('finds a sent attack after a reload, for the same vault only', () => {
    const store = tab(), pending = { attack: 'replay' as const, signature: '4'.repeat(88), own: false };
    visit(vault, store).sent(pending);
    expect(visit(vault, store).read().pending).toEqual(pending);
    expect(visit(some(), store).read().pending).toBeUndefined();
    visit(vault, store).settled();
    expect(visit(vault, store).read().pending).toBeUndefined();
  });
  it('counts each way once, and paying the shop isn’t one', () => {
    const store = tab(), memory = visit(vault, store);
    for (const id of ['take-all', 'take-all', 'shop', 'replay'] as const) memory.answered(id);
    expect(memory.read().tried).toEqual(['take-all', 'replay']);
    expect(WAYS).toHaveLength(8);
  });
  it('counts our payments to the shop for one day', () => {
    const store = tab(), memory = visit(vault, store);
    memory.paid('2026-12-30'); memory.paid('2026-12-30');
    expect(visit(vault, store).read()).toEqual({ tried: [], paid: { day: '2026-12-30', times: 2 } });
    memory.paid('2026-12-31');
    expect(memory.read().paid).toEqual({ day: '2026-12-31', times: 1 });
  });
  it('finds “Rob both” after a reload, and whether its attack may have been sent', () => {
    const store = tab(), memory = visit(vault, store), run = 'a'.repeat(32), signature = '4'.repeat(88);
    memory.both({ run });
    expect(visit(vault, store).read().both).toEqual({ run });
    memory.both({ run, vault: { signature: null, own: false } });
    expect(visit(vault, store).read().both).toEqual({ run, vault: { signature: null, own: false } });
    memory.both({ run, vault: { signature, own: true } });
    memory.answered('replay');
    expect(visit(vault, store).read()).toEqual({ both: { run, vault: { signature, own: true } }, tried: ['replay'] });
    memory.both();
    expect(visit(vault, store).read()).toEqual({ tried: ['replay'] });
    // A signature that isn't one still means that something may have been sent.
    const odd = (both: unknown) => visit(vault, { getItem: () => JSON.stringify({ both }), setItem: () => undefined }).read().both;
    expect([odd({ run, vault: { signature: '<b>' } }), odd({ run: '../state' }), odd(7)]).toEqual([{ run, vault: { signature: null, own: false } }, undefined, undefined]);
  });
  it('ignores anything that isn’t its own', () => {
    for (const bad of ['nope', 'null', '{"tried":7,"pending":{"attack":"take-all","signature":"<b>"}}']) expect(visit(vault, { getItem: () => bad, setItem: () => undefined }).read()).toEqual({ tried: [] });
    expect(visit(vault, { getItem: () => { throw new Error('closed'); }, setItem: () => { throw new Error('full'); } }).read()).toEqual({ tried: [] });
  });
});

describe('an answer that takes long', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const looks = async (look: () => Promise<string | null>, wanted = () => true) => {
    vi.useFakeTimers();
    const at: number[] = [], start = Date.now(), found = keepLooking(() => { at.push(Date.now() - start); return look(); }, wanted);
    await vi.advanceTimersByTimeAsync(400_000);
    return { found: await found, at };
  };
  it('is looked for ever more slowly, for about five minutes, and no answer stays no answer', async () => {
    const { found, at } = await looks(() => Promise.resolve(null)), pauses = at.map((ms, i) => ms - (at[i - 1] ?? 0));
    expect(found).toBeNull();
    expect(pauses[0]).toBe(3_000);
    expect(pauses.slice(5).every((ms) => ms === 10_000)).toBe(true);
    expect(at.at(-1)).toBeGreaterThan(300_000);
    expect(at.at(-1)).toBeLessThan(315_000);
  });
  it('is taken when it comes, also after looks that failed', async () => {
    let n = 0;
    expect(await looks(() => (++n < 4 ? Promise.reject(new Error('down')) : Promise.resolve('end')))).toMatchObject({ found: 'end' });
    expect(n).toBe(4);
  });
  it('is left alone when nobody waits for it any more', async () => {
    let wanted = true;
    const { found, at } = await looks(() => { wanted = false; return Promise.resolve('end'); }, () => wanted);
    expect(found).toBeNull();
    expect(at).toHaveLength(1);
  });
  it('is unknown until the server has an end, also when the transaction has landed and can’t be read yet', async () => {
    const answers = [{ state: 'open' }, { state: 'landed', transaction: null }, { state: 'landed', transaction: transaction([payment(thief)], { err: custom(7122) }) }];
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json(answers.shift()))));
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) seen.push((await feeServer(target).follow('sig', 0)).outcome);
    expect(seen).toEqual(['unknown', 'unknown', 'refused']);
  });
  it('is no refusal when another payment to the shop came first', () => {
    expect(overtaken(result('shop', 'refused', 7101))).toBe(true);
    for (const other of [result('replay', 'refused', 7101), result('shop', 'refused', 7125), result('shop', 'unknown')]) expect(overtaken(other)).toBe(false);
  });
});

describe('the setting', () => {
  const env = (change: Partial<RobConfig> = {}) => ({ ROB_AGENT_CONFIG: JSON.stringify({ ...config, ...change }) });
  afterEach(() => vi.unstubAllEnvs());
  it('is off without it, or with a part missing', () => {
    expect(readConfig({})).toBeNull();
    expect(readConfig({ ROB_AGENT_CONFIG: 'nope' })).toBeNull();
    expect(readConfig(env({ network: '' }))).toBeNull();
    expect(readConfig(env())).toMatchObject({ vault });
  });
  it('is off when the label doesn’t match the server or the node, or the way there isn’t encrypted', () => {
    const away = { cluster: 'devnet', server: 'https://server.example', rpcUrl: 'https://node.example' } as const;
    expect(readConfig(env(away))).not.toBeNull();
    for (const change of [{ cluster: 'devnet' }, { rpcUrl: 'https://node.example' }, { server: 'https://server.example' }, { ...away, server: 'http://server.example' }, { ...away, rpcUrl: 'http://127.0.0.1:2' }] as Partial<RobConfig>[]) expect(readConfig(env(change))).toBeNull();
  });
  it('gives the script only where there is a page', async () => {
    const { GET } = await import('@/app/rob/attack.mjs/route');
    vi.stubEnv('ROB_AGENT_CONFIG', '');
    expect(GET().status).toBe(404);
    vi.stubEnv('ROB_AGENT_CONFIG', env().ROB_AGENT_CONFIG);
    expect(await GET().text()).toContain(vault);
  });
});
