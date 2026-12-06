import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X, LoaderCircle } from 'lucide-react';
import { sectionId } from '../../lib/sectionId';

// These primitives accept ordinary CSS class strings, not a utility-class
// conflict-resolution API. Caller-specific rules own their CSS precedence.
function classes(...values: (string | undefined)[]): string {
  return values.filter(Boolean).join(' ');
}

type ButtonVariant = 'default' | 'outline' | 'ghost' | 'destructive';
const variants: Record<ButtonVariant,string> = {
  default: 'primary',
  outline: 'btn-outline',
  ghost: 'ghost',
  destructive: 'destructive',
};

export function Button({
  variant = 'outline', className, type = 'button', ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return <button type={type} className={classes('button', variants[variant], className)} {...props} />;
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={classes('input', className)} />;
}

export function Card({
  title, description, children, action, className, anchor, headingLevel = 2,
}: {
  title?: string; anchor?: string; description?: string; children: ReactNode;
  action?: ReactNode; className?: string; headingLevel?: 2 | 3 | 4;
}) {
  const id = anchor ? sectionId(anchor) : title ? sectionId(title) : undefined;
  const Heading = headingLevel === 2 ? 'h2' : headingLevel === 3 ? 'h3' : 'h4';
  return (
    <section id={id} tabIndex={id ? -1 : undefined} className={classes('card', className)}>
      {(title || description || action) && (
        <div className="card-heading">
          {(title || description) && <div>
            {title && <Heading>{title}</Heading>}
            {description && <p className="muted small">{description}</p>}
          </div>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Empty({
  title = 'No results to display', children,
}: { title?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children != null && <p>{children}</p>}
    </div>
  );
}

export function QueryState({
  loading, error, refreshError, refreshing, retrying, retry, empty, emptyTitle, emptyMessage, children, subject = "observations",
}: {
  loading: boolean; error?: string; refreshError?: string; refreshing?: boolean; retrying?: boolean;
  retry?: () => void; empty?: boolean; emptyTitle?: string; emptyMessage?: string; subject?: string;
  children: ReactNode;
}) {
  const problem = error || refreshError;
  if (loading && !problem) {
    return (
      <div className="loading" role="status">
        <LoaderCircle size={18} className="pending-spin" aria-hidden="true" />
        Loading {subject}…
      </div>
    );
  }
  return (
    <>
      {problem && (
        <div className="notice danger query-error" role="alert">
          <div>
            <strong>{(error ? 'Could not load ' : 'Could not refresh ') + subject}</strong>
            <p>{problem}</p>
            {!error && <p className="small">Showing the last successful results.</p>}
            {retrying && <p className="small">Retry in progress.</p>}
          </div>
          {retry && (
            <Button type="button" disabled={refreshing || retrying} onClick={retry}>{refreshing || retrying ? "Retrying this section…" : "Retry this section"}</Button>
          )}
        </div>
      )}
      {!problem && !loading && refreshing && <p className="query-refresh-context small muted">Refreshing {subject} · showing the last successful results.</p>}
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

/** Static inline guidance; dynamic announcements belong to the owning task. */
export function Notice({ children }: { children: ReactNode }) {
  return <p className="notice">{children}</p>;
}
