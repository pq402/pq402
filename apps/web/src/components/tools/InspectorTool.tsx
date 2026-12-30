'use client';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Feed } from '@/lib/feed';
import type { Dissection } from '@/lib/inspect-dissect';
import { InspectorFeed } from './InspectorFeed';
import { EmptyMap, InspectorMap } from './InspectorMap';
import { InspectorVerify } from './InspectorVerify';
import css from '../page.module.css';
import kit from './Tool.module.css';
import tool from './InspectorTool.module.css';
import { ByNetwork } from '../site/ByNetwork';

export type InspectorLib = typeof import('@/lib/inspect-dissect');
/** Where the bytes came from. `id` is there only when someone asked for that ID. */
export type Source = { from: 'paste' } | { from: 'edgenet'; id?: string; slot?: number; failed?: boolean };
type Opened = { lib: InspectorLib; found: Dissection; source: Source; load: number };

const n = (value: number | bigint) => value.toLocaleString('en-US');

export function InspectorTool() {
  const field = useId();
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState<'' | 'decode' | 'sample'>('');
  const [error, setError] = useState('');
  const [mainnet, setMainnet] = useState('');
  const [opened, setOpened] = useState<Opened | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  /** Counts loads, so a slow answer never replaces a newer one or edited input. */
  const latest = useRef(0);

  // On a phone the result is below the form, and a feed row is below the result.
  useEffect(() => {
    const el = heading.current;
    if (!opened || !el) return;
    el.focus({ preventScroll: true });
    const { top, bottom } = el.getBoundingClientRect();
    if (top < 80 || bottom > window.innerHeight * 0.7) el.scrollIntoView();
  }, [opened]);

  const clear = useCallback(() => { latest.current += 1; setBusy(''); setOpened(null); setError(''); setMainnet(''); }, []);

  const run = useCallback(async (kind: 'decode' | 'sample', value: string) => {
    clear(); setBusy(kind);
    const mine = latest.current;
    try {
      const [lib, chain] = await Promise.all([import('@/lib/inspect-dissect'), import('@/lib/look-up')])
        .catch(() => { throw new Error('The inspector didn’t load. Check your connection, then reload the page.'); });
      let wire: Uint8Array, source: Source = { from: 'paste' };
      const listed = kind === 'sample' ? await newestInFeed() : '';
      if (mine !== latest.current) return;
      if (listed) setInput(listed);
      if (kind === 'sample' && !listed) {
        wire = await latestPayment(chain);
        source = { from: 'edgenet' };
      } else {
        const read = lib.readInput(listed || value);
        if (read.kind === 'mainnet') { if (mine === latest.current) setMainnet(read.signature); return; }
        if (read.kind === 'id') {
          const found = await chain.lookUp(read.id);
          if (!found) throw new Error('The test network has no confirmed transaction with this ID. Check the ID, or paste the bytes instead. Older transactions are gone if the network was reset.');
          wire = found.wire;
          source = { from: 'edgenet', id: read.id, slot: found.slot, failed: found.failed };
        } else wire = read.wire;
      }
      const found = lib.dissect(wire);
      if (mine !== latest.current) return;
      if (kind === 'sample' && !listed) setInput((await import('@pq402xyz/sdk')).bytesToHex(wire));
      setOpened({ lib, found, source, load: mine });
      const id = source.from === 'edgenet' && source.id;
      window.history.replaceState(null, '', id ? `?tx=${id}` : window.location.pathname);
    } catch (e) { if (mine === latest.current) setError(e instanceof Error ? e.message : 'That couldn’t be read as a transaction. Paste an ID or all of its bytes.'); }
    finally { if (mine === latest.current) setBusy(''); }
  }, [clear]);

  // The live feed links here with a transaction ID.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('tx');
    if (id) { setInput(id); void run('decode', id); }
  }, [run]);

  const open = (id: string) => { setInput(id); void run('decode', id); };

  return (
    <div className={`${css.row} ${tool.layout}`}>
      <form className={`${css.side} ${kit.panel} ${tool.form}`} onSubmit={(e) => { e.preventDefault(); void run('decode', input); }}>
        <div className={css.field}>
          <label htmlFor={field}><ByNetwork up="Transaction ID from the test network, or TransactionV2 bytes in hex or base64" ended="TransactionV2 bytes in hex or base64" /></label>
          <textarea id={field} className={css.input} value={input} onChange={(e) => { setInput(e.target.value); clear(); }} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="820200010c000000…" data-lenis-prevent />
        </div>
        <div className={`${css.actions} ${kit.actions}`}>
          <button className={css.button} disabled={Boolean(busy)}>{busy === 'decode' ? 'Opening' : 'Inspect transaction'}</button>
          <ByNetwork up={<button type="button" className={css.button} data-quiet disabled={Boolean(busy)} onClick={() => void run('sample', '')}>{busy === 'sample' ? 'Loading' : 'Open the latest payment'}</button>} ended={null} />
        </div>
        <p className={css.note}><ByNetwork up="Transaction IDs are looked up on the test network." ended={<>Transaction IDs can’t be looked up, because Solana’s test network has ended. A <a href="/proof">saved payment</a> has the bytes of a real one.</>} /> Pasted bytes stay in this browser.</p>
      </form>
      <div className={`${css.main} ${tool.result}`}>
        <p className="sr-only" role="status">{busy ? 'Loading the transaction' : ''}</p>
        {error && <p className={css.error} role="alert">{error}</p>}
        {mainnet && (
          <p className={css.error} role="alert">
            This is a Mainnet transaction ID. The inspector reads TransactionV2, which Mainnet doesn’t accept yet.{' '}
            <a className={tool.link} href={`https://explorer.solana.com/tx/${mainnet}`} target="_blank" rel="noopener">Open it in Solana Explorer<span className="sr-only"> (opens in a new tab)</span></a>
          </p>
        )}
        {opened ? <Result key={opened.load} lib={opened.lib} found={opened.found} source={opened.source} heading={heading} /> : <EmptyMap busy={Boolean(busy)} />}
      </div>
      <InspectorFeed open={open} paused={Boolean(opened || busy)} current={opened?.source.from === 'edgenet' ? opened.source.id : undefined} />
    </div>
  );
}

