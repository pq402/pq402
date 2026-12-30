'use client';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { afterFailure, allowance, ATTACKS, beforeWords, bothShare, canGoAlone, closedWords, FIRST, CUT, KEYS, MORE, newsWords, noBalance, PLACE, problem, progressWords, sol, usedUp, walletsShut, walletWords } from '@/content/rob-agent';
import { GAME } from '@/content/rob-privacy';
import type { Target } from '@/lib/rob-agent/attacks';
import { feeServer, type FeeServer, type ServerState } from '@/lib/rob-agent/fee-server';
import { keepLooking } from '@/lib/rob-agent/keep-looking';
import { transactionLink } from '@/lib/rob-agent/link';
import { ownNode, type OwnNode } from '@/lib/rob-agent/own-node';
import { codeOf, RobProblem } from '@/lib/rob-agent/problem';
import { robbery } from '@/lib/rob-agent/robbery';
import { rpc } from '@/lib/rob-agent/rpc';
import { base58 } from '@/lib/rob-agent/server/bytes';
import { newWallet } from '@/lib/rob-agent/server/tx';
import { reloaded, visit, WAYS, type BothRun } from '@/lib/rob-agent/visit';
import type { AttackId, AttackResult, Attempt, Closed, Totals, WalletResult } from '@/lib/rob-agent/types';
import { getLenis } from '@/lib/scroll';
import { Copy } from '../Code';
import site from '../site/site.module.css';
import { Chat } from './Chat';
import { OwnFee } from './OwnFee';
import { Robbed } from './Robbed';
import { Rules } from './Rules';
import { LOOKS } from './looks';
import type { Ending } from './key-scene';
import { Stage } from './Stage';
import { useLanding } from './use-landing';
import { KeepKey } from './KeepKey';
import { attackOf, endingOf, headline, stageLabel, Verdict } from './Verdict';
import { PASSING, useAttack, useBack, type Run, type Sender } from './use-attack';
import css from './Rob.module.css';

/** What our server last said. A part it didn't answer is null, never an old number. */
type Facts = { loading: boolean; away: Closed; /** The last balance that was read, and when. */ known: { lamports: number; at: number } | null; server: ServerState | null; totals: Totals | null; attempts: Attempt[] | null };
type Shared = {
  target: Target; facts: Facts; busy: boolean; alone(work: () => Promise<void>): Promise<void>;
  sender: Sender; own: OwnNode | null;
  /** Why no attack can be sent now. Null while the visitor pays, or before the first answer. */
  closed: Closed;
  payMyself(): void;
  /** Why our server sends no payment to the shop now, while attacks go on. */
  shopShut: Closed;
  parts: Parameters<typeof useAttack>[0];
  /** The attacks of this visit that the chain has answered. */
  tried: AttackId[];
};

const READ_MS = 10_000, COUNT_MS = 25_000;

const today = () => new Date().toISOString().slice(0, 10);

