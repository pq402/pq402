import type { GetServerSideProps, InferGetServerSidePropsType } from 'next';
import Head from 'next/head';
import { RobAgent } from '@/components/rob/RobAgent';
import { PICTURE, tags } from '@/components/rob/tags';
import type { Target } from '@/lib/rob-agent/attacks';
import { attackScript } from '@/lib/rob-agent/attack-script';
import { leakedKeys, placesOf, readConfig } from '@/lib/rob-agent/config';

type Props = { target: Target; script: string };
/**
 * There is no page at all without ROB_AGENT_CONFIG. The addresses and the four leaked keys come with the page, so it also works while our server is closed.
 * Everything that changes is read in the browser.
 */
export const getServerSideProps: GetServerSideProps<Props> = async () => {
  const config = readConfig();
  if (!config) return { notFound: true };
  return { props: { target: { places: placesOf(config), keys: leakedKeys(config), agentPublicKey: config.agentPublicKey }, script: attackScript(config) } };
};

/** It's in src/pages because of its frame. See _app.tsx. */
export default function Page({ target, script }: InferGetServerSidePropsType<typeof getServerSideProps>) {
  return <>
    {/* The picture says Devnet, so a local run has none. */}
    <Head>{tags('We leaked the keys. Rob this agent. | PQ402', 'Attack an agent’s vault with four leaked keys, using test SOL. The owner’s key stays secret.', target.places.cluster === 'devnet' ? PICTURE : undefined)}</Head>
    <script dangerouslySetInnerHTML={{ __html: EARLY }} />
    <RobAgent target={target} script={script} />
  </>;
}
/** On a slow phone the button can be seen a second or two before the page's script runs. This keeps a press until then. */
const EARLY = "addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-rob=first]'),d=document.documentElement.dataset;if(b&&!d.rob){d.rob='pressed';b.dataset.early=''}},true)";
