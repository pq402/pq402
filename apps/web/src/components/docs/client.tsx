'use client';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { docGroups, docHref, oldDocAnchors } from '@/content/docs/nav';
import { copyText } from '@/lib/clipboard';
import type { Heading, SearchEntry } from '@/lib/docs';
import { getLenis } from '@/lib/scroll';
import css from './docs.module.css';

const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 16 16" aria-hidden className={css.glyph}><path d={d} /></svg>;
const CLOSE = 'M3.5 3.5l9 9M12.5 3.5l-9 9', SEARCH = 'M7 12.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11ZM11 11l3.5 3.5', COPY = 'M5.5 5.5v-3h8v8h-3M2.5 5.5h8v8h-8Z', TICK = 'm3 8.5 3.5 3.5L13 4.5';

function useCopy() {
  const [done, setDone] = useState(false); const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async (text: string) => { if (!(await copyText(text))) return; setDone(true); clearTimeout(timer.current); timer.current = setTimeout(() => setDone(false), 1800); };
  return [done, copy] as const;
}
export function CopyCode({ text, what }: { text: string; what: string }) {
  const [done, copy] = useCopy();
  return <button type="button" className={css.copy} onClick={() => void copy(text)} aria-label={done ? 'Copied' : `Copy ${what}`}><Icon d={done ? TICK : COPY} /><span aria-live="polite">{done ? 'Copied' : 'Copy'}</span></button>;
}
export function CopyPage({ slug }: { slug: string }) {
  const [done, copy] = useCopy(); const [failed, setFailed] = useState(false);
  const run = async () => { try { const r = await fetch(`${docHref(slug)}.md`); if (!r.ok) throw new Error(); await copy(await r.text()); setFailed(false); } catch { setFailed(true); } };
  return (
    <p className={css.pageActions}>
      <button type="button" onClick={() => void run()}><Icon d={done ? TICK : COPY} /><span aria-live="polite">{done ? 'Copied' : failed ? 'Couldn’t copy' : 'Copy page'}</span></button>
      <a href={`${docHref(slug)}.md`} target="_blank" rel="noopener noreferrer">View as Markdown</a>
    </p>
  );
}

const KEY = 'pq402-docs-tab:', EVENT = 'pq402-docs-tab';
const read = (key: string) => { try { return localStorage.getItem(KEY + key); } catch { return null; } };
const listen = (run: () => void) => { window.addEventListener(EVENT, run); window.addEventListener('storage', run); return () => { window.removeEventListener(EVENT, run); window.removeEventListener('storage', run); }; };
export function TabSet({ label, sync, names, children }: { label: string; sync?: string; names: string[]; children: ReactNode[] }) {
  const id = useId(), list = useRef<HTMLDivElement>(null); const [own, setOwn] = useState(names[0]!);
  const saved = useSyncExternalStore(listen, () => (sync ? read(sync) : null), () => null);
  const active = Math.max(0, names.indexOf((sync && saved) || own));
  const choose = (name: string) => {
    // Other sets above this one may change height too, so the tab stays where it was on screen.
    const before = list.current?.getBoundingClientRect().top ?? 0; setOwn(name);
    if (sync) { try { localStorage.setItem(KEY + sync, name); } catch { /* Private windows can refuse. The choice then lasts for this set only. */ } window.dispatchEvent(new Event(EVENT)); }
    requestAnimationFrame(() => { const moved = (list.current?.getBoundingClientRect().top ?? 0) - before; if (Math.abs(moved) > 1) { window.scrollBy({ top: moved, behavior: 'instant' }); getLenis()?.resize(); } });
  };
  const move = (event: KeyboardEvent) => {
    const last = names.length - 1, next = { ArrowRight: active === last ? 0 : active + 1, ArrowLeft: active === 0 ? last : active - 1, Home: 0, End: last }[event.key];
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault(); choose(names[next]!); list.current?.querySelectorAll('button')[next]?.focus();
  };
  return (
    <div className={css.tabs}>
      <div ref={list} role="tablist" aria-label={label} onKeyDown={move}>{names.map((name, i) => <button key={name} id={`${id}t${i}`} type="button" role="tab" aria-selected={i === active} aria-controls={`${id}p${i}`} tabIndex={i === active ? 0 : -1} onClick={() => choose(name)}>{name}</button>)}</div>
      {children.map((panel, i) => <div key={names[i]} id={`${id}p${i}`} role="tabpanel" aria-labelledby={`${id}t${i}`} hidden={i !== active}>{panel}</div>)}
    </div>
  );
}

