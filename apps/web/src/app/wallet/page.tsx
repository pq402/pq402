import { plus } from '@/components/dot-matrix/art/plus';
import { PageIntro, Sections } from '@/components/Page';
import { WalletTool } from '@/components/tools/WalletTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('wallet');

export default function Page() {
  return (
    <>
      <PageIntro page="wallet" art={plus} eyebrow="Solana test network · Test SOL"
        ended={{ eyebrow: 'ML-DSA-44 · TransactionV2', lead: 'Create a post-quantum Solana wallet in your browser. You get an ML-DSA-44 key and its Solana address.' }}>Create a post-quantum Solana wallet in your browser. You get an ML-DSA-44 key, its Solana address and test SOL to spend.</PageIntro>
      <Sections><WalletTool /></Sections>
    </>
  );
}
