import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RobAgent } from '@/components/rob/RobAgent';
import { RobProblem } from '@/lib/rob-agent/problem';
import { robbery } from '@/lib/rob-agent/robbery';
import type { AttackId, AttackResult, Totals, WalletResult } from '@/lib/rob-agent/types';
import { openPage, type Page } from './mini-dom';

/** The fee server, as this tab sees it. `check` is what the page gives it to ask before each send. */
const server = vi.hoisted(() => ({ state: vi.fn(), totals: vi.fn(), attempts: vi.fn(), attack: vi.fn(), follow: vi.fn(), robWallet: vi.fn(), followWallet: vi.fn(), say: vi.fn() }));
const given = vi.hoisted(() => ({ check: () => undefined as void }));
vi.mock('@/lib/rob-agent/fee-server', () => ({ feeServer: (_: unknown, check: () => void) => { given.check = check; return server; } }));
// They need a layout.
vi.mock('@/components/rob/Stage', () => ({ Stage: () => null }));
vi.mock('@/components/rob/use-landing', () => ({ useLanding: () => () => undefined }));

const NAME = 'rob-robbed', PERMISSION = 'You have permission to attack', CLOSED = 'The vault was robbed, so the attacks here are closed.', SLOT = 100;
const places = { cluster: 'devnet' as const, server: 'https://game.example', rpcUrl: 'https://node.example', network: 'n', program: 'p', vault: 'v', shop: 's', standIn: false, robbed: false };
const counted = (robbed: boolean, slot = SLOT - 1, settled = true): Totals => ({ attempts: 1, toShop: 0, elsewhere: robbed ? 5 : 0, robbed, complete: true, lost: 0, slot, settled });
const result = (attack: AttackId, outcome: AttackResult['outcome']): AttackResult => ({ attack, outcome, signature: 'sig', slot: SLOT, toShop: 0, toThieves: outcome === 'robbed' ? 5 : 0, ...(outcome === 'refused' && { refusal: { raw: '', why: 'No.' } }) });
const wallet: WalletResult = { secret: 'made up', before: 10_000_000, after: 0, funding: 'f', theft: 't' };
function shelf(blocked = false) {
  const kept = new Map<string, string>(), stop = () => { if (blocked) throw new Error('blocked'); };
  return { kept, getItem: (name: string) => { stop(); return kept.get(name) ?? null; }, setItem: (name: string, value: string) => { stop(); kept.set(name, value); }, removeItem: (name: string) => { stop(); kept.delete(name); } };
}

