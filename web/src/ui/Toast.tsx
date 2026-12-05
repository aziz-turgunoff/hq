import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './icons';

export type ToastCloseReason = 'timeout' | 'action' | 'replaced' | 'dismissed';

export interface ToastOptions {
  message: ReactNode;
  icon?: IconName;
  /** e.g. { label: 'Undo', onAction: restore } for delete-with-undo (spec §5.1). */
  action?: { label: string; onAction: () => void };
  /** ms before it hides; default 5000 with an action, 3000 without. */
  duration?: number;
  tone?: 'default' | 'error';
  /** Called once when the toast goes away, with why. A delete can commit on anything but 'action'. */
  onClose?: (reason: ToastCloseReason) => void;
}

interface ToastApi {
  show: (opts: ToastOptions) => void;
  dismiss: () => void;
}

const ToastContext = createContext<ToastApi | null>(null);

interface Current extends ToastOptions {
  id: number;
  leaving: boolean;
}

/** One toast at a time, above the tab bar on phones, bottom-centre on laptops. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Current | null>(null);
  const timer = useRef<number>();
  const closed = useRef<Set<number>>(new Set());
  const seq = useRef(0);

  const close = useCallback((t: Current | null, reason: ToastCloseReason) => {
    if (!t || closed.current.has(t.id)) return;
    closed.current.add(t.id);
    t.onClose?.(reason);
    setToast((cur) => (cur && cur.id === t.id ? { ...cur, leaving: true } : cur));
    window.setTimeout(() => setToast((cur) => (cur && cur.id === t.id ? null : cur)), 220);
  }, []);

  const toastRef = useRef<Current | null>(null);
  toastRef.current = toast;

  const show = useCallback(
    (opts: ToastOptions) => {
      if (toastRef.current && !toastRef.current.leaving) close(toastRef.current, 'replaced');
      seq.current += 1;
      setToast({ ...opts, id: seq.current, leaving: false });
    },
    [close],
  );
  const dismiss = useCallback(() => close(toastRef.current, 'dismissed'), [close]);

  const startTimer = useCallback(() => {
    window.clearTimeout(timer.current);
    const t = toastRef.current;
    if (!t || t.leaving) return;
    timer.current = window.setTimeout(() => close(t, 'timeout'), t.duration ?? (t.action ? 5000 : 3000));
  }, [close]);

  useEffect(() => {
    startTimer();
    return () => window.clearTimeout(timer.current);
  }, [toast?.id, startTimer]);

  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(
        <div className="toast-region" aria-live="polite" aria-atomic="true">
          {toast && (
            <div
              key={toast.id}
              className={['toast', toast.tone === 'error' && 'toast-error', toast.leaving && 'is-leaving'].filter(Boolean).join(' ')}
              role={toast.tone === 'error' ? 'alert' : 'status'}
              onPointerEnter={() => window.clearTimeout(timer.current)}
              onPointerLeave={startTimer}
            >
              {toast.icon && <Icon name={toast.icon} size={18} weight={2} />}
              <span className="toast-message">{toast.message}</span>
              {toast.action && (
                <button
                  type="button"
                  className="toast-action"
                  onClick={() => {
                    toast.action!.onAction();
                    close(toast, 'action');
                  }}
                >
                  {toast.action.label}
                </button>
              )}
            </div>
          )}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast outside ToastProvider');
  return ctx;
}