export function RobAgent({ target, script }: { target: Target; script: string }) {
  // Known from the server's count, from an attack of this tab, or from another tab or visit. The attacks are closed from then on, and no permission is left.
  const news = useMemo(() => robbery(target.places.vault), [target]), [known, setKnown] = useState<number | null>(null), over = target.places.robbed || known !== null;
  // It asks the browser's memory itself, so nothing goes out before that was read, or after another tab has found out.
  const check = useCallback(() => { if (target.places.robbed || news.read() !== null) throw new RobProblem('robbed'); }, [target, news]);
  const [mine, setMine] = useState(false);
  useLayoutEffect(() => {
    setKnown(news.read());
    const heard = (event: StorageEvent) => { news.heard(event); setKnown(news.read()); };
    window.addEventListener('storage', heard);
    return () => window.removeEventListener('storage', heard);
  }, [news]);
  const onRobbed = useCallback((slot?: number) => { news.found(slot); setKnown(news.read()); }, [news]);
  const server = useMemo(() => feeServer(target, check), [target, check]);
  const [facts, setFacts] = useState<Facts>({ loading: true, away: null, known: null, server: null, totals: null, attempts: null });
  const reading = useRef(false), counted = useRef(0);
  const read = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    // One slow answer doesn't close the page, so it asks once more.
    const state = async () => {
      for (let tries = 1; ; tries++) {
        try { return await server.state(); } catch (error) {
          const code = codeOf(error);
          away = code === 'too_fast' || code === 'offline' ? code : 'unreachable';
          if (away !== 'unreachable' || tries === 2) return null;
          await new Promise((resolve) => { setTimeout(resolve, 1_000); });
        }
      }
    };
    // The count changes only with final blocks, so it's read less often.
    const count = Date.now() - counted.current >= COUNT_MS;
    if (count) counted.current = Date.now();
    const part = <T,>(work: Promise<T>) => work.catch(() => null);
    let away: Closed = null;
    const [now, totals, attempts] = await Promise.all([state(), count ? part(server.totals()) : undefined, count ? part(server.attempts()) : undefined]);
    if (count && !(totals && attempts)) counted.current = 0;
    if (totals && news.counted(totals) === 'back') setMine(false);
    setKnown(news.read());
    setFacts((old) => ({ loading: false, away: now ? null : away, known: now?.vault ? { lamports: now.vault.lamports, at: Date.now() } : old.known, server: now, totals: totals === undefined ? old.totals : totals, attempts: attempts === undefined ? old.attempts : attempts }));
    reading.current = false;
  }, [server, news]);
  useEffect(() => {
    void read();
    const timer = setInterval(() => { if (!document.hidden) void read(); }, READ_MS);
    const back = () => { if (!document.hidden) void read(); };
    document.addEventListener('visibilitychange', back);
    const line = ['online', 'offline'] as const;
    for (const name of line) window.addEventListener(name, back);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', back); for (const name of line) window.removeEventListener(name, back); };
  }, [read]);

  // One transaction at a time, whatever is clicked.
  const [busy, setBusy] = useState(false), held = useRef(false);
  const alone = useCallback(async (work: () => Promise<void>) => {
    if (held.current) return;
    held.current = true; setBusy(true);
    try { await work(); } finally { held.current = false; setBusy(false); void read(); }
  }, [read]);

  const [own, setOwn] = useState<OwnNode | null>(null), [asking, setAsking] = useState(false);
  // Our limit for one visitor ends at midnight UTC. Until then the page offers them to pay the fee.
  const [limited, setLimited] = useState<{ day: string; code: 'visitor_limit' | 'network_limit' } | null>(null), [shopLimited, setShopLimited] = useState<{ day: string; mine: boolean } | null>(null);
  const memory = useMemo(() => visit(target.places.vault), [target]), [tried, setTried] = useState<AttackId[]>([]);
  const sender = useMemo<Sender>(() => (own ? ownNode(target, own, rpc(own.url), check) : {
    follow: server.follow,
    attack: (id, onSent) => server.attack(id, onSent).catch((error: unknown) => { const code = codeOf(error); if (code === 'visitor_limit' || code === 'network_limit') setLimited({ day: today(), code }); if (code === 'shop_visitor_limit') { const { paid } = memory.read(), mine = paid?.day === today() && paid.times >= 2; setShopLimited({ day: today(), mine }); if (mine) throw new RobProblem('shop_yours'); } throw error; }),
  }), [own, server, target, memory, check]);
  useEffect(() => { setTried(memory.read().tried); }, [memory]);
  // After a reload the visitor's own wallet is gone, but any node can look a transaction up.
  const lookUp = useCallback((signature: string, byOwn: boolean, ms?: number) => (byOwn ? ownNode(target, { url: target.places.rpcUrl, wallet: newWallet() }).follow(signature, ms) : server.follow(signature, ms)), [server, target]);
  const away: Closed = facts.away, open = away ?? facts.server?.attacks ?? null, empty = facts.server?.vault?.lamports === 0;
  const shared: Shared = { target, facts, busy, alone, sender, own, closed: over ? 'robbed' : open === 'out_of_date' ? open : empty ? 'vault_empty' : own ? (away === 'offline' ? away : null) : open ?? (limited?.day === today() ? limited.code : null), payMyself: () => setAsking(true), tried,
    shopShut: own ? null : shopLimited?.day === today() ? (shopLimited.mine ? 'shop_yours' : 'shop_visitor_limit') : facts.server?.vault?.shopRests ? 'shop_hour_limit' : null,
    parts: { sender, alone, memory, paysOwn: own !== null, shut: open, lookUp, onAnswer: () => setTried(memory.read().tried), onRobbed } };
  const play = useAttack(shared.parts, () => true), stage = useRef<HTMLElement>(null), land = useLanding(stage, play.run);
  /** Every attack is sent to the one lock at the top. */
  const attack = (id: AttackId) => { try { check(); } catch { return; } land(); void play.attack(id); };
  // After a robbery, whoever did it keeps their own result, and an attack that is on its way gets its end. Nothing else about attacking stays.
  const theirs = play.run.state === 'done' && (play.run.looking || play.run.result.outcome === 'robbed');
  const hero = !over || theirs || play.run.state === 'sending', stays = !over || theirs || mine || busy;
  const { cluster } = target.places;
  return (
    <>
      {hero ? <Hero {...shared} {...play} attack={attack} box={stage} leave={() => setOwn(null)} /> : <Robbed cluster={cluster} />}
      {hero && <News run={play.run} top={stage} land={land} />}
      {stays && <Wallets {...shared} server={server} shut={away ?? facts.server?.demo ?? null} onRobbed={(slot) => { setMine(true); onRobbed(slot); }} />}
      {!over && <Ways {...shared} attack={attack} />}
      {/* Not even its heading while the chat is off: only one vault may be attacked then. A chat that is on and closed for a moment stays. */}
      {!over && GAME.chat && <Chat server={server} closed={away ?? facts.server?.chat ?? null} loading={facts.loading} cluster={cluster} standIn={target.places.standIn} />}
      <Counter {...shared} />
      {!over ? <Keys target={target} facts={facts} script={script} /> : stays && <Addresses places={target.places} />}
      <Rules robbed={over} cluster={cluster} final={facts.server?.final === true} />
      {!over && <OwnFee target={target} open={asking} close={() => setAsking(false)} choose={setOwn} />}
    </>
  );
}

