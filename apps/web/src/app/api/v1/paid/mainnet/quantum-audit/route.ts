import { mainnetToolRoute } from '@/lib/agent-mainnet';
import { optionsResponse } from '@/lib/cors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Without a payment, HTTP 402 with the terms in SOL, and in USDC when the wallet can take it. With `?status`, whether real payments can be taken now. */
export const GET = mainnetToolRoute('check_wallet');
export const POST = GET;
