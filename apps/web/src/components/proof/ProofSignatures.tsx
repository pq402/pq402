'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Signed } from '@/lib/agent-chat-rules';
import { checkSigned } from '@/lib/quantum-proof';
import { Mark } from '../tools/AgentTrace';
import { readBytes, shades, verdict } from '../tools/QuantumProof';
import css from './Proof.module.css';

/** QuantumProof's drawing and check, with words for a payment that has two signers. QuantumProof itself knows only the agent's signature. */
type Item = { title: string; who: string; signed: Signed };
const ACROSS = 128;

export function ProofSignatures({ items }: { items: Item[] }) {
  return (
    <div className={css.proof}>
      <p className={css.key}><b>Post-quantum signatures</b><span>One square per byte</span></p>
      <ol>{items.map((item) => <One key={item.signed.signature} {...item} />)}</ol>
      <p className={css.scale}><i aria-hidden />An Ed25519 signature has 64 bytes, half of one row.</p>
    </div>
  );
}

function One({ title, who, signed }: Item) {
  const bytes = useMemo(() => readBytes(signed.signature)!, [signed]);
  const [result, setResult] = useState<(Parameters<typeof verdict>[1]) | null>(null);
  const working = result?.working === true;
  const what = title.toLowerCase(), about = `${what} ${who}`;
  async function run(flip: boolean) {
    if (working) return;
    setResult({ flip, working: true });
    try { setResult({ flip, ...(await checkSigned(signed, flip)) }); } catch { setResult({ flip, error: 'the SDK didn’t load' }); }
  }
  const state = !result ? undefined : working ? 'working' : result.error !== undefined ? 'idle' : result.valid ? 'pass' : 'fail';
  return (
    <li className={css.signature} data-result={state}>
      <div className={css.top}>
        <p><b>{title}</b>, {who}</p>
        <div>
          <button type="button" aria-disabled={working} aria-label={`Check it: ${about}`} onClick={() => void run(false)}>Check it</button>
          <button type="button" aria-disabled={working} aria-label={`Change one byte and check ${about}`} onClick={() => void run(true)}>Change one byte</button>
        </div>
      </div>
      <Drawing bytes={bytes} />
      <p className={css.facts}><span>{signed.scheme}, {bytes.length.toLocaleString('en-US')} bytes</span></p>
      <p className={css.result} role="status">{result && state && <><i aria-hidden><Mark state={state} label="" /></i><span>{working ? 'Checking' : verdict(what, result)}</span></>}</p>
    </li>
  );
}

function Drawing({ bytes }: { bytes: Uint8Array }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current, pen = el?.getContext('2d');
    if (!el || !pen) return;
    const style = getComputedStyle(el);
    shades(bytes, ACROSS).forEach((shade, i) => { pen.fillStyle = style.getPropertyValue(`--byte-${shade}`).trim(); pen.fillRect(i % ACROSS, Math.floor(i / ACROSS), 1, 1); });
  }, [bytes]);
  return <canvas ref={canvas} className={css.drawing} width={ACROSS} height={Math.ceil(bytes.length / ACROSS)} aria-hidden />;
}
