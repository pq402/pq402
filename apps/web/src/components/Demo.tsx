"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { demo } from "@/content/home";
import { loadSdk, RECEIPT_KEY, runLivePayment, type PaymentProgress, type PaymentResult, type PaymentStep } from "@/lib/live-payment";
import { recheckTestNetwork, useTestNetwork } from "@/lib/test-network-client";
import { Copy } from "./Code";
import { TestNetworkNotice } from "./tools/TestNetworkNotice";
import { Heading, Unbroken } from "./ui";
import css from "./Demo.module.css";
import { useNetworkEnded } from "@/components/site/ByNetwork";

type Made = PaymentProgress & { receiptHash?: string };

/** `makes` describes the step until it has a real value to show in the same place. */
const STEPS: { id: PaymentStep; label: string; makes: string; value: (r: Made) => string | undefined }[] = [
  { id: "key", label: "Create an ML-DSA-44 wallet", makes: "The key stays in this browser", value: (r) => r.address && short(r.address) },
  { id: "faucet", label: "Fund it with test SOL", makes: "From the test SOL faucet", value: (r) => r.faucetSignature && short(r.faucetSignature) },
  { id: "challenge", label: "Get the price", makes: "HTTP 402, payment required", value: (r) => r.amount && r.payTo && `${Number(r.amount).toLocaleString("en-US")} lamports to ${short(r.payTo, 4)}` },
  { id: "settle", label: "Settle the payment", makes: "Two ML-DSA-44 signers", value: (r) => r.transaction && short(r.transaction) },
  { id: "proof", label: "Verify the receipt", makes: "Signature and hash, checked here", value: (r) => r.receiptHash && short(r.receiptHash) },
];

