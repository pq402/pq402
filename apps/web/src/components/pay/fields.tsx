import type { ReactNode } from 'react';
import css from './fields.module.css';

/** A labeled text field. The help or the error under it is tied to it, so a screen reader reads both. */
export function Field({ id, label, value, onChange, error, help, wide, mono, unit, optional, lines, ...rest }: {
  id: string; label: string; value: string; onChange: (value: string) => void; error?: string; help?: ReactNode; wide?: boolean; mono?: boolean; unit?: string; optional?: boolean; /** For text of several lines. */ lines?: boolean;
  placeholder?: string; inputMode?: 'decimal' | 'numeric' | 'url' | 'email' | 'text'; type?: 'text' | 'email' | 'password' | 'url'; maxLength?: number; autoComplete?: string; disabled?: boolean; required?: boolean; readOnly?: boolean;
}) {
  const note = error ?? help;
  return (
    <div className={css.field} data-wide={wide || undefined}>
      <label htmlFor={id}>{label}{optional && <span> (optional)</span>}</label>
      <div className={css.box} data-invalid={error ? '' : undefined}>
        {lines ? <textarea id={id} rows={5} value={value} onChange={(e) => onChange(e.target.value)} maxLength={rest.maxLength} aria-invalid={error ? true : undefined} aria-describedby={note ? `${id}-note` : undefined} autoComplete="off" />
          : <input id={id} value={value} onChange={(e) => onChange(e.target.value)} data-mono={mono || undefined} aria-invalid={error ? true : undefined} aria-describedby={note ? `${id}-note` : undefined}
          autoCapitalize="off" autoCorrect="off" spellCheck={mono ? false : undefined} {...rest} autoComplete={rest.autoComplete ?? 'off'} />}
        {unit && <i>{unit}</i>}
      </div>
      {note && <p id={`${id}-note`} data-error={error ? '' : undefined}>{note}</p>}
    </div>
  );
}

export function Select<T extends string>({ id, label, value, options, onChange, disabled }: { id: string; label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; disabled?: boolean }) {
  return (
    <div className={css.field}>
      <label htmlFor={id}>{label}</label>
      <div className={css.box} data-select>
        <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>{options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select>
        <svg viewBox="0 0 12 12" aria-hidden><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
      </div>
    </div>
  );
}

export function Choices<T extends string>({ name, legend, value, options, onChange }: { name: string; legend: string; value: T; options: readonly (readonly [T, string, boolean?])[]; onChange: (value: T) => void }) {
  return (
    <fieldset className={css.choices}>
      <legend>{legend}</legend>
      {options.map(([key, text, off]) => (
        <label key={key} data-off={off || undefined}><input type="radio" name={name} value={key} checked={value === key} disabled={off} onChange={() => onChange(key)} /><span>{text}</span></label>
      ))}
    </fieldset>
  );
}
