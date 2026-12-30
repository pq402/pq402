import { PageIntro, Sections } from '@/components/Page';
import { VerifyTool } from '@/components/tools/VerifyTool';
import page from '@/components/page.module.css';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('verify');

export default function Page() {
  return (
    <>
      <PageIntro page="verify" render="receipt" title="Cryptographic proof of every PQ402 payment" eyebrow="Receipt Verifier">Paste a receipt, open its file or use its link. This page checks who signed it and whether anything changed, and it works offline once loaded.</PageIntro>
      <Sections><noscript><p className={page.note}>Turn on JavaScript to check a receipt on this page.</p></noscript><VerifyTool /></Sections>
    </>
  );
}
