'use client';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ConnectedWallet, MainnetAsset, PayNetwork } from '@/lib/agent-chat-rules';
import { canPay, connectWallet, WalletError, walletIcon, watchWallets, type StandardWallet } from '@/lib/wallet-standard';
import { useTestNetwork } from '@/lib/test-network-client';
import { Copy } from '../Code';
import { TestNetworkNotice } from './TestNetworkNotice';
import css from './AgentWallet.module.css';

/** The limits a visitor can pick, in the asset's smallest unit. Each of them covers every tool in MAINNET_TOOLS. */
export const WALLET_LIMITS: Record<MainnetAsset, readonly [number, number, number]> = { USDC: [20_000, 50_000, 100_000], SOL: [200_000, 500_000, 1_000_000] };
const ASSETS: readonly MainnetAsset[] = ['SOL', 'USDC'];
/** The same step of the scale in the other asset, so that a visitor who picked the lowest limit keeps the lowest. */
export function sameLimit(limit: number, from: MainnetAsset, to: MainnetAsset): number {
  const at = WALLET_LIMITS[from].indexOf(limit);
  return WALLET_LIMITS[to][at < 0 ? 0 : at]!;
}
export const formatLimit = (limit: number, asset: MainnetAsset): string =>
  (limit / (asset === 'USDC' ? 1e6 : 1e9)).toLocaleString('en-US', asset === 'USDC' ? { minimumFractionDigits: 2, maximumFractionDigits: 6 } : { maximumFractionDigits: 9 });
const shorten = (address: string) => (address.length > 11 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address);
const called = (name: string) => name.slice(0, 40);

/** Which browser wallet a connection came from. Kept outside the component, so it is still known after a remount. */
const SOURCE = new WeakMap<ConnectedWallet, StandardWallet>();

/** Calls `onGone` once, when the wallet disconnects, moves to another account or can no longer sign. Returns a function that stops it. */
export function watchAccount(wallet: StandardWallet, address: string, onGone: (why: string) => void): () => void {
  const name = called(wallet.name);
  const events = (wallet.features as Record<string, unknown>)['standard:events'] as { on?: (event: 'change', listener: (change: { accounts?: unknown }) => void) => unknown } | undefined;
  let done = false, off: unknown;
  const stop = () => { done = true; if (typeof off === 'function') try { off(); } catch { /* It isn't listened to any more. */ } };
  try {
    off = events?.on?.('change', (change) => {
      if (done) return;
      const accounts = Array.isArray(change?.accounts) ? (change.accounts as { address?: unknown }[]) : null;
      const why = accounts?.length === 0 ? `${name} disconnected. Connect it again to pay.`
        : accounts && !accounts.some((account) => account?.address === address) ? `The account in ${name} changed. Connect again to pay from the new one.`
        : !canPay(wallet) ? `${name} can no longer sign Solana Mainnet transactions.` : null;
      if (why) { stop(); onGone(why); }
    });
  } catch { /* A wallet without working events still asks before every signature. */ }
  return stop;
}

type Props = {
  /** Whether Mainnet payments can be taken now. Null until the server has answered. */
  available: boolean | null;
  network: PayNetwork; onNetwork: (network: PayNetwork) => void;
  /** Pass back the same object that `onWallet` gave. */
  wallet: ConnectedWallet | null; onWallet: (wallet: ConnectedWallet | null) => void;
  /** What the server takes, from MainnetStatus. SOL alone unless it says otherwise. With one asset there is no choice to make. */
  assets?: readonly MainnetAsset[];
  /** A new asset also calls `onLimit`, right after, because the limit is in the asset's smallest unit. */
  asset: MainnetAsset; onAsset: (asset: MainnetAsset) => void;
  limit: number; onLimit: (limit: number) => void;
  /** The network, asset and limit can't change now. A wallet can still be connected or disconnected. */
  locked: boolean;
};

