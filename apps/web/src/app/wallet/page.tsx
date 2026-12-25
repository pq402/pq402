import { PageIntro, Sections } from '@/components/Page';
import { WalletTool } from '@/components/tools/WalletTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('wallet');

export default function Page() {
  return (
    <>
      <PageIntro page="wallet" eyebrow="Tool">Make a quantum-safe Solana wallet in your browser, see how large post-quantum keys are, and fund the address with test SOL.</PageIntro>
      <Sections><WalletTool /></Sections>
    </>
  );
}
