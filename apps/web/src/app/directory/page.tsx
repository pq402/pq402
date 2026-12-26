import { PageIntro, Sections } from '@/components/Page';
import { DirectoryTool } from '@/components/tools/DirectoryTool';
import { intro } from '@/content/directory';
import { pageMetadata } from '@/lib/metadata';

export const metadata = pageMetadata('directory');

export default function Page() {
  return (
    <>
      <PageIntro page="directory" eyebrow="Solana Edgenet · Test SOL">{intro}</PageIntro>
      <Sections><DirectoryTool /></Sections>
    </>
  );
}
