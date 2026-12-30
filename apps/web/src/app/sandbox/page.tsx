import { PageIntro, Sections } from '@/components/Page';
import { SandboxTool } from '@/components/tools/SandboxTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('sandbox');

export default function Page() {
  return (
    <>
      <PageIntro page="sandbox" render="vault" eyebrow="Solana test network · Test SOL"
        ended={{ lead: 'See how one program pays another for a tool call over MCP. The buyer asks for the price, opens a prepaid session, pays with an ML-DSA-65 voucher and decrypts the result with its ML-KEM-768 key. It ran on Solana’s test network, which has ended.' }}>Watch one program pay another for a tool call over MCP. The buyer asks for the price, opens a prepaid session, pays with an ML-DSA-65 voucher and decrypts the result with its ML-KEM-768 key. Open any request to read it in full.</PageIntro>
      <Sections><SandboxTool /></Sections>
    </>
  );
}
