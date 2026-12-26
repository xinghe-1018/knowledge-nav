import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';

const INPUT_BASE =
  'w-full rounded-md border-2 border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-muted ' +
  'transition-colors duration-[var(--motion-fast)] ease-out hover:border-line-strong focus:border-accent-line focus:outline-none';

export function Field({
  label, hint, error, htmlFor, required, children,
}: { label: string; hint?: string; error?: string; htmlFor?: string; required?: boolean; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-sm font-medium text-ink">
        {label}
        {required ? <span className="text-danger"> *</span> : null}
      </label>
      {children}
      {error ? (
        <p className="text-xs text-danger">{error}</p>
      ) : hint ? (
        <p className="text-xs text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={[INPUT_BASE, 'h-10', className ?? ''].join(' ')} {...rest} />;
}

export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={[INPUT_BASE, 'py-2.5 leading-6 min-h-24', className ?? ''].join(' ')} {...rest} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={[INPUT_BASE, 'h-10 pr-8 appearance-none', className ?? ''].join(' ')} {...rest}>
      {children}
    </select>
  );
}

export function Toggle({
  checked, onChange, label, id,
}: { checked: boolean; onChange: (v: boolean) => void; label: string; id?: string }) {
  return (
    <button
      type="button"
      id={id}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={[
        'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-[var(--motion-fast)] ease-out',
        checked ? 'bg-accent' : 'bg-line-strong',
      ].join(' ')}
    >
      <span
        className={[
          'inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform duration-[var(--motion-fast)] ease-out',
          checked ? 'translate-x-5' : 'translate-x-0.5',
        ].join(' ')}
      />
    </button>
  );
}