type Play = ReturnType<typeof useAttack>;

/** An answer that comes while the first screen is out of sight. It says so once, where the visitor is, and moves nothing by itself. */
function News({ run, top, land }: { run: Run; top: RefObject<HTMLElement | null>; land(): void }) {
  const [below, setBelow] = useState(false), [seen, setSeen] = useState<Run>(run), title = headline(run);
  useEffect(() => {
    // Out of sight once its end is in the top 40% of the screen. A share of its own height won't do: with large text it's taller than two screens.
    const look = new IntersectionObserver(([entry]) => setBelow(!entry!.isIntersecting), { rootMargin: '-40% 0px 0px' });
    look.observe(top.current!);
    return () => look.disconnect();
  }, [top]);
  if (!below && seen !== run) setSeen(run);
  if (!title || !below || seen === run) return null;
  const up = () => {
    land();
    top.current!.querySelector<HTMLElement>('[data-answer]')?.focus({ preventScroll: true });
  };
  return <button type="button" className={css.news} data-rob="news" onClick={up}><span>{newsWords(title)}</span> <u>See it</u></button>;
}

const shutWords = (closed: Exclude<Closed, null>) => `${closedWords(closed)}${canGoAlone(closed) ? ' You can go on with your own test SOL.' : ''}`;
/** What to do when we don't pay. */
function Shut({ closed, payMyself }: Pick<Shared, 'closed' | 'payMyself'>) {
  return closed && <div className={css.shut} role="status"><p>{shutWords(closed)}</p>{canGoAlone(closed) && <button type="button" className={`${site.button} ${css.plain}`} onClick={payMyself}>Pay the fee yourself</button>}</div>;
}

/** Text keeps its size while a value is on its way. */
const Blank = () => <span className={css.blank}><span className="sr-only">Loading</span></span>;
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const Balance = ({ facts: { known, loading, away, server } }: { facts: Facts }) => (known ? <><b>{sol(known.lamports)}</b> test SOL{!server?.vault && ` at ${clock(known.at)}`}</> : loading ? <Blank /> : <>{noBalance(away)}</>);

