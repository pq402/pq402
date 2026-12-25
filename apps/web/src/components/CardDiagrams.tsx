import css from './CardDiagrams.module.css';

/** Large diagrams for the three product cards. Same language as Diagrams.tsx: hairlines, matte plates, one violet accent. */
const f = (v: number) => Number(v.toFixed(1));
const Svg = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className={css.frame}><svg className={css.svg} viewBox="0 0 400 440" role="img" aria-label={label}>{children}</svg></div>
);

/** Each call beside a small drawing of what it does. */
export function SdkDiagram() {
  const cells = Array.from({ length: 49 }, (_, i) => i);
  const rows = [
    { name: 'Create a wallet', call: 'deriveMlDsa44Keypair()', glyph: <>
      {cells.map((i) => <rect key={i} className={css.cell} x={16 + (i % 7) * 6} y={25 + Math.floor(i / 7) * 6} width="4.6" height="4.6" opacity={0.18 + ((i * 37) % 11) / 14} />)}
      <path className={css.wire} d="M60 46H68" />{[0, 1, 2, 3, 4, 5, 6].map((i) => <rect key={i} className={css.fill} x="71" y={25 + i * 6} width="7" height="4.6" />)}</> },
    { name: 'Pay for a request', call: 'client.fetch()', glyph: <>
      <path className={css.wire} d="M16 36H76M70 31L76 36L70 41" /><path className={css.accent} d="M76 58H16M22 53L16 58L22 63" /></> },
    { name: 'Charge for an API', call: 'nextPaywall()', glyph: <>
      <path className={css.wire} d="M22 68V30M70 68V30M14 68H78" /><rect className={css.plate} x="17" y="24" width="10" height="10" /><rect className={css.plate} x="65" y="24" width="10" height="10" /><path className={`${css.accent} ${css.gate}`} d="M27 48H65" /></> },
    { name: 'Check a receipt', call: 'verifyDeliveryReceipt()', glyph: <>
      <path className={css.wire} d="M26 20H58L68 30V72H26ZM58 20V30H68M34 36H52M34 44H60" /><path className={css.accent} d="M36 58L43 64L58 51" /></> },
  ];
  return (
    <Svg label="Four SDK calls: deriveMlDsa44Keypair creates a wallet, client.fetch pays for a request, nextPaywall charges for an API and verifyDeliveryReceipt checks a receipt.">
      {rows.map((row, i) => (
        <g key={row.call} className={css.row} style={{ '--i': i } as React.CSSProperties} transform={`translate(0 ${10 + i * 107})`}>
          <rect className={css.slab} x=".5" y=".5" width="399" height="92" rx="6" /><path className={css.hair} d="M94 1V92" />
          {row.glyph}
          <text className={css.quiet} x="114" y="40">{row.name}</text><text x="114" y="62">{row.call}</text>
        </g>
      ))}
    </Svg>
  );
}

const C = Math.cos(Math.PI / 6);
const CX = 150;
/** A plate centred on the axis at height `y`, seen from the same angle as the byte stack. */
const at = (y: number) => (a: number, b: number, up = 0) => `${f(CX + (a - b) * C)} ${f(y + (a + b) * 0.5 - up)}`;
function Plate({ y, r, h, tone }: { y: number; r: number; h: number; tone?: string }) {
  const p = at(y);
  return (
    <g className={css.solid} data-tone={tone}>
      <path d={`M${p(-r, r)}L${p(r, r)}L${p(r, r, h)}L${p(-r, r, h)}Z`} /><path d={`M${p(r, -r)}L${p(r, r)}L${p(r, r, h)}L${p(r, -r, h)}Z`} />
      <path d={`M${p(-r, -r, h)}L${p(r, -r, h)}L${p(r, r, h)}L${p(-r, r, h)}Z`} />
    </g>
  );
}
/** One signature: half of the plate's top face. */
const Signature = ({ y, side, h }: { y: number; side: 0 | 1; h: number }) => {
  const p = at(y), [a, b] = side ? [3, 31] : [-31, -3];
  return <path className={css.signature} d={`M${p(a, -31, h)}L${p(b, -31, h)}L${p(b, 31, h)}L${p(a, 31, h)}Z`} />;
};

