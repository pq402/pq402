import { PageIntro, Sections } from '@/components/Page';
import { Builder } from '@/components/pay/Builder';
import { DropIn } from '@/components/pay/DropIn';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('pay');

export default function Page() {
  return (
    <>
      <PageIntro page="pay" render="chain" title="Get paid in SOL or USDC with one link" eyebrow="Checkout Links">Create a checkout link and share it with customers and AI agents. Payments go straight to your wallet, and each one comes with a receipt signed with ML-DSA-65. Track sales in your <a href="/pay/dashboard">dashboard</a>.</PageIntro>
      <Sections><Builder /></Sections>
      <div data-rise><Sections><DropIn /></Sections></div>
    </>
  );
}
