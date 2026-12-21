import { useEffect, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { CheckmarkCircle20Regular, Dismiss20Regular, ErrorCircle20Regular, Info20Regular, LockClosed16Regular, Warning20Regular } from '@fluentui/react-icons';
import type { Listing } from '../api';

const cx = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ');

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-brand text-on-brand hover:opacity-90',
  secondary: 'border border-line bg-surface text-ink hover:bg-sunken',
  ghost: 'text-ink hover:bg-sunken',
  danger: 'bg-danger text-page hover:opacity-90',
};

export function Button({ variant = 'primary', busy, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      aria-busy={busy || undefined}
      className={cx(
        'inline-flex min-h-[2.75rem] items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-55',
        VARIANTS[variant],
        className,
      )}
    >
      {busy ? 'Please wait…' : children}
    </button>
  );
}

export function Card({ className, children, as: Tag = 'section', ...rest }: { className?: string; children: ReactNode; as?: 'section' | 'div' | 'article'; 'aria-labelledby'?: string }) {
  return (
    <Tag {...rest} className={cx('card p-5 sm:p-6', className)}>
      {children}
    </Tag>
  );
}

export function PageHeader({ eyebrow, title, children }: { eyebrow?: string; title: string; children?: ReactNode }) {
  return (
    <header className="mb-6 sm:mb-8">
      {eyebrow && <p className="eyebrow mb-2">{eyebrow}</p>}
      <h1 className="text-[1.75rem] leading-tight text-ink sm:text-4xl">{title}</h1>
      {children && <p className="mt-2 max-w-2xl text-[0.95rem] leading-relaxed text-muted">{children}</p>}
    </header>
  );
}

export function SectionTitle({ id, title, children, action }: { id?: string; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id={id} className="text-xl text-ink">
          {title}
        </h2>
        {children && <p className="mt-1 max-w-xl text-sm leading-relaxed text-muted">{children}</p>}
      </div>
      {action}
    </div>
  );
}

type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'gold';
const TONES: Record<Tone, string> = {
  neutral: 'border-line bg-sunken text-ink',
  ok: 'border-ok/30 bg-ok/10 text-ok',
  warn: 'border-warn/30 bg-warn/10 text-warn',
  danger: 'border-danger/30 bg-danger/10 text-danger',
  gold: 'border-gold/40 bg-gold/10 text-gold-text',
};

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={cx('inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold', TONES[tone])}>{children}</span>;
}

export function Notice({ tone = 'neutral', title, children }: { tone?: Tone; title?: string; children: ReactNode }) {
  const Icon = tone === 'ok' ? CheckmarkCircle20Regular : tone === 'warn' ? Warning20Regular : tone === 'danger' ? ErrorCircle20Regular : Info20Regular;
  return (
    <div role={tone === 'danger' ? 'alert' : 'note'} className={cx('flex gap-3 rounded-xl border px-4 py-3 text-sm leading-relaxed', TONES[tone])}>
      <Icon aria-hidden className="mt-0.5 shrink-0" />
      <div className="text-ink">
        {title && <p className="font-semibold">{title}</p>}
        <div>{children}</div>
      </div>
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  locked,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string; locked?: boolean }) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-err`].filter(Boolean).join(' ') || undefined;
  return (
    <div>
      <label htmlFor={id} className="label">
        {label}
        {locked && (
          <span className="ml-2 inline-flex items-center gap-1 text-xs font-normal text-muted">
            <LockClosed16Regular aria-hidden /> Managed by IHG
          </span>
        )}
      </label>
      <input id={id} {...rest} readOnly={locked || rest.readOnly} aria-invalid={error ? true : undefined} aria-describedby={describedBy} className={cx('input', locked && 'bg-sunken text-muted', error && 'border-danger')} />
      {hint && !error && (
        <p id={`${id}-hint`} className="mt-1.5 text-xs text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-err`} className="mt-1.5 text-xs font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** A modal built on the native dialog element, which traps focus, closes on Escape and returns focus when it closes. */
export function Dialog({ open, title, onClose, children, side }: { open: boolean; title: string; onClose: () => void; children: ReactNode; side?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className={cx(
        'bg-surface p-0 shadow-lift',
        side
          ? 'm-0 ml-auto h-dvh max-h-none w-full max-w-md border-l border-line'
          : 'w-[min(34rem,calc(100vw-2rem))] rounded-2xl border border-line',
      )}
    >
      {open && (
        <div className={cx('flex flex-col', side && 'h-full')}>
          <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
            <h2 id={titleId} className="text-xl text-ink">
              {title}
            </h2>
            <button type="button" onClick={onClose} aria-label="Close" className="-mr-2 rounded-lg p-2 text-muted hover:bg-sunken">
              <Dismiss20Regular aria-hidden />
            </button>
          </div>
          <div className={cx('px-6 py-5', side && 'flex-1 overflow-y-auto')}>{children}</div>
        </div>
      )}
    </dialog>
  );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="card p-6 text-sm text-muted">
      {label}…
    </div>
  );
}

export function Unavailable({ what, listing }: { what: string; listing: Listing<unknown> }) {
  const why =
    listing.reason === 'permission'
      ? 'The portal has not been given access to this information.'
      : listing.reason === 'unsupported'
        ? 'The account service does not provide this for your account.'
        : 'It could not be loaded just now.';
  return (
    <Notice>
      {what} cannot be shown here. {why}
    </Notice>
  );
}

export function Rows({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-line">{children}</ul>;
}

export function Row({ icon, title, detail, end }: { icon?: ReactNode; title: ReactNode; detail?: ReactNode; end?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5">
      {icon && (
        <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sunken text-gold-text">
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-ink">{title}</p>
        {detail && <p className="text-sm text-muted">{detail}</p>}
      </div>
      {end}
    </li>
  );
}

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt className="text-xs font-semibold uppercase tracking-wider text-muted">{k}</dt>
          <dd className="mt-1 break-words text-[0.95rem] text-ink">{v || <span className="text-muted">Not set</span>}</dd>
        </div>
      ))}
    </dl>
  );
}
