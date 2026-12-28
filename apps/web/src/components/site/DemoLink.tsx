'use client';
import type { ReactNode } from 'react';

/** Goes to the product window and asks it to show the live demo. Without JavaScript it is a plain anchor. */
export function DemoLink({ className, children }: { className?: string; children: ReactNode }) {
  const go = (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    window.dispatchEvent(new CustomEvent('pq402:demo'));
  };
  return <a href="/#product" className={className} onClick={go}>{children}</a>;
}
