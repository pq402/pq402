import { PageIntro, Sections } from '@/components/Page';
import { Builder } from '@/components/pay/Builder';
import { DropIn } from '@/components/pay/DropIn';
import page from '@/components/page.module.css';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('pay');

export default function Page() {
  return (
    <>
      <PageIntro page="pay" render="chain" title="Accept payments from people and agents" eyebrow="Checkout Links">Share one checkout link. SOL or USDC goes straight to your wallet, with a signed receipt for every order. Track sales in your <a href="/pay/dashboard">dashboard</a>.</PageIntro>
      <Sections><noscript><p className={page.note}>Turn on JavaScript to create a checkout link on this page.</p></noscript><Builder /></Sections>
      <div data-rise><Sections><DropIn /></Sections></div>
    </>
  );
}
