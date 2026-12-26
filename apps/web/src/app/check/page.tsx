import { redirect } from 'next/navigation';
import { CheckPage } from '@/components/tools/CheckPage';
import { reportPath } from '@/content/check';
import { parseAddress } from '@/lib/exposure';
import { pageMetadata } from '@/lib/metadata';

type Props = { searchParams: Promise<{ wallet?: string | string[] }> };

export const metadata = pageMetadata('check');

/** Links shared before 26 December 2026 are /check?wallet=…, and still open their report. */
export default async function Page({ searchParams }: Props) {
  const { wallet } = await searchParams;
  const address = parseAddress(wallet);
  if (address) redirect(reportPath(address));
  return <CheckPage badLink={Boolean(wallet)} />;
}
