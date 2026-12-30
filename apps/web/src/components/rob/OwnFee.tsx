'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { problem, sol } from '@/content/rob-agent';
import type { Target } from '@/lib/rob-agent/attacks';
import { LEAST_FEE, ownNode, type OwnNode } from '@/lib/rob-agent/own-node';
import { codeOf } from '@/lib/rob-agent/problem';
import { base58, concat } from '@/lib/rob-agent/server/bytes';
import { newWallet, type Wallet } from '@/lib/rob-agent/server/tx';
import { Copy } from '../Code';
import page from '../page.module.css';
import site from '../site/site.module.css';
import css from './Rob.module.css';

/**
 * Lets a visitor pay the network fee without our server, from a test wallet that is made in this tab. The page never asks for a key:
 * nobody should learn to paste one into a website.
 */
export function OwnFee({ target, open, close, choose }: { target: Target; open: boolean; close(): void; choose(own: OwnNode): void }) {
  const dialog = useRef<HTMLDialogElement>(null), id = useId(), { cluster, rpcUrl } = target.places;
  const [wallet, setWallet] = useState<Wallet | null>(null), [url, setUrl] = useState(rpcUrl);
  const [state, setState] = useState<{ busy?: 'filling' | 'checking'; said?: string }>({});
  useEffect(() => {
    if (!open) return;
    setWallet((known) => known ?? newWallet());
    dialog.current?.showModal();
  }, [open]);
  const address = wallet ? base58(wallet.publicKey) : '';
  const go = async (busy: 'filling' | 'checking') => {
    if (state.busy || !wallet) return;
    setState({ busy });
    try {
      if (!/^https?:\/\//i.test(url.trim()) || !URL.canParse(url.trim())) { setState({ said: 'Enter the node’s full address. It starts with https://' }); return; }
      const own = { url: url.trim(), wallet }, node = ownNode(target, own);
      if (busy === 'filling') { await node.fill(); setState({ said: `The wallet has ${sol(await node.check())} test SOL.` }); return; }
      const balance = await node.check();
      if (balance < LEAST_FEE) { setState({ said: balance === 0 ? 'There’s no test SOL in this wallet yet.' : problem('own_empty') }); return; }
      setState({}); choose(own); dialog.current?.close();
    } catch (error) { setState({ said: problem(codeOf(error)) }); }
  };
  return (
    <dialog ref={dialog} className={css.dialog} aria-labelledby={`${id}title`} onClose={close} onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }} data-lenis-prevent>
      <form className={css.own} onSubmit={(event) => { event.preventDefault(); void go('checking'); }}>
        <h2 id={`${id}title`}>Pay the fee yourself</h2>
        <p>Each attack costs about 0.00001 test SOL. This page made a new test wallet for you, and it lives only in this tab.</p>
        <div>
          <h3>1. Put a little test SOL in it</h3>
          <p className={css.address}><code>{address}</code><Copy text={address} what="the test wallet’s address" /></p>
          {cluster === 'local'
            ? <p><button type="button" className={css.link} aria-disabled={!!state.busy} onClick={() => void go('filling')}>{state.busy === 'filling' ? 'Getting test SOL' : 'Get test SOL from this chain'}</button></p>
            : <p>You get free test SOL at <a href="https://faucet.solana.com" target="_blank" rel="noopener">faucet.solana.com</a>. Paste the address there. Never send real SOL.</p>}
        </div>
        <div>
          <h3><label htmlFor={`${id}url`}>2. Choose a Solana node</label></h3>
          <input id={`${id}url`} type="url" value={url} onChange={(event) => setUrl(event.target.value)} spellCheck={false} autoComplete="off" />
          <p>The attack goes from this tab straight to this address. If you don’t have a node of your own, leave it as it is.</p>
        </div>
        <p role="status" className={css.said}>{state.said}</p>
        <div className={css.actions}>
          <button type="submit" className={`${site.button} ${site.accent} ${css.plain}`} aria-disabled={!!state.busy}>{state.busy === 'checking' ? 'Checking' : 'Use this wallet'}</button>
          {wallet && <span className={page.actions}><Copy text={base58(concat(wallet.secretKey, wallet.publicKey))} label="Copy its key" /></span>}
          <button type="button" className={css.link} onClick={() => dialog.current?.close()}>Close</button>
        </div>
      </form>
    </dialog>
  );
}
