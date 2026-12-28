import type { ReactNode } from 'react';
import { Search, Sidebar } from '@/components/docs/client';
import css from '@/components/docs/docs.module.css';

export default function DocsLayout({ children }: { children: ReactNode }) {
  return <div className={css.shell}><Sidebar />{children}<Search /></div>;
}
