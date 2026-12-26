import { PageIntro, Sections } from '@/components/Page';
import { VerifyTool } from '@/components/tools/VerifyTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('verify');

export default function Page() {
  return (
    <>
      <PageIntro page="verify" eyebrow="Tool">Your browser checks the ML-DSA-65 signature on a PQ402 receipt by itself. Once this page has loaded, that works offline.</PageIntro>
      <Sections><VerifyTool /></Sections>
    </>
  );
}
