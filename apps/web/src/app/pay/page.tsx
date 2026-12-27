import { PageIntro, Sections } from '@/components/Page';
import { Builder } from '@/components/pay/Builder';
import { DropIn } from '@/components/pay/DropIn';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('pay');

export default function Page() {
  return (
    <>
      <PageIntro page="pay" render="chain" eyebrow="PQ402 Pay">Create a payment link in a minute. Your customers and their AI agents pay the same address, the money goes straight to your wallet, and every payment gets an ML-DSA-65 signed receipt.</PageIntro>
      <Sections><Builder /></Sections>
      <Sections><DropIn /></Sections>
    </>
  );
}
