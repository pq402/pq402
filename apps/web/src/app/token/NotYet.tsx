import css from './official.module.css';

const C = Math.cos(Math.PI / 6);
const at = (y: number) => (a: number, b: number, up = 0) => `${(150 + (a - b) * C).toFixed(1)} ${(y + (a + b) * 0.5 - up).toFixed(1)}`;
const square = (y: number, r: number, up = 0) => { const p = at(y); return `M${p(-r, -r, up)}L${p(r, -r, up)}L${p(r, r, up)}L${p(-r, r, up)}Z`; };

/** An empty stand, and the outline of what will sit on it. Drawn like the product cards on the home page. */
function EmptyStand() {
  const p = at(212);
  return (
    <svg viewBox="0 0 400 300" role="img" aria-label="An empty stand marked This page. Above it, a dashed outline marked Not published yet." className={css.stand}>
      <path className={css.side} d={`M${p(-84, 84)}L${p(84, 84)}L${p(84, 84, 16)}L${p(-84, 84, 16)}Z`} />
      <path className={css.edge} d={`M${p(84, -84)}L${p(84, 84)}L${p(84, 84, 16)}L${p(84, -84, 16)}Z`} />
      <path className={css.top} d={square(212, 84, 16)} />
      <path className={css.recess} d={square(212, 56, 16)} />
      <path className={css.guide} d={`M${p(-56, 56, 16)}V84M${p(56, -56, 16)}V84M${p(56, 56, 16)}V140`} />
      <path className={css.ghost} d={square(84, 56)} />
      <path className={css.lead} d="M247 84H278" />
      <circle className={css.dot} cx="247" cy="84" r="2.5" /><circle className={css.dot} cx="295.5" cy="196" r="2.5" />
      <text className={css.quiet} x="286" y="80">Address</text><text x="286" y="98">not published</text>
      <text x="304" y="200">This page</text>
    </svg>
  );
}

export function NotYet() {
  return (
    <section className={css.notYet} aria-labelledby="ca">
      <div className={css.info}>
        <h2 id="ca">There is no contract address yet</h2>
        <ol>
          <li>$PQPAY has not launched.</li>
          <li>If someone shows you an address, it isn’t ours.</li>
          <li>We will publish the address on this page.</li>
        </ol>
      </div>
      <div className={css.art}><EmptyStand /></div>
    </section>
  );
}
