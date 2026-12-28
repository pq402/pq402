'use client';
import { useEffect } from 'react';
import 'lenis/dist/lenis.css';
import { startScroll } from '@/lib/scroll';

export function ScrollRoot() {
  useEffect(() => startScroll(), []);
  return null;
}
