import { cylinders } from '@/components/dot-matrix/art/cylinders';
import { BudgetBar } from '@/components/Budget';
import { PageIntro, Row, Sections } from '@/components/Page';
import { InspectorTool } from '@/components/tools/InspectorTool';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('inspector');

export default function Page() {
  return (
    <>
      <PageIntro page="inspector" art={cylinders} eyebrow="Read-only · No signature">Read any Solana TransactionV2 byte by byte. See its header, addresses, instructions and signatures drawn to scale, and verify each ML-DSA-44 signature in your browser.</PageIntro>
      <Sections>
        <InspectorTool />
        <Row id="budget" title="Where the bytes go" intro="A transaction with one ML-DSA-44 signer or two, drawn to the scale of the test network’s 8,192-byte limit."><BudgetBar /></Row>
      </Sections>
    </>
  );
}
