import type { Metadata } from 'next';
import { PageIntro, Sections } from '@/components/Page';
import { Dashboard } from '@/components/pay/Dashboard';
import { pageMetadata } from '@/lib/metadata';

/** The page can hold a token in its address for a moment, so nothing here is sent on as a referrer. */
export const metadata: Metadata = { ...pageMetadata('payDashboard'), referrer: 'no-referrer' };

export default function Page() {
  return (
    <>
      <PageIntro page="payDashboard" eyebrow="Checkout Links">See your checkout links, settled payments and webhook deliveries. Your merchant token opens the dashboard, and your wallet address opens its public view.</PageIntro>
      <Sections><Dashboard /></Sections>
    </>
  );
}
