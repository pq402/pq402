import { Card, Cards, H2 } from '@/components/docs/kit';
import { operation } from './openapi';

export default <>
  <p>Read-only endpoints that are free to call. They look at public data on Solana Mainnet and GitHub, sign nothing and move no money.</p>
  {operation('POST', '/check', { title: 'Check whether a Mainnet address exposes its key', limit: 'shared with batch checks. All visitors together have 120 a minute, on each server', notes: <p>An ordinary Solana address is its Ed25519 public key. A wallet counts as exposed whether or not it has ever signed.</p> })}
  {operation('POST', '/check/batch', { limit: 'shared with single checks. A batch counts as several' })}
  {operation('POST', '/readiness/scan', { limit: 'and fewer new scans, as described above' })}
  {operation('GET', '/readiness/badge')}
  <H2 id="next">Next steps</H2>
  <Cards>
    <Card href="/check" title="Quantum Risk Score">Grade a wallet in your browser.</Card>
    <Card href="/readiness" title="Solana 3.0 Readiness">See scanned repositories and scan your own.</Card>
    <Card href="/docs/cli" title="Command line">Run the same scan on a local clone.</Card>
  </Cards>
</>;
