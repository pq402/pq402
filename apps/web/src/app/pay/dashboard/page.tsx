import type { Metadata } from 'next';
import { PageIntro, Sections } from '@/components/Page';
import { Dashboard } from '@/components/pay/Dashboard';
import { pageMetadata } from '@/lib/metadata';

/** The page can hold a token in its address for a moment, so nothing here is sent on as a referrer. */
export const metadata: Metadata = { ...pageMetadata('payDashboard'), referrer: 'no-referrer' };

export default function Page() {
  return (
    <>
      <PageIntro page="payDashboard" eyebrow="PQ402 Pay">Links, settled payments and webhook deliveries, with no account to create. Your merchant token opens the private view.</PageIntro>
      <Sections><Dashboard /></Sections>
    </>
  );
}
