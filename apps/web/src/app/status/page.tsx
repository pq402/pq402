import { PageIntro, Sections } from '@/components/Page';
import { LiveFeed } from '@/components/LiveFeed';
import { StatusTool } from '@/components/tools/StatusTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('status');

export default function Page() {
  return (
    <>
      <PageIntro page="status" eyebrow="Network">Live readings from the PQ402 facilitator and Solana Edgenet, taken from your browser.</PageIntro>
      <Sections><StatusTool /></Sections>
      <div className="section"><LiveFeed rows={25} /></div>
    </>
  );
}
