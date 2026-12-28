import { NotFound } from '@/components/NotFound';
import { notFoundMetadata } from '@/lib/metadata';

export const metadata = notFoundMetadata;

export default function Page() {
  return (
    <NotFound eyebrow="404 Not Found" title="HTTP 404: Wrong status code." render="vault" links={[['Home', '/'], ['Checkout Links', '/pay'], ['Docs', '/docs'], ['Readiness', '/readiness']]}>
      We handle 402s, not this route. The page you’re looking for doesn’t exist or moved.
    </NotFound>
  );
}
