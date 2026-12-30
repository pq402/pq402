'use client';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import type { Dissection, Part, Rect, Region } from '@/lib/inspect-dissect';
import { Copy } from '../Code';
import type { InspectorLib } from './InspectorTool';
import css from '../page.module.css';
import tool from './InspectorTool.module.css';
import { ByNetwork } from '../site/ByNetwork';

const COLUMNS = 128;
const n = (value: number) => value.toLocaleString('en-US');
const range = ({ offset, length }: { offset: number; length: number }) => (length === 1 ? n(offset) : `${n(offset)} to ${n(offset + length - 1)}`);

/** A phone has room for 8 bytes a line. */
const NARROW = '(max-width: 520px)';
const watch = (changed: () => void) => { const query = matchMedia(NARROW); query.addEventListener('change', changed); return () => query.removeEventListener('change', changed); };
const useNarrow = () => useSyncExternalStore(watch, () => matchMedia(NARROW).matches, () => false);

/** How a range is drawn. Pattern and tone tell regions apart as well as color, and the big ones carry a label. */
const look = (region: Region, part?: Part) => region.kind !== 'signer' ? region.kind : `${region.parts.indexOf(part!) === region.parts.length - 1 ? 'signature' : 'key'}${Number(region.key.slice(-1)) % 2 ? '-b' : ''}`;

type Block = { region: Region; part?: Part; offset: number; length: number };

