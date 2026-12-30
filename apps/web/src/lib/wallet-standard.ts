import { inTime } from './in-time';

/**
 * Finds browser wallets through the Wallet Standard's two window events, without a dependency. Phantom, Solflare and most
 * other Solana wallets announce themselves this way. Everything a wallet hands over is checked before it is used.
 */
const CHAIN = 'solana:mainnet';
const CONNECT = 'standard:connect';
const DISCONNECT = 'standard:disconnect';
const SIGN = 'solana:signTransaction';
/** An inline image only, so a wallet's icon can't make the page call another server. */
const ICON = /^data:image\/(?:svg\+xml|png|webp|gif|jpeg);base64,[A-Za-z0-9+/=]+$/;

/** A wallet can close its window without an answer. By then the payment's blockhash has expired too, so a later signature is worth nothing. */
const WALLET_MS = 180_000;

export interface WalletAccount { address: string; chains: readonly string[]; features?: readonly string[] }
interface Features {
  [CONNECT]?: { connect(input?: { silent?: boolean }): Promise<{ accounts: readonly WalletAccount[] }> };
  [DISCONNECT]?: { disconnect(): Promise<void> };
  [SIGN]?: {
    supportedTransactionVersions?: readonly (string | number)[];
    signTransaction(...inputs: { account: WalletAccount; transaction: Uint8Array; chain: string }[]): Promise<readonly { signedTransaction: Uint8Array }[]>;
  };
}
export interface StandardWallet { name: string; icon: string; chains: readonly string[]; features: Features; accounts: readonly WalletAccount[] }

/** Whether this wallet can sign the ordinary Mainnet transaction that a payment needs. */
export function canPay(wallet: unknown): wallet is StandardWallet {
  if (typeof wallet !== 'object' || wallet === null) return false;
  const { name, chains, features } = wallet as Partial<StandardWallet>;
  if (typeof name !== 'string' || !name || !Array.isArray(chains) || !chains.includes(CHAIN) || typeof features !== 'object' || features === null) return false;
  const sign = features[SIGN];
  return typeof features[CONNECT]?.connect === 'function' && typeof sign?.signTransaction === 'function'
    && (!Array.isArray(sign.supportedTransactionVersions) || sign.supportedTransactionVersions.includes('legacy'));
}
export const walletIcon = (wallet: StandardWallet): string | null => (typeof wallet.icon === 'string' && wallet.icon.length < 200_000 && ICON.test(wallet.icon) ? wallet.icon : null);

type Register = (...wallets: unknown[]) => () => void;

/** Calls `onChange` with every wallet that can pay, now and whenever one is added or removed. Returns a function that stops it. */
export function watchWallets(onChange: (wallets: StandardWallet[]) => void, target: EventTarget = window): () => void {
  const found = new Set<StandardWallet>();
  const report = () => onChange([...found]);
  const register: Register = (...wallets) => {
    const added = wallets.filter(canPay).filter((wallet) => !found.has(wallet));
    added.forEach((wallet) => found.add(wallet));
    if (added.length) report();
    return () => { if (added.filter((wallet) => found.delete(wallet)).length) report(); };
  };
  const api = Object.freeze({ register });
  const onRegister = (event: Event) => {
    const callback = (event as CustomEvent<unknown>).detail;
    // A broken wallet mustn't break the checkout, or the wallets after it.
    if (typeof callback === 'function') try { callback(api); } catch { /* It isn't offered. */ }
  };
  target.addEventListener('wallet-standard:register-wallet', onRegister);
  // Wallets that loaded before this page listen for this one.
  target.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api }));
  report();
  return () => target.removeEventListener('wallet-standard:register-wallet', onRegister);
}

export class WalletError extends Error {
  constructor(readonly code: 'rejected' | 'no_account' | 'failed', message: string) { super(message); this.name = 'WalletError'; }
}
/** 4001 is the code wallets use when the person says no. Some only say it in words. */
function toWalletError(error: unknown, name: string): WalletError {
  const { code, message } = (typeof error === 'object' && error !== null ? error : {}) as { code?: unknown; message?: unknown };
  if (code === 4001 || (typeof message === 'string' && /reject|declin|denied|cancel/i.test(message))) return new WalletError('rejected', `You declined in ${name}. Nothing was sent.`);
  return new WalletError('failed', `${name} didn’t finish. Nothing was sent. Unlock the wallet and try again.`);
}

export interface ConnectedWallet {
  name: string;
  address: string;
  /** Resolves to the signed bytes. The wallet doesn't send them. */
  signTransaction(transaction: Uint8Array): Promise<Uint8Array>;
}

/** Asks the wallet for an account. Throws a WalletError if there is none or the person declines. */
export async function connectWallet(wallet: StandardWallet): Promise<ConnectedWallet> {
  let accounts: readonly WalletAccount[];
  try { accounts = (await inTime(wallet.features[CONNECT]!.connect(), WALLET_MS)).accounts; } catch (error) { throw toWalletError(error, wallet.name); }
  const account = (Array.isArray(accounts) ? accounts : []).find((item: WalletAccount) =>
    typeof item?.address === 'string' && Array.isArray(item.chains) && item.chains.includes(CHAIN) && (!Array.isArray(item.features) || item.features.includes(SIGN)));
  if (!account) throw new WalletError('no_account', `${wallet.name} didn’t share a Solana Mainnet account that can sign.`);
  return {
    name: wallet.name,
    address: account.address,
    async signTransaction(transaction) {
      let signed: unknown;
      try { signed = (await inTime(wallet.features[SIGN]!.signTransaction({ account, transaction, chain: CHAIN }), WALLET_MS))[0]?.signedTransaction; } catch (error) { throw toWalletError(error, wallet.name); }
      // Bytes made in an extension's own realm aren't an instance of this page's Uint8Array.
      if (!ArrayBuffer.isView(signed)) throw new WalletError('failed', `${wallet.name} didn’t return a signed transaction. Nothing was sent.`);
      return new Uint8Array(signed.buffer, signed.byteOffset, signed.byteLength).slice();
    },
  };
}
