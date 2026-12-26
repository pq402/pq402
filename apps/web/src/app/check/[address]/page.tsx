import { CheckPage } from '@/components/tools/CheckPage';
import { addressFromPath, sharedReportMetadata } from '@/lib/report-card';

type Props = { params: Promise<{ address: string }> };

export async function generateMetadata({ params }: Props) {
  return sharedReportMetadata((await params).address);
}

export default async function Page({ params }: Props) {
  const address = addressFromPath((await params).address);
  return <CheckPage wallet={address ?? undefined} badLink={!address} />;
}
