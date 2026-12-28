'use client';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { CheckoutReceipt, EncryptedResponse, Fulfillment, UnlockKey } from '@pq402xyz/sdk';
import { UNLOCK_KINDS } from '@/lib/pay-client';
import { CheckoutError, unlock } from '@/lib/pay-client-flow';
import { keepUnlockKey, keptUnlockKey } from '@/lib/pay-client-store';
import { saveFile } from '@/lib/pay-export';
import { Copy } from '../Code';
import page from '../page.module.css';
import css from './Unlock.module.css';

const MAX_KEY_FILE = 4_096;

/**
 * What a purchase unlocks. It is decrypted in this page with the key that the buyer's browser made before paying.
 * Right after a payment (`fresh`) it opens by itself. On the receipt page it waits for a click, because others may be looking.
 */
export function Unlock({ purchase, unlockKey: given, envelope, fresh = false }: { purchase: CheckoutReceipt; unlockKey?: UnlockKey; envelope?: EncryptedResponse; fresh?: boolean }) {
  const id = useId();
  const [key, setKey] = useState<UnlockKey | null | undefined>(given);
  const [kept, setKept] = useState(true);
  // In a frame on another site, browsers keep storage apart: pq402.com itself, and its receipt page, can't read it.
  const [framed, setFramed] = useState(false);
  const [value, setValue] = useState<Fulfillment | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const started = useRef(false);

  const open = useCallback(async (using: UnlockKey) => {
    setBusy(true); setProblem('');
    try {
      setValue(await unlock(purchase, using, envelope));
      setKey(using);
      setKept(keepUnlockKey(using));
    } catch (error) { setProblem(error instanceof CheckoutError ? error.message : 'Your purchase couldn’t be opened. Try again, or ask the seller with your receipt.'); } finally { setBusy(false); }
  }, [purchase, envelope]);

  // Storage can be read only in the browser.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    setFramed(window.self !== window.top);
    const found = given ?? keptUnlockKey(purchase.order.fulfillmentKey!);
    setKey(found);
    if (fresh && found) void open(found);
  }, [given, fresh, purchase, open]);

  async function load(file: File | undefined) {
    if (!file) return;
    let parsed: unknown = null;
    try { if (file.size <= MAX_KEY_FILE) parsed = JSON.parse(await file.text()); } catch { /* Said below. */ }
    if (typeof parsed !== 'object' || parsed === null) { setProblem('That file isn’t a PQ402 access key. Choose the pq402-unlock file you downloaded.'); return; }
    await open(parsed as UnlockKey);
  }

  return (
    <section className={css.unlock} aria-labelledby={`${id}title`} data-private>
      <h2 id={`${id}title`} className="subtitle">{value ? value.label ?? UNLOCK_KINDS[value.kind] : 'Instant access'}</h2>
      <div role="status" className={css.value}>
        {value ? <Value of={value} /> : busy ? <p>Opening your purchase</p>
          : key === null ? <p>This purchase opens with the access key from the buyer’s browser. This browser doesn’t have it.</p>
            : !problem && <p>{key ? 'Your purchase is ready to open.' : 'Looking for your access key'}</p>}
      </div>
      {problem && <p className={page.error} role="alert">{problem}</p>}
      <div className={page.actions}>
        {key && !value && <button type="button" className={page.button} aria-disabled={busy} onClick={() => { if (!busy) void open(key); }}>{problem ? 'Try again' : 'Open purchase'}</button>}
        {key && <button type="button" className={page.button} data-quiet onClick={() => saveFile(`pq402-unlock-${purchase.id.slice(0, 8)}.json`, `${JSON.stringify(key, null, 2)}\n`)}>Download access key</button>}
        {key === null && (
          <label className={css.file}>
            <input type="file" accept="application/json,.json" onChange={(event) => { void load(event.target.files?.[0]); event.target.value = ''; }} />
            <span className={page.button} data-quiet>Open access key</span>
          </label>
        )}
      </div>
      <p className={page.note}>{!key ? 'If you lost the key, ask the seller and show your receipt.'
        : `${framed ? 'Download the key now. The receipt page can’t read it from this window.' : kept ? 'Download the key to keep it. Clearing this browser’s data deletes it.' : 'This browser can’t store the key, so download it now.'} Anyone with the key can open this purchase.`}</p>
    </section>
  );
}

/** The seller's own words, always as text. A link is opened only by a click, and says where it goes. */
function Value({ of: { kind, value } }: { of: Fulfillment }) {
  const link = kind === 'url' || kind === 'invite' ? new URL(value) : null;
  return (
    <>
      <pre className={css.text} data-mono={kind !== 'text' || undefined}>{value}</pre>
      <div className={page.actions}>
        {link && <a className={page.button} href={link.href} target="_blank" rel="noopener noreferrer nofollow">Open {link.host}</a>}
        <Copy text={value} label="Copy" what={UNLOCK_KINDS[kind].toLowerCase()} />
      </div>
      {link && <p className={page.note}>PQ402 hasn’t checked this link.</p>}
    </>
  );
}
