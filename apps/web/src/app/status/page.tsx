import { PageIntro, Sections } from '@/components/Page';
import { LiveFeed } from '@/components/LiveFeed';
import { StatusTool } from '@/components/tools/StatusTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('status');

export default function Page() {
  return (
    <>
      <PageIntro page="status" eyebrow="Network">Current status of PQ402 settlement, Mainnet Bridge Mode and Solana Edgenet, with response times from your browser.</PageIntro>
      <Sections><StatusTool /></Sections>
      <div className="section"><LiveFeed rows={25} /></div>
    </>
  );
}
