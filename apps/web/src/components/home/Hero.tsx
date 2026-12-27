import { Copy } from '../Code';
import { Button, Command, Unbroken } from '../ui';
import { hero } from './content';
import { Lattice } from './Lattice';
import { ProductCard } from './ProductCard';
import { StatusPill } from './Status';
import css from './Hero.module.css';

/** What it is and what to do on the left, the product itself on the right. Both fit in one laptop screen. */
export function Hero() {
  return (
    <section aria-label="Introduction" className={css.hero}>
      <Lattice />
      <div className={css.copy}>
        <StatusPill />
        <h1 className={css.title}><Unbroken>{hero.title}</Unbroken></h1>
        <p className={css.intro}><Unbroken>{hero.intro}</Unbroken></p>
        <p className={css.note}><Unbroken>{hero.note}</Unbroken></p>
        <div className={css.actions}>
          <Button href={hero.primary.href}>{hero.primary.label}</Button>
          <Button href={hero.secondary.href} className={css.secondary}>{hero.secondary.label}</Button>
        </div>
        <div className={css.install}><Command>{hero.install}</Command><Copy text={hero.install} what="install command" /></div>
        <ul className={css.links}>{hero.links.map((l) => <li key={l.href}><a href={l.href}>{l.label}</a></li>)}</ul>
      </div>
      <ProductCard />
    </section>
  );
}