describe('after a robbery', () => {
  let page: Page | null = null, storage: ReturnType<typeof shelf>;
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const text = () => page!.text();
  const open = async (vault = 'v') => { await page?.close(); page = await openPage(createElement(RobAgent, { target: { places: { ...places, vault }, keys: [{ name: 'agent', scheme: 'Falcon-512', secret: 'a key that is public' }], agentPublicKey: 'k' }, script: 'the script' }), { scrollY: 0 }, vi.stubGlobal); };
  const store = (blocked = false) => { storage = shelf(blocked); vi.stubGlobal('localStorage', storage); };
  beforeEach(async () => {
    vi.useFakeTimers();
    for (const one of Object.values(server)) one.mockReset();
    // The thief left something in it, so nothing else closes the attacks.
    server.state.mockResolvedValue({ attacks: null, chat: null, demo: null, vault: { lamports: 7_000_000, perDay: 20, leftToday: 20, least: 5, shopRests: false }, final: true, feePayer: 'f', now: null });
    server.totals.mockResolvedValue(counted(false)); server.attempts.mockResolvedValue([]);
    server.attack.mockImplementation(async (id: AttackId) => { given.check(); return result(id, 'robbed'); });
    server.robWallet.mockResolvedValue(wallet);
    class Watcher { observe() {} disconnect() {} }
    vi.stubGlobal('IntersectionObserver', Watcher); vi.stubGlobal('ResizeObserver', Watcher);
    store(); await open(); isOpen();
  });
  afterEach(async () => { await page?.close(); page = null; vi.unstubAllGlobals(); vi.useRealTimers(); });
  const isOpen = () => {
    for (const part of [PERMISSION, 'Try another way in', 'Write your own attack.', 'Rob both']) expect(text()).toContain(part);
    expect(text()).not.toContain(CLOSED);
  };
  const isClosed = (headline: boolean) => {
    expect(text()).not.toMatch(/permission to attack|If you get in|nobody has robbed|Try another way|Write your own attack|attack\.mjs|the script|Copy the four keys|Take the four keys|Send a new one|Rob both|Only the owner’s key|enforces the owner’s limits itself/);
    for (const part of ['The program is an unaudited beta.', CLOSED]) expect(text()).toContain(part);
    expect(text().includes('Someone robbed')).toBe(headline);
    expect(page!.controls().filter((name) => /^(Empty the vault|Use the maker|Rob both|Download|Pay the fee|let us pay)/.test(name))).toEqual([]);
  };

  it('keeps the robber’s own result, and takes the permission and all other attacks away at once', async () => {
    await page!.click(/^Empty the vault$/);
    isClosed(false);
    for (const part of ['You robbed the vault.', 'Please tell us at dev@pq402.com.', 'The addresses', 'Listed shop']) expect(text()).toContain(part);
    for (const name of ['Share it', 'See the transaction (opens a new tab)']) expect(page!.controls()).toContain(name);
    // The server doesn't know yet, then does, then is away.
    await wait(40_000); isClosed(false);
    server.totals.mockResolvedValue(counted(true, SLOT)); await wait(40_000); isClosed(false);
    server.totals.mockRejectedValue(new RobProblem('unreachable')); await wait(40_000); isClosed(false);
    expect(text()).toContain('You robbed the vault.');
  });
  it('puts the robbed headline over a result of "Rob both"', async () => {
    await page!.click(/^Rob both$/);
    isClosed(true);
    for (const part of ['It was robbed', 'Was it you? Please write to', 'The addresses']) expect(text()).toContain(part);
    expect(page!.controls()).toContain('See the transaction (opens a new tab)');
  });
  it('stays closed after a reload, before the server knows, and keeps only the address and a block', async () => {
    await page!.click(/^Empty the vault$/);
    expect([...storage.kept]).toEqual([[NAME, JSON.stringify({ vault: 'v', slot: SLOT })]]);
    await open(); isClosed(true);
    await wait(40_000); isClosed(true);
  });
  it('sends nothing for a press that came before the page was ready', async () => {
    storage.setItem(NAME, JSON.stringify({ vault: 'v', slot: SLOT }));
    const press = async () => { const html = { rob: 'pressed' } as Record<string, string>; await page!.close(); page = null; page = await openPage(createElement(RobAgent, { target: { places, keys: [], agentPublicKey: 'k' }, script: '' }), { scrollY: 0 }, (name, value) => { if (name === 'document') (value as { documentElement: { dataset: object } }).documentElement.dataset = html; vi.stubGlobal(name, value); }); };
    await press();
    expect(server.attack).not.toHaveBeenCalled(); isClosed(true);
    storage.kept.clear(); await press();
    expect(server.attack).toHaveBeenCalledOnce();
  });
  it('closes the other tabs of the same browser, and lets nothing out there even before they hear of it', async () => {
    storage.setItem(NAME, JSON.stringify({ vault: 'v', slot: SLOT }));
    await page!.click(/^Empty the vault$/);
    expect(server.attack).not.toHaveBeenCalled();
    await page!.send('storage', { key: NAME, newValue: storage.getItem(NAME) });
    isClosed(true);
  });
  it('stops an attack that was being made ready when it became known', async () => {
    let ready: () => void = () => undefined;
    const out = vi.fn();
    server.attack.mockImplementation(async (id: AttackId) => { await new Promise<void>((resolve) => { ready = resolve; }); given.check(); out(); return result(id, 'refused'); });
    await page!.click(/^Empty the vault$/);
    server.totals.mockResolvedValue(counted(true, SLOT)); await wait(40_000);
    isClosed(false);
    await act(async () => { ready(); });
    expect(out).not.toHaveBeenCalled(); isClosed(true);
  });
  it('sends nothing more when it becomes known between the two halves of "Rob both"', async () => {
    let made: (one: WalletResult) => void = () => undefined;
    const out = vi.fn();
    server.attack.mockImplementation(async (id: AttackId) => { given.check(); out(); return result(id, 'refused'); });
    server.robWallet.mockReturnValue(new Promise((resolve) => { made = resolve; }));
    await page!.click(/^Rob both$/);
    server.totals.mockResolvedValue(counted(true, SLOT)); await wait(40_000);
    await act(async () => { made(wallet); });
    expect(server.robWallet).toHaveBeenCalledOnce(); expect(out).not.toHaveBeenCalled(); isClosed(true);
  });
  it('opens again only when the server has read and judged everything up to that block and says no', async () => {
    await page!.click(/^Empty the vault$/); await open();
    for (const count of [counted(false, SLOT - 1), counted(false, SLOT, false), counted(false, SLOT + 50, false)]) { server.totals.mockResolvedValue(count); await wait(40_000); isClosed(true); }
    server.totals.mockResolvedValue(counted(false, SLOT)); await wait(40_000);
    isOpen(); expect(storage.kept.size).toBe(0);
    await open(); isOpen();
  });
  it('opens another tab again when the server took it back there', async () => {
    server.totals.mockResolvedValue(counted(true, SLOT)); await wait(40_000); isClosed(true);
    storage.kept.clear();
    // Emptying the browser's storage by hand is no answer of the server.
    await page!.send('storage', { key: null, newValue: null }); isClosed(true);
    await page!.send('storage', { key: NAME, newValue: null }); isOpen();
  });
  it('starts open for a new vault', async () => {
    await page!.click(/^Empty the vault$/);
    await open('another'); isOpen();
    await open('v'); isClosed(true);
  });
  it('works without storage, in this tab only', async () => {
    store(true); await open(); isOpen();
    await page!.click(/^Empty the vault$/); isClosed(false);
    await wait(40_000); isClosed(false);
    await open(); isOpen();
  });
  it('is never remembered from a refusal or while our server is away', async () => {
    server.attack.mockImplementation((id: AttackId) => Promise.resolve(result(id, 'refused')));
    await page!.click(/^Empty the vault$/);
    expect(text()).toContain('Refused.');
    server.state.mockRejectedValue(new RobProblem('unreachable')); server.totals.mockRejectedValue(new RobProblem('unreachable')); await wait(40_000);
    expect(text()).toContain('Our server can’t be reached right now.');
    expect(text()).toContain(PERMISSION); expect(text()).not.toContain(CLOSED);
    expect(storage.kept.size).toBe(0);
  });
});
it('a robbery that names no block is never taken back by a count, and a broken note counts as none', () => {
  const box = shelf(), one = robbery('v', box);
  one.found(); one.counted(counted(false, 1e12)); expect(one.read()).not.toBeNull();
  for (const text of ['', '{', 'null', '5', '{"vault":"other","slot":1}']) { box.setItem(NAME, text); expect(robbery('v', box).read()).toBeNull(); }
});
