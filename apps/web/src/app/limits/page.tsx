import { sliders } from '@/components/dot-matrix/art/sliders';
import { PageIntro, Sections } from '@/components/Page';
import page from '@/components/page.module.css';
import site from '@/components/site/site.module.css';
import { LimitsTool } from '@/components/tools/LimitsTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('limits');

export default function Page() {
  return (
    <>
      <PageIntro page="limits" art={sliders} title={<>Set the rules before your <b className={site.pixel}>agent</b> spends</>} eyebrow="Solana test network · Test SOL"
        ended={{ eyebrow: 'Spending limits', lead: 'Choose how much an agent may pay, and until when. Then copy the code and test it in the local simulator.' }}>Choose how much an agent may pay, and until when. Then let it buy, and watch your rules stop it.</PageIntro>
      <Sections><noscript><p className={page.note}>Turn on JavaScript to let the agent buy on this page.</p></noscript><LimitsTool /></Sections>
    </>
  );
}
