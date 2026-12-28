'use client';
import { Fragment } from 'react';
import { useTestNetwork } from '@/lib/test-network-client';
import { TEST_NETWORK_WORDS } from '@/lib/test-network-rules';
import css from './TestNetworkNotice.module.css';

const WORKS = [
  { href: '/pay', label: 'Mainnet checkouts', mainnet: true },
  { href: '/check', label: 'Wallet Check' },
  { href: '/readiness', label: 'Readiness' },
  { href: '/verify', label: 'offline receipt verification' },
];

/**
 * Nothing while the test network is up. `children` says what the outage means for something that is open in the tool, such as a
 * payment without a result. `brief` leaves out the links, for a second notice on the same page or inside a checkout.
 */
export function TestNetworkNotice({ children, brief, className = '' }: { children?: React.ReactNode; brief?: boolean; className?: string }) {
  const { state, mainnet } = useTestNetwork();
  if (state === 'up') return null;
  const { title, text } = TEST_NETWORK_WORDS[state];
  const works = WORKS.filter((one) => !one.mainnet || mainnet);
  return (
    <div className={`${css.notice} ${className}`} role="status">
      <p><strong>{title}</strong></p>
      <p>{text}</p>
      {children && <p>{children}</p>}
      {!brief && <p>Still working: {works.map(({ href, label }, i) => <Fragment key={href}>{i > 0 && (i === works.length - 1 ? ' and ' : ', ')}<a href={href}>{label}</a></Fragment>)}.</p>}
    </div>
  );
}
