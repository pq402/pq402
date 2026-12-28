import { sliders } from '@/components/dot-matrix/art/sliders';
import { PageIntro, Sections } from '@/components/Page';
import { AgentTabs } from '@/components/tools/AgentTabs';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('agent');

export default function Page() {
  return (
    <>
      <PageIntro page="agent" art={sliders} eyebrow="Solana Edgenet · Test SOL">Give an AI agent a budget it can’t exceed through PQ402. Sign a spending limit and PQ402 refuses any payment above it, or fund a session once and pay for each call with a signed voucher. The <a href="/sandbox">Agent Sandbox</a> runs a full purchase over MCP.</PageIntro>
      <Sections><AgentTabs /></Sections>
    </>
  );
}