function NavList() {
  const path = usePathname();
  return (
    <>
      <a href="/docs" className={css.navHome} aria-current={path === '/docs' ? 'page' : undefined}>Overview</a>
      {docGroups.map((g, i) => (
        <section key={g.title}><p id={`docs-nav-${i}`}>{g.title}</p><ul aria-labelledby={`docs-nav-${i}`}>{g.pages.map((p) => <li key={p.slug}><a href={docHref(p.slug)} aria-current={path === docHref(p.slug) ? 'page' : undefined}>{p.title}</a></li>)}</ul></section>
      ))}
    </>
  );
}
/** The list of pages: a column that stays in view on wide screens, and a panel that opens in place on small ones. */
export function Sidebar() {
  const [open, setOpen] = useState(false); const nav = useRef<HTMLElement>(null), button = useRef<HTMLButtonElement>(null);
  useEffect(() => { const here = nav.current?.querySelector<HTMLElement>('[aria-current]'), box = nav.current; if (here && box && here.offsetTop > box.clientHeight - 80) box.scrollTop = here.offsetTop - box.clientHeight / 2; }, []);
  return (
    <div className={css.sidebar} data-open={open || undefined} onKeyDown={(e) => { if (e.key === 'Escape' && open) { setOpen(false); button.current?.focus(); } }}>
      <div className={css.sideTop}>
        <button ref={button} type="button" className={css.menuButton} aria-expanded={open} aria-controls="docs-nav" onClick={() => setOpen(!open)}><Icon d={open ? CLOSE : 'M2 4.5h12M2 8h12M2 11.5h12'} />Menu</button>
        <SearchButton />
      </div>
      <nav ref={nav} id="docs-nav" aria-label="Documentation" data-lenis-prevent><NavList /></nav>
    </div>
  );
}

export function Toc({ items }: { items: Heading[] }) {
  const [active, setActive] = useState(items[0]?.id); const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    let frame = 0;
    const find = () => { frame = 0; let now = items[0]?.id; for (const { id } of items) { const el = document.getElementById(id); if (el && el.getBoundingClientRect().top < 150) now = id; } if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) now = items.at(-1)?.id; setActive(now); };
    const queue = () => { frame ||= requestAnimationFrame(find); };
    find(); window.addEventListener('scroll', queue, { passive: true }); window.addEventListener('resize', queue);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('scroll', queue); window.removeEventListener('resize', queue); };
  }, [items]);
  // A list taller than the window follows the section being read.
  useEffect(() => { const here = list.current?.querySelector<HTMLElement>('[aria-current]'), box = list.current?.parentElement; if (here && box && (here.offsetTop < box.scrollTop + 30 || here.offsetTop + here.offsetHeight > box.scrollTop + box.clientHeight - 30)) box.scrollTop = here.offsetTop - box.clientHeight / 2; }, [active]);
  return <ul ref={list}>{items.map((h) => <li key={h.id} data-level={h.level}><a href={`#${h.id}`} aria-current={h.id === active ? 'location' : undefined}>{h.text}</a></li>)}</ul>;
}

