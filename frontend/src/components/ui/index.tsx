import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes,
  type TextareaHTMLAttributes } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, X } from 'lucide-react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from '@radix-ui/react-slot';
import { RequestError } from '../../lib/api';
import { cn, title } from '../../lib/utils';

const buttonStyles = cva('inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition-colors disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap', {
  variants: {
    variant: {
      gold: 'text-[var(--on-accent)] shadow-[0_10px_24px_-10px_rgba(139,92,246,.8)] [background:var(--gilt)] hover:brightness-110',
      ink: 'bg-[var(--gold)] text-white hover:brightness-110',
      ghost: 'text-[var(--ink-soft)] hover:bg-[color-mix(in_oklab,var(--gold)_14%,transparent)] hover:text-[var(--ink)]',
      outline: 'border border-[var(--line-strong)] text-[var(--ink)] hover:bg-[color-mix(in_oklab,var(--gold)_10%,transparent)]',
      danger: 'bg-[var(--escalate)] text-white hover:brightness-110',
    },
    size: { sm: 'h-8 px-3 text-xs', md: 'h-10 px-4 text-sm', icon: 'h-10 w-10' },
  },
  defaultVariants: { variant: 'outline', size: 'md' },
});
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonStyles> { asChild?: boolean }
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild, ...props }, ref) => {
  const Component = asChild ? Slot : 'button';
  return <Component ref={ref} className={cn(buttonStyles({ variant, size }), className)} {...props} />;
});
Button.displayName = 'Button';

const control = 'w-full rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3 text-sm text-[var(--ink)] placeholder:text-[var(--ink-mute)] focus:border-[var(--gold)] focus:outline-none focus:ring-2 focus:ring-[color-mix(in_oklab,var(--gold)_35%,transparent)]';
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...props }, ref) =>
  <input ref={ref} className={cn(control, 'h-10', className)} {...props} />);
Input.displayName = 'Input';
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...props }, ref) =>
  <textarea ref={ref} className={cn(control, 'min-h-24 py-2 leading-relaxed', className)} {...props} />);
Textarea.displayName = 'Textarea';
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...props }, ref) =>
  <select ref={ref} className={cn(control, 'h-10 pr-8', className)} {...props} />);
Select.displayName = 'Select';

export function Field({ label, hint, error, children, className }: { label: string; hint?: string; error?: string; children: ReactNode; className?: string }) {
  return <label className={cn('grid content-start gap-1.5 text-sm', className)}>
    <span className="font-semibold text-[var(--ink-soft)]">{label}</span>
    {children}
    {hint && !error && <span className="text-xs text-[var(--ink-mute)]">{hint}</span>}
    {error && <span role="alert" className="text-xs font-semibold text-[var(--escalate)]">{error}</span>}
  </label>;
}

