import { tokenConfig, walletConfig } from '@/config/token';
import { Copy } from './Code';
import css from './Addresses.module.css';

/** The addresses published at launch. Renders nothing until NEXT_PUBLIC_PQ402_CA is set, and never shows an empty row. */
export function TokenAddresses({ contract, className = '' }: { contract?: boolean; className?: string }) {
  const { address, pumpUrl } = tokenConfig();
  const { treasury, reserve } = walletConfig();
  if (!address) return null;
  const rows = [
    { name: 'Contract address', value: contract ? address : null },
    { name: 'Treasury', value: treasury },
    { name: 'Buyback reserve', value: reserve },
  ].filter((r): r is { name: string; value: string } => Boolean(r.value));
  if (!rows.length) return null;
  return (
    <dl className={`${css.list} ${className}`}>
      {rows.map(({ name, value }) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>
            <code translate="no">{value.slice(0, 22)}<wbr />{value.slice(22)}</code>
            <Copy text={value} what={name.toLowerCase()} />
            <span className={css.links}>
              <a href={`https://explorer.solana.com/address/${value}`} target="_blank" rel="noopener">Explorer<span className="sr-only">, {name.toLowerCase()} (opens in a new tab)</span></a>
              {value === address && pumpUrl && <a href={pumpUrl} target="_blank" rel="noopener">pump.fun<span className="sr-only"> (opens in a new tab)</span></a>}
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
