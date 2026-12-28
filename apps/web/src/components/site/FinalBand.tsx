import { DotArt, HalftoneGradient } from '@/components/dot-matrix';
import { hexvault } from '@/components/dot-matrix/art/hexvault';
import { DemoLink } from './DemoLink';
import css from './FinalBand.module.css';
import site from './site.module.css';

const checks = ['MIT open source', 'Live Edgenet facilitator', 'Non-custodial payments'];

export function FinalBand() {
  return (
    <section className={`${site.band} ${site.orange} ${css.root}`}>
      <div className={css.field} aria-hidden><HalftoneGradient direction="right" color="var(--pq-deep)" size={240} pitch={10} /></div>
      <div className={`${site.container} ${css.grid}`}>
        <div className={css.text} data-rise>
          <h2 className={`${site.h2} ${css.title}`}><span>Give your <b className={site.pixel}>agent</b></span> <span>a way to pay</span></h2>
          <p className={css.lead}>Settle a dual ML-DSA-44 payment on Solana Edgenet from your browser. Test SOL is included, and you can verify the signed receipt yourself.</p>
          <div className={css.actions}>
            <DemoLink className={site.button}>Run an agent payment</DemoLink>
            <a href="/pay" className={`${site.button} ${site.outline}`}>Create checkout link</a>
          </div>
          <ul className={css.checks}>
            {checks.map((check) => <li key={check}><svg viewBox="0 0 16 16" aria-hidden><path d="M3 8.5 6.5 12 13 4.5" /></svg>{check}</li>)}
          </ul>
        </div>
        <div className={css.art} data-grow><DotArt rows={hexvault} pitch={10} /></div>
      </div>
    </section>
  );
}
