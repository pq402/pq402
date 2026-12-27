'use client';
import { useId, useRef, useState } from 'react';
import type { CheckoutMode, FulfillmentKind, PublicCheckout } from '@pq402xyz/sdk';
import { api, CheckoutError } from '@/lib/pay-client-flow';
import { EDGENET, EMPTY_FORM, MAINNET, MAINNET_NOTICE, PRESETS, previewOf, settle, toLinkInput, UNLOCK_KINDS, type BuilderForm, type FormErrors } from '@/lib/pay-client';
import { MERCHANT_TOKEN, PAY_LIMITS } from '@/lib/pay-rules';
import { Created } from './BuilderCreated';
import { Render } from '../Render';
import { Checkout } from './Checkout';
import { Choices, Field, Select } from './fields';
import page from '../page.module.css';
import css from './Builder.module.css';

const MODES: readonly (readonly [CheckoutMode, string])[] = [['product', 'Product'], ['invoice', 'Invoice'], ['agent-credits', 'Agent credits']];
const UNLOCKS = [['', 'Nothing'], ...(Object.entries(UNLOCK_KINDS) as [FulfillmentKind, string][])] as const;
const ASKS = [['', 'Don’t ask'], ['optional', 'Optional'], ['required', 'Required']] as const;

export type Made = { link: PublicCheckout; webhook: boolean; newToken: string | null };

