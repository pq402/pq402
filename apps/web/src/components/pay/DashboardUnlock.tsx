'use client';
import { useId, useState } from 'react';
import type { FulfillmentInput, FulfillmentKind, PublicCheckout } from '@pq402xyz/sdk';
import { UNLOCK_KINDS, unlockInput } from '@/lib/pay-client';
import { PAY_LIMITS } from '@/lib/pay-rules';
import { Field, Select } from './fields';
import css from '../page.module.css';
import own from './Dashboard.module.css';

export type Replace = (id: string, fulfillment: FulfillmentInput | null) => Promise<void>;
const KINDS = Object.entries(UNLOCK_KINDS) as [FulfillmentKind, string][];

/** What a checkout unlocks, by kind and name. The value can be replaced or removed, and never read back. */
export function DashboardUnlock({ item, replace }: { item: Pick<PublicCheckout, 'id' | 'title' | 'fulfillment'>; replace: Replace }) {
  const id = useId();
  const { kind: current, label: name } = item.fulfillment!;
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState(current);
  const [value, setValue] = useState('');
  const [label, setLabel] = useState(name ?? '');
  const [errors, setErrors] = useState<{ unlockValue?: string; unlockLabel?: string }>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  async function send(next: FulfillmentInput | null) {
    if (busy) return;
    setBusy(true); setProblem('');
    try { await replace(item.id, next); setValue(''); setOpen(false); } catch (error) { setProblem(error instanceof Error ? error.message : 'Instant access wasn’t changed. Try again.'); } finally { setBusy(false); }
  }
  return (
    <div className={own.unlock}>
      <small>Instant access: {UNLOCK_KINDS[current]}{name && `, ${name}`} · <button type="button" className={own.plain} aria-expanded={open} aria-label={`${open ? 'Close' : 'Change'} instant access for ${item.title}`} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Change'}</button></small>
      {open && (
        <form noValidate onSubmit={(event) => {
          event.preventDefault();
          const { input, errors: found } = unlockInput(kind, value, label);
          setErrors(found ?? {});
          if (input) void send(input);
        }}>
          <Select id={`${id}kind`} label="The buyer gets" value={kind} options={KINDS} onChange={(next) => { setKind(next); setErrors({}); }} />
          <Field id={`${id}label`} label="Name shown to buyers" optional value={label} error={errors.unlockLabel} maxLength={PAY_LIMITS.fulfillmentLabel} onChange={setLabel} />
          <Field id={`${id}value`} label={`New ${UNLOCK_KINDS[kind].toLowerCase()}`} lines={kind === 'text'} mono={kind === 'license'} value={value} error={errors.unlockValue} onChange={(next) => { setValue(next); setErrors({}); }} />
          <div className={css.actions}>
            <button className={css.button} aria-disabled={busy}>{busy ? 'Saving' : 'Replace'}</button>
            <button type="button" className={css.button} data-quiet aria-disabled={busy} onClick={() => { if (window.confirm('Remove instant access? You can’t add it back to this checkout. Buyers who already paid keep theirs.')) void send(null); }}>Remove</button>
          </div>
          <small>Buyers who already paid keep theirs. Anyone who started to pay in the last 15 minutes still gets the old one.</small>
          {problem && <small role="alert">{problem}</small>}
        </form>
      )}
    </div>
  );
}
