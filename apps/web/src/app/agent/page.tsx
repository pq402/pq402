import { PageIntro, Sections } from '@/components/Page';
import { AgentTool } from '@/components/tools/AgentTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('agent');

export default function Page() {
  return (
    <>
      <PageIntro page="agent" eyebrow="Tool">Sign a spending limit for an AI agent with ML-DSA-65. Then let the agent pay for an API over HTTP 402, once inside the limit and once above it.</PageIntro>
      <Sections><AgentTool /></Sections>
    </>
  );
}