/** The link builder. The seller's token stays in memory only: closing the tab forgets it. */
export function Builder() {
  const id = useId();
  const [form, setForm] = useState<BuilderForm>(EMPTY_FORM);
  const [chosen, setChosen] = useState<string | null>(null);
  const [errors, setErrors] = useState<FormErrors>({});
  const [failure, setFailure] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const root = useRef<HTMLFormElement>(null);
  const result = useRef<HTMLDivElement>(null);

  const change = (changes: Partial<BuilderForm>) => { setForm((now) => settle({ ...now, ...changes })); setErrors({}); setFailure(''); };
  const text = (key: 'merchantName' | 'title' | 'description' | 'payTo' | 'price' | 'invoiceNumber' | 'redirectUrl' | 'webhookUrl' | 'unlockValue' | 'unlockLabel') =>
    ({ id: `${id}${key}`, value: form[key], error: errors[key], onChange: (value: string) => change({ [key]: value }) });
  const setItem = (at: number, changes: Partial<BuilderForm['items'][number]>) => change({ items: form.items.map((item, i) => (i === at ? { ...item, ...changes } : item)) });
  const setSplit = (at: number, changes: Partial<BuilderForm['splits'][number]>) => change({ splits: form.splits.map((share, i) => (i === at ? { ...share, ...changes } : share)) });
  const setPromo = (at: number, changes: Partial<BuilderForm['promoCodes'][number]>) => change({ promoCodes: form.promoCodes.map((promo, i) => (i === at ? { ...promo, ...changes } : promo)) });

  function applyPreset(preset: (typeof PRESETS)[number]) {
    // What the seller already typed about themselves stays.
    setForm((now) => settle({ ...preset.form, merchantName: now.merchantName, payTo: now.payTo }));
    setChosen(preset.id); setErrors({}); setFailure('');
  }
  function showErrors(found: FormErrors) {
    setErrors(found);
    // A closed section would hide its error.
    requestAnimationFrame(() => {
      const first = root.current?.querySelector<HTMLElement>('[aria-invalid]');
      const section = first?.closest('details');
      if (section) section.open = true;
      first?.focus();
    });
  }

  async function create() {
    if (busy) return;
    const { input, errors: found } = toLinkInput(form);
    if (!input) { showErrors(found); return; }
    const own = token.trim();
    if (own && !MERCHANT_TOKEN.test(own)) { showErrors({ token: 'A merchant token starts with pqm_ and has 47 characters.' }); return; }
    setBusy(true); setFailure('');
    try {
      const body = await api<{ link: PublicCheckout; merchantToken?: string }>('/pay/links', { body: input, token: own || undefined });
      if (body.merchantToken) setToken(body.merchantToken);
      setMade({ link: body.link, webhook: Boolean(input.webhookUrl), newToken: body.merchantToken ?? null });
      requestAnimationFrame(() => result.current?.focus());
    } catch (error) {
      setFailure(error instanceof CheckoutError ? error.message : 'Something went wrong. Try again.');
    } finally { setBusy(false); }
  }

  const credits = form.mode === 'agent-credits', invoice = form.mode === 'invoice';
  const unit = form.network === EDGENET ? 'Test SOL' : form.asset;
  const customers = [form.promoCodes.length > 0 && `${form.promoCodes.length} code${form.promoCodes.length > 1 ? 's' : ''}`, form.email && 'email', form.reference && 'order or account ID'].filter(Boolean).join(', ');
  const options = [form.redirectUrl && 'redirect', form.webhookUrl && 'webhook', form.requireQavviCapsule && 'review'].filter(Boolean).join(', ');

  if (made) return (
    <div ref={result} tabIndex={-1} className={css.result}>
      <Created made={made} token={token} again={() => { setMade(null); setChosen(null); setForm((now) => ({ ...EMPTY_FORM, merchantName: now.merchantName, payTo: now.payTo })); }} />
    </div>
  );
  return (
    <div className={css.builder}>
      <form ref={root} className={css.form} noValidate onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <div className={css.presets} role="group" aria-label="Start from an example">
          {PRESETS.map((preset) => (
            <button key={preset.id} type="button" aria-pressed={chosen === preset.id} onClick={() => applyPreset(preset)}><span>{preset.label}</span><small>{preset.detail}</small></button>
          ))}
        </div>

        <div className={css.fields}>
          <Choices name={`${id}mode`} legend="What are you selling?" value={form.mode} options={MODES} onChange={(mode) => { change({ mode, ...(mode === 'agent-credits' && form.mode !== mode && { price: '0.005' }) }); setChosen(null); }} />
          <Choices name={`${id}pays`} legend="Paid in" value={`${form.network}/${form.asset}`} onChange={(value) => { const [network, asset] = value.split('/') as [BuilderForm['network'], BuilderForm['asset']]; change({ network, asset }); }}
            options={[[`${MAINNET}/USDC`, 'USDC', credits], [`${MAINNET}/SOL`, 'SOL', credits], [`${EDGENET}/SOL`, 'Test SOL']]} />
          <p className={page.note} data-wide>
            {credits ? 'The buyer pays you now and gets a key that signs vouchers for your API. Your server accepts and honors them. PQ402 doesn’t hold or refund the credit. Solana Edgenet · Test SOL.'
              : form.network === MAINNET ? <>Real money on Solana Mainnet. {MAINNET_NOTICE}</> : 'Solana Edgenet · Test SOL. For trying it out: test SOL has no value.'}
          </p>
          <Field {...text('merchantName')} label="Business name" placeholder="What your customers call you" maxLength={PAY_LIMITS.merchantName} autoComplete="organization" />
          <Field {...text('title')} label={invoice ? 'What the invoice is for' : credits ? 'Name of the credit' : 'Product or service'} maxLength={PAY_LIMITS.title} />
          <Field {...text('payTo')} label="Your wallet" wide mono placeholder={form.network === EDGENET ? 'Needed: the Edgenet address to pay' : 'Needed: the Solana address to pay'}
            help={form.network === EDGENET ? <>Payments go straight to this address. No Edgenet wallet yet? <a href="/wallet" target="_blank" rel="noopener">Make one</a>.</> : `Payments go straight to this address.${form.asset === 'USDC' ? ' It needs a USDC account already.' : ''} Check it twice: PQ402 can’t bring money back.`} />
          {invoice ? <Field {...text('invoiceNumber')} label="Invoice number" maxLength={PAY_LIMITS.invoiceNumber} />
            : <Field {...text('price')} label="Price" inputMode="decimal" unit={unit} placeholder="0" />}
          <Field {...text('description')} label="Description" optional maxLength={PAY_LIMITS.description} />
          {credits && <Select id={`${id}days`} label="Credit can be spent for" value={form.creditDays} options={[['1', '1 day'], ['7', '7 days'], ['30', '30 days'], ['90', '90 days']]} onChange={(creditDays) => change({ creditDays })} />}
        </div>

        {invoice && (
          <fieldset className={css.list}>
            <legend>Line items</legend>
            {form.items.map((item, i) => (
              <div key={i} className={css.item}>
                <Field id={`${id}i${i}d`} label="Description" value={item.description} error={errors[`items.${i}.description`]} maxLength={PAY_LIMITS.lineItem} onChange={(description) => setItem(i, { description })} />
                <Field id={`${id}i${i}q`} label="Quantity" value={item.quantity} error={errors[`items.${i}.quantity`]} inputMode="numeric" onChange={(quantity) => setItem(i, { quantity })} />
                <Field id={`${id}i${i}p`} label="Price of one" value={item.price} error={errors[`items.${i}.price`]} inputMode="decimal" unit={unit} onChange={(price) => setItem(i, { price })} />
                <Remove what={`line ${i + 1}`} off={form.items.length === 1} onClick={() => change({ items: form.items.filter((_, at) => at !== i) })} />
              </div>
            ))}
            <Add off={form.items.length >= PAY_LIMITS.lineItems} onClick={() => change({ items: [...form.items, { description: '', quantity: '1', price: '' }] })}>Add a line</Add>
          </fieldset>
        )}

        {!credits && (
          <details className={css.more} open={form.splits.length > 0 || undefined}>
            <summary>Split the payment<span>{form.splits.length ? form.splits.map((share) => `${share.percent || 0}%`).join(' / ') : 'Off'}</span></summary>
            <div className={css.list}>
              <p className={page.note}>Up to three wallets are paid in one transaction: all of them, or none. The rounding goes to you.</p>
              {form.splits.map((share, i) => (
                <div key={i} className={css.item} data-kind="split">
                  {i === 0 ? <Field id={`${id}s0`} label="You" value={form.payTo} mono placeholder="Your wallet, from above" readOnly onChange={() => {}} />
                    : <Field id={`${id}s${i}`} label={`Recipient ${i + 1}`} value={share.payTo} mono placeholder="Needed: their Solana address" error={errors[`splits.${i}.payTo`]} onChange={(payTo) => setSplit(i, { payTo })} />}
                  <Field id={`${id}s${i}b`} label="Share" value={share.percent} unit="%" inputMode="decimal" error={errors[`splits.${i}.percent`]} onChange={(percent) => setSplit(i, { percent })} />
                  {i > 0 && <Remove what={`recipient ${i + 1}`} onClick={() => change({ splits: form.splits.length === 2 ? [] : form.splits.filter((_, at) => at !== i) })} />}
                </div>
              ))}
              <Add off={form.splits.length >= 3} onClick={() => change({ splits: form.splits.length ? [...form.splits, { payTo: '', percent: '' }] : [{ payTo: '', percent: '90' }, { payTo: '', percent: '10' }] })}>Add a recipient</Add>
            </div>
          </details>
        )}

        <details className={css.more}>
          <summary><Render name="vault" size="inline" />Instant access after payment<span>{form.unlockKind ? UNLOCK_KINDS[form.unlockKind] : 'Off'}</span></summary>
          <div className={css.list}>
            <div className={css.fields}>
              <Select id={`${id}unlockKind`} label="The buyer gets" value={form.unlockKind} options={UNLOCKS} onChange={(unlockKind) => change({ unlockKind, ...(unlockKind === '' && { unlockValue: '', unlockLabel: '' }) })} />
              {form.unlockKind && <Field {...text('unlockLabel')} label="Name of it" optional maxLength={PAY_LIMITS.fulfillmentLabel} placeholder="Shown before payment" />}
              {form.unlockKind && <Field {...text('unlockValue')} label={UNLOCK_KINDS[form.unlockKind]} wide lines={form.unlockKind === 'text'} mono={form.unlockKind === 'license'}
                {...(form.unlockKind === 'url' || form.unlockKind === 'invite' ? { inputMode: 'url' as const, placeholder: 'https://', maxLength: PAY_LIMITS.fulfillmentUrl } : { maxLength: PAY_LIMITS.fulfillmentText })} />}
            </div>
            <p className={page.note}>{form.unlockKind ? 'Every buyer of this link gets the same one. PQ402 stores it encrypted and releases it only encrypted to the buyer’s key, once the payment has settled. You can’t read it back, so keep your own copy. You can replace or remove it on the dashboard.' : 'A private link, an invite, a license key or a text that opens only for the buyer, once the payment has settled.'}</p>
          </div>
        </details>

        <details className={css.more}>
          <summary>{credits ? 'Customer details' : 'Promo codes and customer details'}<span>{customers || 'Off'}</span></summary>
          <div className={css.list}>
            {!credits && form.promoCodes.map((promo, i) => (
              <div key={i} className={css.item} data-kind="promo">
                <Field id={`${id}c${i}`} label="Code" value={promo.code} mono maxLength={PAY_LIMITS.promoCode} error={errors[`promoCodes.${i}.code`]} onChange={(code) => setPromo(i, { code })} />
                <Select id={`${id}c${i}k`} label="Takes off" value={promo.kind} options={[['percent', 'Percent'], ['amount', 'Fixed amount']]} onChange={(kind) => setPromo(i, { kind })} />
                <Field id={`${id}c${i}v`} label={promo.kind === 'percent' ? 'Percent off' : 'Amount off'} value={promo.value} unit={promo.kind === 'percent' ? '%' : unit} inputMode="decimal" error={errors[`promoCodes.${i}.value`]} onChange={(value) => setPromo(i, { value })} />
                <Remove what={`code ${promo.code || i + 1}`} onClick={() => change({ promoCodes: form.promoCodes.filter((_, at) => at !== i) })} />
              </div>
            ))}
            {!credits && <Add off={form.promoCodes.length >= PAY_LIMITS.promoCodes} onClick={() => change({ promoCodes: [...form.promoCodes, { code: '', kind: 'percent', value: '' }] })}>Add a promo code</Add>}
            <div className={css.fields}>
              <Select id={`${id}email`} label="Customer’s email" value={form.email} options={ASKS} onChange={(email) => change({ email })} />
              <Select id={`${id}ref`} label="Order or account ID" value={form.reference} options={ASKS} onChange={(reference) => change({ reference })} />
            </div>
            <p className={page.note}>Only you can read these details, with your merchant token. The public receipt holds a salted hash of them. PQ402 deletes them 90 days after the payment.</p>
          </div>
        </details>

        <details className={css.more}>
          <summary>Redirect, webhook and account<span>{options || 'Off'}</span></summary>
          <div className={css.list}>
            <Field {...text('redirectUrl')} label="Send the buyer here after paying" optional inputMode="url" placeholder="https://" help="The checkout shows the host before it goes there." />
            <Field {...text('webhookUrl')} label="Webhook" optional inputMode="url" placeholder="https://" help="Gets a signed event for each payment. HTTPS on a public host. You can send a test after creating the link." />
            <Field id={`${id}token`} label="Your merchant token" optional type="password" mono value={token} error={errors.token} placeholder="pqm_" onChange={(value) => { setToken(value); setErrors({}); }} help="Adds this link to an account you have. Leave it empty for a new account." />
            {form.network === MAINNET && (
              <div className={css.check}>
                <label><input type="checkbox" checked={form.requireQavviCapsule} aria-describedby={`${id}review`} onChange={(e) => change({ requireQavviCapsule: e.target.checked })} /><span>Optional Qavvi Capsule pre-sign review</span></label>
                <p id={`${id}review`} className={page.note}>{form.requireQavviCapsule ? 'On: every buyer needs it, and phone wallets can’t pay this link by QR code. ' : 'Off: each buyer can still turn it on for their own payment. '}Optional integration with @qavvi/capsules, a separate project. Before the wallet signs, it reviews the payment’s terms through a stand-in transfer. PQ402 compares every instruction of the exact transaction with the order, and refuses any other.</p>
              </div>
            )}
          </div>
        </details>

        {failure && <p className={page.error} role="alert">{failure}</p>}
        {Object.keys(errors).length > 0 && <p className={page.note} role="status">{Object.keys(errors).length === 1 ? 'One field needs your attention.' : `${Object.keys(errors).length} fields need your attention.`}</p>}
        <div className={css.submit}>
          <button type="submit" className={page.button} aria-disabled={busy}>{busy ? 'Creating the link' : 'Create payment link'}</button>
          <p className={page.note}>No account. 0% protocol fee in beta. PQ402 never holds the money. By creating a link you accept the <a href="/terms">terms</a>.</p>
        </div>
      </form>

      <aside className={css.preview} aria-label="Preview of the checkout">
        <p><b>Preview</b><span>What your customer will see. Nothing here can be paid.</span></p>
        <div className={css.frame} data-lenis-prevent><Checkout checkout={previewOf(form)} preview stack /></div>
      </aside>
    </div>
  );
}

const Remove = ({ what, off, onClick }: { what: string; off?: boolean; onClick: () => void }) => (
  <button type="button" className={css.remove} aria-label={`Remove ${what}`} disabled={off} onClick={onClick}><svg viewBox="0 0 12 12" aria-hidden><path d="M2 2l8 8M10 2l-8 8" /></svg></button>
);
const Add = ({ children, off, onClick }: { children: string; off?: boolean; onClick: () => void }) => (
  <button type="button" className={css.add} disabled={off} onClick={onClick}>{children}</button>
);
