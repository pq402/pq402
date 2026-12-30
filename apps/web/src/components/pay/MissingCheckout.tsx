'use client';
import { useParams, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { connectEmbed } from '@/lib/pay-embed';
import { NotFound } from '../NotFound';
import css from './Checkout.module.css';

const TITLE = 'We can’t find this checkout.';
const TEXT = 'Ask the seller for a new link. If you already paid, ask them before you pay again.';

/** A link that doesn't exist. In the dialog of another site it is only the message, without the site's menu and links. */
export function MissingCheckout() {
  const embed = useSearchParams()!.get('embed') === '1';
  const { id } = useParams<{ id: string }>()!;
  // Tells the dialog that the page has loaded, and lets Escape close it.
  useEffect(() => {
    const link = embed ? connectEmbed(id) : null;
    return () => link?.stop();
  }, [embed, id]);
  if (embed) return <div className={`${css.problem} ${css.bare}`}><h1 className="title">{TITLE}</h1><p>{TEXT}</p></div>;
  return (
    <NotFound eyebrow="Checkout Links" title={TITLE} render="chain" links={[['Home', '/'], ['Checkout Links', '/pay'], ['Docs', '/docs'], ['Readiness', '/readiness']]}>
      {TEXT}
    </NotFound>
  );
}
