import { MAINNET_NOTE } from '@/components/home/content';
import { home } from '@/content/home-copy';
import band from './band.module.css';
import { DotField } from './DotMatrix';
import css from './ProductShowcaseBand.module.css';
import { Checkout } from './showcase/Checkout';
import { Agent, Scanner, Wallet } from './showcase/panels';
import { Showcase } from './showcase/Showcase';

const places = [
  { label: 'Checkout Links', href: '/pay', tab: 'checkout', icon: 'M2 4h12v8.5H2zM2 7h12M4.5 10H7' },
  { label: 'Agent Sandbox', href: '/sandbox', tab: 'agent', icon: 'M2.5 3h11v10h-11zM5 6.2 7 8l-2 1.8M8.5 10H11' },
  { label: 'Wallet Check', href: '/check', tab: 'wallet', icon: 'M8 1.8 13 4v4c0 3-2 5-5 6.2C5 13 3 11 3 8V4zM6 8l1.5 1.5L10.2 6.6' },
  { label: 'Readiness', href: '/readiness', tab: 'scanner', icon: 'M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3M4.5 8h7' },
  { label: 'Receipts', href: '/verify', icon: 'M3.5 1.8h9v12.4l-2.2-1.4L8 14.2l-2.3-1.4-2.2 1.4zM6 5.5h4M6 8.5h4' },
  { label: 'Status', href: '/status', icon: 'M1.8 8.5h3l1.7-5 3 9 1.7-4h3' },
];

export function ProductShowcaseBand() {
  const { title, lead, label, tabs } = home.showcase;
  return (
    <section id="showcase" className={`${band.band} ${band.light}`}>
      <div className={band.center}><h2 className={band.title}>{title}</h2><p className={band.lead}>{lead}</p></div>
      <Showcase
        label={label}
        places={places}
        field={<DotField from="bottom" className={css.dots} />}
        tabs={[
          { id: 'checkout', tab: tabs.checkout.tab, network: 'Solana Mainnet', access: 'SOL and USDC', panel: <Checkout copy={tabs.checkout} note={MAINNET_NOTE} /> },
          { id: 'agent', tab: tabs.agent.tab, network: 'Solana Edgenet', access: 'Test SOL', panel: <Agent copy={tabs.agent} /> },
          { id: 'wallet', tab: tabs.wallet.tab, network: 'Solana Mainnet', access: 'Read-only', panel: <Wallet copy={tabs.wallet} /> },
          { id: 'scanner', tab: tabs.scanner.tab, network: 'Public GitHub code', access: 'Static checks', panel: <Scanner copy={tabs.scanner} /> },
        ]}
      />
    </section>
  );
}
