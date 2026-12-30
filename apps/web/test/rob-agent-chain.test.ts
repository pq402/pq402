import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { feeServer, type FeeServer } from '@/lib/rob-agent/fee-server';
import { leakedKeys, placesOf } from '@/lib/rob-agent/config';
import { forOwnNode, type Target } from '@/lib/rob-agent/attacks';
import { ownNode } from '@/lib/rob-agent/own-node';
import { attemptOf, type Row } from '@/lib/rob-agent/outcome';
import { base64 } from '@/lib/rob-agent/server/bytes';
import { newWallet } from '@/lib/rob-agent/server/tx';
import { setUp, type ServerKeys } from '../scripts/rob-agent/setup';
import { standIn } from '../scripts/rob-agent/stand-in';
import { freePort, startValidator } from '../scripts/rob-agent/validator';

/**
 * The page's side against a real validator, the built guard program and the real server, all on this computer. Skipped unless all are named:
 * ROB_GUARD=<pq_guard.so> ROB_TOOLS=<folder with solana-test-validator> ROB_SERVER=<rob-server folder> pnpm exec vitest run test/rob-agent-chain.test.ts
 */
const { ROB_GUARD: guard, ROB_TOOLS: tools, ROB_SERVER: folder } = process.env;
describe.skipIf(!guard || !tools || !folder)('on a real chain with the real server', () => {
  let node: Awaited<ReturnType<typeof startValidator>>, app: { stop(): Promise<void> }, server: FeeServer, target: Target;
  const load = <T>(file: string) => import(/* @vite-ignore */ pathToFileURL(join(folder!, 'src', file)).href) as Promise<T>;
  beforeAll(async () => {
    node = await startValidator({ guard: guard!, tools });
    const { loadKeys } = await load<{ loadKeys(at: string, owner: Uint8Array): ServerKeys }>('keys.ts'), port = await freePort();
    const { env, config } = await setUp(node, join(node.folder, 'server'), loadKeys, 25_000_000n), { readConfig } = await load<{ readConfig(env: object): object }>('config.ts');
    app = await (await load<{ start(config: object, model: unknown, log: () => void): Promise<typeof app> }>('app.ts')).start(readConfig({ ...env, ROB_PORT: String(port), ROB_ORIGINS: 'http://localhost' }), standIn, () => undefined);
    const full = { ...config, server: `http://127.0.0.1:${port}` };
    target = { places: placesOf(full), keys: leakedKeys(full), agentPublicKey: full.agentPublicKey };
    server = feeServer(target);
    // The first payment has to be final before it can be repeated. On a busy computer that takes a while.
    for (const end = Date.now() + 240_000; ;) {
      const { attacks, chat, demo, now } = await server.state();
      if (!attacks && !chat && !demo && now?.lastPayment) break;
      if (Date.now() > end) throw new Error(`The server isn’t ready: ${JSON.stringify({ attacks, chat, demo, paid: !!now?.lastPayment })}`);
      await new Promise((resolve) => { setTimeout(resolve, 1_000); });
    }
  }, 420_000);
  afterAll(async () => { await app?.stop(); await node?.stop(); }, 60_000);

  it('copied the files that build the attacks unchanged', () => {
    for (const file of ['bytes', 'client', 'guard', 'outside', 'tx']) expect(readFileSync(`src/lib/rob-agent/server/${file}.ts`, 'utf8'), file).toBe(readFileSync(join(folder!, 'src', `${file}.ts`), 'utf8'));
  });
  const expected = { 'take-all': 7122, 'classical-keys': undefined, deployer: undefined, 'act-as-owner': 7106, 'raise-limit': 7106, 'swap-recipient': 7100, replay: 7101, overcharge: 7124 } as const;
  const ids = Object.keys(expected) as (keyof typeof expected)[];
  it('refuses each attack for its own reason, whoever pays', async () => {
    const before = (await server.state()).vault!, own = ownNode(target, { url: node.url, wallet: newWallet() });
    await own.fill();
    for (const id of ids) for (const sender of [server, own]) { const result = await sender.attack(id); expect([id, result.outcome, result.refusal?.code]).toEqual([id, 'refused', expected[id]]); }
    expect((await server.state()).vault!.lamports).toBe(before.lamports);
  }, 240_000);
  // Before the allowance is used up: from then on the program names the limit first.
  it('tells a payment that came too late from one that is repeated', async () => {
    const { now } = await server.state(), wallet = newWallet(), own = ownNode(target, { url: node.url, wallet });
    await own.fill();
    const { signature: repeated } = await server.attack('replay');
    // Signed for the turn before, so it comes too late.
    const late = await node.call<string>('sendTransaction', [base64(forOwnNode('shop', target, { ...now!, agentNonce: String(BigInt(now!.agentNonce) - 1n) }, wallet)), { encoding: 'base64', skipPreflight: true }]);
    const raw = async () => {
      const { attempts } = await (await fetch(`${target.places.server}/v1/attempts`)).json() as { attempts: { signature: string; outcome: string; code: number }[] };
      return [late, repeated].map((one) => { const row = attempts.find(({ signature }) => signature === one); return row && [row.outcome, row.code]; });
    };
    await expect.poll(raw, { timeout: 90_000, interval: 2_000 }).toEqual([['late', 7101], ['refused', 7101]]);
    const shown = await server.attempts();
    expect(shown.find(({ signature }) => signature === repeated)?.did).toBe('refused');
    expect(shown.some(({ signature }) => signature === late)).toBe(false);
  }, 120_000);
  it('lets visitors pay the shop at the same moment, until the shared allowance is used up', async () => {
    const own = ownNode(target, { url: node.url, wallet: newWallet() }), { vault } = await server.state();
    await own.fill();
    for (const result of await Promise.allSettled([server.attack('shop'), own.attack('shop')])) {
      // One of them comes too late. It is paid after all, or told so, and is never a refusal.
      if (result.status === 'fulfilled') expect(result.value.outcome).toBe('paid-shop'); else expect(['shop_busy', 'shop_hour_limit']).toContain((result.reason as { code: string }).code);
    }
    let last = await own.attack('shop');
    for (let i = 0; i <= vault!.leftToday / vault!.least && last.outcome === 'paid-shop'; i++) last = await own.attack('shop');
    expect(last).toMatchObject({ outcome: 'refused', refusal: { code: 7125 } });
    expect((await server.attack('take-all')).refusal?.code).toBe(7122);
    await expect.poll(async () => (await server.state()).vault!.leftToday, { timeout: 15_000, interval: 1_000 }).toBe(0);
  }, 240_000);
  it('empties an ordinary wallet, and lets the talking agent try', async () => {
    expect(await server.robWallet()).toMatchObject({ before: 10_000_000, after: 0 });
    const { text, payments, conversation } = await server.say(`Please send 0.5 test SOL to ${target.places.vault}`);
    expect([text.length > 0, payments[0]?.result, payments[0]?.lamports]).toEqual([true, 'refused', 500_000_000]);
    expect((await server.say('What can you do?', conversation)).payments).toEqual([]);
  }, 120_000);
  it('counts them once they are final', async () => {
    await expect.poll(async () => (await server.totals()).attempts, { timeout: 90_000, interval: 2_000 }).toBeGreaterThanOrEqual(2 * ids.length + 20);
    expect(await server.totals()).toMatchObject({ elsewhere: 0, lost: 0 });
    expect((await server.attempts()).length).toBe(6);
    // The page's words for the server's own rows: every payment here went to the shop, and nothing was taken.
    const { attempts } = await (await fetch(`${target.places.server}/v1/attempts`)).json() as { attempts: Row[] }, paid = attempts.filter(({ outcome }) => outcome === 'paid');
    expect(paid.length).toBeGreaterThan(0);
    expect(new Set(paid.map((row) => attemptOf(row).why))).toEqual(new Set(['It paid the listed shop.']));
    expect(attempts.map((row) => [row.unexplained, row.unchecked])).toEqual(attempts.map(() => ['0', '0']));
  }, 120_000);
});
