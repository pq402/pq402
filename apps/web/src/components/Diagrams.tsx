'use client';
import { useEffect, useRef } from 'react';
import { useReducedMotion } from '@/lib/media';
import css from './Diagrams.module.css';

/**
 * One drawing language for every diagram: charcoal hairlines, matte plates, one orange element that carries the point.
 * Sizes are to scale wherever a number is shown.
 */
const f = (v: number) => Number(v.toFixed(1));
const WIDE = '0 0 480 280';
const Svg = ({ label, children, box = '0 0 360 280' }: { label: string; children: React.ReactNode; box?: string }) => (
  <div className={css.frame}><svg className={`${css.svg} ${box === WIDE ? css.large : ''}`} viewBox={box} role="img" aria-label={label}>{children}</svg></div>
);

/** 1,312 cells, one per byte of an ML-DSA-44 public key, hashed to 32. Point at it for a different key. */
export function KeyDiagram() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const shuffle = useRef<() => void>(undefined);
  const reduced = useReducedMotion();
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const key = new Uint8Array(1312), address = new Uint8Array(32);
    const fill = () => { crypto.getRandomValues(key); crypto.getRandomValues(address); };
    const draw = () => {
      const scale = (el.clientWidth / 360) * Math.min(window.devicePixelRatio || 1, 3);
      if (!scale) return;
      el.width = Math.round(360 * scale); el.height = Math.round(280 * scale);
      const c = el.getContext('2d');
      if (!c) return;
      c.scale(scale, scale);
      key.forEach((v, i) => { c.fillStyle = `rgba(57,56,56,${0.07 + (v / 255) ** 2 * 0.62})`; c.fillRect(20 + (i % 32) * 5.5, 14 + Math.floor(i / 32) * 5.5, 4.2, 4.2); });
      address.forEach((v, i) => { c.fillStyle = `rgba(89,76,233,${0.35 + (v / 255) * 0.65})`; c.fillRect(312, 39 + i * 5.5, 14, 4.2); });
    };
    let timer: ReturnType<typeof setInterval>;
    fill(); draw();
    shuffle.current = () => {
      clearInterval(timer);
      let left = reduced ? 1 : 9;
      timer = setInterval(() => { fill(); draw(); if (--left <= 0) clearInterval(timer); }, 55);
    };
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    return () => { clearInterval(timer); observer.disconnect(); };
  }, [reduced]);
  return (
    <div className={css.layered} onPointerEnter={() => shuffle.current?.()}>
      <canvas ref={canvas} aria-hidden />
      <Svg label="A 1,312-byte ML-DSA-44 public key, one cell per byte, hashed with SHA-256 to a 32-byte Solana address.">
        <path className={css.fan} d="M196 14C262 14 246 39 306 39M196 77C262 77 246 83 306 83M196 127H306M196 177C262 177 246 171 306 171M196 239C262 239 246 215 306 215" />
        <path className={css.accent} pathLength={1} d="M196 127H306" />
        <rect className={css.tag} x="224" y="117" width="58" height="20" rx="10" /><text x="253" y="130.5" textAnchor="middle">SHA-256</text>
        <text x="20" y="262">1,312-byte key</text><text x="340" y="262" textAnchor="end">32-byte address</text>
      </Svg>
    </div>
  );
}

const C = Math.cos(Math.PI / 6), S = 0.5;
/** Three visible faces of a slab. `z` is the height of its base. */
function Slab({ z, h, tone }: { z: number; h: number; tone?: 'orange' | 'dark' | 'glass' }) {
  const [w, d, ox, oy] = [112, 84, 108, 252];
  const p = (x: number, y: number, up: number) => `${f(ox + (x - y) * C)} ${f(oy - (x + y) * S - z - up)}`;
  return (
    <g className={css.slab} data-tone={tone}>
      <path d={`M${p(0, 0, 0)}L${p(w, 0, 0)}L${p(w, 0, h)}L${p(0, 0, h)}Z`} />
      <path d={`M${p(0, 0, 0)}L${p(0, d, 0)}L${p(0, d, h)}L${p(0, 0, h)}Z`} />
      <path d={`M${p(0, 0, h)}L${p(w, 0, h)}L${p(w, d, h)}L${p(0, d, h)}Z`} />
    </g>
  );
}

