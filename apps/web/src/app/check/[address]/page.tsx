import { CheckPage } from '@/components/tools/CheckPage';
import { addressFromPath, sharedReportMetadata } from '@/lib/report-card';
import { solPrice } from '@/lib/sol-price';

type Props = { params: Promise<{ address: string }> };

/** The SOL price is read for each visit, so the page is never built ahead of time. */
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: Props) {
  return sharedReportMetadata((await params).address);
}

export default async function Page({ params }: Props) {
  const address = addressFromPath((await params).address);
  return <CheckPage price={solPrice()} wallet={address ?? undefined} badLink={!address} />;
}
