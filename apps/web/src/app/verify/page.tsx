import { PageIntro, Sections } from '@/components/Page';
import { VerifyTool } from '@/components/tools/VerifyTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('verify');

export default function Page() {
  return (
    <>
      <PageIntro page="verify" render="receipt" eyebrow="Tool">Verify any PQ402 receipt in your browser. Paste it, open its file or use its link, and this page checks who signed it and whether anything was changed. Once the page has loaded, pasted receipts and files verify offline.</PageIntro>
      <Sections><VerifyTool /></Sections>
    </>
  );
}
