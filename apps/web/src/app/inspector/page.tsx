import { BudgetBar } from '@/components/Budget';
import { PageIntro, Row, Sections } from '@/components/Page';
import { InspectorTool } from '@/components/tools/InspectorTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('inspector');

export default function Page() {
  return (
    <>
      <PageIntro page="inspector" eyebrow="Tool">Take a Solana TransactionV2 apart, byte by byte, and verify its ML-DSA-44 signatures in your browser. Open a recent settlement, or paste your own.</PageIntro>
      <Sections>
        <InspectorTool />
        <Row id="budget" title="Where the bytes go" intro="A transaction with one ML-DSA-44 signer or two, drawn to the scale of Edgenet’s 8,192-byte limit."><BudgetBar /></Row>
      </Sections>
    </>
  );
}
