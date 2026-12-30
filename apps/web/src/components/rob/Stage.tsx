'use client';
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { Ground } from './ground';
import { BLANK, keyShape, type KeyShape } from './key-shape';
import { drawFlat, KeyScene, type Ending, type Frame, type Look } from './key-scene';
import css from './Rob.module.css';

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
type Props = {
  box: RefObject<HTMLElement | null>;
  /** The part of the first screen that is free for the key, measured from its top left corner. */
  room(ending: Ending): Frame | null;
  ending: Ending; look?: Look; signature?: string; computeUnits?: number; label: string; children?: ReactNode;
};

/**
 * The lock and the key, across the whole first screen. It shows what the chain said and nothing else: the key breaks only for a refusal.
 * The ground is the lowest layer, then `children`, then the key, so a word can stand behind it.
 */
export function Stage({ box, room, ending, look, signature, computeUnits, label, children }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null), under = useRef<HTMLCanvasElement>(null), scene = useRef<KeyScene | null>(null);
  const [flat, setFlat] = useState(false), latest = useRef({ room, ending });
  useLayoutEffect(() => { latest.current = { room, ending }; });
  const place = (jump?: boolean) => { const free = latest.current.room(latest.current.ending); if (free) scene.current?.place(free, jump); };
  useEffect(() => {
    const el = canvas.current!, made = new KeyScene(el, still);
    if (!made.works) { setFlat(true); return; }
    const ground = new Ground(under.current!);
    scene.current = made;
    if (ground.works) made.onLight = (light) => ground.draw(light);
    const size = new ResizeObserver(() => { const { offsetWidth: w, offsetHeight: h } = el; ground.resize(w, h); made.resize(w, h); place(true); });
    size.observe(el);
    // A sentence above the key can grow when our server closes.
    const words = new ResizeObserver(() => place());
    for (const part of box.current!.children) words.observe(part);
    const seen = new IntersectionObserver(([entry]) => made.watch(entry!.isIntersecting));
    seen.observe(el);
    // The fonts decide how much room the words take.
    let live = true;
    void document.fonts.ready.then(() => { if (live) place(true); });
    const lost = (event: Event) => { event.preventDefault(); setFlat(true); };
    el.addEventListener('webglcontextlost', lost);
    return () => { live = false; size.disconnect(); words.disconnect(); seen.disconnect(); el.removeEventListener('webglcontextlost', lost); made.destroy(); scene.current = null; };
  }, [box]);
  const [shape, setShape] = useState<KeyShape>(BLANK);
  useEffect(() => {
    let live = true;
    const show = (cut?: KeyShape) => { scene.current?.show(ending, look, cut); place(); };
    if (signature && (ending === 'broken' || ending === 'opened')) void keyShape(signature, computeUnits).then((cut) => { if (live) { setShape(cut); show(cut); } });
    else show();
    return () => { live = false; };
  }, [ending, look, signature, computeUnits]);

  // A drag turns the whole thing a little, to look at the break from another side.
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const down = (event: PointerEvent) => { const s = scene.current; if (!s) return; drag.current = { x: event.clientX, y: event.clientY, ...s.view }; event.currentTarget.setPointerCapture(event.pointerId); };
  const go = (event: PointerEvent) => {
    const s = scene.current, from = drag.current;
    if (!s || !from) return;
    const near = (v: number, most: number) => Math.max(-most, Math.min(most, v));
    s.view = { yaw: near(from.yaw + (event.clientX - from.x) / 260, 0.6), pitch: near(from.pitch + (event.clientY - from.y) / 300, 0.3) };
    s.draw();
  };
  const up = () => { drag.current = null; };
  return (
    <>
      <canvas ref={under} className={css.ground} aria-hidden hidden={flat} />
      {children}
      <div className={css.scene} role="img" aria-label={label}>
        {flat ? <Flat shape={shape} broken={ending === 'broken'} look={look} at={() => room(ending)} box={box} /> : <canvas ref={canvas} aria-hidden onPointerDown={down} onPointerMove={go} onPointerUp={up} onPointerCancel={up} />}
      </div>
    </>
  );
}

function Flat({ shape, broken, look, at, box }: { shape: KeyShape; broken: boolean; look?: Look; at(): Frame | null; box: RefObject<HTMLElement | null> }) {
  const canvas = useRef<HTMLCanvasElement>(null), latest = useRef(at);
  useLayoutEffect(() => { latest.current = at; });
  useEffect(() => {
    const draw = () => {
      const el = canvas.current, free = latest.current();
      if (!el || !free) return;
      Object.assign(el.style, { position: 'absolute', left: `${free.x}px`, top: `${free.y}px`, width: `${free.width}px`, height: `${free.height}px` });
      el.width = free.width * 2; el.height = free.height * 2;
      drawFlat(el.getContext('2d')!, el.width, el.height, shape, broken, look);
    };
    const size = new ResizeObserver(draw);
    size.observe(box.current!); draw();
    return () => size.disconnect();
  }, [shape, broken, look, box]);
  return <canvas ref={canvas} aria-hidden />;
}
