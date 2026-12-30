'use client';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { PublicCheckout } from '@pq402xyz/sdk';
import { api, CheckoutError, requestQr, type OrderInput, type QrAttempt, type Shown } from '@/lib/pay-client-flow';
import { keepCode, keepUnlockKey, type SavedCode } from '@/lib/pay-client-store';
import { isFramed } from '@/lib/pay-client-window';
import { qrPath } from '@/lib/qr';
import page from '../page.module.css';
import css from './Checkout.module.css';

/** A code whose end isn't known yet. */
export type Code = SavedCode & {
  /** Only if this page made it and still shows it. */
  qr?: QrAttempt;
  /** The buyer said that they didn't pay with it. It is still watched. */
  waived?: boolean;
  /** The last look found it unpaid, and it is shown or waived, so the other ways to pay may be offered next to it. */
  clear?: boolean;
};
type Status = { state: 'waiting' | 'processing' | 'paid' | 'expired' | 'failed'; receiptId?: string };
const POLL_MS = 2_500;
/** PQ402 goes on with a look that the page gave up on, so the next one finds what it found. */
const LOOK_MS = 20_000;
/** One look can fail by chance. After this many in a row, the page can't tell any more whether the code was paid. */
const LOST_AFTER = 2;

/** `lost` means that PQ402 didn't answer the last looks, and `shown` that this page made the code. */
export function qrWords(state: Status['state'], lost: boolean, shown: boolean): string {
  if (state === 'paid') return 'Your payment arrived, so don’t pay again. This page is loading your receipt.';
  if (lost) return 'PQ402 isn’t answering, so this page can’t tell whether you paid. If you approved the payment on your phone, don’t pay again. Your wallet shows it if you did. This page keeps checking.';
  if (state === 'processing') return 'Your payment is being confirmed. Don’t pay again.';
  return shown ? 'Scan the code with a Solana wallet on your phone. This page updates when you have paid.' : 'Checking whether your last QR code was paid. If you approved a payment on your phone, don’t pay again. Your wallet shows it if you did. If you didn’t, you can pay here once the code has expired, usually within 15 minutes.';
}

/** A payment that was seen once is never taken back by a server that is behind. Only `expired` and `failed` end it. */
export const nextQrState = (before: Status['state'], answer: Status['state']): Status['state'] => (answer === 'waiting' && (before === 'processing' || before === 'paid') ? before : answer);

const WAIVED = 'You said you didn’t pay with your last QR code. It can still be paid until it expires. If you did approve a payment on your phone, don’t pay again. This page keeps checking.';
const UNKNOWN = 'PQ402 doesn’t know your last QR code any more, so this page can’t tell whether you paid with it. If you approved a payment on your phone, don’t pay again. Your wallet shows it if you did.';

