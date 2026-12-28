import { home } from '@/content/home-copy';
import { Mark, Unbroken } from '../ui';
import band from './band.module.css';
import { DotField } from './DotMatrix';
import css from './IntegrationsBand.module.css';

/** One drawing per card, in the order of the copy. 24px grid, drawn for this page. */
const inputIcons = [
  'M12 3v5M12 16v5M3 12h5M16 12h5M8 8h8v8H8Z',
  'M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5',
  'M19 8V5H5a1.5 1.5 0 0 0 0 3h15v11H5a1.5 1.5 0 0 1-1.5-1.5v-11M16 13.5h.01',
  'M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  'M3.5 5h17v14h-17ZM7 9.5l2.5 2.5L7 14.5M12.5 14.5H16',
  'M4 5h16v6H4ZM4 13h16v6H4ZM7.5 8h.01M7.5 16h.01',
];
const outputIcons = [
  'M12 3l8 4.5-8 4.5-8-4.5ZM4 12l8 4.5 8-4.5M4 16.5 12 21l8-4.5',
  'M2 18h20M6 5v13M18 5v13M2 12c2.5-1 3.5-4 4-7 1.5 9 10.5 9 12 0 .5 3 1.5 6 4 7',
  'M13.5 5.1a4 4 0 0 1 5.7 5.7l-8.5 8.4A4 4 0 0 1 5 13.6ZM9.3 9.4l5.6 5.6',
  'M2.5 12H7l3-7 4.5 14 3-7h4',
];
const Icon = ({ d }: { d?: string }) => <svg viewBox="0 0 24 24" aria-hidden className={css.icon}><path d={d} /></svg>;

/** The gap between a column and the tile, in rem, and the heights where the lines leave and arrive. */
const GAP = 14.8, HEIGHT = 46;
const inLines = [[7.27, 18.5], [23, 23], [38.73, 27.5]] as const;
const outLines = [[16.25, 5.05], [20.75, 17.02], [25.25, 28.98], [29.75, 40.95]] as const;

/** A curve whose dots sit one grid pitch apart, with the first and last half a pitch from the edges they join. */
function curve(y1: number, y2: number) {
  const x1 = 0.5, x2 = GAP - 0.5, mid = GAP / 2;
  let length = 0, px = x1, py = y1;
  for (let i = 1; i <= 60; i++) {
    const t = i / 60, u = 1 - t;
    const x = u ** 3 * x1 + 3 * u * t * mid + t ** 3 * x2;
    const y = (u ** 3 + 3 * u * u * t) * y1 + (3 * u * t * t + t ** 3) * y2;
    length += Math.hypot(x - px, y - py);
    px = x; py = y;
  }
  return { d: `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`, dots: Math.round(length) };
}

function Line({ d, dots, turn }: { d: string; dots: number; turn: number }) {
  const vars = { '--rest': 1 - Math.round(dots * (0.3 + (turn % 3) * 0.15)), '--end': -dots - 1, '--time': `${3.6 + (turn % 4) * 0.4}s`, '--delay': `${-turn * 1.3}s` } as React.CSSProperties;
  return <><path d={d} pathLength={dots + 0.001} /><path d={d} pathLength={dots + 0.001} className={css.run} style={vars} /></>;
}
function Lines({ ends, turn, className }: { ends: readonly (readonly [number, number])[]; turn: number; className?: string }) {
  return (
    <svg viewBox={`0 0 ${GAP} ${HEIGHT}`} aria-hidden className={`${css.lines} ${className}`}>
      {ends.map(([y1, y2], i) => <Line key={y1} {...curve(y1, y2)} turn={turn + i * 2} />)}
    </svg>
  );
}
const Drop = ({ turn, className }: { turn: number; className?: string }) => (
  <svg viewBox="0 0 1 7" aria-hidden className={`${css.drop} ${className}`}><Line d="M.5 .5V6.5" dots={6} turn={turn} /></svg>
);

export function IntegrationsBand() {
  const { title, lead, inLabel, outLabel, center, inputs, outputs, note } = home.integrations;
  return (
    <section id="integrations" className={`${band.band} ${band.pink} ${css.root}`}>
      <div className={band.center}>
        <h2 className={`${band.title} ${css.title}`}>{title}</h2>
        <p className={band.lead}>{lead}</p>
      </div>
      <div className={css.map}>
        <DotField from="center" className={css.field} />
        <p className={`${css.label} ${css.inLabel}`}>{inLabel}</p>
        <ul className={css.inputs}>
          {inputs.map((card, i) => (
            <li key={card.title} className={`${band.card} ${band.white}`}>
              <Icon d={inputIcons[i]} />
              <h3>{card.title}</h3>
              <p>{card.body}</p>
            </li>
          ))}
        </ul>
        <Lines ends={inLines} turn={0} className={css.linesIn} />
        <Drop turn={0} className={css.dropIn} />
        <div className={`${band.card} ${band.orange} ${css.tile}`}>
          <Mark className={css.mark} />
          <h3>{center.title}</h3>
          <p>{center.body}</p>
        </div>
        <Lines ends={outLines} turn={1} className={css.linesOut} />
        <Drop turn={2} className={css.dropOut} />
        <p className={`${css.label} ${css.outLabel}`}>{outLabel}</p>
        <ul className={css.outputs}>
          {outputs.map((card, i) => (
            <li key={card.title} className={`${band.card} ${band.ink}`}>
              <Icon d={outputIcons[i]} />
              <div><h3>{card.title}</h3><p>{card.body}</p></div>
            </li>
          ))}
        </ul>
      </div>
      <p className={`${band.copy} ${css.note}`}><Unbroken>{note}</Unbroken></p>
    </section>
  );
}
