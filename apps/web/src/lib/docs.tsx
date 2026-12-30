import { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Block, Card, Cards, Endpoint, Field, Fields, H2, H3, Live, Note, Step, Steps, Tab, Table, Tabs, type BlockProps, type EndpointProps, type FieldProps, type NoteProps, type TabProps } from '@/components/docs/kit';
import { langOf } from '@/components/docs/highlight';
import { site } from '@/config/site';

type Props = Record<string, unknown> & { children?: ReactNode };
const props = (e: ReactElement) => e.props as Props;
const kids = (node: ReactNode) => Children.toArray(node);

export type Heading = { id: string; text: string; level: 2 | 3 };
/** The headings of a page, for its contents list. */
export function headings(node: ReactNode): Heading[] {
  return kids(node).flatMap((e): Heading[] => {
    if (!isValidElement(e)) return [];
    const p = props(e);
    if (e.type === H2 || e.type === H3) return [{ id: p.id as string, text: p.children as string, level: e.type === H2 ? 2 : 3 }];
    if (e.type === Endpoint) return [{ id: p.id as string, text: p.title as string, level: 2 }];
    return headings(p.children);
  });
}

const inline = (node: ReactNode): string => kids(node).map((e): string => {
  if (typeof e === 'string' || typeof e === 'number') return String(e);
  if (!isValidElement(e)) return '';
  const p = props(e), text = inline(p.children);
  if (e.type === 'code') return `\`${text}\``;
  if (e.type === 'strong' || e.type === 'b') return `**${text}**`;
  if (e.type === 'em') return `*${text}*`;
  if (e.type === 'br') return '\n';
  if (e.type === 'a') { const href = String(p.href); return `[${text}](${href.startsWith('/') ? site.url + href : href})`; }
  return text;
}).join('');

const fence = ({ code, title, lang }: BlockProps) => { const l = lang ?? (title ? langOf(title) : 'text'); return `${title ? `**${title}**\n\n` : ''}\`\`\`${l === 'text' ? '' : l}\n${code}\n\`\`\``; };
const indent = (text: string, by: string) => text.split('\n').map((line, i) => (i && line ? by + line : line)).join('\n');
const isBlock = (e: ReactNode) => isValidElement(e) && (typeof e.type !== 'string' || /^(p|ul|ol|div|h\d|table|dl)$/.test(e.type)) && e.type !== Fragment;

/** A page as Markdown, for people who paste it into an assistant and for agents that read it directly. */
export function markdown(node: ReactNode): string {
  const out: string[] = []; let run: ReactNode[] = [];
  const flush = () => { const text = inline(run).trim(); if (text) out.push(text); run = []; };
  for (const e of kids(node)) {
    if (!isValidElement(e)) { run.push(e); continue; }
    const p = props(e);
    if (e.type === Fragment) { if (kids(p.children).some(isBlock)) { flush(); out.push(markdown(p.children)); } else run.push(e); continue; }
    if (!isBlock(e)) { run.push(e); continue; }
    flush();
    if (e.type === Live) continue;
    if (e.type === H2) out.push(`## ${p.children as string}`);
    else if (e.type === H3) out.push(`### ${p.children as string}`);
    else if (e.type === Block) out.push(fence(p as unknown as BlockProps));
    else if (e.type === Tab) { const t = p as unknown as TabProps; out.push(`#### ${t.name}`); if (t.code !== undefined) out.push(fence({ code: t.code, title: t.title, lang: t.lang })); out.push(markdown(t.children)); }
    else if (e.type === Note) { const n = p as unknown as NoteProps; out.push(`> **${n.title}** ${markdown(n.children).replaceAll('\n', '\n> ')}`); }
    else if (e.type === Steps) out.push(...kids(p.children).filter(isValidElement).map((s, i) => `### ${i + 1}. ${props(s).title as string}\n\n${markdown(props(s).children)}`));
    else if (e.type === Fields) out.push(`${p.title ? `**${p.title as string}**\n\n` : ''}${kids(p.children).flatMap((f) => (isValidElement(f) && f.type === Fragment ? kids(props(f).children) : [f])).filter(isValidElement).map((f) => { const q = f.props as FieldProps; const about = [q.type, q.required && 'required'].filter(Boolean).join(', '); return `- \`${q.name}\`${about ? ` (${about})` : ''}: ${indent(markdown(q.children), '  ')}`; }).join('\n')}`);
    else if (e.type === Cards) out.push(kids(p.children).filter(isValidElement).map((c) => { const q = props(c); return `- [${q.title as string}](${String(q.href).startsWith('/') ? site.url : ''}${q.href as string}): ${inline(q.children)}`; }).join('\n'));
    else if (e.type === Table) { const { head, rows } = p as unknown as { head: string[]; rows: ReactNode[][] }; const row = (cells: string[]) => `| ${cells.map((c) => c.replaceAll('|', '\\|').replaceAll('\n', ' ')).join(' | ')} |`; out.push([row(head), row(head.map(() => '---')), ...rows.map((r) => row(r.map(inline)))].join('\n')); }
    else if (e.type === Endpoint) { const q = p as unknown as EndpointProps; out.push(`## ${q.title}`, `\`${q.method} ${q.path}\``, markdown(q.children), markdown(q.aside)); }
    else if (e.type === 'ul' || e.type === 'ol') out.push(kids(p.children).filter(isValidElement).map((li, i) => `${e.type === 'ol' ? `${i + 1}.` : '-'} ${indent(markdown(props(li).children), '  ')}`).join('\n'));
    else if (e.type === 'p') out.push(inline(p.children).trim());
    else if (typeof e.type === 'string' || e.type === Tabs || e.type === Card || e.type === Step || e.type === Field) out.push(markdown(p.children));
  }
  flush();
  return out.filter(Boolean).join('\n\n');
}

export type SearchEntry = { page: string; group: string; href: string; heading: string; text: string };
/** One entry for the start of a page and one for each heading. Code is left in, so a function's name finds the page that uses it. */
export function searchEntries(meta: { slug: string; title: string; description: string; group: string }, node: ReactNode): SearchEntry[] {
  const list = headings(node), base = `/docs/${meta.slug}`; let at = -1;
  const entries: SearchEntry[] = [{ page: meta.title, group: meta.group, href: base, heading: '', text: meta.description }];
  for (const line of markdown(node).replace(/```\w*|```/g, '').split('\n')) {
    const next = list[at + 1];
    if (next && line === `${'#'.repeat(next.level)} ${next.text}`) { at += 1; entries.push({ page: meta.title, group: meta.group, href: `${base}#${next.id}`, heading: next.text, text: '' }); continue; }
    if (/^\|(?: --- \|)+$/.test(line)) continue;
    const last = entries.at(-1)!; const text = line.replace(/\]\([^)]*\)|[*#>`[\]|]/g, '').trim(); if (text) last.text += ` ${text}`;
  }
  return entries.map((e) => ({ ...e, text: e.text.replace(/\s+/g, ' ').trim().slice(0, 1200) }));
}

/** Whether a page has steps or facts that depend on Solana's temporary test network. */
export const usesTestNetwork = (content: ReactNode) => /test network|test SOL/i.test(markdown(content));