const never = () => () => {};
/** Opens the search dialog. Every button on the page uses the same one. */
export function SearchButton({ large }: { large?: boolean }) {
  const keys = useSyncExternalStore(never, () => (/Mac|iP/.test(navigator.platform) ? '⌘K' : 'Ctrl K'), () => '⌘K');
  return <button type="button" className={css.searchButton} data-large={large || undefined} aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K /" onClick={() => window.dispatchEvent(new Event('pq402-docs-search'))}><Icon d={SEARCH} /><span>Search the docs</span><kbd aria-hidden>{keys}</kbd></button>;
}
const words = (text: string) => text.toLowerCase().split(/[^a-z0-9_@/.-]+/).filter(Boolean);
/** Every word has to match somewhere. A page's title counts most, then a heading, then the text. */
export function rank(entries: SearchEntry[], query: string, limit = 12) {
  const terms = words(query); if (!terms.length) return [];
  return entries.map((entry) => {
    const page = entry.page.toLowerCase(), heading = entry.heading.toLowerCase(), text = entry.text.toLowerCase(); let score = 0;
    for (const t of terms) { const s = (heading ? 0 : page.startsWith(t) ? 14 : page.includes(t) ? 9 : 0) + (heading.startsWith(t) ? 10 : heading.includes(t) ? 7 : 0) + (text.includes(t) ? 2 : 0) + (heading && page.includes(t) ? 1 : 0); if (!s) return { entry, score: 0 }; score += s; }
    return { entry, score };
  }).filter((r) => r.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map((r) => r.entry);
}
function excerpt(text: string, query: string) {
  const at = words(query).map((t) => text.toLowerCase().indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0, start = at < 50 ? 0 : text.lastIndexOf(' ', at - 30) + 1;
  return `${start ? '…' : ''}${text.slice(start, start + 130)}${text.length > start + 130 ? '…' : ''}`;
}
const popular = ['quickstart', 'checkout', 'paywalls', 'agents', 'mcp', 'api', 'errors'];
export function Search() {
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null), list = useRef<HTMLUListElement>(null), id = useId();
  const [entries, setEntries] = useState<SearchEntry[] | 'failed' | null>(null), [query, setQuery] = useState(''), [at, setAt] = useState(0);
  const open = useCallback(() => {
    if (dialog.current?.open) return; dialog.current?.showModal(); getLenis()?.stop(); input.current?.select();
    setEntries((old) => { if (Array.isArray(old)) return old; fetch('/docs/search.json').then((r) => (r.ok ? r.json() : Promise.reject(new Error()))).then((x: SearchEntry[]) => setEntries(x), () => setEntries('failed')); return null; });
  }, []);
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => { const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)); if ((e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey)) { e.preventDefault(); open(); } };
    window.addEventListener('keydown', key); window.addEventListener('pq402-docs-search', open);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('pq402-docs-search', open); };
  }, [open]);
  const results = useMemo((): SearchEntry[] => {
    if (query.trim()) return Array.isArray(entries) ? rank(entries, query) : [];
    return docGroups.flatMap((g) => g.pages.filter((p) => popular.includes(p.slug)).map((p) => ({ page: p.title, group: g.title, href: docHref(p.slug), heading: '', text: p.description })));
  }, [entries, query]);
  const move = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!results.length) return; const next = (at + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length; setAt(next); list.current?.children[next]?.scrollIntoView({ block: 'nearest' }); }
    if (e.key === 'Enter') { e.preventDefault(); list.current?.children[at]?.querySelector('a')?.click(); }
  };
  return (
    <dialog ref={dialog} className={css.search} aria-label="Search the documentation" onClose={() => getLenis()?.start()} onClick={(e) => { if (e.target === e.currentTarget) dialog.current?.close(); }} data-lenis-prevent>
      <div>
        <label><Icon d={SEARCH} /><input ref={input} type="text" role="combobox" aria-expanded aria-controls={`${id}l`} aria-activedescendant={results.length ? `${id}${at}` : undefined} aria-label="Search the documentation" placeholder="Search the docs" autoComplete="off" spellCheck={false} value={query} onChange={(e) => { setQuery(e.target.value); setAt(0); }} onKeyDown={move} /><button type="button" onClick={() => dialog.current?.close()} aria-label="Close search"><Icon d={CLOSE} /><kbd aria-hidden>Esc</kbd></button></label>
        <ul ref={list} id={`${id}l`} role="listbox" aria-label="Results">
          {results.map((r, i) => <li key={r.href} id={`${id}${i}`} role="option" aria-selected={i === at} onMouseMove={() => i !== at && setAt(i)}><a href={r.href} tabIndex={-1} onClick={() => { getLenis()?.start(); dialog.current?.close(); }}><small>{r.heading ? r.page : r.group}</small><strong>{r.heading || r.page}</strong><span>{excerpt(r.text, query)}</span></a></li>)}
        </ul>
        <p role="status">{query.trim() && !results.length ? (entries === 'failed' ? 'Search couldn’t load. Close this and try again.' : entries === null ? 'Loading' : `Nothing found for “${query.trim()}”. Try a function name or an error code.`) : ''}</p>
      </div>
    </dialog>
  );
}

/** Sends a link to a section of the old one-page documentation to the page that has it now. Mounted on /docs only. */
export function OldDocAnchors() {
  useEffect(() => {
    const forward = () => { const { hash } = window.location; const to = Object.hasOwn(oldDocAnchors, hash) ? oldDocAnchors[hash] : undefined; if (to) window.location.replace(docHref(to)); };
    forward(); window.addEventListener('hashchange', forward); return () => window.removeEventListener('hashchange', forward);
  }, []);
  return null;
}
