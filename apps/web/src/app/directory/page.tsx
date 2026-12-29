import { bubble } from '@/components/dot-matrix/art/bubble';
import { PageIntro, Sections } from '@/components/Page';
import { DirectoryTool } from '@/components/tools/DirectoryTool';
import { intro } from '@/content/directory';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('directory');

export default function Page() {
  return (
    <>
      <PageIntro page="directory" art={bubble} eyebrow="Solana test network · Test SOL" ended={{ lead: intro.ended }}>{intro.up}</PageIntro>
      <Sections><DirectoryTool /></Sections>
    </>
  );
}
