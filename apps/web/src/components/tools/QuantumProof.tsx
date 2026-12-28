'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CheckSigned, PayNetwork, Signed, SignedStep } from '@/lib/agent-chat-rules';
import { checkSigned } from '@/lib/quantum-proof';
import { Mark } from './AgentTrace';
import { useWide } from './use-wide';
import css from './QuantumProof.module.css';

type Words = Record<SignedStep, { title: string; who: string }>;
const TEST: Words = {
  budget: { title: 'Budget', who: 'signed by you' },
  payment: { title: 'Payment', who: 'signed by the agent' },
  receipt: { title: 'Receipt', who: 'signed by PQ402' },
};
/** There the wallet signs the transfer itself, with Ed25519, so this key signs what the payment is for. */
const MAINNET: Words = { ...TEST, payment: { title: 'Authorization', who: 'signed in this tab' } };
const ORDER = Object.keys(TEST) as SignedStep[];
/** Bytes in one row of every drawing, so a longer signature is a taller one. Three signatures on a wide screen are drawn finer, to fit the panel. */
const ACROSS = 128, FINE = 192;
const COLORS = 6;

/** Null when it isn't base64, so one odd value never takes the page down. */
export function readBytes(base64: string): Uint8Array | null {
  try { return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)); } catch { return null; }
}
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const time = (ms: number) => (ms < 10 ? `${Math.max(.1, ms).toFixed(1)} ms` : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);

/**
 * A color for each byte, from its value and the bytes around it. Bytes alone look like the same noise in every signature;
 * their neighborhoods differ, so each signature gets a shape of its own, and the same signature always gets the same one.
 */
export function shades(bytes: Uint8Array, across = ACROSS): number[] {
  const rows = Math.ceil(bytes.length / across), reach = 3;
  let field = Array.from(bytes, (byte) => byte / 255 - .5);
  for (let pass = 0; pass < 2; pass += 1) {
    const from = field;
    field = from.map((_, i) => {
      const x = i % across, y = Math.floor(i / across);
      let sum = 0, count = 0;
      for (let v = Math.max(0, y - reach); v <= Math.min(rows - 1, y + reach); v += 1) for (let u = Math.max(0, x - reach); u <= Math.min(across - 1, x + reach); u += 1) {
        const near = from[v * across + u];
        if (near !== undefined) { sum += near; count += 1; }
      }
      return sum / count;
    });
  }
  const spread = Math.sqrt(field.reduce((sum, value) => sum + value * value, 0) / (field.length || 1)) || 1;
  return field.map((value, i) => {
    const mixed = .5 + (value / spread) * .24 + (bytes[i]! / 255 - .5) * .5;
    return Math.min(COLORS - 1, Math.max(0, Math.floor(mixed * COLORS)));
  });
}

type Result = { flip: boolean; working?: boolean; valid?: boolean; ms?: number; error?: string };

/** What a finished check says. An answer that shouldn't happen is said as it is. */
export function verdict(what: string, { flip, valid, ms = 0, error }: Result): string {
  if (error !== undefined) return `The signature couldn’t be checked${error ? `: ${error}` : ''}. Try again.`;
  if (flip) return valid ? `Still valid with one byte of the ${what} changed, in ${time(ms)}. Don’t rely on this check.` : `Not valid. One byte of the ${what} was changed, and the signature no longer matches. Checked in ${time(ms)}.`;
  return valid ? `Valid. Checked in this tab in ${time(ms)}.` : `Not valid for this ${what}. Checked in ${time(ms)}.`;
}

/** Every signature behind one payment, in the order they were made. A signature that doesn't exist yet isn't here. */
export function QuantumProof({ signed, network = 'test', check = checkSigned }: { signed: Signed[]; network?: PayNetwork; check?: CheckSigned }) {
  const made = ORDER.flatMap((step) => signed.filter((one) => one.step === step));
  const across = useWide() && network === 'test' ? FINE : ACROSS;
  if (!made.length) return null;
  const words = network === 'mainnet' ? MAINNET : TEST;
  const whole = network === 'test' && made.length === ORDER.length;
  return (
    <div className={css.proof}>
      <p className={css.key}><b>{whole ? 'Post-quantum from budget to receipt' : 'Post-quantum signatures'}</b><span>One square per byte</span></p>
      <ol>{made.map((one) => <Signature key={`${one.step} ${one.signature}`} signed={one} words={words[one.step]} across={across} check={check} />)}</ol>
      <p className={css.scale}><i aria-hidden style={{ width: `${(64 / across) * 100}%` }} />An Ed25519 signature has 64 bytes, {across === FINE ? 'a third' : 'half'} of one row.</p>
    </div>
  );
}

function Signature({ signed, words: { title, who }, across, check }: { across: number; signed: Signed; words: Words[SignedStep]; check: CheckSigned }) {
  const { scheme, signature, signMs } = signed;
  const what = title.toLowerCase();
  const bytes = useMemo(() => readBytes(signature), [signature]);
  const [result, setResult] = useState<Result | null>(null);
  const working = result?.working === true;

  async function run(flip: boolean) {
    if (working) return;
    setResult({ flip, working: true });
    try { setResult({ flip, ...(await check(signed, flip)) }); }
    catch (caught) { setResult({ flip, error: caught instanceof Error ? caught.message.replace(/\.$/, '') : '' }); }
  }
  const state = !result ? undefined : working ? 'working' : result.error !== undefined ? 'idle' : result.valid ? 'pass' : 'fail';
  const about = `the ${what} signature`;

  return (
    <li className={css.signature} data-result={state}>
      <div className={css.top}>
        <p><b>{title}</b>, {who}<small>{scheme}{bytes && `, ${bytes.length.toLocaleString('en-US')} bytes`}{signMs !== null && `, signed in ${time(signMs)}`}</small></p>
        <div>
          <button type="button" aria-disabled={working} aria-label={`Check it: ${about}`} onClick={() => void run(false)}>Check it</button>
          <button type="button" aria-disabled={working} aria-label={`Change one byte and check ${about}`} onClick={() => void run(true)}>Change one byte</button>
        </div>
      </div>
      {bytes?.length ? <div className={css.picture}><Drawing bytes={bytes} across={across} /><code><span className="sr-only">Signature starts with </span>{hex(bytes.subarray(0, 8))}…</code></div> : null}
      <p className={css.result} role="status">{result && state && <><i aria-hidden><Mark state={state} label="" /></i><span>{working ? 'Checking' : verdict(what, result)}</span></>}</p>
    </li>
  );
}

/** One canvas pixel per byte, scaled up by CSS without smoothing. */
function Drawing({ bytes, across }: { bytes: Uint8Array; across: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const rows = Math.ceil(bytes.length / across);
  useEffect(() => {
    const el = canvas.current, pen = el?.getContext('2d');
    if (!el || !pen) return;
    const style = getComputedStyle(el);
    const colors = Array.from({ length: COLORS }, (_, i) => style.getPropertyValue(`--byte-${i}`).trim());
    pen.clearRect(0, 0, el.width, el.height);
    shades(bytes, across).forEach((shade, i) => { pen.fillStyle = colors[shade]!; pen.fillRect(i % across, Math.floor(i / across), 1, 1); });
  }, [bytes, across]);
  return <canvas ref={canvas} className={css.drawing} width={across} height={rows} aria-hidden />;
}
