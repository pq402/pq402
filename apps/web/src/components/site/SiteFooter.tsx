import { Copy } from '@/components/Code';
import { PumpPill } from '@/components/PumpPill';
import { tokenConfig } from '@/config/token';
import { withGame } from '@/content/site-map';
import { footerColumns } from '@/content/token-pages';
import { readConfig } from '@/lib/rob-agent/config';
import { FooterView } from './FooterView';
import site from './site.module.css';
import css from './SiteFooter.module.css';

export function SiteFooter() {
  // Launch slot: nothing about the token until NEXT_PUBLIC_PQ402_CA is set. See config/token.ts.
  const { address, pumpUrl } = tokenConfig();
  const columns = footerColumns(address !== null);
  return (
    <FooterView
      columns={readConfig() ? withGame(columns) : columns}
      strip={address && (
        <div className={`${site.container} ${css.strip}`} data-token-strip>
          <div className={css.contract}>
            <a href="/token">$PQPAY</a>
            <code translate="no">{address.slice(0, 22)}<wbr />{address.slice(22)}</code>
            <Copy text={address} what="the $PQPAY contract address" />
          </div>
          {pumpUrl && <a className={css.market} href={pumpUrl}><PumpPill />View on pump.fun</a>}
        </div>
      )}
      mark={pumpUrl && <a href={pumpUrl} aria-label="$PQPAY on pump.fun"><PumpPill className={css.color} /></a>}
    />
  );
}
