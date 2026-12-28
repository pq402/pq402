import { DemoLink } from './DemoLink';
import { HareRun } from './HareRun';
import site from './site.module.css';
import css from './HeroBand.module.css';

export function HeroBand() {
  return (
    <section className={`${site.pink} ${css.hero}`} aria-labelledby="hero-title">
      <div className={css.copy} data-leave>
        <h1 id="hero-title"><span>Quantum-ready</span> <span><span className={css.http}>HTTP</span> 402</span></h1>
        <p>Post-quantum payment rails and checkout links for AI agents on Solana. Dual <span>ML-DSA-44</span> settlement on Edgenet and signed receipts on Mainnet.</p>
        <DemoLink className={`${site.button} ${css.cta}`}>Run live demo</DemoLink>
      </div>
      <HareRun />
    </section>
  );
}