/** The newest Edgenet settlement in the feed, or '' when the feed has none or can't be read. */
async function newestInFeed(): Promise<string> {
  try {
    const response = await fetch('/api/v1/feed');
    const feed = (await response.json()) as Feed;
    return (response.ok && feed.available && feed.items.find((item) => item.mode === 'solana-edgenet-pq')?.id) || '';
  } catch { return ''; }
}

/** The way that doesn't need the feed: ask Edgenet for the facilitator's last payment. */
async function latestPayment(chain: typeof import('@/lib/look-up')): Promise<Uint8Array> {
  // While the test network is down this is a 503, which has the address too.
  const address = await fetch('/api/v1/status').then((r) => r.json() as Promise<{ facilitator?: { address?: string } }>).then(({ facilitator }) => { if (!facilitator?.address) throw new Error(); return facilitator.address; })
    .catch(() => { throw new Error('PQ402 couldn’t be reached. Check your connection and try again.'); });
  const wire = await chain.lookUpLatest(address);
  if (!wire) throw new Error('The test network has no recent PQ402 payment. Run a live payment in the API Playground, then try again.');
  return wire;
}

function Result({ lib, found, source, heading }: Omit<Opened, 'load'> & { heading: React.Ref<HTMLHeadingElement> }) {
  const { inspection: it } = found;
  const count = it.signatures.length;
  return (
    <>
      <div className={tool.head}>
        <h2 ref={heading} tabIndex={-1} className={`title ${tool.title}`}>{n(it.total)} bytes, {count} signer{count === 1 ? '' : 's'}, {it.ed25519Signers === 0 ? 'no' : it.ed25519Signers} Ed25519</h2>
        <p className={css.note}>{source.from === 'paste' ? 'Decoded from the bytes you pasted.' : <>Solana test network · Test SOL. Bytes from the test network’s RPC{source.slot !== undefined && <>, slot {n(source.slot)}</>}.{source.failed && ' This transaction failed on the test network.'}</>}</p>
      </div>
      <InspectorMap lib={lib} found={found} />
      <InspectorVerify lib={lib} found={found} source={source} />
      <dl className={`${css.rows} ${kit.sheet}`}>
        <div><dt>Transaction ID</dt><dd data-mono>{it.id}</dd></div>
        <div><dt>Size</dt><dd>{n(it.messageBytes)} message + {n(it.signatureBytes)} signatures = {n(it.total)} of {n(it.limit)} bytes, {n(it.limit - it.total)} left</dd></div>
        {it.transfer && <div><dt>Transfer</dt><dd>{n(BigInt(it.transfer.lamports))} lamports<br /><code>{it.transfer.from}</code><br />to <code>{it.transfer.to}</code></dd></div>}
        {it.signatures.map((s, i) => <div key={i}><dt>Signer {i + 1}{i === 0 && ', fee payer'}</dt><dd>{s.scheme}, {n(s.bytes)} bytes{s.state === 'unsigned' && ', not signed yet'}<br /><code>{s.address}</code></dd></div>)}
      </dl>
      <div className={`${css.tableWrap} ${kit.framed}`} tabIndex={0} role="region" aria-label="Every field, in order">
        <table className={`${css.table} ${tool.table}`}>
          <thead><tr><th scope="col" data-num>Offset</th><th scope="col" data-num>Bytes</th><th scope="col">Field</th><th scope="col">Value</th></tr></thead>
          <tbody>{it.segments.map((s) => <tr key={s.offset + s.label}><td data-num>{n(s.offset)}</td><td data-num>{n(s.length)}</td><td>{lib.signerLabel(s.label)}</td><td><code>{s.value}</code></td></tr>)}</tbody>
        </table>
      </div>
    </>
  );
}