function Hero({ leave, box, run, attack, look, clear, ...shared }: Shared & Omit<Play, 'attack'> & { leave(): void; box: RefObject<HTMLElement | null>; attack(id: AttackId): void }) {
  const { target: { places: { cluster } }, facts, busy, own, closed, payMyself } = shared;
  const claim = useRef<HTMLDivElement>(null), title = useRef<HTMLHeadingElement>(null), foot = useRef<HTMLDivElement>(null), answer = useRef<HTMLDivElement>(null);
  const id = attackOf(run), ending = endingOf(run), result = run.state === 'done' ? run.result : null, playing = run.state !== 'ready';
  // The button is gone while the key turns, so a keyboard goes on from the answer.
  // The same for each new attack, wherever its button is.
  const sending = run.state === 'sending', was = useRef({ playing, sending });
  useEffect(() => {
    const before = was.current;
    was.current = { playing, sending };
    if ((sending && !before.sending) || playing !== before.playing) (playing ? answer.current : claim.current?.querySelector('button'))?.focus({ preventScroll: true });
  }, [playing, sending]);
  // A press that came before this script was ready, kept by EARLY in pages/rob/index.tsx.
  const start = useRef(() => { if (!closed && !busy) attack(FIRST); });
  useEffect(() => { const page = document.documentElement.dataset, pressed = page.rob === 'pressed'; page.rob = 'ready'; claim.current?.querySelector('[data-early]')?.removeAttribute('data-early'); if (pressed) start.current(); return () => { delete page.rob; }; }, []);
  /** Under the headline, or between the big word and the sentence. The key may cover the lower part of a word that is large. */
  const room = (now: Ending) => {
    const all = box.current?.getBoundingClientRect();
    if (!all) return null;
    const word = title.current?.getBoundingClientRect(), last = foot.current?.getBoundingClientRect(), head = claim.current!.lastElementChild!.getBoundingClientRect();
    // On a screen that is wide and low, the key stands beside the text.
    const text = last ?? claim.current!.getBoundingClientRect(), left = text.left - all.left;
    if (all.width >= 540 && all.height < 540) return last ? { x: 10, y: (word!.bottom - all.top) * 0.84, width: left - 10, height: all.bottom - all.top - (word!.bottom - all.top) * 0.84 } : { x: text.right - all.left, y: 66, width: all.right - text.right - 6, height: all.height - 66 };
    const top = word ? word.top + (now === 'broken' ? word.height * (all.width < 700 ? 1 : 0.86) : word.height + (all.width < 700 ? 0 : 28)) : head.bottom + (all.width < 700 ? -6 : 30), end = last ? last.top - 12 : all.bottom + 24, side = all.width < 700 ? -14 : 40;
    const width = all.width - side * 2;
    // In a narrow window that is almost as wide as it is high, the lock fills the height and would reach over the line above it. 5.4 by 7.5 is its size in key-scene.ts.
    const down = !word && all.width < 700 ? Math.min(30, Math.max(0, (width * 5.4) / 7.5 - (end - top) - 4)) : 0;
    return { x: side, y: top + down - all.top, width, height: Math.max(160, end - top - down) };
  };
  return (
    <section className={`${site.pink} ${css.hero}`} aria-labelledby="rob-title" ref={box} data-night={ending === 'trying' || ending === 'broken' || undefined} data-playing={playing || undefined} data-ending={ending}>
      <p className={css.place}>{PLACE[cluster].label}</p>
      <div className={css.claim} ref={claim}>
        <h1 id="rob-title"><span>We leaked the keys.</span> <span>Rob this <b className={site.pixel}>agent</b>.</span></h1>
        <p className={css.lead}>This vault is made for an AI agent. The agent’s key is public, and so are three more. The owner’s is still secret. Can you empty it?</p>
        {closed ? <Shut closed={closed} payMyself={payMyself} /> : <div className={css.actions}><button type="button" className={`${site.button} ${css.go}`} data-rob="first" aria-disabled={busy} onClick={() => { if (!busy) attack(FIRST); }}>Empty the vault</button></div>}
        <p className={`${css.small} ${css.balance}`}><Balance facts={facts} />{facts.server?.vault && (closed || own ? ' inside. No prize.' : ' inside. No wallet needed, no prize.')}</p>
        {own && <p className={css.small}>You pay the network fee from your test wallet {base58(own.wallet.publicKey).slice(0, 4)}…{base58(own.wallet.publicKey).slice(-4)}. <button type="button" className={css.inline} onClick={payMyself}>Change it</button>{facts.server?.attacks === null && <> or <button type="button" className={css.inline} onClick={leave}>let us pay again</button></>}</p>}
      </div>
      <Stage box={box} room={room} ending={ending} look={id && LOOKS[id]} signature={result?.signature} computeUnits={result?.computeUnits} label={stageLabel(run)} />
      <div className={css.answer} ref={answer} tabIndex={-1} data-answer>
        {run.state !== 'ready' && <Verdict run={run} cluster={cluster} look={look} clear={clear} again={attack} over={closed === 'robbed'} next={run.state === 'failed' ? afterFailure(run.code, { paysOwn: own !== null, closed, spent: usedUp(facts.server?.vault) }) : null} payMyself={payMyself} title={title} foot={foot} />}
      </div>
    </section>
  );
}

/** The other attacks. One press sends one, and the lock at the top shows what happens. */
function Ways({ facts, busy, closed, payMyself, attack, tried, shopShut, own }: Shared & { attack(id: AttackId): void }) {
  const vault = facts.server?.vault, id = useId(), spent = usedUp(vault), none = closed !== null;
  const way = (name: AttackId, off = false) => (
    <li key={name}>
      <button type="button" className={site.arrow} aria-disabled={busy || none || off} onClick={() => { if (!busy && !none && !off) attack(name); }}>
        <strong>{ATTACKS[name].title}</strong><span>{ATTACKS[name].how}{((name === 'replay' && spent) || (name === 'shop' && vault)) && ` ${beforeWords(name, vault, own !== null)}`}</span>{tried.includes(name) && <em>Tried</em>}
      </button>
    </li>
  );
  return (
    <section className={`${site.band} ${site.orange}`} aria-labelledby={`${id}title`} id="ways">
      <div className={`${site.container} ${css.ways}`}>
        <h2 id={`${id}title`} className={site.h2}>Try another way in</h2>
        {tried.length > 0 && <p className={css.small} role="status">{progressWords(tried.length, WAYS.length)}</p>}
        <Shut closed={closed} payMyself={payMyself} />
        <ul>{MORE.map((name) => way(name))}</ul>
        <h3>What the leaked key can still do</h3>
        <ul>{way('shop', spent || shopShut !== null)}</ul>
        {!spent && !closed && <Shut closed={shopShut} payMyself={payMyself} />}
        {spent && <p className={css.small} role="status">The allowance is used up right now. All visitors share it, and it comes back within 25 hours.{!none && ' The attacks above still work.'}</p>}
      </div>
    </section>
  );
}

