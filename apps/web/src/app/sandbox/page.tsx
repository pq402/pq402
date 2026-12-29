import { PageIntro, Sections } from '@/components/Page';
import { SandboxTool } from '@/components/tools/SandboxTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('sandbox');

export default function Page() {
  return (
    <>
      <PageIntro page="sandbox" render="vault" eyebrow="Solana test network · Test SOL">Watch one program pay another for a tool call over MCP. The buyer asks for the price, opens a prepaid session, pays with an ML-DSA-65 voucher and decrypts the result with its ML-KEM-768 key. It ran on Solana’s test network, which has ended.</PageIntro>
      <Sections><SandboxTool /></Sections>
    </>
  );
}
