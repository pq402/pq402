'use client';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import type { Chain, Exposure, Verdict } from '@/lib/exposure';
import { site } from '@/config/site';
import { sharePost, shortAddress, verdictTitles } from '@/content/check';
import { getLenis } from '@/lib/scroll';
import { icons } from '../social-icons';
import { Mark, Wordmark } from '../ui';
import css from '../page.module.css';
import card from './CheckTool.module.css';

/** Public addresses from Solana's docs and two large programs. None belongs to a private person. */
const EXAMPLES = [
  { name: 'Wallet', address: 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg' }, // The sample wallet in Solana's own docs.
  { name: 'Token Program', address: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
  { name: 'Program-controlled', address: '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1' }, // Raydium's pool authority.
];
const KEEP_MS = 300_000;

const n = (value: number) => value.toLocaleString('en-US');
function sol(lamports: number): string {
  const value = lamports / 1e9;
  if (value > 0 && value < 0.0001) return '<0.0001';
  return value.toLocaleString('en-US', { maximumFractionDigits: value < 1000 ? 4 : 2 });
}

type Art = 'open' | 'closed' | 'outline' | 'none' | 'empty' | 'reading';
type View = { title: string; body: string; badge: string; art: Art };
const verdicts: Record<Verdict, View> = {
  exposed: { title: verdictTitles.exposed, badge: 'Exposed', art: 'open',
    body: 'This address is an Ed25519 public key, and Mainnet already shows it, even if the wallet has only received. That’s a risk for the long term, not a sign of compromise.' },
  unused: { title: verdictTitles.unused, badge: 'Not exposed yet', art: 'closed',
    body: 'Mainnet has no record of this address. It’s still an Ed25519 public key, so its first transaction, sent or received, will publish the key.' },
  no_key: { title: verdictTitles.no_key, badge: 'No key to expose', art: 'none',
    body: 'This address isn’t an Ed25519 public key, so there’s no secret key to work out. Only a program can control it. The wallets behind that program may still be exposed.' },
  not_wallet: { title: verdictTitles.not_wallet, badge: 'Not assessed', art: 'empty',
    body: 'This address isn’t an ordinary wallet, so a wallet report doesn’t apply. If a wallet controls it, check that wallet instead.' },
  unconfirmed: { title: verdictTitles.unconfirmed, badge: 'Not confirmed', art: 'outline',
    body: 'This address is an Ed25519 public key, but Mainnet’s record of it couldn’t be read just now. The key is exposed if the address has ever been used. Try again in a minute.' },
};
const reading: View = { title: 'Reading Mainnet', badge: 'Checking', art: 'reading', body: 'Looking up the public record of this address. This usually takes a few seconds.' };

type Fact = { value: string; detail: string };
const unread: Fact = { value: 'Couldn’t be read', detail: 'Try again soon' };
const waiting: Fact = { value: 'Reading', detail: 'From Mainnet' };

function transactions(h: NonNullable<Chain['history']>): Fact {
  return { value: `${n(h.transactions)}${h.capped ? '+' : ''}`, detail: h.capped ? `Latest ${n(h.transactions)} counted` : 'Sent or received' };
}
function signatures({ signed, read, transactions: found, capped }: NonNullable<Chain['history']>): Fact {
  if (found === 0) return { value: 'None', detail: 'No transactions found' };
  if (!read) return unread;
  const all = read === found && !capped;
  const detail = all ? `Read ${found === 1 ? 'the only one' : `all ${n(found)}`}` : `Sampled ${n(read)} of ${n(found)}${capped ? '+' : ''}`;
  return { value: signed ? 'Has signed' : all ? 'None found' : 'None in sample', detail };
}
function account(kind: Chain['kind'], verdict: Verdict): Fact {
  if (kind === 'none') return { value: 'None', detail: 'Empty or not created' };
  // The System Program also owns plain accounts that only a program can sign for.
  if (kind === 'wallet' && verdict === 'no_key') return { value: 'System account', detail: 'Program-controlled' };
  return { value: kind[0]!.toUpperCase() + kind.slice(1), detail: 'On Mainnet' };
}
function facts(result: Exposure | null, busy: boolean): [string, Fact][] {
  const chain = result?.chain, missing = busy ? waiting : unread, history = chain?.history;
  const wallet = !result || result.verdict === 'exposed' || result.verdict === 'unused' || result.verdict === 'unconfirmed';
  return [
    ['Signatures', !wallet ? { value: 'Not assessed', detail: 'Wallets only' } : history ? signatures(history) : missing],
    ['Transactions', history ? transactions(history) : missing],
    ['SOL balance', chain ? { value: sol(chain.lamports), detail: 'Held by this address' } : missing],
    ['Account', chain ? account(chain.kind, result!.verdict) : missing],
  ];
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** The 256 bits of an address, or null if it isn't 32 bytes of base58. */
function bitsOf(address: string): string | null {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return null;
  let value = 0n;
  for (const c of address) value = value * 58n + BigInt(ALPHABET.indexOf(c));
  const hex = value ? value.toString(16) : '';
  const bytes = Math.ceil(hex.length / 2) + /^1*/.exec(address)![0].length;
  return bytes === 32 ? value.toString(2).padStart(256, '0') : null;
}

/** Nothing the report shows is missing. Signatures are only shown for wallets. */
function isWhole({ verdict, chain }: Exposure): boolean {
  const h = chain?.history;
  return Boolean(h && (h.read || !h.transactions || verdict === 'no_key' || verdict === 'not_wallet'));
}

class Refused extends Error {}
async function request(address: string, history: boolean): Promise<Exposure> {
  const response = await fetch('/api/v1/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, history }) });
  const body = await response.json();
  if (response.status === 429) throw new Refused(`Too many checks right now. Try again in ${body.retryAfterSeconds} seconds.`);
  if (body.error === 'invalid_address') throw new Refused(INVALID);
  if (!response.ok) throw new Refused('The check failed. Try again in a moment.');
  return body as Exposure;
}
const INVALID = 'That isn’t a Solana address. It should be 32 to 44 letters and numbers.';

/** `wallet` comes from a shared link and is checked at once. `badLink` means the link's address isn't valid. */
export function CheckTool({ wallet, badLink }: { wallet?: string; badLink?: boolean }) {
  const id = useId();
  const [input, setInput] = useState(wallet ?? '');
  const [checked, setChecked] = useState(wallet ?? '');
  const [busy, setBusy] = useState(Boolean(wallet));
  const [invalid, setInvalid] = useState(badLink ? 'The address in this link isn’t valid. Paste one to check it.' : '');
  const [error, setError] = useState('');
  const [result, setResult] = useState<Exposure | null>(null);
  const main = useRef<HTMLDivElement>(null);

  // Editing the address or starting another check makes earlier answers stale.
  const run = useRef(0);
  // Complete answers from this visit, so switching between examples is instant and doesn't use up the limit.
  const seen = useRef(new Map<string, Exposure>());

  function clear() {
    run.current++;
    setChecked(''); setBusy(false); setInvalid(''); setError(''); setResult(null);
  }

  /** On a phone the report sits below the form. Focus stays put, apart from closing the on-screen keyboard. */
  function reveal() {
    if (!window.matchMedia('(max-width: 799px)').matches) return;
    if (window.matchMedia('(pointer: coarse)').matches && document.activeElement?.id === id) (document.activeElement as HTMLElement).blur();
    requestAnimationFrame(() => {
      const target = main.current;
      if (!target) return;
      // Lenis only runs when motion is allowed. Both use the scroll margin from the stylesheet.
      const lenis = getLenis();
      if (lenis) lenis.scrollTo(target);
      else target.scrollIntoView({ block: 'start' });
    });
  }

  const open = useEffectEvent(() => { if (wallet) void check(wallet, true); });
  useEffect(() => open(), []);

  async function check(value: string, fromLink = false) {
    const address = value.trim();
    if (busy && address === checked && !fromLink) return;
    clear();
    // An address is only in the URL if it came from a shared link. A new check takes that one out.
    if (address !== wallet && location.search) history.replaceState(null, '', location.pathname);
    if (!bitsOf(address)) { setInvalid(address ? INVALID : 'Paste a wallet address first.'); return; }
    const mine = run.current;
    setChecked(address);
    reveal();
    const known = seen.current.get(address);
    if (known && Date.now() - Date.parse(known.checkedAt) < KEEP_MS) { setResult(known); return; }

    setBusy(true);
    let done = false;
    // The account loads quickly and settles most cases. Its history follows.
    const quick = request(address, false).then((r) => (r.verdict === 'unconfirmed' ? null : r), () => null);
    void quick.then((r) => { if (r && mine === run.current && !done) setResult(r); });
    try {
      const r = await request(address, true);
      if (isWhole(r)) seen.current.set(address, r);
      if (mine === run.current) setResult(r);
    } catch (e) {
      // The quick answer still stands. Its missing history is marked as unread.
      const r = await quick;
      if (mine !== run.current) return;
      setResult(r);
      if (!r) setError(e instanceof Refused ? e.message : 'Couldn’t reach PQ402. Check your connection and try again.');
    } finally {
      done = true;
      if (mine === run.current) setBusy(false);
    }
  }

  const status = busy && !result ? 'Checking the address.' : result ? `${verdicts[result.verdict].title}. ${busy ? 'Reading its history.' : 'The report is ready.'}` : '';
  return (
    <div className={css.row}>
      <form className={`${css.side} ${card.form}`} noValidate onSubmit={(e) => { e.preventDefault(); void check(input); }}>
        <div className={css.field}>
          <label htmlFor={id}>Solana Mainnet address</label>
          <textarea id={id} className={`${css.input} ${card.input}`} rows={1} value={input} onChange={(e) => { clear(); setInput(e.target.value.replace(/[\r\n]+/g, '')); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}
            aria-invalid={Boolean(invalid)} aria-describedby={invalid ? `${id}-error` : `${id}-note`} enterKeyHint="go" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off" placeholder="Paste a wallet address" maxLength={100} />
          {invalid && <p id={`${id}-error`} className={css.error} role="alert">{invalid}</p>}
        </div>
        <button className={`${css.button} ${card.submit}`} aria-disabled={busy || undefined}>{busy ? 'Checking' : 'Check exposure'}</button>
        <div className={card.examples} role="group" aria-labelledby={`${id}-examples`}>
          <p id={`${id}-examples`}>Or try a public address</p>
          {EXAMPLES.map(({ name, address }) => (
            <button key={address} type="button" aria-pressed={checked === address} onClick={() => { setInput(address); void check(address); }}>
              <span>{name}</span><code>{shortAddress(address)}</code>
            </button>
          ))}
        </div>
        <p id={`${id}-note`} className={css.note}>Only paste a public address, never a seed phrase or secret key. PQ402 sends the address to a Solana Mainnet server to read its public record. The result is cached for up to five minutes under a scrambled key, without the address.</p>
      </form>
      <div ref={main} className={`${css.main} ${card.main}`}>
        <p className="sr-only" role="status">{status}</p>
        {error ? (
          <div className={card.failed}>
            <p className={css.error} role="alert">{error}</p>
            <button type="button" className={css.button} data-quiet onClick={() => void check(checked)}>Try again</button>
          </div>
        ) : checked ? <Report address={checked} result={result} busy={busy} retry={() => void check(checked)} /> : <Guide />}
      </div>
    </div>
  );
}

function Report({ address, result, busy, retry }: { address: string; result: Exposure | null; busy: boolean; retry: () => void }) {
  const view = result ? verdicts[result.verdict] : reading;
  const partial = result && !busy && !isWhole(result);
  return (
    <>
      <article className={card.card} data-verdict={result?.verdict ?? 'reading'} aria-label="Quantum exposure report" aria-busy={busy}>
        <header><span className={card.logo}><Mark /><Wordmark /></span><span>Quantum exposure report</span></header>
        <div className={card.key} data-art={view.art}>
          <p><span>Public key</span><b>{view.badge}</b></p>
          <KeyArt bits={bitsOf(address)!} art={view.art} />
        </div>
        <div className={card.verdict}><h2>{view.title}</h2><p>{view.body}</p></div>
        <p className={card.address}><span className="sr-only">Address: </span>{address.slice(0, 22)}<wbr />{address.slice(22)}</p>
        <dl>{facts(result, busy).map(([name, fact]) => <div key={name}><dt>{name}</dt><dd>{fact.value}<small>{fact.detail}</small></dd></div>)}</dl>
        <footer>
          <span>{site.domain}/check</span>
          {result ? <time dateTime={result.checkedAt}><span>Checked </span>{result.checkedAt.slice(0, 16).replace('T', ' ')} UTC</time> : <span>Not checked yet</span>}
        </footer>
      </article>
      <div className={card.after} data-hidden={!result || undefined}>
        <div className={`${css.actions} ${card.actions}`}>
          <a className={css.button} href={sharePost(address, result?.verdict ?? 'unconfirmed')} target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 16 16" aria-hidden><path d={icons.x} /></svg>Share on X</a>
          {partial && <button type="button" className={css.button} data-quiet onClick={retry}>Check again</button>}
          <a className={css.button} data-quiet href="/#demo">Try a zero-Ed25519 transaction</a>
          <a className={css.button} data-quiet href="/wallet">Generate a quantum-safe wallet</a>
        </div>
        <p className={css.note}>Sharing opens a draft on X, and you choose whether to post it. Its link contains the full address, so anyone who sees the post can look the wallet up. The transaction runs on Solana Edgenet with a new ML-DSA-44 wallet and test SOL. It doesn’t touch or protect the wallet above.</p>
      </div>
    </>
  );
}

/** What the page shows before the first check: the two states of the artwork, then the rest of the report. */
function Guide() {
  const bits = bitsOf(EXAMPLES[0]!.address)!;
  return (
    <>
      <h2 className="title">What the report shows</h2>
      <div className={card.states}>
        <figure><div className={card.key} data-art="open"><KeyArt bits={bits} art="open" /></div><figcaption><b>Exposed</b>Mainnet shows the key, so anyone can read all 256 bits.</figcaption></figure>
        <figure><div className={card.key} data-art="closed"><KeyArt bits={bits} art="closed" /></div><figcaption><b>Not exposed yet</b>The address has never been used on Mainnet.</figcaption></figure>
      </div>
      <dl className={css.rows}>
        <div><dt>Signatures</dt><dd>Whether the wallet has signed a transaction. On Solana this doesn’t change the exposure</dd></div>
        <div><dt>Activity</dt><dd>SOL balance and number of transactions, read from Mainnet</dd></div>
      </dl>
    </>
  );
}

/**
 * The address's own 256 bits, 32 to a row. The shape carries the state, not only the colour:
 * solid squares can be read, crossed squares are covered, outlines are unconfirmed and dots hold no key.
 */
function KeyArt({ bits, art }: { bits: string; art: Art }) {
  let marks = '', dots = '';
  for (let i = 0; i < 256; i++) {
    const x = (i % 32) * 10, y = Math.floor(i / 32) * 10;
    if (art === 'closed') marks += `M${x + 1.5} ${y + 1.5}h7v7h-7zM${x + 1.5} ${y + 8.5}l7-7`;
    else if ((art === 'open' || art === 'outline') && bits[i] === '1') marks += `M${x + 1.5} ${y + 1.5}h7v7h-7z`;
    else dots += `M${x + 4.25} ${y + 4.25}h1.5v1.5h-1.5z`;
  }
  return (
    <svg viewBox="0 0 320 80" aria-hidden>
      <path className={card.dots} d={dots} /><path className={card.marks} d={marks} />
      {art === 'none' && <path className={card.strike} d="M0 80L320 0" />}
      {art === 'reading' && <rect className={card.scan} x="0" y="0" width="1" height="80" />}
    </svg>
  );
}
