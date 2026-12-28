import { DemoLink } from './DemoLink';
import { HareRun } from './HareRun';
import site from './site.module.css';
import css from './HeroBand.module.css';

export function HeroBand() {
  return (
    <section className={`${site.pink} ${css.hero}`} aria-labelledby="hero-title">
      <div className={css.copy} data-leave>
        <h1 id="hero-title"><span><i>Post-quantum</i> payments</span> <span><i>for <b className={site.pixel}>AI agents</b></i> <i>on Solana</i></span></h1>
        <p>Agents pay for APIs in SOL or USDC on Solana Mainnet, with <span>post-quantum</span> receipts.</p>
        <DemoLink className={`${site.button} ${css.cta}`}>Run an agent payment</DemoLink>
      </div>
      <HareRun />
    </section>
  );
}
