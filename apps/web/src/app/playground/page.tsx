import { PageIntro, Sections } from '@/components/Page';
import { PlaygroundTool } from '@/components/tools/PlaygroundTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('playground');

export default function Page() {
  return (
    <>
      <PageIntro page="playground" eyebrow="Tool">Call the live facilitator. Sign a quantum-safe Solana transaction, verify it, settle it, then try to spend it twice.</PageIntro>
      <Sections><PlaygroundTool /></Sections>
    </>
  );
}