/** What pays for the agent's calls: the visitor's own wallet on Mainnet, or test SOL. Nothing connects before a click. */
export function AgentWallet({ available, network, onNetwork, wallet, onWallet, assets = ['SOL'], asset: chosen, onAsset, limit: chosenLimit, onLimit, locked }: Props) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  /** Test SOL can't be used now. Mainnet doesn't depend on it. */
  const { state } = useTestNetwork(), paused = state !== 'up', ended = state === 'ended';
  const offered = ASSETS.filter((one) => assets.includes(one));
  // An asset that isn't taken any more gives way to the first that is, here at once and in the parent right after.
  const swap = !locked && offered.length > 0 && !offered.includes(chosen);
  const asset = swap ? offered[0]! : chosen;
  const limit = swap ? sameLimit(chosenLimit, chosen, asset) : chosenLimit;
  const [wallets, setWallets] = useState<StandardWallet[]>([]);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<StandardWallet | null>(null);
  const [notice, setNotice] = useState('');
  /** Counts connection attempts. An answer to one that was given up is ignored. */
  const attempt = useRef(0);
  const stopWatching = useRef<() => void>(undefined);
  /** Set when a click replaces the button that had the focus. */
  const refocus = useRef(false);

  const gone = useEffectEvent((why: string) => { setNotice(why); onWallet(null); });
  const found = useEffectEvent((now: StandardWallet[], before: StandardWallet[]) => {
    setWallets(now);
    const source = wallet && SOURCE.get(wallet);
    if (source && before.includes(source) && !now.includes(source)) gone(`${called(source.name)} is no longer in this browser.`);
  });
  const toTest = useEffectEvent(() => { if (network !== 'test' && !locked) onNetwork('test'); });

  useEffect(() => {
    if (!available) return;
    let before: StandardWallet[] = [];
    return watchWallets((now) => { found(now, before); before = now; });
  }, [available]);
  const settle = useEffectEvent(() => { onAsset(asset); onLimit(limit); });
  useEffect(() => { if (available && swap) settle(); }, [available, swap]);
  useEffect(() => { if (available === false) toTest(); }, [available, network, locked]);
  useEffect(() => {
    const source = wallet && SOURCE.get(wallet);
    if (!source) return;
    const stop = watchAccount(source, wallet.address, (why) => gone(why));
    stopWatching.current = stop;
    return stop;
  }, [wallet]);
  useEffect(() => () => { attempt.current += 1; }, []);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || root.current?.contains(active)) root.current?.querySelector<HTMLElement>('[data-focus]')?.focus({ preventScroll: true });
  }, [wallet, network, pending]);

  function giveUp() { attempt.current += 1; setPending(null); }
  async function connect(source: StandardWallet) {
    const mine = ++attempt.current;
    setPending(source);
    setNotice('');
    refocus.current = true;
    try {
      const connected = await connectWallet(source);
      if (attempt.current !== mine) return;
      SOURCE.set(connected, source);
      refocus.current = true;
      setOpen(false);
      onWallet(connected);
    } catch (error) {
      if (attempt.current !== mine) return;
      refocus.current = true;
      setNotice(error instanceof WalletError ? error.message : `${called(source.name)} didn’t finish. Nothing was sent.`);
    }
    setPending(null);
  }
  function start() {
    if (network !== 'mainnet') { refocus.current = true; onNetwork('mainnet'); }
    setNotice('');
    if (wallet) return;
    if (wallets.length === 1) void connect(wallets[0]!);
    else setOpen(!open || network !== 'mainnet');
  }
  function tryFree() {
    if (paused) return;
    giveUp();
    setOpen(false);
    setNotice('');
    refocus.current = true;
    onNetwork('test');
  }
  function disconnect() {
    const source = wallet && SOURCE.get(wallet);
    // First, so the wallet's own message about it isn't taken for news.
    stopWatching.current?.();
    setNotice('');
    refocus.current = true;
    onWallet(null);
    const feature = source?.features['standard:disconnect'];
    if (feature) void (async () => { try { await feature.disconnect(); } catch { /* The page has let go of it already. */ } })();
  }
  function pick(next: MainnetAsset) { onAsset(next); onLimit(sameLimit(limit, asset, next)); }

  if (available === null) return <div className={css.strip} data-waiting />;

  if (network === 'test' || (!available && !locked)) return (
    <div ref={root} className={css.strip} role="group" aria-label="How the agent pays">
      {ended ? <p className={css.free} tabIndex={-1} data-focus><b>Test SOL.</b> It had no value and ran on Solana’s test network, which has ended.</p>
        : <p className={css.free} tabIndex={-1} data-focus><b>Free try.</b> Test SOL, which has no value, on the Solana test network. The budget, the payment and the receipt each get a post-quantum ML-DSA signature.</p>}
      {!ended && <TestNetworkNotice brief className={css.outage} />}
      {available && (locked
        ? <p className={css.small}>To pay from your own wallet, start over.</p>
        : <div className={css.row}><button type="button" className={css.quiet} onClick={start}>{wallet ? `Use ${called(wallet.name)}` : 'Connect wallet'}</button></div>)}
    </div>
  );

  const limits = WALLET_LIMITS[asset];
  return (
    <div ref={root} className={css.strip} role="group" aria-label="How the agent pays">
      {wallet ? (
        <>
          <div className={css.row}>
            <p className={css.wallet} tabIndex={-1} data-focus><span className="sr-only">Connected wallet: </span><b>{called(wallet.name)}</b><code title={wallet.address}>{shorten(wallet.address)}</code></p>
            <button type="button" className={css.quiet} onClick={disconnect}>Disconnect</button>
          </div>
          {locked ? <p className={css.small}>Up to <b>{formatLimit(limit, asset)} {asset}</b> per payment.</p> : (
            <div className={css.choices}>
              {offered.length > 1 && <fieldset>
                <legend>Pay with</legend>
                {offered.map((one) => <label key={one}><input type="radio" name={`${id}asset`} checked={one === asset} onChange={() => pick(one)} /><span>{one}</span></label>)}
              </fieldset>}
              <fieldset>
                <legend>Limit per payment, {asset}</legend>
                {(limits.includes(limit) ? limits : [...limits, limit].sort((a, b) => a - b)).map((one) => (
                  <label key={one}><input type="radio" name={`${id}limit`} checked={one === limit} onChange={() => onLimit(one)} /><span>{formatLimit(one, asset)}<span className="sr-only"> {asset}</span></span></label>
                ))}
              </fieldset>
            </div>
          )}
        </>
      ) : (
        <>
          <div className={css.row}>
            {pending ? (
              <>
                <p className={css.wallet} tabIndex={-1} data-focus>Approve the connection in {called(pending.name)}</p>
                <button type="button" className={css.quiet} onClick={() => { refocus.current = true; giveUp(); }}>Cancel</button>
              </>
            ) : (
              <>
                <button type="button" className={css.connect} data-focus aria-expanded={wallets.length === 1 ? undefined : open} aria-controls={open ? `${id}wallets` : undefined} onClick={start}>Connect wallet</button>
                {available && !locked && !ended && <button type="button" className={css.quiet} data-second aria-disabled={paused || undefined} aria-describedby={paused ? `${id}paused` : undefined} onClick={tryFree}>Try it free <small>test SOL, no value</small></button>}
              </>
            )}
          </div>
          {available && !locked && paused && !ended && <div id={`${id}paused`}><TestNetworkNotice brief className={css.outage} /></div>}
          {open && !pending && (
            <div id={`${id}wallets`} className={css.wallets}>
              {wallets.length ? wallets.map((one, i) => {
                const icon = walletIcon(one);
                return <button key={i} type="button" className={css.quiet} onClick={() => void connect(one)}>{icon && <i aria-hidden style={{ backgroundImage: `url("${icon}")` }} />}<span>{called(one.name)}</span></button>;
              }) : <NoWallet free={!paused} />}
            </div>
          )}
        </>
      )}
      <div>
        <p className={css.notice} role="status">{notice}</p>
        <p className={css.small}>You approve every payment in your wallet. A post-quantum ML-DSA-65 signature goes on the authorization and the receipt. Solana settles the transfer with Ed25519.</p>
      </div>
    </div>
  );
}

/** Rendered only after a click, so the browser can be asked what it is. */
function NoWallet({ free }: { free: boolean }) {
  const phone = matchMedia('(hover: none) and (pointer: coarse)').matches;
  // The chat's own page, wherever this panel is. Both apps document these links: docs.phantom.com and docs.solflare.com, "Browse".
  const page = `${location.origin}/agent`, query = `${encodeURIComponent(page)}?ref=${encodeURIComponent(location.origin)}`;
  if (phone) return (
    <div className={css.apps}>
      <p role="status">Open this page in your wallet app’s own browser to connect it.{free && ' You can also try it free here.'}</p>
      <a className={css.quiet} href={`https://phantom.com/ul/browse/${query}`} rel="noopener">Open in Phantom</a>
      <a className={css.quiet} href={`https://solflare.com/ul/v1/browse/${query}`} rel="noopener">Open in Solflare</a>
      <Copy text={page} label="Copy link" />
    </div>
  );
  return <p role="status">This browser has no wallet that can sign Solana Mainnet transactions. Install one and reload this page{free && ', or try it free'}.</p>;
}
