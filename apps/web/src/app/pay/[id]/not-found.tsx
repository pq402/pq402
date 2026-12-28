import { NotFound } from '@/components/NotFound';

export default function CheckoutNotFound() {
  return (
    <NotFound eyebrow="Checkout Links" title="We can’t find this checkout." render="chain" links={[['Home', '/'], ['Checkout Links', '/pay'], ['Docs', '/docs'], ['Readiness', '/readiness']]}>
      Nothing was charged. Ask the seller for a new link.
    </NotFound>
  );
}
