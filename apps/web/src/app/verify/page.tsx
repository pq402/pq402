import { PageIntro, Sections } from '@/components/Page';
import { VerifyTool } from '@/components/tools/VerifyTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('verify');

export default function Page() {
  return (
    <>
      <PageIntro page="verify" eyebrow="Tool">Paste a receipt or a transaction ID. Your browser checks the post-quantum signatures itself, then looks for the transaction on Edgenet.</PageIntro>
      <Sections><VerifyTool /></Sections>
    </>
  );
}