/** A transaction goes in with one signature and comes out settled with two. */
export function FacilitatorDiagram() {
  const ring = at(218);
  const square = (r: number) => `M${ring(-r, -r)}L${ring(r, -r)}L${ring(r, r)}L${ring(-r, r)}Z`;
  const notes = [
    { y: 70, x: 218, lines: ['Goes in', '1 signature'] },
    { y: 218, x: 262, lines: ['PQ402', 'checks, signs,', 'pays the fee'] },
    { y: 366, x: 218, lines: ['Comes out', '2 signatures', '+ receipt'] },
  ];
  return (
    <Svg label="A transaction enters the facilitator with one signature. PQ402 checks it, adds the second signature and pays the fee. It comes out settled, with two signatures and a receipt.">
      <path className={css.dash} d={`M${CX} 104V340`} />
      <path className={css.ring} fillRule="evenodd" d={square(64) + square(44)} />
      <path className={css.accent} d={square(44)} />
      <circle className={css.drop} cx={CX} cy="112" r="4.5" />
      <Plate y={76} r={38} h={12} /><Signature y={76} side={0} h={12} />
      <Plate y={372} r={38} h={12} /><Signature y={372} side={0} h={12} /><Signature y={372} side={1} h={12} />
      {notes.map((n) => (
        <g key={n.y}><path className={css.hair} d={`M${n.x} ${n.y}H270`} /><circle className={css.dot} cx={n.x} cy={n.y} r="2" />
          <text x="280" y={n.y - 3}>{n.lines.map((l, i) => <tspan key={l} x="280" dy={i ? 17 : 0} className={i ? undefined : css.quiet}>{l}</tspan>)}</text></g>
      ))}
    </Svg>
  );
}

/** Post-quantum at both ends, Ed25519 across the middle, which is why it stays dashed. */
export function BridgeDiagram() {
  const DECK = 262, TOP = 132, L = 108, R = 292;
  const main = (x: number) => TOP + (1 - ((x - 200) / 92) ** 2) * 108;
  const side = (t: number) => TOP + (1 - t ** 1.7) * (DECK - TOP);
  const curve = (fn: (x: number) => number, a: number, b: number) => Array.from({ length: 25 }, (_, i) => { const x = a + ((b - a) * i) / 24; return `${f(x)} ${f(fn(x))}`; }).join('L');
  const left = (x: number) => side((x - 4) / (L - 4)), right = (x: number) => left(400 - x);
  const hangers = (fn: (x: number) => number, xs: number[]) => xs.map((x) => `M${x} ${f(fn(x))}V${DECK}`).join('');
  const tower = (x: number) => <g key={x}><path className={css.plate} d={`M${x - 9} 356L${x - 6} ${TOP - 8}H${x + 6}L${x + 9} 356Z`} /><path className={css.wire} d={`M${x - 7} 170H${x + 7}M${x - 8} 214H${x + 8}M${x - 8} 308H${x + 8}`} /></g>;
  return (
    <Svg label="Bridge Mode drawn as a bridge. The authorization and the receipt at each end use ML-DSA-65. The Mainnet transfer across the middle settles with Ed25519 today and is not quantum-safe.">
      <path className={css.hair} d={`${hangers(left, [24, 40, 56, 72, 88])}${hangers(right, [312, 328, 344, 360, 376])}`} />
      <path className={css.dash} d={hangers(main, [128, 146, 164, 182, 200, 218, 236, 254, 272])} />
      <path className={css.wire} d={`M${curve(left, 4, L)}M${curve(right, R, 396)}`} /><path className={css.dash} data-strong d={`M${curve(main, L, R)}`} />
      <rect className={css.deck} x="4" y={DECK} width={L - 4} height="9" /><rect className={css.deck} x={R} y={DECK} width={L - 4} height="9" />
      <rect className={css.planned} x={L} y={DECK} width={R - L} height="9" />
      {[L, R].map(tower)}
      <path className={css.hair} d="M0 356.5H400M24 364H376M56 371H344" />
      <g textAnchor="middle">
        <text x={L} y="84" className={css.quiet}>Authorization</text><text x={L} y="103" className={css.violet}>ML-DSA-65</text>
        <text x={R} y="84" className={css.quiet}>Receipt</text><text x={R} y="103" className={css.violet}>ML-DSA-65</text>
        <text x="200" y="298" className={css.quiet}>Mainnet transfer</text><text x="200" y="317">Ed25519</text>
        <text x="200" y="406" className={css.quiet}>Dashed: not quantum-safe</text>
      </g>
    </Svg>
  );
}
