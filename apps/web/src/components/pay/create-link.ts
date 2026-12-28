import type { PaymentLinkInput, PublicCheckout } from '@pq402xyz/sdk';
import { api, CheckoutError } from '@/lib/pay-client-flow';

/** Where the link went. `unchecked` is a token whose account couldn't be looked up before the link was made. */
export type Account = 'new' | 'existing' | 'empty' | 'unchecked';
export type Made = { link: PublicCheckout; webhook: boolean; newToken: string | null; account: Account };

/**
 * Creates the link. PQ402 takes any well-formed token, because an API user can make one, so a mistyped token opens an account
 * of its own. The account is looked up first: once the link exists, nothing tells the two apart.
 */
export async function createLink(input: PaymentLinkInput, token: string): Promise<Made> {
  const account: Account = !token ? 'new' : await api('/pay/dashboard', { token }).then(
    () => 'existing' as const,
    (error: unknown) => (error instanceof CheckoutError && error.code === 'invalid_merchant_token' ? 'empty' as const : 'unchecked' as const),
  );
  const body = await api<{ link: PublicCheckout; merchantToken?: string }>('/pay/links', { body: input, token: token || undefined });
  return { link: body.link, webhook: Boolean(input.webhookUrl), newToken: body.merchantToken ?? null, account };
}
