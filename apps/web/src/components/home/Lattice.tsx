import css from './Lattice.module.css';

/** One sheet of the vault's lattice, in the same projection, drawn once on the server. Nothing here can be clicked or read. */
const W = 1440, H = 900;
const A = [159.4, -39.85] as const, B = [65.5, 50] as const, O = [-60, 240] as const;
const at = (i: number, j: number) => [O[0] + i * A[0] + j * B[0], O[1] + i * A[1] + j * B[1]] as const;
const point = (i: number, j: number) => at(i, j).map((v) => Math.round(v * 10) / 10).join(' ');
const line = (...nodes: [number, number][]) => `M${nodes.map(([i, j]) => point(i, j)).join('L')}`;

const I = [-9, 15] as const, J = [-6, 24] as const;
const range = ([from, to]: readonly [number, number]) => Array.from({ length: to - from + 1 }, (_, k) => from + k);
const net = range(I).map((i) => line([i, J[0]], [i, J[1]])).join('') + range(J).map((j) => line([I[0], j], [I[1], j])).join('');
const nodes = range(I).flatMap((i) => range(J).map((j) => [i, j] as const))
  .filter(([i, j]) => { const [x, y] = at(i, j); return x > -10 && x < W + 10 && y > -10 && y < H + 10; })
  .map(([i, j]) => `M${point(i, j)}h0`).join('');

/** Each signal turns at a node, as a route through the lattice would. */
const signals = [
  line([-1, 0], [3, 0], [3, 5], [8, 5]),
  line([-4, 8], [0, 8], [0, 12], [6, 12]),
  line([2, -3], [2, 3], [6, 3], [6, 9]),
  line([9, 4], [5, 4], [5, 10], [1, 10]),
  line([8, 16], [8, 9], [4, 9]),
];

export const Lattice = () => (
  <svg className={css.lattice} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" aria-hidden>
    <path className={css.net} d={net} /><path className={css.nodes} d={nodes} />
    {signals.map((d, i) => <path key={d} className={css.signal} d={d} pathLength={100} style={{ '--i': i } as React.CSSProperties} />)}
  </svg>
);
