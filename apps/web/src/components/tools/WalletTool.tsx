'use client';
import { useRef, useState } from 'react';
import { loadSdk, requestFaucet } from '@/lib/live-payment';
import { recheckTestNetwork, useTestNetwork } from '@/lib/test-network-client';
import { Code, Copy } from '../Code';
import css from '../page.module.css';
import { TestNetworkNotice } from './TestNetworkNotice';
import kit from './Tool.module.css';
import { useNetworkEnded } from '../site/ByNetwork';

type Scheme = 'ML-DSA-44' | 'ML-DSA-65';
type Wallet = { scheme: Scheme; seed: string; publicKey: string; publicKeyBytes: number; secretKeyBytes: number; signatureBytes: number; address: string | null };
const number = (n: number) => n.toLocaleString('en-US');

export function WalletTool() {
  const [scheme, setScheme] = useState<Scheme>('ML-DSA-44');
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState<'' | 'make' | 'fund'>('');
  const [error, setError] = useState('');
  const [funding, setFunding] = useState<{ balance: string | null; signature: string } | null>(null);
  const off = useTestNetwork().state !== 'up', ended = useNetworkEnded();
  const current = useRef(0);

  async function generate() {
    const run = ++current.current;
    setBusy('make'); setError(''); setFunding(null); setShown(false);
    try {
      const sdk = await loadSdk().catch(() => null);
      if (run !== current.current) return;
      if (!sdk) { setError('The wallet generator didn’t load. Check your connection, then reload the page.'); return; }
      const seed = sdk.randomWalletSeed();
      const is44 = scheme === 'ML-DSA-44';
      const keys = is44 ? sdk.deriveMlDsa44Keypair(seed) : sdk.deriveMlDsa65Keypair(seed);
      if (run !== current.current) return;
      setWallet({
        scheme, seed: sdk.bytesToHex(seed), publicKey: sdk.bytesToBase64(keys.publicKey), publicKeyBytes: keys.publicKey.length, secretKeyBytes: keys.secretKey.length,
        signatureBytes: is44 ? sdk.ML_DSA44_SIGNATURE_LEN : sdk.ML_DSA65_SIGNATURE_LEN,
        address: is44 ? sdk.base58Encode(sdk.agentFromKeypair(keys).address) : null,
      });
    } catch { setError('This browser couldn’t create a secure key. Update it or try another browser.'); }
    finally { if (run === current.current) setBusy(''); }
  }
  async function fund(address: string) {
    if (off) return;
    setBusy('fund'); setError('');
    try {
      const signature = await requestFaucet(address);
      // The test SOL is on its way by now, so a failed reading isn't a failed top-up.
      const lamports = await loadSdk().then((sdk) => new sdk.EdgenetRpc().getBalance(address)).catch(() => null);
      setFunding({ signature, balance: lamports === null ? null : (Number(lamports) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 9 }) });
    } catch (e) { setError(e instanceof Error ? e.message : 'The faucet didn’t answer. Try again in a minute.'); recheckTestNetwork(); }
    finally { setBusy(''); }
  }

  return (
    <div className={css.row}>
      <div className={`${css.side} ${kit.panel}`}>
        <fieldset className={`${css.choices} ${kit.pairs}`}>
          <legend>Signature scheme</legend>
          {(['ML-DSA-44', 'ML-DSA-65'] as const).map((s) => (
            <label key={s}><input type="radio" name="scheme" checked={scheme === s} onChange={() => setScheme(s)} disabled={Boolean(busy)} /><span>{s}</span></label>
          ))}
        </fieldset>
        <p>{scheme === 'ML-DSA-44' ? 'Signs Solana transactions. Use this for a wallet.' : 'Signs receipts and Bridge Mode authorizations. SIMD-0759 defines Solana addresses for ML-DSA-44, so this key has none.'}</p>
        <button type="button" className={css.button} onClick={() => void generate()} disabled={Boolean(busy)}>{busy === 'make' ? 'Creating' : `Create ${wallet ? 'another' : 'a'} ${scheme === 'ML-DSA-44' ? 'wallet' : 'key'}`}</button>
        <p className={css.note}>Keys are created in this tab and are never sent or saved. Closing the page erases them. For testing only.</p>
      </div>
      <div className={css.main} aria-live="polite">
        <TestNetworkNotice>You can still create a key here. It’s made in your browser.</TestNetworkNotice>
        {error && <p className={css.error} role="alert">{error}</p>}
        {!wallet && !error && (
          <>
            <h2 className="title">Key and signature sizes</h2>
            <div className={`${css.tableWrap} ${kit.framed}`}><table className={css.table}>
              <thead><tr><th scope="col">Bytes</th><th scope="col" data-num>Ed25519</th><th scope="col" data-num>ML-DSA-44</th><th scope="col" data-num>ML-DSA-65</th></tr></thead>
              <tbody>
                <tr><td>Public key</td><td data-num>32</td><td data-num>1,312</td><td data-num>1,952</td></tr>
                <tr><td>Signature</td><td data-num>64</td><td data-num>2,420</td><td data-num>3,309</td></tr>
                <tr><td>Backup seed</td><td data-num>32</td><td data-num>32</td><td data-num>32</td></tr>
              </tbody>
            </table></div>
          </>
        )}
        {wallet && (
          <>
            <h2 className="title">{wallet.address ? 'Your test wallet' : 'Your ML-DSA-65 key'}</h2>
            <dl className={`${css.rows} ${kit.sheet}`}>
              {wallet.address && <div><dt>Address</dt><dd data-mono data-address>{wallet.address}</dd></div>}
              <div><dt>Public key</dt><dd>{number(wallet.publicKeyBytes)} bytes</dd></div>
              <div><dt>Secret key</dt><dd>{number(wallet.secretKeyBytes)} bytes, rebuilt from the seed</dd></div>
              <div><dt>Each signature</dt><dd>{number(wallet.signatureBytes)} bytes{wallet.address && ', or 3,734 with its key inside a transaction'}</dd></div>
              <div><dt>Seed</dt><dd><code>{shown ? wallet.seed : '•'.repeat(24)}</code><br /><span className={css.note}>{wallet.address ? 'Anyone with this seed can spend from the wallet.' : 'Anyone with this seed can sign as you.'}</span></dd></div>
              {funding && <div><dt>Balance</dt><dd data-balance>{funding.balance === null ? 'Test SOL sent. The balance couldn’t be read' : `${funding.balance} test SOL`}</dd></div>}
              {funding && <div><dt>Faucet transaction</dt><dd data-mono>{funding.signature}</dd></div>}
            </dl>
            <div className={css.actions}>
              {wallet.address && !ended && <button type="button" className={css.button} disabled={Boolean(busy) || off} onClick={() => void fund(wallet.address!)}>{busy === 'fund' ? 'Adding' : 'Add 1 test SOL'}</button>}
              <button type="button" className={css.button} data-quiet aria-pressed={shown} onClick={() => setShown(!shown)}>{shown ? 'Hide seed' : 'Show seed'}</button>
              {wallet.address && <Copy text={wallet.address} label="Copy address" />}
              <Copy text={wallet.seed} label="Copy seed" />
            </div>
            {wallet.address && <p className={css.note}>Don’t send real SOL to this address. Mainnet can’t spend from it yet. Test SOL has no value.</p>}
            <Code label="Public key, base64" wrap>{wallet.publicKey}</Code>
            <Code label="Load it with the SDK">{wallet.address
              ? `import { agentFromKeypair, deriveMlDsa44Keypair, hexToBytes } from "@pq402xyz/sdk";\n\n// Keep the seed in a secret store, not in your code.\nconst seed = hexToBytes(process.env.AGENT_SEED!);\nconst agent = agentFromKeypair(deriveMlDsa44Keypair(seed));`
              : `import { deriveMlDsa65Keypair, hexToBytes } from "@pq402xyz/sdk";\n\n// Keep the seed in a secret store, not in your code.\nconst seed = hexToBytes(process.env.BRIDGE_SEED!);\nconst bridge = deriveMlDsa65Keypair(seed);`}</Code>
          </>
        )}
      </div>
    </div>
  );
}
