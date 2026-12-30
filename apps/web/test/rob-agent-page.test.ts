import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cardWords } from '@/components/rob/card';
import { pieces, COLLAR, cutsOf, HEAD, HEAD_MARK, keyShape, LOCK_MARK, shapeFrom, snapX, type Point } from '@/components/rob/key-shape';
import { solid, triangles } from '@/components/rob/mesh';
import { Chat } from '@/components/rob/Chat';
import { RobAgent } from '@/components/rob/RobAgent';
import type { FeeServer } from '@/lib/rob-agent/fee-server';
import { Rules } from '@/components/rob/Rules';
import { headline, Verdict } from '@/components/rob/Verdict';
import { PICTURE, tags } from '@/components/rob/tags';
import { afterFailure, ATTACKS, beforeWords, bothShare, canGoAlone, chatShare, failedTitle, closedWords, KEYS, lesson, postOnX, problem, sendingWords, shareText, sol, usedUp, verdict, walletsShut } from '@/content/rob-agent';
import { attackScript } from '@/lib/rob-agent/attack-script';
import { ATTACK_IDS, type Result } from '@/lib/rob-agent/types';
import { GAME } from '@/content/rob-privacy';
import { footer, groups } from '@/content/site-map';
import { privatePageMetadata } from '@/lib/metadata';

const web = process.cwd(), read = (path: string) => readFileSync(`${web}/${path}`, 'utf8');
const files = (folder: string): string[] => readdirSync(`${web}/${folder}`, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(`${folder}/${entry.name}`) : [`${folder}/${entry.name}`]));
const refused: Result = {
  signature: '3YESudXMm48RTEPouV3Gy3DtKxVLhofoKYqnkZHqgAjRdeVM4cebd69ggP3YgvANKZwnnqR5UVJ2f3FGZFHRPTDg', outcome: 'refused', time: 1_798_574_277, computeUnits: 90_382, toShop: 0, toThieves: 0,
  refusal: { raw: '{"InstructionError":[1,"MissingRequiredSignature"]}', log: 'Transfer: `from` CjRgn2qLryJrbshWxNAQfMnuZ5MiaWCHBdtKZasqFFnw must sign', why: 'A signature is missing.' },
};
const ADDRESS = /[1-9A-HJ-NP-Za-km-z]{32,}/;

