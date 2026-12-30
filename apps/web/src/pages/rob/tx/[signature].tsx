import type { GetServerSideProps, InferGetServerSidePropsType } from 'next';
import Head from 'next/head';
import css from '@/components/rob/Rob.module.css';
import { tags } from '@/components/rob/tags';
import site from '@/components/site/site.module.css';
import { PLACE } from '@/content/rob-agent';
import { isSignature, readConfig } from '@/lib/rob-agent/config';
import { why } from '@/lib/rob-agent/outcome';
import { readTransaction, rpc, type Transaction } from '@/lib/rob-agent/rpc';

type Props = { signature: string; tx: Transaction | 'unreachable' | null };
export const getServerSideProps: GetServerSideProps<Props> = async ({ params }) => {
  const signature = String(params?.signature), config = readConfig();
  if (config?.cluster !== 'local' || !isSignature(signature)) return { notFound: true };
  return { props: { signature, tx: await readTransaction(rpc(config.rpcUrl), signature).catch(() => 'unreachable' as const) } };
};

/** A public explorer can't see a chain on this computer, so this shows the node's own answer. On Devnet the links go to an explorer. */
export default function Page({ signature, tx }: InferGetServerSidePropsType<typeof getServerSideProps>) {
  const found = tx !== null && tx !== 'unreachable' && tx.meta ? tx : null;
  return <>
    <Head>{tags('A transaction on the local chain | PQ402', 'What the local node returned for one transaction.')}</Head>
    <section className={`${site.band} ${site.paper}`}>
      <div className={`${site.container} ${css.tx}`}>
        <h1>{found ? (found.meta!.err ? 'This transaction was refused' : 'This transaction went through') : tx === null ? 'The chain doesn’t show this transaction' : 'The local chain can’t be reached'}</h1>
        {found?.meta!.err && <p>{why(found.meta!.err)} Nothing in this transaction took effect, apart from its fee.</p>}
        <p>{PLACE.local.label}</p>
        {found && (
          <>
            <dl>
              <div><dt>Signature</dt><dd className={site.mono}>{signature}</dd></div>
              <div><dt>Block slot</dt><dd>{found.slot.toLocaleString('en-US')}</dd></div>
              {found.blockTime ? <div><dt>Time</dt><dd>{new Date(found.blockTime * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC')}</dd></div> : null}
              <div><dt>Error</dt><dd className={site.mono}>{found.meta!.err ? JSON.stringify(found.meta!.err) : 'None'}</dd></div>
            </dl>
            <pre tabIndex={0} aria-label="Program log">{(found.meta!.logMessages ?? []).join('\n')}</pre>
          </>
        )}
        <p><a href="/rob">Back to the vault</a></p>
      </div>
    </section>
  </>;
}
