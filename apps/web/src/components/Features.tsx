'use client';
import { useRef } from 'react';
import useEmblaCarousel from 'embla-carousel-react';
import { features } from '@/content/home';
import { within } from '@/lib/math';
import { useProgress } from '@/lib/scroll';
import { Bracket, Curve, Frame, Line, type Seek } from './Lines';
import { TileGrid } from './TileGrid';
import { Heading, Icon, Unbroken } from './ui';
import css from './Features.module.css';

const MAIN = 'M1440 1H621a133 133 0 0 0-133 133v450a133 133 0 0 1-133 133H0';
const SMALL = 'M0 1H240a54 54 0 0 1 54 54v38';

export function Features() {
  return (
    <section aria-label={features.eyebrow} id="features" className="section">
      <div className="grid"><div className="half"><Heading {...features} /></div></div>
      <Desktop />
      <Mobile />
    </section>
  );
}

/** One current: along the curve, through both grids, into the bracket, round the frame and down to the wall. */
function Desktop() {
  const block = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const drop = useRef<HTMLDivElement>(null);
  const wall = useRef<HTMLDivElement>(null);
  const line = useRef<Record<string, Seek | null>>({});
  const set = (key: string) => (l: Seek | null) => { line.current[key] = l; };
  const seek = (key: string, p: number) => line.current[key]?.seek(p);

  useProgress(block, (p) => {
    seek('main', p);
    seek('leftIn', within(p, 0.535, 0.7));
    seek('leftGrid', within(p, 0.58, 0.71));
    seek('rightIn', within(p, 0.587, 0.9));
    seek('rightGrid', within(p, 0.72, 0.85));
    seek('leftDown', within(p, 0.729, 0.9));
    seek('rightDown', within(p, 0.74, 0.9));
    seek('bracket', within(p, 0.9, 0.95));
    seek('out', within(p, 0.95, 1));
  });
  useProgress(frame, (p) => {
    seek('frame', p);
    for (const k of ['v1', 'v2', 'h1']) seek(k, within(p, 0.11, 0.89));
  });
  useProgress(drop, (p) => seek('drop', p));
  useProgress(wall, (p) => seek('wall', p), 0.75, 0.9);

  return (
    <div className="desktop-only">
      <div ref={block} className={css.block}>
        <Curve ref={set('main')} d={MAIN} width={1440} height={719} className={css.main} />
        <Line ref={set('leftIn')} axis="x" from={1} style={{ left: 0, width: '48.9rem', top: '18.9rem' }} />
        <Line ref={set('rightIn')} axis="x" style={{ left: '48.9rem', right: 0, top: '30rem' }} />
        <Line ref={set('leftDown')} axis="y" style={{ left: '48.7rem', top: '57.6rem', height: '10rem' }} />
        <Line ref={set('rightDown')} axis="y" style={{ left: '95.1rem', top: '30.1rem', height: '37.5rem' }} />
        <Bracket ref={set('bracket')} open="up" inward style={{ left: '48.7rem', width: '46.6rem', top: '67.4rem', height: '4.5rem' }} />
        <Line ref={set('out')} axis="y" style={{ left: '72rem', top: '71.9rem', height: '10rem' }} />
        <TileGrid ref={set('leftGrid')} columns={2} rows={3} start={[1, 0]} pattern="AB BA AB" className={css.left} />
        <TileGrid ref={set('rightGrid')} columns={2} rows={3} start={[1, 1]} pattern="BA AB BA" className={css.right} />
      </div>
      <div ref={frame} className={css.frame}>
        <Frame ref={set('frame')} className={css.outline} />
        <Line ref={set('v1')} axis="y" style={{ left: 'calc(100% / 3 - 1px)', top: 0, bottom: 0 }} />
        <Line ref={set('v2')} axis="y" style={{ left: 'calc(200% / 3 - 1px)', top: 0, bottom: 0 }} />
        <Line ref={set('h1')} axis="x" style={{ top: 'calc(50% - 1px)', left: 0, right: 0 }} />
        {features.items.map((f, i) => <Feature key={f.title} {...f} index={i} />)}
      </div>
      <div className={css.lower}>
        <div ref={drop} className={css.drop}><Line ref={set('drop')} axis="y" style={{ inset: '0 auto 0 0' }} /></div>
        <div ref={wall} className={css.wall}>
          <TileGrid ref={set('wall')} columns={7} rows={4} start={[3, 0]} pattern="BBABABB BBAAABB BBABABB BBABABB" />
        </div>
      </div>
    </div>
  );
}

function Mobile() {
  const [viewport] = useEmblaCarousel();
  const refs = { curve: useRef<HTMLDivElement>(null), grid: useRef<HTMLDivElement>(null), down: useRef<HTMLDivElement>(null), cards: useRef<HTMLDivElement>(null), drop: useRef<HTMLDivElement>(null), handle: useRef<HTMLDivElement>(null), wall: useRef<HTMLDivElement>(null) };
  const line = useRef<Record<string, Seek | null>>({});
  const set = (key: string) => (l: Seek | null) => { line.current[key] = l; };
  const seek = (key: string, p: number) => line.current[key]?.seek(p);
  useProgress(refs.curve, (p) => seek('curve', p));
  useProgress(refs.grid, (p) => seek('grid', p), 0.75, 0.9);
  useProgress(refs.down, (p) => { seek('down1', p); seek('down2', p); });
  useProgress(refs.cards, (p) => features.items.forEach((_, i) => seek(`card${i}`, p)));
  useProgress(refs.drop, (p) => seek('drop', p));
  useProgress(refs.handle, (p) => seek('handle', p));
  useProgress(refs.wall, (p) => seek('wall', p), 0.75, 0.9);
  return (
    <div className={`mobile-only ${css.mobile}`}>
      <div ref={refs.curve} className={css.mCurve}><Curve ref={set('curve')} d={SMALL} width={295} height={94} /></div>
      <div ref={refs.grid} className={css.mGrid}><TileGrid ref={set('grid')} columns={2} rows={3} start={[1, 0]} pattern="AB BA AB" /></div>
      <div ref={refs.down} className={css.mDown}>
        <Line ref={set('down1')} axis="y" style={{ left: '9.8rem', top: 0, bottom: 0 }} />
        <Line ref={set('down2')} axis="y" style={{ left: '29rem', top: 0, bottom: 0 }} />
      </div>
      <div ref={refs.cards} className={css.mCards}>
        <div ref={viewport} className={css.mView} role="group" aria-roledescription="carousel" aria-label="Features">
          <div className={css.mTrack}>
            {features.items.map((f, i) => <div key={f.title} className={css.mSlide}><Frame ref={set(`card${i}`)} className={css.outline} /><Feature {...f} index={i} /></div>)}
          </div>
        </div>
      </div>
      <div ref={refs.drop} className={css.mDrop}><Line ref={set('drop')} axis="y" style={{ left: 'calc(50% - 1px)', top: 0, bottom: 0 }} /></div>
      <div ref={refs.handle} className={css.mHandle}><Bracket ref={set('handle')} open="down" className={css.outline} /></div>
      <div ref={refs.wall} className={css.mWall}><TileGrid ref={set('wall')} columns={2} rows={3} start={[1, 0]} pattern="AB BA AB" /></div>
    </div>
  );
}

const Feature = ({ title, body, index }: { title: string; body: string; index: number }) => (
  <div className={css.feature}><Icon index={index} /><h3 className="subtitle">{title}</h3><p><Unbroken>{body}</Unbroken></p></div>
);
