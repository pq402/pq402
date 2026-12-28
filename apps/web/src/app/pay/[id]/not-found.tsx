import { Suspense } from 'react';
import { MissingCheckout } from '@/components/pay/MissingCheckout';

export default function CheckoutNotFound() {
  return <Suspense><MissingCheckout /></Suspense>;
}