export function InspectorMap({ lib, found }: { lib: InspectorLib; found: Dissection }) {
  const id = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [regionKey, setRegionKey] = useState('frame');
  const [partKey, setPartKey] = useState('');
  const [hover, setHover] = useState<number | null>(null);
  const perLine = useNarrow() ? 8 : 16;
  const { wire, regions, inspection: { limit, total } } = found;
  const rows = limit / COLUMNS;
  const region = regions.find((r) => r.key === regionKey);
  const part = region?.parts.find((p) => p.key === partKey);
  const chosen = part ?? region ?? { name: 'Whole transaction', offset: 0, length: total, meaning: 'The full transaction. Choose a region to see what it holds.' };
  // Signers are drawn field by field. Everything else is one block.
  const blocks = (r: Region): Block[] => (r.kind === 'signer' ? r.parts.map((p) => ({ region: r, part: p, offset: p.offset, length: p.length })) : [{ region: r, offset: r.offset, length: r.length }]);
  const drawn = regions.flatMap(blocks);
  const lit: Block[] = !region ? [] : part ? [{ region, part, offset: part.offset, length: part.length }] : blocks(region);

  // One pixel for each byte: the higher its value, the lighter it is.
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    const image = context.createImageData(COLUMNS, rows);
    image.data.fill(255);
    for (let i = 0; i < limit; i += 1) image.data[i * 4 + 3] = (wire[i] ?? 0) * 0.4;
    context.putImageData(image, 0, 0);
  }, [wire, limit, rows]);

  const byteAt = (e: MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const cell = (at: number, size: number, count: number) => Math.min(count - 1, Math.max(0, Math.floor((at / size) * count)));
    return cell(e.clientY - box.top, box.height, rows) * COLUMNS + cell(e.clientX - box.left, box.width, COLUMNS);
  };
  const choose = (key: string, field = '') => { setRegionKey(key); setPartKey(field); };
  const at = hover === null ? null : lib.locate(found, hover);
  const place = (r: Rect) => ({ left: `${(r.x / COLUMNS) * 100}%`, top: `${(r.y / rows) * 100}%`, width: `${(r.width / COLUMNS) * 100}%`, height: `${(r.height / rows) * 100}%` });
  const headroom = region?.kind === 'headroom';

  return (
    <section className={tool.map} aria-label="Byte map">
      <div className={tool.frame}>
        <div className={tool.axis} aria-hidden>{[0, 0.25, 0.5, 0.75].map((share) => <span key={share} style={{ top: `${share * 100}%` }}>{n(share * limit)}</span>)}</div>
        <div className={tool.plot} data-picked={region ? '' : undefined} role="img" aria-label={`To scale, ${n(limit)} bytes: ${regions.map((r) => `${r.name}, ${n(r.length)}`).join('; ')}. Pick a region below to read it.`}
          onClick={(e) => { const hit = lib.locate(found, byteAt(e)); if (hit) choose(hit.region.key, hit.part?.key); }}
          onMouseMove={(e) => setHover(byteAt(e))} onMouseLeave={() => setHover(null)}>
          {drawn.map(({ region: r, part: p, offset, length }) => lib.byteRects(offset, length, COLUMNS).map((rect, i) => <i key={`${offset}-${i}`} data-look={look(r, p)} style={place(rect)} />))}
          {lit.map(({ region: r, part: p, offset, length }) => lib.byteRects(offset, length, COLUMNS).map((rect, i) => <i key={`on-${offset}-${i}`} data-look={look(r, p)} data-on data-small={chosen.length < COLUMNS || undefined} style={place(rect)} />))}
          <canvas ref={canvas} width={COLUMNS} height={rows} aria-hidden />
          {drawn.filter(({ length }) => length >= COLUMNS * 4).map(({ region: r, part: p, offset, length }) => (
            <span key={offset} className={tool.tag} style={{ top: `${(Math.ceil(offset / COLUMNS) / rows) * 100}%` }}>{p?.name ?? r.name} <b>{n(length)}</b></span>
          ))}
        </div>
      </div>
      <p className={css.note} aria-hidden>{at ? <>Byte {n(hover!)}: {hover! < total ? <code>0x{wire[hover!]!.toString(16).padStart(2, '0')}</code> : 'not used'} · {at.part?.name ?? at.region.name}</> : `${COLUMNS} bytes in each row. The lighter a cell, the higher its byte.`}</p>

      <fieldset className={`${css.choices} ${tool.regions}`}>
        <legend>Regions, in order</legend>
        {[{ key: 'frame', name: 'Whole transaction', length: total, kind: 'frame' }, ...regions].map((r) => (
          <label key={r.key}>
            <input type="radio" name={id} checked={regionKey === r.key} onChange={() => choose(r.key)} />
            <span>{r.kind !== 'frame' && <i aria-hidden data-look={look(r as Region)} />}{r.name} <b>{n(r.length)} B</b></span>
          </label>
        ))}
      </fieldset>

      <div className={tool.detail}>
        <div className={tool.about}>
          {region && region.parts.length > 1 && (
            <div className={css.field}>
              <label htmlFor={`${id}-part`}>Field in this region</label>
              <select id={`${id}-part`} className={tool.select} value={part?.key ?? ''} onChange={(e) => setPartKey(e.target.value)}>
                <option value="">All {region.parts.length} fields</option>
                {region.parts.map((p) => <option key={p.key} value={p.key}>{p.name}, {n(p.length)} B</option>)}
              </select>
            </div>
          )}
          <div aria-live="polite" className={tool.facts}>
            <h3>{chosen.name}</h3>
            <p>{headroom ? 'Offsets' : chosen.length === 1 ? 'Byte' : 'Bytes'} {range(chosen)}<br />{n(chosen.length)} byte{chosen.length === 1 ? '' : 's'}</p>
            <p>{chosen.meaning}</p>
          </div>
          {part && <p className={tool.value}><span>Decoded</span> <code>{part.value}</code></p>}
        </div>
        {headroom ? <p className={tool.none}>This space is unused.</p> : (
          <div className={css.code}>
            <div className={css.codeHead}><span>Hex, after each line’s offset</span><Copy text={lib.hexLines(wire, chosen.offset, chosen.length, total).slice(6)} what={`the hex of ${chosen.name}`} /></div>
            {/* One text node, however long. A new key starts it at the top again. */}
            <pre key={`${chosen.offset}-${chosen.length}`} className={tool.hex} tabIndex={0} aria-label={`Hex of ${chosen.name}`} data-lenis-prevent>{lib.hexLines(wire, chosen.offset, chosen.length, perLine)}</pre>
          </div>
        )}
      </div>
    </section>
  );
}

/** Shown until there are bytes to draw, so it has no numbers. */
export function EmptyMap({ busy }: { busy: boolean }) {
  return (
    <div className={tool.empty}>
      <h2 className="title">{busy ? 'Loading the transaction' : 'Open a transaction'}</h2>
      {!busy && <p><ByNetwork up="Choose a recent payment, or paste a transaction ID or its bytes." ended="Paste a transaction’s bytes." /> The inspector draws every field to scale and verifies the signatures.</p>}
    </div>
  );
}
