import { PageIntro, Sections } from '@/components/Page';
import { AgentTabs } from '@/components/tools/AgentTabs';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('agent');

export default function Page() {
  return (
    <>
      <PageIntro page="agent" eyebrow="Tool">Sign a spending limit for an AI agent with ML-DSA-65. Then let the agent pay for an API over HTTP 402, once inside the limit and once above it. Or open a session: one deposit, then fast calls that each carry a signed voucher. The <a href="/sandbox">sandbox</a> shows two agents doing this over MCP.</PageIntro>
      <Sections><AgentTabs /></Sections>
    </>
  );
}
