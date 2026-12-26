import { inspect, inspectInput } from '@/lib/paid-inspect';
import { paidRoute } from '@/lib/paid';
import { txv2Inspect } from '@/lib/paid-endpoints';
import { optionsResponse } from '@/lib/cors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** GET shows the price, as at every PQ402 paywall. A payment is too large for a header, so it comes by POST. */
export const GET = paidRoute(txv2Inspect, inspectInput, inspect);
export const POST = GET;