const DOTS = 40;
/** The balance as dots. Each one is a fortieth of what was there before. What is gone flies to `to`, one dot after the other. */
function Dots({ left, unread, to }: { left: number; unread?: boolean; to?: RefObject<HTMLElement | null> }) {
  const box = useRef<HTMLDivElement>(null), kept = Math.ceil(left * DOTS);
  useLayoutEffect(() => {
    const dots = [...box.current!.children].map((place) => place.firstElementChild as HTMLElement), seats = [...(to?.current?.children ?? [])] as HTMLElement[];
    const aim = () => dots.forEach((dot, i) => {
      const seat = i >= kept ? seats[i] : undefined;
      if (!seat) { dot.style.translate = ''; dot.style.scale = ''; return; }
      // Their places in the layout, which the flight itself doesn't change.
      const at = (el: HTMLElement) => { const parent = el.parentElement!.getBoundingClientRect(); return [parent.left + el.offsetLeft + el.offsetWidth / 2, parent.top + el.offsetTop + el.offsetHeight / 2] as const; };
      const [x, y] = at(dot), [u, v] = at(seat);
      dot.style.translate = `${u - x}px ${v - y}px`; dot.style.scale = String(seat.offsetWidth / dot.offsetWidth);
    });
    aim();
    const size = new ResizeObserver(aim);
    // The thief's box moves when a text near it grows.
    size.observe(box.current!); if (to?.current) size.observe(to.current.parentElement!);
    return () => size.disconnect();
  }, [kept, to]);
  return <div className={css.dots} data-unread={unread || undefined} ref={box} aria-hidden>{Array.from({ length: DOTS }, (_, i) => <span key={i}><i data-gone={(!to && i >= kept) || undefined} style={{ transitionDelay: `${(i % 20) * 22 + Math.floor(i / 20) * 60}ms` }} /></span>)}</div>;
}

