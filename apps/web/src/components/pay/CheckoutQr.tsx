'use client';
import { useEffect, useRef, useState } from 'react';
import type { PublicCheckout } from '@pq402xyz/sdk';
import { api, CheckoutError, requestQr, type OrderInput, type QrAttempt, type Shown } from '@/lib/pay-client-flow';
import { forget, keepUnlockKey, readSaved, save, type SavedPayment } from '@/lib/pay-client-store';
import { isFramed } from '@/lib/pay-client-window';
import { qrPath } from '@/lib/qr';
import page from '../page.module.css';
import css from './Checkout.module.css';

type Saved = Extract<SavedPayment, { state: 'qr' }>;
type Status = { state: 'waiting' | 'processing' | 'paid' | 'expired' | 'failed'; receiptId?: string };
const POLL_MS = 2_500;

/** A Solana Pay code for a phone wallet. This tab signs the authorization, and the phone gets the transaction that names it. */
export function QrPay({ checkout, preview, readOrder, shown, onPaid, onPending }: { checkout: PublicCheckout; preview: boolean; readOrder: () => OrderInput | null; shown: Shown; onPaid: (receiptId: string, saved: Saved) => Promise<void>; /** Whether a payment from a phone may be on its way. */ onPending: (pending: boolean) => void }) {
  const [attempt, setAttempt] = useState<(Saved & { qr?: QrAttempt }) | null>(null);
  const [state, setState] = useState<Status['state']>('waiting');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const paid = useRef(onPaid);
  useEffect(() => { paid.current = onPaid; }, [onPaid]);

  // A code from before a reload can still be paid, so its result is looked up again.
  useEffect(() => {
    if (preview) return;
    const saved = readSaved(checkout.id);
    if (saved?.state === 'qr') setAttempt(saved);
  }, [preview, checkout.id]);

  const attemptId = attempt?.attemptId;
  useEffect(() => {
    if (!attempt || !attemptId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      try {
        const status = document.hidden ? null : await api<Status>(`/pay/qr/${attemptId}/status`);
        if (stopped) return;
        if (status) {
          setState(status.state);
          if (status.state === 'processing') onPending(true);
          if (status.state === 'paid' && status.receiptId) { await paid.current(status.receiptId, attempt); return; }
          if (status.state === 'expired' || status.state === 'failed') {
            forget(checkout.id);
            setAttempt(null);
            onPending(false);
            setProblem(status.state === 'expired' ? 'The QR code expired before it was paid. Show a new one to pay.' : 'The payment failed on Mainnet and no money reached the seller. Try again.');
            return;
          }
        }
      } catch (error) {
        if (stopped) return;
        if (error instanceof CheckoutError && /not_found/.test(error.code)) { forget(checkout.id); setAttempt(null); onPending(false); setProblem('This QR code no longer exists. If you paid with it, ask the seller before you pay again.'); return; }
        // Any other failure passes. The next look may work.
      }
      timer = setTimeout(() => void look(), POLL_MS);
    };
    void look();
    return () => { stopped = true; clearTimeout(timer); };
  }, [attempt, attemptId, checkout.id, onPending]);

  async function start() {
    if (preview || busy) return;
    const input = readOrder();
    if (!input) return;
    setBusy(true); setProblem('');
    try {
      const { saved, qr } = await requestQr(checkout.id, input, shown);
      save(checkout.id, saved);
      if (saved.unlockKey) keepUnlockKey(saved.unlockKey);
      setState('waiting');
      setAttempt({ ...saved, qr });
    } catch (error) { setProblem(error instanceof CheckoutError ? error.message : 'The QR code couldn’t be created. Nothing was charged. Try again.'); } finally { setBusy(false); }
  }

  if (!attempt) return (
    <>
      <button type="button" className={page.button} data-quiet aria-disabled={preview || busy} onClick={() => void start()}>{busy ? 'Creating QR code' : 'Show QR code for a phone wallet'}</button>
      {problem && <p className={page.error} role="alert">{problem}</p>}
    </>
  );
  const code = attempt.qr && qrPath(attempt.qr.url);
  return (
    <div className={css.qr}>
      {code && state === 'waiting' && <svg viewBox={`0 0 ${code.size} ${code.size}`} role="img" aria-label="QR code to pay with a phone wallet" shapeRendering="crispEdges"><rect width="100%" height="100%" fill="#fff" /><path d={code.path} fill="#000" /></svg>}
      <div>
        <p role="status">{state === 'processing' ? 'Your payment is being confirmed. Don’t pay again.' : code ? 'Scan the code with a Solana wallet on your phone. This page updates when you have paid.' : 'Checking whether your last QR code was paid.'}</p>
        {code && state === 'waiting' && <p className={css.small}>Works until {new Date(attempt.qr!.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Use it once.{attempt.unlockKey && ' Your purchase opens in this browser, so keep this page open.'}</p>}
        {/* Not in a frame, where the site around it could hide what a click does. */}
        {code && state === 'waiting' && !isFramed() && <a className={css.textButton} href={attempt.qr!.url}>Open a wallet on this device</a>}
      </div>
    </div>
  );
}
