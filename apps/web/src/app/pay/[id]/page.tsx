import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { Checkout } from '@/components/pay/Checkout';
import { privatePageMetadata } from '@/lib/metadata';
import { formatAmount } from '@/lib/pay-client';
import { publicCheckout } from '@/lib/pay-checkout';
import { payOrigin } from '@/lib/pay-http';
import { CHECKOUT_ID } from '@/lib/pay-rules';
import { loadCheckout } from '@/lib/pay-settle';

export const dynamic = 'force-dynamic';
type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Once per request, for the title and the page. If the store is down, this throws and error.tsx says so: a checkout never looks missing. */
const load = cache(async (id: string) => {
  const found = CHECKOUT_ID.test(id) ? await loadCheckout(id) : null;
  if (!found) return null;
  const asked = await headers();
  const address = `${asked.get('x-forwarded-proto')?.split(',')[0] ?? 'https'}://${asked.get('host')}`;
  // The same rule as in the API for which addresses count as this site.
  return publicCheckout(found, payOrigin(new Request(URL.canParse(address) ? address : 'https://pq402.com')));
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const checkout = await load((await params).id);
  const title = checkout ? `Pay ${formatAmount(checkout.subtotal, checkout.asset, checkout.network)} to ${checkout.merchantName}` : 'Checkout not found';
  return { ...privatePageMetadata(title, 'A PQ402 checkout. The money goes straight to the seller’s wallet, and the receipt is signed with ML-DSA-65.'), referrer: 'no-referrer' };
}

export default async function CheckoutPage({ params, searchParams }: Props) {
  const [{ id }, { embed }] = await Promise.all([params, searchParams]);
  const checkout = await load(id);
  if (!checkout) notFound();
  return <Checkout checkout={checkout} embed={embed === '1'} />;
}