/** The transaction as a stack of plates. Heights are to scale: 60 bytes a unit. */
export function EnvelopeDiagram() {
  const u = 1 / 60, gap = 7;
  const parts = [
    { name: 'Message', bytes: 164, tone: 'dark' as const },
    { name: 'Sender', bytes: 3734, tone: 'orange' as const },
    { name: 'Fee payer', bytes: 3734, tone: undefined },
    { name: 'Unused', bytes: 560, tone: 'glass' as const },
  ];
  let z = 0;
  const placed = parts.map((p) => { const h = p.bytes * u; const at = { ...p, z, h }; z += h + gap; return at; });
  return (
    <Svg label="A TransactionV2 as stacked plates, to scale: 164-byte message, 3,734-byte sender signature, 3,734-byte fee payer signature, 560 bytes unused.">
      {placed.map((p) => <Slab key={p.name} z={p.z} h={p.h} tone={p.tone} />)}
      {placed.map((p, i) => {
        const y = f(252 - 56 - p.z - p.h / 2), ly = [226, 172, 104, 50][i]!;
        return (
          <g key={p.name}>
            <path className={css.leader} d={`M${f(108 + 112 * C)} ${y}H222L236 ${ly}H250`} />
            <circle className={css.dot} cx={f(108 + 112 * C)} cy={y} r="2" />
            <text x="256" y={ly - 3} className={css.quiet}>{p.name}</text><text x="256" y={ly + 12}>{p.bytes.toLocaleString('en-US')} B</text>
          </g>
        );
      })}
    </Svg>
  );
}

/** Who sends what, in order. The receipt is the orange line. */
export function SettleDiagram() {
  const X = [52, 180, 308] as const;
  const steps = [
    { y: 92, from: 0, to: 1, text: 'signed tx' },
    { y: 132, from: 1, to: 2, text: '+ 2nd signature' },
    { y: 182, from: 2, to: 1, text: 'confirmed' },
    { y: 222, from: 1, to: 0, text: 'receipt', accent: true },
  ];
  return (
    <Svg label="The wallet sends a signed transaction to PQ402, which adds the second signature and settles on the test network. The test network confirms and PQ402 returns a signed receipt.">
      {['Wallet', 'PQ402', 'Test network'].map((name, i) => (
        <g key={name}>
          <path className={css.post} d={`M${X[i]} 50V262`} />
          <rect className={css.plate} x={X[i]! - 40} y="20" width="80" height="30" rx="4" /><text x={X[i]} y="39" textAnchor="middle">{name}</text>
        </g>
      ))}
      {steps.map((s) => {
        const a = X[s.from]!, b = X[s.to]!, dir = Math.sign(b - a);
        return (
          <g key={s.y} data-accent={s.accent}>
            <path className={s.accent ? css.accent : css.wire} pathLength={s.accent ? 1 : undefined} d={`M${a} ${s.y}H${b - dir * 3}`} />
            <path className={s.accent ? css.tipAccent : css.tip} d={`M${b - dir * 9} ${s.y - 4}L${b - dir * 2} ${s.y}L${b - dir * 9} ${s.y + 4}`} />
            <text x={(a + b) / 2} y={s.y - 8} textAnchor="middle" className={s.accent ? css.orange : undefined}>{s.text}</text>
          </g>
        );
      })}
      <circle className={css.packet} r="4" />
    </Svg>
  );
}

/** x² + y² = 1 + dx²y², the shape Edwards curves are usually drawn with. Illustrative, not to scale. */
const CURVE = Array.from({ length: 180 }, (_, i) => {
  const t = (i / 180) * 2 * Math.PI, k = 34 * (Math.cos(t) * Math.sin(t)) ** 2;
  const r = 108 * Math.sqrt(k < 1e-6 ? 1 : (Math.sqrt(1 + 4 * k) - 1) / (2 * k));
  return `${f(240 + r * Math.cos(t))} ${f(140 - r * Math.sin(t))}`;
});
const at = (i: number) => CURVE[i]!.split(' ').map(Number) as [number, number];

