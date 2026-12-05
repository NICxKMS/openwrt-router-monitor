import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { cva } from 'class-variance-authority';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X, Activity, LoaderCircle } from 'lucide-react';
import { sectionId } from '../../lib/sectionId';

export const cn = (...values: ClassValue[]) => twMerge(clsx(values));

type ButtonVariant = 'default' | 'outline' | 'ghost' | 'destructive';

const variants = cva('button', {
  variants: {
    variant: {
      default: 'primary',
      outline: 'btn-outline',
      ghost: 'ghost',
      destructive: 'destructive',
    },
  },
  defaultVariants: { variant: 'outline' },
});

export function Button({
  variant = 'outline', className, type = 'button', ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return <button type={type} className={cn(variants({ variant }), className)} {...props} />;
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn('input', className)} />;
}

export function Card({
  title, description, children, action, className, anchor,
}: {
  title?: string; anchor?: string; description?: string; children: ReactNode;
  action?: ReactNode; className?: string;
}) {
  const id = anchor ? sectionId(anchor) : title ? sectionId(title) : undefined;
  return (
    <section id={id} tabIndex={id ? -1 : undefined} className={cn('card', className)}>
      {title && (
        <div className="card-heading">
          <div>
            <h2>{title}</h2>
            {description && <p className="muted small">{description}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Empty({
  title = 'No observations yet', children,
}: { title?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-mark"><Activity size={22} aria-hidden="true" /></span>
      <h3>{title}</h3>
      <p>{children ?? 'Data will appear after this router sends its first observation.'}</p>
    </div>
  );
}

export function QueryState({
  loading, error, refreshError, refreshing, retry, empty, emptyTitle, emptyMessage, children,
}: {
  loading: boolean; error?: string; refreshError?: string; refreshing?: boolean;
  retry?: () => void; empty?: boolean; emptyTitle?: string; emptyMessage?: string;
  children: ReactNode;
}) {
  if (loading) {
    return (
      <div className="loading" role="status">
        <LoaderCircle size={18} className="pending-spin" aria-hidden="true" />
        Loading observations…
      </div>
    );
  }
  const problem = error || refreshError;
  return (
    <>
      {problem && (
        <div className="notice danger query-error" role="alert">
          <div>
            <strong>{error ? 'Could not load observations' : 'Could not refresh observations'}</strong>
            <p>{problem}</p>
            {!error && <p className="small">Showing the last successful results.</p>}
          </div>
          {retry && (
            <Button type="button" disabled={refreshing} onClick={retry}>Retry this section</Button>
          )}
        </div>
      )}
      {!error && (empty ? <Empty title={emptyTitle}>{emptyMessage}</Empty> : children)}
    </>
  );
}

export function Dialog({
  title, description, trigger, children, onOpenChange,
}: {
  title: string; description: string; trigger: ReactNode; children: ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <DialogPrimitive.Root onOpenChange={onOpenChange}>
      <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="dialog-overlay" />
        <DialogPrimitive.Content className="dialog-content">
          <DialogPrimitive.Title>{title}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="muted">{description}</DialogPrimitive.Description>
          <DialogPrimitive.Close className="dialog-close" aria-label="Close">
            <X size={18} aria-hidden="true" />
          </DialogPrimitive.Close>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return <p className="notice">{children}</p>;
}