export function Panel({ title: heading, detail, action, children, className, bodyClassName }: { title?: ReactNode; detail?: ReactNode;
  action?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string }) {
  return <section className={cn('panel min-w-0', className)}>
    {(heading || action) && <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5">
      <div className="min-w-0">{heading && <h2 className="text-[1.05rem]">{heading}</h2>}
        {detail && <p className="mt-1 max-w-[70ch] text-sm text-[var(--ink-mute)]">{detail}</p>}</div>
      {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
    </header>}
    <div className={cn('p-5', bodyClassName)}>{children}</div>
  </section>;
}

export function PageHeader({ title: heading, detail, action }: { title: string; detail?: ReactNode; action?: ReactNode }) {
  return <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div className="min-w-0"><h1>{heading}</h1>{detail && <p className="mt-2 max-w-[72ch] text-[var(--ink-mute)]">{detail}</p>}</div>
    {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
  </div>;
}

export function Verdict({ value, className }: { value?: string | null; className?: string }) {
  if (!value) return <span className="text-[var(--ink-mute)]">—</span>;
  return <span className={cn('verdict-chip', 'verdict-' + value, className)}>{title(value)}</span>;
}
export function Tag({ children, tone = 'neutral', className }: { children: ReactNode; tone?: 'neutral' | 'gold' | 'sapphire' | 'tyrian' | 'resolve' | 'retry' | 'escalate'; className?: string }) {
  const color = { neutral: 'var(--ink-soft)', gold: 'var(--gold)', sapphire: 'var(--sapphire)', tyrian: 'var(--tyrian)',
    resolve: 'var(--resolve)', retry: 'var(--retry)', escalate: 'var(--escalate)' }[tone];
  return <span className={cn('inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-semibold', className)}
    style={{ color, borderColor: `color-mix(in oklab, ${color} 35%, transparent)`, background: `color-mix(in oklab, ${color} 9%, transparent)` }}>{children}</span>;
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: readonly { value: T; label: string }[];
  onChange: (value: T) => void; label: string }) {
  return <div role="radiogroup" aria-label={label} className="inline-flex rounded-xl border border-[var(--line)] bg-[var(--surface-sunk)] p-0.5">
    {options.map(option => <button key={option.value} role="radio" aria-checked={value === option.value} onClick={() => onChange(option.value)}
      className={cn('rounded-[10px] px-3 py-1.5 text-xs font-bold transition-colors',
        value === option.value ? 'bg-[var(--surface-raised)] text-[var(--ink)] shadow-sm ring-1 ring-[var(--line-strong)]' : 'text-[var(--ink-mute)] hover:text-[var(--ink)]')}>
      {option.label}</button>)}
  </div>;
}

export function Empty({ title: heading, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="grid place-items-center gap-2 rounded-xl border border-dashed border-[var(--line-strong)] px-6 py-10 text-center">
    <p className="display text-lg">{heading}</p>
    {children && <p className="max-w-[52ch] text-sm text-[var(--ink-mute)]">{children}</p>}
    {action}
  </div>;
}

export function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  const request = error instanceof RequestError ? error : undefined;
  const message = request?.message ?? (error instanceof Error ? error.message : 'The request could not be completed.');
  return <div role="alert" className="mb-4 flex items-start gap-3 rounded-xl border border-[color-mix(in_oklab,var(--escalate)_40%,transparent)] bg-[var(--escalate-soft)] px-4 py-3 text-sm">
    <AlertTriangle size={18} className="mt-0.5 shrink-0 text-[var(--escalate)]" />
    <div><p className="font-semibold">{message}</p>
      {request?.details?.length ? <ul className="mt-1 list-disc pl-4 text-[var(--ink-soft)]">{request.details.map(item => <li key={item.field}>{item.field}: {item.message}</li>)}</ul> : null}
      {request?.requestId && <p className="mt-1 text-xs text-[var(--ink-mute)]">Reference {request.requestId}</p>}</div>
  </div>;
}

export const Skeleton = ({ className }: { className?: string }) => <div className={cn('skeleton h-24', className)} aria-hidden="true" />;

export function Drawer({ open, onClose, title: heading, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  return <AnimatePresence>{open && <>
    <motion.div className="fixed inset-0 z-40 bg-[rgba(4,6,26,.45)] backdrop-blur-[2px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
    <motion.aside role="dialog" aria-modal="true" aria-label={heading} initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 40, opacity: 0 }}
      className={cn('scrollbar-thin fixed inset-y-0 right-0 z-50 w-full overflow-y-auto border-l border-[var(--line-strong)] bg-[var(--canvas)] p-6 shadow-2xl', wide ? 'max-w-3xl' : 'max-w-xl')}>
      <div className="mb-5 flex items-center justify-between gap-3"><h2>{heading}</h2>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close"><X size={18} /></Button></div>
      {children}
    </motion.aside></>}
  </AnimatePresence>;
}

export function KeyValue({ items }: { items: [string, ReactNode][] }) {
  return <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
    {items.map(([key, value]) => <div key={key} className="contents"><dt className="text-[var(--ink-mute)]">{key}</dt><dd className="m-0 min-w-0 break-words font-medium">{value ?? '—'}</dd></div>)}
  </dl>;
}
