import { DemoLink } from './DemoLink';
import { HareRun } from './HareRun';
import site from './site.module.css';
import css from './HeroBand.module.css';

export function HeroBand() {
  return (
    <section className={`${site.pink} ${css.hero}`} aria-labelledby="hero-title">
      <div className={css.copy} data-leave>
        <h1 id="hero-title"><span>Post-quantum payments</span> <span>for AI <b className={site.pixel}>agents</b> on Solana</span></h1>
        <p>Give an agent a wallet, a spending limit and a way to pay for APIs over <span>HTTP 402</span>. Dual <span>ML-DSA-44</span> settlement on Edgenet, signed receipts on Mainnet.</p>
        <DemoLink className={`${site.button} ${css.cta}`}>Run an agent payment</DemoLink>
      </div>
      <HareRun />
    </section>
  );
}