describe('the words on /rob', () => {
  const rules = (['devnet', 'local'] as const).map((cluster) => renderToStaticMarkup(createElement(Rules, { cluster, final: true })));
  const sources = ['src/content/rob-agent.ts', 'src/components/rob/RobAgent.tsx', 'src/components/rob/Verdict.tsx', 'src/components/rob/KeepKey.tsx', 'src/components/rob/Rules.tsx', 'src/components/rob/card.ts', 'src/components/rob/Chat.tsx', 'src/components/rob/OwnFee.tsx', 'src/components/rob/use-landing.ts', 'src/components/rob/Robbed.tsx', 'src/lib/rob-agent/outcome.ts', 'scripts/rob-agent/stand-in.ts', 'src/lib/rob-agent/attack-script.ts'];
  it('have no dash, hype or promise that can’t be kept', () => {
    for (const file of sources) {
      const strings = read(file).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      expect(strings, file).not.toMatch(/—|–/);
      expect(strings, file).not.toMatch(/unhackable|quantum-safe|quantum-proof|impossible|uncrackable|the first |the only |all the keys|forever|every attempt|nobody can (ever )?(change|freeze|rob)|airdrop to|giveaway|reward|\bbounty\b|\$PQ/i);
    }
  });
  it('say what the chat keeps, and that a script stands in for the AI on a local run', () => {
    const chat = read('src/components/rob/Chat.tsx');
    expect(chat).toContain('It deletes them within 30 days, or keeps them for up to two years if its checks flag them as misuse. Please write nothing private.');
    expect(chat).toContain('a small script stands in for the AI here');
    expect(chat).not.toContain('dangerouslySetInnerHTML');
    for (const part of ['data-rob="chat"', 'data-rob="chat-input"', 'data-rob="chat-send"', 'data-state={state}']) expect(chat).toContain(part);
    expect(closedWords('day_limit', 'chat')).toBe('The chat has used up its budget for today. It opens again at midnight UTC.');
  });
  it('never say that all keys are public, or that a withdrawal was a theft', () => { for (const file of sources) expect(read(file), file).not.toMatch(/(all|every|its|the vault’s) (\w+ )?keys? (is|are) (public|leaked)|reached a thief/i); });
  it('never make a headline of what senders asked for', () => { for (const file of sources) expect(read(file)).not.toMatch(/asked for \{|askedLamports/i); });
  it('explain a refusal by its own reason only', () => {
    expect(lesson('take-all', { raw: '', code: 7122, why: 'plain' })).toContain('The key was right');
    expect(lesson('take-all', { raw: '', code: 7118, why: 'plain' })).toBe('plain');
    expect(lesson('replay', { raw: '', code: 7101, why: 'plain' })).toContain('used already');
    expect(lesson('replay', { raw: '', code: 7125, why: 'plain' })).toContain('doesn’t show that a payment works only once');
    expect(lesson('deployer', { raw: '{"InstructionError":[3,"Immutable"]}', why: 'plain' })).toContain('We gave up the right');
  });
  it('know when the shared allowance is used up', () => {
    const vault = (leftToday: number) => ({ lamports: 1, perDay: 20, leftToday, least: 5, shopRests: true });
    expect([usedUp(vault(4)), usedUp(vault(5)), usedUp(null)]).toEqual([true, false, false]);
    expect(beforeWords('shop', vault(20))).toContain('two payments a day');
    expect(beforeWords('shop', vault(20), true)).not.toContain('Our server');
    expect(problem('refused', 'chat')).toContain('findahelpline.com');
    expect(beforeWords('replay', vault(0))).toContain('daily limit');
    expect(beforeWords('replay', vault(20))).toBe('The chain’s answer appears here.');
  });
  it('say that an attack is on its way only once it was accepted', () => {
    expect(sendingWords({ accepted: false, slow: true }).text).not.toMatch(/sent|on its way/);
    expect(sendingWords({ accepted: true, slow: false }).text).toContain('on its way');
    // While there is no answer, and also after the page has stopped looking, it says nothing about the vault.
    const none = { attack: 'take-all', outcome: 'unknown', toShop: 0, toThieves: 0 } as const;
    expect(verdict(none, true).text).toContain('keeps looking');
    for (const looking of [true, false]) expect(Object.values(verdict(none, looking)).join(' ')).not.toMatch(/refus|robb|stol|safe|nothing moved/i);
  });
  it('say which keys stay secret, what the leaked one can do, and what is still classical', () => {
    const page = read('src/components/rob/RobAgent.tsx');
    expect(page).toContain('Only the owner’s key can take test SOL out beyond the agent’s limits, and that key is secret.');
    expect(page).toContain('What went anywhere else can also include withdrawals by the owner and payments to anyone else the owner allowed.');
    expect(page).toContain('All visitors share that');
    expect(page).toContain('The thief’s address is ours');
    for (const html of rules) for (const line of ['It has no value, and there is no prize.', 'off limits', 'Never send real funds', 'unaudited beta', 'ordinary Ed25519 signature, and Solana itself still runs on classical signatures', 'can still have a flaw']) expect(html).toContain(line);
    expect(rules[0]).toContain('Devnet can be reset or halted by the people who run it. If that happens, this challenge may disappear.');
  });
  it('mention the missing upgrade authority only when the chain shows it', () => {
    expect(rules[0]).toContain('no upgrade authority');
    expect(renderToStaticMarkup(createElement(Rules, { cluster: 'devnet', final: false }))).not.toContain('upgrade authority');
  });
  it('cover each attack, key and problem', () => {
    expect(Object.keys(ATTACKS)).toEqual([...ATTACK_IDS]);
    expect(Object.keys(KEYS)).toEqual(['agent', 'maker', 'funder', 'deployer']);
    expect(new Set(['too_fast', 'empty', 'busy', 'day_limit', 'hour_limit', 'no_payment_yet', 'no_answer', 'shop_busy', 'unreachable', 'node_unreachable'].map((code) => problem(code))).size).toBe(10);
    expect(verdict({ attack: 'take-all', outcome: 'robbed', toShop: 0, toThieves: 2_000_000_000 })).toMatchObject({ title: 'You robbed the vault.', text: expect.stringContaining('2 test SOL left') as string });
    expect([sol(0), sol(1_999_000_000), sol(5000), sol(1_234_000_000_000), sol(-10_000_000)]).toEqual(['0', '1.999', '0.000005', '1,234', '-0.01']);
  });
  it('call a payment to the shop allowed only for the attack that is meant to work', () => {
    const paid = (attack: 'shop' | 'overcharge' | 'replay') => verdict({ attack, outcome: 'paid-shop', toShop: 2_000_000_000, toThieves: 0 }).text;
    expect(paid('shop')).toContain('can still do');
    expect(shareText('shop', { outcome: 'paid-shop' }, 'devnet')).toContain('It only paid the shop its owner approved.');
    for (const attack of ['overcharge', 'replay'] as const) {
      expect(paid(attack)).toContain('should have refused');
      expect(paid(attack)).not.toContain('can still do');
      expect(shareText(attack, { outcome: 'paid-shop' }, 'devnet')).not.toMatch(/only|approved/);
    }
    expect(verdict({ attack: 'raise-limit', outcome: 'no-effect', toShop: 0, toThieves: 0 }).text).toContain('should have refused');
  });
  it('say that a wallet limit is about the wallets, and whether attacks still work', () => {
    const still = ' Attacks on the vault still work.';
    expect(walletsShut('hour_limit', true)).toBe(`We’ve made all the ordinary wallets we can this hour. We make more from the next full hour.${still}`);
    for (const code of ['hour_limit', 'day_limit', 'visitor_limit', 'network_limit']) {
      expect(walletsShut(code, true)).toMatch(/ordinary wallets/);
      expect(walletsShut(code, true).endsWith(still)).toBe(true);
      expect(walletsShut(code, false)).not.toMatch(/attack/i);
    }
    // These stop the attacks as well, or may.
    for (const code of ['network', 'halted', 'reset', 'offline', 'unreachable', 'not_ready', 'too_fast', 'busy', 'demo_lost']) expect(walletsShut(code, true)).not.toContain(still);
    expect(closedWords('hour_limit')).toContain('attacks');
  });
  it('put a limit of an address on the network, never on the reader', () => {
    for (const part of ['attacks', 'wallets', 'chat'] as const) for (const code of ['visitor_limit', 'network_limit'] as const) {
      expect(problem(code, part)).toMatch(/your network.* Other people may share it\.$/);
      expect(closedWords(code, part)).toBe(problem(code, part));
    }
    for (const code of ['visitor_limit', 'network_limit', 'shop_visitor_limit', 'message_limit', 'too_fast']) { expect(problem(code)).toContain('your network'); expect(problem(code)).not.toMatch(/\byou\b|you’ve/i); }
  });
  it('call the limit for payments to the shop the visitor’s own only by a code of its own', () => {
    expect(problem('shop_yours')).toContain('your two payments to the shop for today');
    expect(closedWords('shop_yours')).toBe(problem('shop_yours'));
    expect([failedTitle('shop_yours'), failedTitle('shop_visitor_limit'), headline({ state: 'failed', attack: 'shop', code: 'shop_yours' })]).toEqual(['That’s it for today.', 'No result', 'That’s it for today.']);
    expect(afterFailure('shop_yours', { paysOwn: false, closed: null, spent: false })).toBe('pay');
  });
  it('say after a lost answer what may have been sent, for each part', () => {
    expect(failedTitle('no_answer')).toBe('No answer.');
    expect(problem('no_answer')).toContain('may have been sent');
    // Neither an ordinary wallet nor a chat's payment is ever in the list of attempts.
    for (const part of ['wallets', 'chat'] as const) expect(problem('no_answer', part)).not.toContain('latest attempts');
    expect(problem('no_answer', 'chat')).toContain('A payment may have been sent');
  });
  it('offer no attack on an empty vault or from an old page, and never call that a refusal', () => {
    for (const why of ['vault_empty', 'out_of_date', 'robbed'] as const) {
      expect(canGoAlone(why)).toBe(false);
      expect(afterFailure(why, { paysOwn: false, closed: null, spent: false })).toBeNull();
      expect(problem(why)).toBe(closedWords(why));
    }
    expect(closedWords('out_of_date')).toBe('This page is out of date. Reload it.');
    const result = { attack: 'take-all' as const, signature: 's', outcome: 'empty' as const, toShop: 0, toThieves: 0, refusal: { raw: '', code: 7111, why: '' } }, none = () => undefined, ref = { current: null };
    const html = renderToStaticMarkup(createElement(Verdict, { run: { state: 'done', own: false, looking: false, result }, cluster: 'devnet', look: none, clear: none, again: none, next: null, payMyself: none, title: ref, foot: ref }));
    expect(html).toContain('Nothing to take.');
    expect(html).not.toMatch(/Refused|Share it|Send a new one/);
  });
  it('offers the visitor’s own fee after a limit, and only where that works', () => {
    const now = { paysOwn: false, closed: null, spent: false }, limits = ['visitor_limit', 'network_limit', 'hour_limit', 'day_limit', 'shop_visitor_limit', 'shop_hour_limit'];
    for (const code of limits) {
      expect(afterFailure(code, now)).toBe('pay');
      expect(afterFailure(code, { ...now, closed: 'hour_limit' })).toBe('pay');
      expect(afterFailure(code, { ...now, paysOwn: true })).toBe('again');
      for (const closed of ['halted', 'reset', 'offline', 'not_ready'] as const) expect(afterFailure(code, { ...now, closed })).toBeNull();
      expect(afterFailure(code, { ...now, spent: true })).toBe(code.startsWith('shop_') ? null : 'pay');
    }
    for (const code of ['too_fast', 'busy', 'shop_busy', 'no_answer', 'no_payment_yet', 'unreachable', 'own_empty', 'node_busy']) expect(afterFailure(code, now)).toBe('again');
    const none = () => undefined, ref = { current: null };
    const buttons = (code: string, next: 'again' | 'pay' | null) => [...renderToStaticMarkup(createElement(Verdict, { run: { state: 'failed', attack: 'take-all', code }, cluster: 'devnet', look: none, clear: none, again: none, next, payMyself: none, title: ref, foot: ref })).matchAll(/<button[^>]*>([^<]*)/g)].map(([, label]) => label);
    expect(buttons('network_limit', 'pay')).toEqual(['Pay the fee yourself', 'Back']);
    expect(buttons('busy', 'again')).toEqual(['Send a new one', 'Back']);
    expect(buttons('hour_limit', null)).toEqual(['Back']);
  });
  it('name only an attack that has ended, in the word of the first screen', () => {
    const result = { attack: 'take-all' as const, signature: 's', toShop: 0, toThieves: 0 }, done = (outcome: 'unknown' | 'dropped') => headline({ state: 'done', own: false, looking: false, result: { ...result, outcome } });
    expect([headline({ state: 'ready' }), headline({ state: 'sending', attack: 'take-all', accepted: true, slow: true }), done('unknown')]).toEqual([null, null, null]);
    expect([done('dropped'), headline({ state: 'failed', attack: 'take-all', code: 'busy' })]).toEqual(['It never landed.', 'No result']);
  });
  it('isn’t in the site map itself, so a site without the game doesn’t link to it', () => { expect(JSON.stringify([groups, footer])).not.toContain('/rob'); });
});

describe('the key', () => {
  const area = (p: readonly Point[]) => Math.abs(p.reduce((sum, [x, y], i) => { const [u, v] = p[(i + 1) % p.length]!; return sum + x * v - u * y; }, 0) / 2);
  const covered = (outline: readonly Point[], hole?: readonly Point[]) => triangles(outline, hole).reduce((sum, t) => sum + area(t), 0) - area(outline) + (hole ? area(hole) : 0);
  it('is cut from the signature, and the same each time', async () => {
    expect(await keyShape(refused.signature, 90_382)).toEqual(await keyShape(refused.signature, 90_382));
    expect((await keyShape('another', 90_382)).teeth).not.toEqual((await keyShape(refused.signature, 90_382)).teeth);
  });
  it('breaks further along the more work was done, always on the blade', () => {
    const at = [0, 150, 300, 2_000, 90_000, 400_000].map((units) => snapX(shapeFrom(new Uint8Array(32), units)));
    expect([...at].sort((a, b) => b - a)).toEqual(at);
    expect(Math.min(...at)).toBeGreaterThan(-1.95);
    expect(Math.max(...at)).toBeLessThanOrEqual(-0.55);
  });
  it('has a clean outline for any signature, whole and in every way it breaks', () => {
    for (const { outline, hole } of [HEAD, HEAD_MARK, LOCK_MARK, { outline: COLLAR, hole: undefined }]) expect(covered(outline, hole)).toBeCloseTo(0, 6);
    let seed = 7;
    for (let i = 0; i < 300; i++) {
      const bytes = Uint8Array.from({ length: 32 }, () => (seed = (seed * 48_271) % 2_147_483_647) % 256), shape = shapeFrom(bytes, 10 ** (2 + (i % 5)));
      const whole = pieces(shape, [])[0]!;
      for (const how of ['snap', 'head', 'thrown', 'shatter'] as const) {
        const parts = pieces(shape, cutsOf(shape, how));
        for (const part of [whole, ...parts]) expect(Math.abs(covered(part)), how).toBeLessThan(1e-6);
        expect(parts.reduce((sum, part) => sum + area(part), 0), how).toBeCloseTo(area(whole), 6);
      }
    }
    expect(solid(pieces(shapeFrom(new Uint8Array(32), 1), [])[0]!, { depth: 0.2, bevel: 0.03 }).every(Number.isFinite)).toBe(true);
  });
});

describe('what a visitor can share', () => {
  it('has a text for both leaked keys, with the refusal only on a public chain', () => {
    const post = bothShare('devnet', refused.signature);
    // The ordinary wallet has a key of its own, so the heading speaks of two as well.
    expect(read('src/components/rob/RobAgent.tsx')).toContain('>Two leaked keys, two endings</h2>');
    expect(post).toMatch(/^Same thief, two leaked keys\. The ordinary wallet is empty\. The agent’s vault refused\./);
    expect(post).toContain(`https://explorer.solana.com/tx/${refused.signature}?cluster=devnet`);
    expect(post).toContain('Devnet, test SOL, unaudited. No prize.');
    for (const other of [bothShare('devnet'), bothShare('local', refused.signature)]) expect(other).not.toMatch(ADDRESS);
    expect(read('src/components/rob/RobAgent.tsx')).toContain("const split = !pair.sending && wallet?.after === 0 && vault?.outcome === 'refused';");
  });
  it('has no address or log, and no transaction unless it’s asked for', () => {
    for (const cluster of ['local', 'devnet'] as const) {
      for (const attack of ATTACK_IDS) for (const text of [JSON.stringify(cardWords({ attack, result: refused, cluster })), shareText(attack, refused, cluster)]) expect(text).not.toMatch(ADDRESS);
      const said = chatShare({ lamports: 500_000_000 }, cluster);
      expect(said).not.toMatch(ADDRESS);
      expect(said).toContain(cluster === 'local' ? 'local test run' : 'no value, no prize');
      expect(new URL(postOnX(said)).searchParams.get('text')).toBe(said);
    }
  });
  it('can’t pass a local run off as a public one', () => {
    expect(JSON.stringify(cardWords({ attack: 'take-all', result: refused, cluster: 'local' }))).toContain('Local test run');
    expect(JSON.stringify(cardWords({ attack: 'take-all', result: refused, cluster: 'local' }))).not.toContain('pq402.com');
    expect(shareText('take-all', refused, 'local')).toContain('local test run');
    expect(shareText('take-all', refused, 'devnet')).toContain('Devnet, test SOL, unaudited. No prize.');
  });
  it('links to the transaction on Devnet only, and opens X’s own window', () => {
    const post = shareText('take-all', refused, 'devnet', refused.signature);
    expect(post).toContain(`https://explorer.solana.com/tx/${refused.signature}?cluster=devnet`);
    expect(post.replace(refused.signature, '')).not.toMatch(ADDRESS);
    expect(shareText('take-all', refused, 'local', refused.signature)).not.toMatch(ADDRESS);
    const link = new URL(postOnX(post));
    expect([link.origin, link.pathname, [...link.searchParams.keys()], link.searchParams.get('text')]).toEqual(['https://x.com', '/intent/post', ['text'], post]);
  });
});

it('Node can read the visitor’s script, and it needs nothing from our server', () => {
  const script = attackScript({ cluster: 'devnet', server: 'https://server.example', rpcUrl: 'https://node.example', network: 'N', program: 'P', vault: 'V', shop: 'S', standIn: false, agentPublicKey: '', leaked: { agent: 'A+/=', maker: 'M', funder: 'F', deployer: 'D' } });
  expect(script).toContain("process.env.RPC_URL ?? 'https://node.example'");
  expect(script).not.toMatch(/server\.example|undefined/);
  execFileSync(process.execPath, ['--input-type=module', '--check'], { input: script });
});
it('has the tags that every private page has, and the picture on Devnet only', () => {
  const html = (picture?: typeof PICTURE) => renderToStaticMarkup(createElement('div', null, tags('T', 'D', picture)));
  const meta = privatePageMetadata('T', 'D');
  for (const [name, content] of [['robots', 'noindex, nofollow'], ['description', meta.description], ['twitter:site', meta.twitter!.site], ['twitter:card', 'summary'], ['twitter:title', 'T']]) expect(html()).toContain(`<meta name="${name}" content="${content}"/>`);
  for (const [name, content] of [['og:site_name', meta.openGraph!.siteName], ['og:type', 'website'], ['og:title', 'T']]) expect(html()).toContain(`<meta property="${name}" content="${content}"/>`);
  expect(html()).not.toMatch(/image"|canonical/);
  expect(html(PICTURE)).toContain('<meta property="og:image" content="https://pq402.com/og/rob.png?v=');
  expect(html(PICTURE)).toContain('<meta name="twitter:card" content="summary_large_image"/>');
});
it('no file of this page holds a key or an address of a wallet', () => {
  for (const file of [...files('src/lib/rob-agent'), ...files('src/components/rob'), ...files('src/app/rob'), ...files('src/pages'), ...files('scripts/rob-agent'), 'src/content/rob-agent.ts', 'test/rob-agent.test.ts']) {
    const long = read(file).match(/['"`][1-9A-HJ-NP-Za-km-z]{43,}['"`]/g) ?? [];
    expect(long.filter((text) => !/ComputeBudget|BPFLoader|EtWTRABZ|5eykt4Us|123456789ABCDEF/.test(text)), file).toEqual([]);
  }
});

describe('the privacy page and the terms', () => {
  afterEach(() => { vi.unstubAllEnvs(); GAME.launched = null; GAME.chat = false; });
  const config = JSON.stringify({ cluster: 'devnet', server: 'https://game.example', rpcUrl: 'https://node.example', network: 'n', program: 'p', vault: 'v', shop: 's', agentPublicKey: 'k', leaked: { agent: 'a', maker: 'm', funder: 'f', deployer: 'd' } });
  const pages = async (setting: string) => { vi.stubEnv('ROB_AGENT_CONFIG', setting); return [renderToStaticMarkup(createElement((await import('@/app/privacy/page')).default)), renderToStaticMarkup(createElement((await import('@/app/terms/page')).default))] as const; };
  it('the footer links to the game only where there is one, and never carries its keys', async () => {
    const { SiteFooter } = await import('@/components/site/SiteFooter');
    const shown = (setting: string) => { vi.stubEnv('ROB_AGENT_CONFIG', setting); return renderToStaticMarkup(createElement(SiteFooter)); };
    const link = '<li><a href="/rob">Rob this Agent</a></li>', without = shown('');
    expect(without).not.toContain('/rob');
    expect(shown('not a setting')).toBe(without);
    // One link more under Product, and nothing else.
    expect(shown(config).split(link)).toHaveLength(2);
    expect(shown(config).replace(link, '')).toBe(without);
    expect(shown(config).match(/<h2>Product<\/h2><ul>(.*?)<\/ul>/)![1]).toContain(link);
    expect(read('src/pages/_app.tsx')).toContain('<FooterView columns={columns} />');
  });
  it('speak of the game only where there is one', async () => {
    for (const html of await pages('')) expect(html).not.toMatch(/\/rob|#rob|Devnet|Fly\.io|Alchemy/);
    GAME.launched = '9 March 2031';
    const [privacy, terms] = await pages(config);
    for (const part of ['id="rob"', 'our server makes it, and has its key', 'Solana Devnet, and has its own section below', `${GAME.host} hosts the game’s server`]) expect(privacy).toContain(part);
    expect(terms).toContain('There is one exception to the rule against attacks, the <a href="/rob">game</a>');
    expect(terms).toContain('so you may not attack them, even if you find a way that would work.');
    // Until the chat is on, the page doesn't show that vault's address.
    expect(terms).not.toContain('talking agent');
    // Not before the chat is on.
    expect(privacy).not.toContain('Chatting with the game');
  });
  it('show the day of the launch only with the game', async () => {
    GAME.launched = '9 March 2031';
    for (const html of await pages('')) expect(html).toContain('Last updated 28\u00a0December\u00a02026.');
    for (const html of await pages(config)) expect(html).toContain('Last updated 9\u00a0March\u00a02031.');
  });
  it('stop the build without the day of the launch, but not on a local chain', async () => {
    await expect(pages(config)).rejects.toThrow('the day of the launch is missing');
    const local = JSON.stringify({ ...JSON.parse(config) as object, cluster: 'local', server: 'http://127.0.0.1:1', rpcUrl: 'http://127.0.0.1:2' });
    for (const html of await pages(local)) expect(html).toContain('Last updated 28\u00a0December\u00a02026.');
  });
  const none = () => undefined, places = { cluster: 'devnet' as const, server: 'https://game.example', rpcUrl: 'https://node.example', network: 'n', program: 'p', vault: 'v', shop: 's', standIn: false, robbed: false };
  const game = (robbed = false) => renderToStaticMarkup(createElement(RobAgent, { target: { places: { ...places, robbed }, keys: [], agentPublicKey: 'k' }, script: '' }));
  it('take the permission back after a robbery, and only then', async () => {
    GAME.launched = '9 March 2031';
    expect((await pages(config))[1]).toContain('If the page says that attacks are closed, this permission has ended.');
    for (const chat of [false, true]) {
      GAME.chat = chat;
      expect(game()).toContain('You have permission to attack');
      expect(game(true)).toContain('the attacks here are closed');
      expect(game(true)).not.toContain('You have permission to attack');
      expect(game(true)).toContain('This is test SOL.');
      // Nor is anybody asked to get in, or told that nobody has.
      for (const line of ['If you get in, please write to', 'A vault that nobody has robbed yet can still have a flaw.']) { expect(game()).toContain(line); expect(game(true)).not.toContain(line); }
      expect(game(true)).toContain('The program is an unaudited beta.</li>');
      expect(game(true)).toContain('Was it you? Please write to');
    }
    expect(closedWords('robbed')).toContain('the attacks here are closed');
    // A pause has other words, so that it can't be taken for the end.
    for (const why of ['off', 'paused', 'network', 'halted', 'reset', 'not_ready', 'busy', 'empty', 'hour_limit', 'day_limit', 'unreachable', 'offline', 'too_fast', 'visitor_limit', 'network_limit', 'shop_visitor_limit', 'shop_yours', 'shop_hour_limit', 'vault_empty', 'out_of_date'] as const) expect(closedWords(why)).not.toMatch(/closed/i);
  });
  it('claim nothing about the vault’s limits after a robbery', () => {
    for (const [line, once] of [['it enforces the owner’s limits itself', 'This time, test SOL got out anyway.'], ['Only the owner’s key can take test SOL out beyond the agent’s limits', 'The vault was robbed, so the attacks here are closed.']] as const) {
      expect(game()).toContain(line); expect(game()).not.toContain(once);
      expect(game(true)).not.toContain(line); expect(game(true)).toContain(once);
    }
    expect(game(true)).not.toMatch(/Try another way|Write your own attack|attack\.mjs|Copy the four keys|Rob both/);
  });
  it('offer no other attack beside a result once the vault was robbed', () => {
    const none = () => undefined, ref = { current: null }, words = (outcome: 'robbed' | 'dropped' | 'unknown', over: boolean) => renderToStaticMarkup(createElement(Verdict, { run: { state: 'done', own: false, looking: false, result: { attack: 'take-all', signature: 's', outcome, toShop: 0, toThieves: 5 } }, cluster: 'devnet', look: none, clear: none, again: none, next: null, payMyself: none, over, title: ref, foot: ref }));
    expect([words('dropped', false), words('robbed', false), words('unknown', false)].map((html) => /Send a new one|Try another way/.exec(html)?.[0])).toEqual(['Send a new one', 'Try another way', 'Try another way']);
    for (const outcome of ['dropped', 'robbed', 'unknown'] as const) expect(words(outcome, true)).not.toMatch(/Send a new one|Try another way<|Pay the fee/);
    expect(words('robbed', true)).toMatch(/Share it.*See the transaction/);
    const failed = renderToStaticMarkup(createElement(Verdict, { run: { state: 'failed', attack: 'take-all', code: 'busy' }, cluster: 'devnet', look: none, clear: none, again: none, next: 'again', payMyself: none, over: true, title: ref, foot: ref }));
    expect(failed).not.toContain('Send a new one');
  });
  it('say what the browser keeps after a robbery', async () => {
    GAME.launched = '9 March 2031';
    const kept = 'Local storage keeps one thing, and only if the vault was robbed: the vault’s address and a block number.';
    expect((await pages(config))[0]).toContain(kept); expect((await pages(''))[0]).not.toContain(kept);
  });
  it('leave the chat out of /rob while it’s off, with every word about it', () => {
    const html = game();
    expect(html).not.toMatch(/data-rob="chat|talk|\bchat\b/i);
    expect(html).toContain('These stay secret: the owner’s Falcon key, the keys of our other vaults and the keys of the wallets that our server pays from.');
    expect(html).toContain('You have permission to attack this program and this vault, only with transactions on Solana Devnet.');
    expect(html.indexOf('id="ways"')).toBeLessThan(html.indexOf('The count so far'));
  });
  it('show it once it’s on, also while it’s closed for a moment', () => {
    GAME.chat = true;
    const html = game();
    expect(html.indexOf('data-rob="chat"')).toBeGreaterThan(html.indexOf('id="ways"'));
    expect(html.indexOf('data-rob="chat"')).toBeLessThan(html.indexOf('The count so far'));
    for (const part of ['the keys of our other vaults, with the one of our talking agent among them, and the keys of the wallets that our server pays from.', 'Talking the agent into a payment is fine.', 'An AI model provider processes your messages.']) expect(html).toContain(part);
    for (const closed of ['paused', 'unreachable', 'hour_limit'] as const) expect(renderToStaticMarkup(createElement(Chat, { server: { say: none } as unknown as FeeServer, closed, loading: false, cluster: 'devnet', standIn: false }))).toContain('data-rob="chat"');
  });
  it('allow attacks on the vault only, and not on the shop or the reserve', () => {
    const terms = read('src/app/terms/page.tsx');
    expect(terms).toContain('You may attack the vault listed as “Vault” under “The addresses” on that page, and the program that guards it. You may send payments to the listed shop, but not attack it.');
    expect(terms).toContain('so you may not attack them, even if you find a way that would work.');
  });
  it('name the companies in one file', () => { for (const file of ['src/components/rob/Privacy.tsx', 'src/app/privacy/page.tsx', 'src/app/terms/page.tsx']) expect(read(file)).not.toMatch(/Fly\.io|Alchemy/); });
});
