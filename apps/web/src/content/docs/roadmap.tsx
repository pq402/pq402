import { Fragment } from 'react';
import { Card, Cards, H2 } from '@/components/docs/kit';
import { roadmap } from '@/content/home';

export default <>
  <p>{roadmap.note}</p>
  <p>Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.</p>
  {roadmap.stages.map((s) => (
    <Fragment key={s.version}>
      <H2 id={s.state}>{`${s.version}: ${s.label}`}</H2>
      <p><strong>{s.when}.</strong> {s.lead}</p>
      <ul>{s.points.map((p) => <li key={p}>{p}</li>)}</ul>
    </Fragment>
  ))}
  <H2 id="follow">Follow the progress</H2>
  <p>Native payments on Mainnet need Solana to activate SIMD-0759 first. See {roadmap.more.map((l, i) => <span key={l.href}>{i > 0 && ' and '}<a href={l.href}>{l.label}</a></span>)}.</p>
  <Cards>
    <Card href="https://github.com/pq402/pq402/releases" title="Releases">Read what changed in each version.</Card>
    <Card href="/docs/networks" title="Networks">See where payments settle today.</Card>
    <Card href="/docs/bridge" title="Mainnet Bridge Mode">Take SOL and USDC on Mainnet now.</Card>
  </Cards>
</>;