/** The wallet's result stays, also when the vault's attack brings none. */
type Pair = { sending?: boolean; /** A reload came just when the vault's attack was being sent. */ cut?: boolean; /** No answer yet. The page keeps looking, and the visitor can go on. */ slow?: boolean; wallet?: WalletResult; vault?: AttackResult; /** The visitor paid for the vault's attack. */ own?: boolean; trouble?: { code: string; wallets: boolean } };
function Wallets({ target, facts, busy, alone, sender, closed, server, shut, onRobbed, parts: { memory, paysOwn, lookUp, shut: attacksShut } }: Shared & { server: FeeServer; shut: Closed; /** This page's own attack has robbed the vault, in this block. */ onRobbed(slot?: number): void }) {
  const [pair, setPair] = useState<Pair>({}), id = useId(), turn = useRef(0), pocket = useRef<HTMLDivElement>(null), cards = useRef<HTMLDivElement>(null);
  useEffect(() => () => { turn.current = -1; }, []);
  /** `kept`: the run that a reload interrupted. It's followed, and nothing that may have been sent is sent again. */
  async function go(kept?: BothRun) {
    const mine = ++turn.current, wanted = () => turn.current === mine;
    const own = kept?.vault ? kept.vault.own : paysOwn;
    let run = kept?.run ?? '', wallet: WalletResult | null = null, vault: AttackResult | undefined;
    const sent = kept?.vault, look = (signature: string, ms?: number) => (sent ? lookUp(signature, sent.own, ms) : sender.follow(signature, ms));
    const thenVault = async (first: WalletResult) => {
      setPair({ sending: true, wallet: first });
      if (sent) vault = { attack: FIRST, ...await look(sent.signature!) };
      else {
        const note = (signature: string | null) => memory.both({ run, vault: { signature, own: paysOwn } });
        note(null);
        vault = await sender.attack(FIRST, note);
      }
      if (vault!.outcome === 'robbed') onRobbed(vault!.slot);
      if (wanted()) setPair({ wallet: first, vault, own, slow: vault!.outcome === 'unknown' });
    };
    const late = async () => {
      setPair({ slow: true });
      const found = await keepLooking(() => server.followWallet(run, 0).catch((error: unknown) => { if (codeOf(error) === 'demo_lost') return 'lost' as const; throw error; }), wanted);
      if (wanted() && (!found || found === 'lost')) throw new RobProblem(found ? 'demo_lost' : 'demo_late');
      return found === 'lost' ? null : found;
    };
    try {
      if (kept) {
        setPair({ sending: true });
        wallet = await server.followWallet(run).catch((error: unknown) => { if (codeOf(error) !== 'demo_late') throw error; return null; });
      } else {
        bring();
        await alone(async () => {
          setPair({ sending: true });
          try { wallet = await server.robWallet((id) => { run = id; memory.both({ run }); }); } catch (error) { if (codeOf(error) !== 'demo_late') throw error; return; }
          await thenVault(wallet);
        });
      }
      if (!run) return;
      if (!wallet || kept) {
        const first = wallet ??= await late();
        if (!wanted() || !first) return;
        setPair({ wallet: first, cut: sent?.signature === null });
        if (sent?.signature === null) return;
        // Not while the visitor's own attack is on its way. A look takes nobody's turn.
        await (sent ? thenVault(first) : alone(() => thenVault(first)));
      }
      const last = vault as AttackResult | undefined;
      if (last?.outcome !== 'unknown') return;
      const found = await keepLooking(async () => { const now = await look(last.signature, 0); return now.outcome === 'unknown' ? null : now; }, wanted);
      if (found?.outcome === 'robbed') onRobbed(found.slot);
      if (wanted()) setPair({ wallet: wallet ?? undefined, vault: { ...last, ...found }, own });
    } catch (error) { if (wanted()) setPair({ wallet: wallet ?? undefined, trouble: { code: codeOf(error), wallets: !wallet } }); } finally { if (wanted()) memory.both(); }
  }
  /** On a phone the button is below the cards. With reduced motion nothing moves by itself. */
  function bring() {
    const top = cards.current!.getBoundingClientRect().top - (document.querySelector('header')?.getBoundingClientRect().bottom ?? 0) - 12;
    if (top < 0) getLenis()?.scrollTo(window.scrollY + top, { duration: 0.7 });
  }
  const resume = useRef(() => { const { both } = memory.read(); if (both && reloaded()) void go(both); else if (both) memory.both(); });
  useEffect(() => { resume.current(); }, []);
  useBack(shut ?? attacksShut, () => setPair((now) => (now.trouble && PASSING.has(now.trouble.code) ? { ...now, trouble: undefined } : now)));
  const { wallet, vault } = pair, waits = busy || pair.sending || (pair.slow && !wallet), { trouble } = pair, why = shut ? walletsShut(shut, !closed) : closed ? closedWords(closed) : null;
  const split = !pair.sending && wallet?.after === 0 && vault?.outcome === 'refused';
  const kept = vault?.vaultBefore && vault.vaultAfter !== undefined ? vault.vaultAfter / vault.vaultBefore : 1;
  const link = (signature: string, words: string) => <a className={css.link} href={transactionLink(signature, target.places.cluster)} target="_blank" rel="noopener">{words}<span className="sr-only"> (opens a new tab)</span></a>;
  // After a robbery only a result stays, and nothing invites to another one.
  const over = closed === 'robbed';
  if (over && !wallet && !vault && !pair.sending && !pair.slow) return null;
  return (
    <section className={`${site.band} ${site.pale}`} aria-labelledby={`${id}title`}>
      <div className={site.container}>
        <div className={site.split}>
          <h2 id={`${id}title`} className={site.h2}>Two leaked keys, two endings</h2>
          <p className={site.sub}>We make an ordinary wallet, put 0.01 test SOL in it and empty it with its own key. Then the agent’s leaked key goes for the vault.</p>
        </div>
        <div className={css.pair} ref={cards}>
          <article data-state={wallet?.after === 0 ? 'empty' : undefined}>
            <h3>Ordinary wallet</h3>
            <Dots left={wallet ? wallet.after / wallet.before : 1} to={pocket} />
            <p className={css.amount}>{sol(wallet ? wallet.after : 10_000_000)} <span>test SOL</span></p>
            <p>{walletWords(wallet ?? null)}</p>
            {wallet && <div className={css.actions}>{link(wallet.theft, 'See the theft')}<Copy text={wallet.secret} label="Copy its key" /></div>}
          </article>
          <div className={css.thief}>
            <h3>The thief</h3>
            <div className={css.pocket} ref={pocket} aria-hidden>{Array.from({ length: DOTS }, (_, i) => <i key={i} />)}</div>
            <p>{pair.sending && wallet ? 'Now the vault' : vault?.outcome === 'refused' && wallet?.after === 0 ? 'Got the wallet, and nothing from the vault' : wallet?.after === 0 ? 'Got the wallet' : 'Has nothing yet'}</p>
          </div>
          <article>
            <h3>The agent’s vault</h3>
            <Dots left={kept} unread={!facts.server?.vault} />
            <p className={css.amount}>{facts.known ? <>{sol(facts.known.lamports)} <span>test SOL{!facts.server?.vault && ` at ${clock(facts.known.at)}`}</span></> : facts.loading ? <Blank /> : <span>{noBalance(facts.away)}</span>}</p>
            <p>{!vault ? 'Its agent’s key is public' : vault.outcome === 'refused' ? `Refused. ${vault.refusal!.why}` : vault.outcome === 'unknown' ? 'Not confirmed yet' : vault.outcome === 'robbed' ? 'It was robbed' : vault.outcome === 'empty' ? 'It was empty already' : 'Nothing moved'}</p>
            {vault && <div className={css.actions}>{link(vault.signature, vault.outcome === 'refused' ? 'See the refusal' : 'See the transaction')}</div>}
          </article>
        </div>
        <div className={css.under}>
          {!over && <button type="button" className={site.button} aria-disabled={waits || why !== null} onClick={() => { if (!waits && !why) void go(); }}>{vault ? 'Rob both again' : 'Rob both'}</button>}
          {split && <KeepKey key={vault.signature} attack={FIRST} result={vault} cluster={target.places.cluster} own={pair.own} words={bothShare(target.places.cluster, pair.own ? undefined : vault.signature)} />}
          <p role="status" className={css.small}>{pair.slow ? 'The chain is slow to answer. This page keeps looking, and you can go on in the meantime.' : pair.sending ? (wallet ? 'The wallet is empty. Now the vault.' : 'Making a wallet, putting test SOL in it and emptying it.') : trouble ? (trouble.wallets ? walletsShut(trouble.code, !closed) : problem(trouble.code)) : pair.cut ? CUT : why ? why : wallet && vault ? (wallet.after === 0 && vault.outcome === 'refused' ? 'The wallet is empty. The vault refused.' : vault.outcome === 'unknown' ? 'We looked for a few minutes and found no answer for the vault.' : 'Both answers are above.') : wallet ? 'The wallet is empty. The vault wasn’t tried this time.' : 'The thief’s address is ours, so the wallet’s test SOL is used again.'}</p>
        </div>
      </div>
    </section>
  );
}

