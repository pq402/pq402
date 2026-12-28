import { NotFound } from '@/components/NotFound';

export default function CheckoutNotFound() {
  return (
    <NotFound eyebrow="PQ402 Pay" title="We can’t find this checkout." render="chain" links={[['Home', '/'], ['PQ402 Pay', '/pay'], ['Docs', '/docs'], ['Readiness', '/readiness']]}>
      Nothing was charged. Ask the seller for a new link.
    </NotFound>
  );
}
