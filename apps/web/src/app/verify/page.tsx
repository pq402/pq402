import { PageIntro, Sections } from '@/components/Page';
import { VerifyTool } from '@/components/tools/VerifyTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('verify');

export default function Page() {
  return (
    <>
      <PageIntro page="verify" render="receipt" eyebrow="Tool">Paste or upload a PQ402 receipt, or its link. Your browser checks the ML-DSA-65 signature by itself. Once this page has loaded, that works offline. Only fetching a link or an ID needs the network.</PageIntro>
      <Sections><VerifyTool /></Sections>
    </>
  );
}
