import { arrow } from '@/components/dot-matrix/art/arrow';
import { Demo } from '@/components/Demo';
import { PageIntro, Sections } from '@/components/Page';
import { PlaygroundTool } from '@/components/tools/PlaygroundTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('playground');

export default function Page() {
  return (
    <>
      <PageIntro page="playground" art={arrow} eyebrow="Developers"
        ended={{ lead: 'Call the PQ402 API from your browser. Read the live status and copy each request as curl. Test payments stopped when Solana’s test network ended.' }}>Call the PQ402 API from your browser. Build a post-quantum payment, verify it and settle it on Solana’s test network, then copy the request as curl.</PageIntro>
      <Demo />
      <Sections><PlaygroundTool /></Sections>
    </>
  );
}