const short = (text: string, n = 8) => `${text.slice(0, n)}…${text.slice(-n)}`;
const seconds = (ms: number) => (ms / 1000).toFixed(2);
const duration = (ms: number) => (ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${seconds(ms)} s`);

/** Times come from performance.now() as each step reports that it is starting. */
type Run = { phase: "idle" | "running" | "done" | "failed"; from: number; starts: number[]; end: number; error: string; made: Made; result: PaymentResult | null };
const IDLE: Run = { phase: "idle", from: 0, starts: [], end: 0, error: "", made: {}, result: null };

export function Demo() {
  const [run, setRun] = useState<Run>(IDLE);
  const off = useTestNetwork().state !== "up", ended = useNetworkEnded();
  const busy = useRef(false);
  const main = useRef<HTMLButtonElement>(null);
  const slip = useRef<HTMLDivElement>(null);
  const { phase, starts, result } = run;
  const running = phase === "running";
  /** Step in progress, or the one that failed. The SDK loads just before the first. */
  const at = phase === "done" ? STEPS.length : phase === "idle" ? -1 : Math.max(0, starts.length - 1);

  async function start() {
    if (busy.current || off) return;
    busy.current = true;
    setRun({ ...IDLE, phase: "running", from: performance.now() });
    try {
      const paid = await runLivePayment((_, made) => { const now = performance.now(); setRun((r) => ({ ...r, starts: [...r.starts, now], made: { ...r.made, ...made } })); });
      if (paid.receipt.fields.transaction !== paid.transaction) throw new Error("The receipt names a different transaction");
      setRun((r) => ({ ...r, phase: "done", end: performance.now(), made: { ...r.made, receiptHash: paid.receipt.hash }, result: paid }));
    } catch (caught) {
      setRun((r) => ({ ...r, phase: "failed", end: performance.now(), error: explain(caught) }));
      recheckTestNetwork();
    } finally {
      busy.current = false;
    }
  }

  // On a phone the receipt is below the steps. Bring it up, unless the reader has moved on.
  useEffect(() => {
    if (phase !== "done" && phase !== "failed") return;
    const box = slip.current?.parentElement?.getBoundingClientRect();
    if (!box || box.bottom < 0 || box.top > window.innerHeight) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    slip.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [phase]);

  function openVerifier() {
    if (!result) return;
    try { sessionStorage.setItem(RECEIPT_KEY, JSON.stringify(result.receipt, null, 2)); } catch { /* The verifier opens empty instead. */ }
  }

  const status = running ? `Step ${at + 1} of ${STEPS.length}: ${STEPS[at]!.label}` : phase === "done" ? `Settled in ${seconds(run.end - run.from)} seconds. The receipt is valid.` : "";

  return (
    <section aria-label={demo.eyebrow} id="demo" className={`section ${css.section}`}>
      <div className="grid">
        <div className={css.head}><Heading eyebrow={ended ? demo.endedEyebrow : demo.eyebrow} title={ended ? demo.endedTitle : demo.title} /></div>
        <p className={css.lead}><Unbroken>{ended ? demo.endedBody : demo.body}</Unbroken></p>
      </div>

      <TestNetworkNotice className={css.outage} />
      <div className={css.box} data-phase={phase}>
        <div className={css.work}>
          <div className={css.top}>
            <p className={css.total} aria-hidden={running || undefined}>
              <strong>{running ? <Clock from={run.from} format={seconds} /> : seconds(run.end - run.from)}</strong>
              <span>{phase === "done" ? "seconds, click to receipt" : phase === "failed" ? "seconds, then it stopped" : "seconds"}</span>
            </p>
            {/* aria-disabled rather than disabled, so a keyboard keeps its place while it runs. */}
            <button ref={main} type="button" className={css.action} onClick={() => void start()} onPointerEnter={warm} onFocus={warm} aria-disabled={running || off} data-off={off || undefined}>
              <span data-on={!running || undefined}>{demo.action}</span><span data-on={running || undefined}>{demo.busy}</span>
            </button>
          </div>
          <ol className={css.steps}>
            {STEPS.map((step, i) => {
              const state = i < at ? "done" : i > at ? "idle" : running ? "working" : "failed";
              const from = starts[i];
              const to = starts[i + 1] ?? run.end;
              const value = step.value(run.made);
              return (
                <li key={step.id} className={css.step} data-state={state} style={{ "--i": i } as React.CSSProperties}>
                  <b>{String(i + 1).padStart(2, "0")}</b>
                  <p><Unbroken>{step.label}</Unbroken><span key={value ? "value" : "makes"} data-value={value ? "" : undefined}>{value || <Unbroken>{step.makes}</Unbroken>}</span></p>
                  <span className={css.time} aria-hidden={state === "working" || undefined}>
                    {from === undefined || state === "idle" ? null : state === "working" ? <Clock from={from} format={duration} /> : duration(to - from)}
                  </span>
                  <Mark state={state} />
                </li>
              );
            })}
          </ol>
        </div>

        <div ref={slip} className={css.slip}>
          <div className={css.slipHead}><h3 className="subtitle">Receipt</h3><span>Test network, test SOL</span></div>
          <div className={css.stack}>
            {result
              ? <Receipt result={result} openVerifier={openVerifier} />
              : <Blank hidden={phase === "failed"} />}
            {phase === "failed" && (
              <div className={css.error} role="alert">
                <p className="title">Stopped at step {at + 1}</p>
                <p><Unbroken>{STEPS[at]!.label}</Unbroken></p>
                <p>{run.error}</p>
                <button type="button" className={css.action} aria-disabled={off} data-off={off || undefined} onClick={() => { main.current?.focus({ preventScroll: true }); void start(); }}>Try again</button>
              </div>
            )}
          </div>
        </div>
      </div>
      <p className={css.note}><Unbroken>{demo.sdk}</Unbroken> <a href={demo.sdkHref}>{demo.sdkLink}</a></p>
      <p className="sr-only" role="status">{status}</p>
    </section>
  );
}

/** Fetches the SDK as soon as someone reaches for the button. A failure here shows up in the run itself. */
const warm = () => { loadSdk().catch(() => {}); };

function explain(caught: unknown) {
  if (caught instanceof TypeError) return "PQ402 could not be reached. Check your connection and try again.";
  const text = caught instanceof Error ? caught.message : "Something went wrong";
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** Real elapsed time. Writes to one text node per frame, without rendering. */
function Clock({ from, format }: { from: number; format: (ms: number) => string }) {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0;
    const tick = () => { if (el.current) el.current.textContent = format(performance.now() - from); frame = requestAnimationFrame(tick); };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [from, format]);
  return <span ref={el} />;
}

/** Hollow, turning, ticked or crossed: each state has its own shape. */
const Mark = ({ state }: { state: "idle" | "working" | "done" | "failed" }) => (
  <svg viewBox="0 0 16 16" className={css.mark} role="img" aria-label={{ idle: "Not started", working: "Working", done: "Done", failed: "Failed" }[state]}>
    <rect x=".5" y=".5" width="15" height="15" />
    {state === "working" && <rect className={css.turn} x="5" y="5" width="6" height="6" />}
    {state === "done" && <path d="M4 8.4 6.9 11.2 12 5.2" />}
    {state === "failed" && <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" />}
  </svg>
);

/** 64 hex digits in groups of eight, four to a line. Selecting it still copies one unbroken string. */
const Hash = ({ text }: { text: string }) => <span className={css.hash}>{text.match(/.{1,8}/g)?.map((part, i) => <span key={i}>{part}</span>)}</span>;

function Receipt({ result, openVerifier }: { result: PaymentResult; openVerifier: () => void }) {
  const rows: [label: string, value: ReactNode, copy?: string][] = [
    ["BLAKE3 ID", <Hash key="id" text={result.transaction} />, result.transaction],
    ["Receipt hash", <Hash key="hash" text={result.receipt.hash} />, result.receipt.hash],
    ["Wallet", <code key="wallet">{result.address}</code>],
    ["Faucet", <code key="faucet">{result.faucetSignature}</code>],
    ["Network", result.network],
    ["Signers", `${result.scheme.toUpperCase()}, no Ed25519`],
    ["ML-DSA-65 receipt", <span key="valid" className={css.valid}>Valid, <a href="/verify" onClick={openVerifier}>open in the Receipt Verifier</a></span>],
  ];
  return (
    <dl className={css.rows}>
      {rows.map(([label, value, copy], i) => (
        <div key={label} style={{ "--i": i } as React.CSSProperties}>
          <dt>{label}</dt><dd>{value}</dd>{copy && <dd className={css.copy}><Copy text={copy} what={label} /></dd>}
        </div>
      ))}
    </dl>
  );
}

/** The same rows, not filled in. It holds the space, so nothing moves when a receipt arrives. */
const BLANKS: [label: string, length: number][] = [["BLAKE3 ID", 64], ["Receipt hash", 64], ["Wallet", 44], ["Faucet", 88], ["Network", 17], ["Signers", 21], ["ML-DSA-65 receipt", 24]];
const Blank = ({ hidden }: { hidden: boolean }) => (
  <div className={css.rows} data-blank data-hidden={hidden || undefined} aria-hidden>
    {BLANKS.map(([label, length]) => (
      <div key={label}>
        <span>{label}</span>
        <span>{length === 64 ? <span className={css.hash}>{Array.from({ length: 8 }, (_, i) => <i key={i} data-text={"·".repeat(8)} />)}</span> : <i data-text={"·".repeat(length)} />}</span>
      </div>
    ))}
  </div>
);
