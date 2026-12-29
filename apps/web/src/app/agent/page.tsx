import { sliders } from '@/components/dot-matrix/art/sliders';
import { PageIntro, Sections } from '@/components/Page';
import { AgentTabs } from '@/components/tools/AgentTabs';
import page from '@/components/page.module.css';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('agent');

export default function Page() {
  return (
    <>
      <PageIntro page="agent" art={sliders} title="Give agents spending power and keep control" eyebrow="Post-quantum authorization and receipts" ended={{ lead: 'Set a limit and give the agent a task. It buys live data with SOL from your wallet.' }}>Set a limit and give the agent a task. It buys live data with SOL from your wallet, or with free test SOL.</PageIntro>
      <Sections><noscript><p className={page.note}>Turn on JavaScript to give an agent a task on this page.</p></noscript><AgentTabs /></Sections>
    </>
  );
}
