'use client';
import { useEffect } from 'react';
import { useReducedMotion } from '@/lib/media';
import { startScroll } from '@/lib/scroll';

export function ScrollRoot() {
  const reduced = useReducedMotion();
  useEffect(() => startScroll(!reduced), [reduced]);
  return null;
}
