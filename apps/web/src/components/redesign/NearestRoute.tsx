'use client';
import { usePathname } from 'next/navigation';
import { useSyncExternalStore } from 'react';
import { nearestRoute } from '@/lib/nearest-route';

const never = () => () => {};

/** The page the visitor most likely meant. Only the browser knows the address, because one prebuilt page answers them all. */
export function NearestRoute({ label, className }: { label: string; className?: string }) {
  const path = usePathname()!;
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  const href = inBrowser ? nearestRoute(path) : null;
  return href && <p className={className}>{label}: <a href={href}>{href}</a></p>;
}
