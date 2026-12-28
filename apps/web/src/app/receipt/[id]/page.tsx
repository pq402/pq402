import { notFound } from 'next/navigation';
import type { CheckoutReceipt } from '@pq402xyz/sdk';
import page from '@/components/page.module.css';
import { ReceiptSheet } from '@/components/pay/ReceiptSheet';
import { site } from '@/config/site';
import { privatePageMetadata } from '@/lib/metadata';
import { parse } from '@/lib/pay-records';
import { DIGEST } from '@/lib/pay-rules';
import { payKeys, read } from '@/lib/pay-store';

type Props = { params: Promise<{ id: string }> };
export const dynamic = 'force-dynamic';

/** Names no seller and no amount, because nobody has checked either. Whoever has the link can read the page, but it isn't listed. */
export const metadata = privatePageMetadata(`Payment receipt | ${site.name}`, 'A payment receipt signed with ML-DSA-65. Your browser checks the signature and every line of the order.');

export default async function Page({ params }: Props) {
  const { id } = await params;
  if (!DIGEST.test(id)) notFound();
  let data: CheckoutReceipt | null;
  try { data = parse<CheckoutReceipt>((await read([payKeys.receipt(id)]))[0])?.value ?? null; } catch { return <Unavailable />; }
  if (!data) notFound();
  return <ReceiptSheet data={{ id: data.id, order: data.order, receipt: data.receipt }} />;
}

const Unavailable = () => (
  <div className={page.section} style={{ paddingTop: '10.6rem' }}>
    <h1 className="title">The receipt can’t be read right now</h1>
    <div className={page.prose} style={{ marginTop: '1.6rem' }}><p>Our store didn’t answer, so we don’t know whether this receipt exists. Receipts are kept permanently. Reload the page in a minute.</p></div>
  </div>
);
