'use client';
import { createContext, useContext, type ReactNode } from 'react';
import { NOT_ASKED, useTestNetwork } from '@/lib/test-network-client';

/** Whether the page was built after the test network was due to end. It decides the first HTML, for readers without scripts too. */
const Built = createContext(false);
export const NetworkAtBuild = ({ ended, children }: { ended: boolean; children: ReactNode }) => <Built value={ended}>{children}</Built>;

/** The server's answer wins as soon as there is one, so an extended network brings the other words back. An outage before the end changes nothing here. */
export function useNetworkEnded(): boolean {
  const built = useContext(Built), now = useTestNetwork();
  return now === NOT_ASKED ? built : now.state === 'ended';
}

/** Words that would be false once Solana's test network has ended, next to the ones that replace them. */
export const ByNetwork = ({ up, ended }: { up: ReactNode; ended: ReactNode }) => (useNetworkEnded() ? ended : up);