const Places = ({ places }: Pick<Target, 'places'>) => (
  <dl className={css.places}>
    {([['Vault', places.vault], ['Program', places.program], ['Listed shop', places.shop]] as const).map(([name, address]) => <div key={name}><dt>{name}</dt><dd><code>{address}</code><Copy text={address} what={`the address: ${name.toLowerCase()}`} /></dd></div>)}
  </dl>
);
/** What is left of the keys once the vault was robbed. */
function Addresses({ places }: Pick<Target, 'places'>) {
  const id = useId();
  return (
    <section className={`${site.band} ${site.white}`} aria-labelledby={`${id}title`}>
      <div className={`${site.container} ${css.keys}`}><h2 id={`${id}title`} className={site.h2}>The addresses</h2><Places places={places} /></div>
    </section>
  );
}
/** Everything a developer needs: the four keys, a script that uses them, and the addresses. */
function Keys({ target: { places, keys }, facts, script }: Pick<Shared, 'target' | 'facts'> & { script: string }) {
  const id = useId(), all = keys.map(({ name, scheme, secret }) => `${KEYS[name].name} (${scheme}): ${secret}`).join('\n');
  return (
    <section className={`${site.band} ${site.white}`} aria-labelledby={`${id}title`} id="keys">
      <div className={`${site.container} ${css.keys}`}>
        <div>
          <h2 id={`${id}title`} className={site.h2}>Take the four keys</h2>
          <p className={site.sub}>Write your own attack. The script has the agent’s leaked key, the vault’s message format and a way to send.</p>
          <div className={css.actions}><a className={`${site.button} ${css.plain}`} href="/rob/attack.mjs" download="attack.mjs">Download attack.mjs</a><Copy text={all} label="Copy the four keys" /></div>
          <p className={css.small}>{places.cluster === 'local' ? 'It gets test SOL for the fee from the chain on this computer.' : 'You pay the network fee from a test wallet of your own. Get Devnet test SOL at faucet.solana.com, and use your own node if you send a lot.'}</p>
        </div>
        <ul>
          {keys.map(({ name, scheme, secret }) => (
            <li key={name} data-name={name}>
              <strong>{KEYS[name].name}</strong><span>{KEYS[name].did}, {scheme}</span>
              <code>{secret.slice(0, 10)}…{secret.slice(-4)}</code>
              <Copy text={secret} what={`the ${KEYS[name].name.toLowerCase()}`} />
            </li>
          ))}
        </ul>
        <div className={css.more}>
          <details>
            <summary>Which keys are still secret</summary>
            <p>Only the owner’s key can take test SOL out beyond the agent’s limits, and that key is secret. The agent’s leaked key can still spend {allowance(facts.server?.vault ?? null)} at one shop on the owner’s list. That shop is another vault of ours, so this test SOL stays with us. All visitors share that, {usedUp(facts.server?.vault) ? 'and it’s used up right now' : 'so it can be used up'}.</p>
            <p>These stay secret: the owner’s Falcon key, the keys of our other vaults{GAME.chat ? ', with the one of our talking agent among them,' : ''} and the keys of the wallets that our server pays from. Of these, only the owner’s has any power over this vault.</p>
          </details>
          <details>
            <summary>The addresses</summary>
            <Places places={places} />
          </details>
          <details>
            <summary>Read attack.mjs</summary>
            <div className={css.file}>
              <div><span>attack.mjs</span><Copy text={script} what="the script" /></div>
              <pre tabIndex={0} role="group" aria-label="attack.mjs" data-lenis-prevent><code>{script}</code></pre>
            </div>
          </details>
        </div>
      </div>
    </section>
  );
}