/** Makes a Solana Pay code for a phone wallet. This tab signs the authorization, and the phone gets the transaction that names it. */
export function QrStart({ checkout, preview, readOrder, shown, onCode }: { checkout: PublicCheckout; preview: boolean; readOrder: () => OrderInput | null; shown: Shown; onCode: (saved: SavedCode, qr: QrAttempt) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const here = useRef(false);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  async function start() {
    if (preview || busy) return;
    const input = readOrder();
    if (!input) return;
    setBusy(true); setProblem('');
    try {
      const { saved, qr } = await requestQr(checkout.id, input, shown);
      // The buyer pays in another way by now. Nobody has seen this code, so nobody can pay it.
      if (!here.current) return;
      keepCode(checkout.id, saved);
      if (saved.unlockKey) keepUnlockKey(saved.unlockKey);
      onCode(saved, qr);
    } catch (error) { setProblem(error instanceof CheckoutError ? error.message : 'The QR code couldn’t be created. Try again.'); } finally { setBusy(false); }
  }
  return (
    <>
      <button type="button" className={page.button} data-quiet aria-disabled={preview || busy} onClick={() => void start()}>{busy ? 'Creating QR code' : 'Show QR code for a phone wallet'}</button>
      {problem && <p className={page.error} role="alert">{problem}</p>}
    </>
  );
}

/** Watches one code until its end is known. It shows the code too, if this page made it. */
export function QrCode({ attempt, onPaid, onChange, onEnd }: { attempt: Code; onPaid: (receiptId: string, code: Code) => Promise<void>; onChange: (change: Pick<Code, 'waived' | 'clear'>) => void; /** It is certainly unpaid, or only the buyer can say so and did. */ onEnd: (problem: string) => void }) {
  const [state, setState] = useState<Status['state']>('waiting');
  /** PQ402 didn't answer the last looks, so a phone may have paid without this page knowing. */
  const [lost, setLost] = useState(false);
  /** PQ402 has deleted it, which says nothing about whether it was paid. */
  const [unknown, setUnknown] = useState(false);
  /** Whether PQ402 has said that it isn't paid since this page watches it. */
  const [looked, setLooked] = useState(false);
  const [receiptId, setReceiptId] = useState('');
  const paid = useEffectEvent((id: string) => onPaid(id, attempt));
  const change = useEffectEvent((clear: boolean) => onChange({ clear: clear && Boolean(attempt.qr || attempt.waived) }));
  const end = useEffectEvent((how: 'expired' | 'failed') => onEnd(how === 'failed' ? 'The payment failed on Mainnet and no money reached the seller. Try again.' : attempt.waived ? '' : 'The QR code expired before it was paid. Show a new one to pay.'));

  const { attemptId } = attempt;
  useEffect(() => {
    let stopped = false, failed = 0, last: Status['state'] = 'waiting';
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      try {
        const status = document.hidden ? null : await api<Status>(`/pay/qr/${attemptId}/status`, { ms: LOOK_MS });
        if (stopped) return;
        if (status) {
          last = nextQrState(last, status.state);
          setState(last);
          failed = 0;
          setLost(false);
          if (last === 'expired' || last === 'failed') { end(last); return; }
          setLooked(true);
          change(last === 'waiting');
          if (status.state === 'paid' && status.receiptId) {
            setReceiptId(status.receiptId);
            await paid(status.receiptId);
            return;
          }
        }
      } catch (error) {
        if (stopped) return;
        if (error instanceof CheckoutError && error.code === 'qr_not_found') { setUnknown(true); change(false); return; }
        // Any other failure passes, and the next look may work. If that one fails too, nothing here may ask for money until one does.
        failed += 1;
        if (failed >= LOST_AFTER) { setLost(true); change(false); }
      }
      timer = setTimeout(() => void look(), POLL_MS);
    };
    void look();
    return () => { stopped = true; clearTimeout(timer); };
  }, [attemptId]);

  const code = attempt.qr && qrPath(attempt.qr.url);
  const waiting = state === 'waiting' && !lost && !unknown;
  return (
    <div className={css.qr}>
      {code && waiting && <svg viewBox={`0 0 ${code.size} ${code.size}`} role="img" aria-label="QR code to pay with a phone wallet" shapeRendering="crispEdges"><rect width="100%" height="100%" fill="#fff" /><path d={code.path} fill="#000" /></svg>}
      <div>
        <p role="status">{unknown ? UNKNOWN : waiting && attempt.waived ? WAIVED : qrWords(state, lost, Boolean(code))}</p>
        {code && waiting && <p className={css.small}>Works until {new Date(attempt.qr!.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Use it once.{attempt.unlockKey && ' Your purchase opens in this browser, so keep this page open.'}</p>}
        {(unknown || (waiting && looked && !code && !attempt.waived)) && <button type="button" className={css.textButton} onClick={() => { if (unknown) onEnd(''); else onChange({ waived: true, clear: true }); }}>I didn’t pay with it</button>}
        {state === 'paid' && receiptId && <a className={css.textButton} href={`/receipt/${receiptId}`} target="_blank" rel="noopener">View receipt</a>}
        {/* Not in a frame, where the site around it could hide what a click does. */}
        {code && waiting && !isFramed() && <a className={css.textButton} href={attempt.qr!.url}>Open a wallet on this device</a>}
      </div>
    </div>
  );
}
