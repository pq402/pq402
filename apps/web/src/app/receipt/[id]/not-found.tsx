import { NotFound } from '@/components/NotFound';

export default function ReceiptNotFound() {
  return (
    <NotFound eyebrow="Receipt" title="We can’t find this receipt." render="receipt" links={[['Verify a receipt', '/verify'], ['Home', '/'], ['PQ402 Pay', '/pay'], ['Docs', '/docs']]}>
      Check that the link is complete, or ask whoever sent it to share it again. If you have the receipt itself, the verifier can check it without a link.
    </NotFound>
  );
}