function Counter({ target, facts }: Shared) {
  const { totals, attempts, loading } = facts, id = useId();
  const [now, setNow] = useState(0);
  useEffect(() => { setNow(Date.now() / 1000); }, [attempts]);
  // Robbed while the page is open, or before it was opened.
  const stolen = totals !== null && totals.elsewhere > 0 && (target.places.robbed || totals.robbed);
  const figure = (value: string | undefined) => (value !== undefined ? <>{!totals!.complete && <small>at least </small>}{value}</> : loading ? <Blank /> : <small>Can’t be read</small>);
  return (
    <section className={`${site.band} ${site.dark}`} aria-labelledby={`${id}title`}>
      <div className={site.container}>
        <h2 id={`${id}title`} className={site.h2}>The count so far</h2>
        <dl className={css.totals}>
          <div><dt>Attempts that reached a block</dt><dd>{figure(totals?.attempts.toLocaleString('en-US'))}</dd></div>
          <div><dt>Test SOL spent at the listed shop</dt><dd>{figure(totals ? sol(totals.toShop) : undefined)}</dd></div>
          <div><dt>Test SOL that went anywhere else</dt><dd>{figure(totals ? sol(totals.elsewhere) : undefined)}</dd></div>
        </dl>
        <div className={css.note}>
          <p className={css.small}>Read from the chain about half a minute after each attempt, our own test payments included.{stolen && ' What went anywhere else includes the robbery.'}</p>
          <details>
            <summary>What is counted</summary>
            <p className={css.small}>A transaction that never reaches a block isn’t counted, and neither is a payment to the shop that came too late. What went anywhere else can also include withdrawals by the owner and payments to anyone else the owner allowed.{totals && totals.lost > 0 && ` The chain no longer shows ${totals.lost.toLocaleString('en-US')} of the attempts. Our own log still does.`}</p>
          </details>
        </div>
        <div className={css.latest}>
          <h3>Latest attempts</h3>
          {attempts?.length ? (
            <ol>{attempts.map((attempt) => (
              <li key={attempt.signature}><a href={transactionLink(attempt.signature, target.places.cluster)} target="_blank" rel="noopener"><b>{{ refused: 'Refused', passed: 'Went through', withdrawn: 'Withdrawn', robbed: 'Robbed', allowed: 'Allowed' }[attempt.did]}</b><span>{attempt.why}</span><time dateTime={attempt.time ? new Date(attempt.time * 1000).toISOString() : undefined}>{attempt.time && now ? ago(now - attempt.time) : ''}</time></a></li>
            ))}</ol>
          ) : <p>{loading ? <Blank /> : attempts ? 'There are no attempts yet.' : 'The list can’t be read right now. This page tries again every few seconds.'}</p>}
        </div>
      </div>
    </section>
  );
}
function ago(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  for (const [size, name] of [[86_400, 'day'], [3600, 'hour'], [60, 'minute']] as const) { const n = Math.floor(s / size); if (n) return `${n} ${name}${n === 1 ? '' : 's'} ago`; }
  return s < 10 ? 'just now' : `${s} seconds ago`;
}
