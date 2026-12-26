'use client';
import { useState } from 'react';
import { captured } from './content';
import { Lock, Unlock } from './icons';
import { Switch, Views } from './Switch';
import css from './Showcase.module.css';

const Json = ({ rows }: { rows: readonly (readonly [string, string, string])[] }) => (
  <dl className={css.json}>{rows.map(([key, value, size]) => <div key={key}><dt>{key}</dt><dd><span>{value}</span>{size && <small>{size}</small>}</dd></div>)}</dl>
);

export function EnvelopePreview() {
  const [view, setView] = useState(0);
  return (
    <div className={css.window}>
      <Switch label="Show the answer" options={['Encrypted', 'Decrypted']} value={view} onChange={setView} />
      <Views value={view}><Json rows={captured.envelope} /><Json rows={captured.answer} /></Views>
      <span className={css.receipt}>{view ? <Unlock /> : <Lock />}<span>FIPS 203 · ML-KEM-768</span><b>{view ? 'Opened' : 'Sealed'}</b></span>
    </div>
  );
}
