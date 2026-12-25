import { Prose, Row, Sections } from '@/components/Page';
import { notFoundMetadata } from '@/lib/metadata';

export const metadata = notFoundMetadata;

export default function NotFound() {
  return (
    <div style={{ paddingTop: '10.6rem' }}>
      <Sections>
        <Row title="This page doesn’t exist">
          <Prose><p>Try the <a href="/">home page</a>, the <a href="/docs">documentation</a> or the <a href="/verify">receipt verifier</a>.</p></Prose>
        </Row>
      </Sections>
    </div>
  );
}
