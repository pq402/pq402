import type { CSSProperties } from 'react';
import { dotPaths, inks, type Matrix } from '../dot-matrix/matrix';
import { COIN, MARK, markBands, markCoin, markEdge, markFace, markSide } from '../dot-matrix/art/mark';
import css from './HubMark.module.css';

const Dots = ({ rows, size = 8.8 }: { rows: Matrix; size?: number }) => dotPaths(rows).map(([ink, d]) => <path key={ink} d={d} stroke={inks[ink]} strokeWidth={size} />);

/** The logo as a block of dots with a coin in it. When a payment arrives along a wire, light crosses the block and the coin turns. */
export function HubMark() {
  return (
    <svg className={css.mark} viewBox={`0 0 ${MARK.cols * 10} ${MARK.rows * 10}`} fill="none" strokeLinecap="round" aria-hidden>
      <Dots rows={markSide} />
      <Dots rows={markFace} />
      {markBands.map((rows, band) => <g key={band} className={css.light} style={{ '--band': band } as CSSProperties}><Dots rows={rows} /></g>)}
      <g transform={`translate(${COIN.x * 10} ${COIN.y * 10})`}>
        <g transform={`translate(-5 ${COIN.size * -5})`}><Dots rows={markEdge} size={11} /></g>
        <g className={css.coin}><g transform={`translate(${COIN.size * -5} ${COIN.size * -5})`}><Dots rows={markCoin} size={11} /></g></g>
      </g>
    </svg>
  );
}