export function CurveDiagram() {
  const [gx, gy] = at(8), [qx, qy] = at(74);
  return (
    <Svg box={WIDE} label="Ed25519: a public key is a point on an elliptic curve. Shor’s algorithm works back from that point to the secret key.">
      <path className={css.axis} d="M40 140H440M240 14V266" />
      <path className={css.curve} d={`M${CURVE.join('L')}Z`} />
      <path className={css.leader} d={`M${gx} ${gy}L${at(158).join(' ')}L${at(114).join(' ')}L${at(28).join(' ')}L${qx} ${qy}`} />
      <path className={css.accent} pathLength={1} d={`M${qx} ${qy}C${qx - 10} -10 ${gx + 10} 0 ${gx} ${gy}`} />
      <path className={css.tipAccent} d={`M${gx - 5} ${gy - 16}L${gx} ${gy - 9}L${gx + 5} ${gy - 16}`} />
      <circle className={css.node} cx={gx} cy={gy} r="5" /><circle className={css.nodeAccent} cx={qx} cy={qy} r="5" />
      <text x={qx - 14} y={qy - 2} textAnchor="end">Public key</text><text x={gx + 12} y={gy - 8}>Secret key</text>
      <text x="318" y="30" className={css.orange}>Shor’s algorithm</text>
    </Svg>
  );
}

/** A lattice with a long, skewed basis. Finding the nearest point to the target is the hard part. */
export function LatticeDiagram() {
  const points: [number, number][] = [];
  for (let i = -12; i <= 12; i++) for (let j = -8; j <= 8; j++) {
    const x = 240 + i * 38 + j * 16, y = 140 - i * 7 - j * 34;
    if (x > 24 && x < 456 && y > 12 && y < 268) points.push([x, y]);
  }
  const O = [148, 191] as const; // i = -2, j = -1
  const grid = Array.from({ length: 17 }, (_, k) => k - 8).map((j) => `M${240 - 12 * 38 + j * 16} ${140 + 84 - j * 34}L${240 + 12 * 38 + j * 16} ${140 - 84 - j * 34}`).join('')
    + Array.from({ length: 25 }, (_, k) => k - 12).map((i) => `M${240 + i * 38 - 128} ${140 - i * 7 + 272}L${240 + i * 38 + 128} ${140 - i * 7 - 272}`).join('');
  const [tx, ty] = [315, 101];
  return (
    <Svg box={WIDE} label="ML-DSA: keys are hidden in a lattice. Finding the lattice point nearest a target has no known efficient quantum attack.">
      <clipPath id="lattice"><rect x="24" y="12" width="432" height="256" /></clipPath>
      <path className={css.axis} d={grid} clipPath="url(#lattice)" />
      {points.map(([x, y]) => <circle key={`${x},${y}`} className={css.point} cx={x} cy={y} r="2.6" />)}
      <path className={css.wire} d={`M${O[0]} ${O[1]}L${O[0] + 38 * 2 + 16} ${O[1] - 14 - 34}M${O[0]} ${O[1]}L${O[0] + 38 + 32} ${O[1] - 7 - 68}`} />
      <circle className={css.search} cx={tx} cy={ty} r="44" /><circle className={css.search} cx={tx} cy={ty} r="24" />
      <circle className={css.node} cx={O[0]} cy={O[1]} r="5" /><circle className={css.nodeAccent} cx={tx} cy={ty} r="5" />
      <g className={css.halo}><text x={tx + 54} y={ty - 5}>Which point</text><text x={tx + 54} y={ty + 13}>is nearest?</text></g>
    </Svg>
  );
}

/** Notes on the hero object. Same 1440 by 1632 frame and crop as the artwork, so they stay on their parts. */
export function Callouts() {
  const notes = [
    { d: 'M822 150H1010', dot: [822, 150], x: 1028, y: 144, lines: ['Lattice', 'ML-DSA, FIPS 204'] },
    { d: 'M1200 1104V1372', dot: [1200, 1104], x: 1194, y: 1410, lines: ['Two signers', '0 × Ed25519'] },
    { d: 'M692 1250V1470', dot: [692, 1250], x: 686, y: 1508, lines: ['One envelope', 'TransactionV2, 0x82'] },
  ];
  return (
    <svg className={css.callouts} viewBox="0 0 1440 1632" preserveAspectRatio="xMaxYMid slice" aria-hidden>
      {notes.map((note) => (
        <g key={note.d}>
          <path pathLength={1} d={note.d} /><circle cx={note.dot[0]} cy={note.dot[1]} r="7" />
          <text x={note.x} y={note.y}>{note.lines.map((l, i) => <tspan key={l} x={note.x} dy={i ? 28 : 0} data-quiet={i > 0 || undefined}>{l}</tspan>)}</text>
        </g>
      ))}
    </svg>
  );
}
