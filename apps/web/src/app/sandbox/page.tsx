import { PageIntro, Sections } from '@/components/Page';
import { SandboxTool } from '@/components/tools/SandboxTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('sandbox');

export default function Page() {
  return (
    <>
      <PageIntro page="sandbox" render="vault" eyebrow="Solana Edgenet · Test SOL">Watch one program buy a tool call from another over MCP. It gets a payment demand, opens a prepaid session, pays with an ML-DSA-65 voucher and decrypts the ML-KEM-768 encrypted result. Every request is real, and you can read each one.</PageIntro>
      <Sections><SandboxTool /></Sections>
    </>
  );
}
