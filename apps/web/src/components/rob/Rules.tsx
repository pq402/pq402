import { GAME } from '@/content/rob-privacy';
import { EMAIL } from '@/content/site-map';
import type { Cluster } from '@/lib/rob-agent/types';
import site from '../site/site.module.css';
import css from './Rob.module.css';

/** What is allowed, and what a refusal does and doesn't show. */
export function Rules({ cluster, final, robbed = false }: { cluster: Cluster; final: boolean; /** The attacks are closed for good, and with them the permission. */ robbed?: boolean }) {
  const chain = cluster === 'devnet' ? 'on Solana Devnet' : 'on this test chain';
  return (
    <section className={`${site.band} ${site.pale}`} aria-labelledby="rob-rules">
      <div className={`${site.container} ${css.rules}`}>
        <div>
          <h2 id="rob-rules" className={site.h2}>The rules</h2>
          <ul>
            {robbed ? <li>The vault was robbed, so the attacks here are closed.</li> : (GAME.chat
              ? <li>You have permission to attack this program, this vault and the talking agent’s vault {chain}. Talking the agent into a payment is fine. Our website, its API, our providers and other people’s accounts are off limits.</li>
              : <li>You have permission to attack this program and this vault, only with transactions {chain}. You may also send payments to the listed shop. It’s another vault of ours, and the reserve that refills our fee wallet. Attacking the shop or any other vault of ours is off limits. So are other people and their vaults and wallets, our other wallets, our website, the game’s server, our computers and accounts, and our providers. Don’t flood anything. The <a href="/terms" style={{ textDecoration: 'underline', textUnderlineOffset: 4 }}>terms</a> have the details.</li>)}
            <li>This is test SOL. It has no value, and there is no prize.</li>
            <li>Never send real funds to any address or key on this page.</li>
            <li>The program is an unaudited beta.{!robbed && <> If you get in, please write to <a href={`mailto:${EMAIL}`}>{EMAIL}</a>.</>}</li>
          </ul>
        </div>
        <div>
          <h2 className={site.h2}>How the vault works</h2>
          <ul>
            {robbed
              ? <li>The vault’s program was written to check a Falcon-512 signature for each payment and to enforce the owner’s limits. This time, test SOL got out anyway.</li>
              : <li>The vault’s program checks a Falcon-512 signature for each payment, and it enforces the owner’s limits itself.</li>}
            <li>The network fee is still paid with an ordinary Ed25519 signature, and Solana itself still runs on classical signatures.</li>
            {final && <li>The program has no upgrade authority, so we can’t change its code.</li>}
            <li>{cluster === 'devnet' ? 'Devnet can be reset or halted by the people who run it. If that happens, this challenge may disappear.' : 'This chain ends when its process stops. On Devnet, the people who run the network can reset or halt it, so a challenge there may disappear.'}</li>
            {!robbed && <li>A vault that nobody has robbed yet can still have a flaw.</li>}
          </ul>
        </div>
      </div>
    </section>
  );
}
