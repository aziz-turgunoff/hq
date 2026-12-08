import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from './Button';
import { DESKTOP_QUERY, prefersReducedMotion } from './hooks';
import { VelocityTracker, project, rubberband, springTo } from './motion';

export interface SheetProps {
  open: boolean;
  /** Must set `open` to false. Called on scrim tap, Escape, the close button and drag-to-dismiss. */
  onClose: () => void;
  title?: ReactNode;
  /** Accessible name when there is no visible title. */
  label?: string;
  /** Replaces the default close button on the right of the header (e.g. a "Save" button). */
  headerTrailing?: ReactNode;
  /** Left side of the header (e.g. "Cancel"). */
  headerLeading?: ReactNode;
  /** Sticky bottom area (e.g. the primary action). */
  footer?: ReactNode;
  closeLabel?: string;
  children: ReactNode;
}

/**
 * Phones (< 900 px): a bottom sheet. Drag the header down to dismiss; it tracks the finger 1:1,
 * rubber-bands upwards, and on release projects the flick's momentum to decide, then hands the
 * release velocity to a spring. It can be grabbed again mid-animation.
 * Laptops (≥ 900 px): a centred dialog that scales in from 96 %.
 * Both: focus is trapped inside, Escape closes, focus returns to the trigger, the page behind is
 * inert and does not scroll. Reduced motion: a short cross-fade, no movement.
 */
export function Sheet(props: SheetProps) {
  const [mounted, setMounted] = useState(props.open);
  const openRef = useRef(props.open);
  openRef.current = props.open;
  useEffect(() => {
    if (props.open) setMounted(true);
  }, [props.open]);
  // Unmount only if it is still meant to be closed: a re-open during the exit keeps the panel,
  // and the panel animates back in from where it is.
  const onExited = useCallback(() => {
    if (!openRef.current) setMounted(false);
  }, []);
  if (!mounted) return null;
  return createPortal(<SheetPanel {...props} onExited={onExited} />, document.body);
}

/**
 * What the panel does when `open` changes. Re-opening during the exit animation reverses it
 * (interruptible, from the on-screen position) instead of letting the exit unmount an open sheet.
 */
export function sheetTransition(open: boolean, closing: boolean): 'enter' | 'exit' | 'none' {
  if (open) return closing ? 'enter' : 'none';
  return closing ? 'none' : 'exit';
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

let openCount = 0;

/**
 * Modal page lock shared by every overlay: the app root is inert and the page does not scroll
 * while at least one overlay holds it. Returns the release function (safe to call twice).
 */
export function lockPage(): () => void {
  const root = document.getElementById('root');
  const html = document.documentElement;
  openCount += 1;
  root?.setAttribute('inert', '');
  if (openCount === 1) html.style.setProperty('--scrollbar-comp', `${window.innerWidth - html.clientWidth}px`);
  html.classList.add('is-scroll-locked');
  let released = false;
  return () => {
    if (released) return;
    released = true;
    openCount -= 1;
    if (openCount === 0) {
      root?.removeAttribute('inert');
      html.classList.remove('is-scroll-locked');
      html.style.removeProperty('--scrollbar-comp');
    }
  };
}

function tween(from: number, to: number, ms: number, onUpdate: (v: number) => void, onDone: () => void): () => void {
  const start = performance.now();
  let raf = 0;
  const step = (now: number) => {
    const k = Math.min(1, (now - start) / ms);
    const e = 1 - (1 - k) ** 3;
    onUpdate(from + (to - from) * e);
    if (k < 1) raf = requestAnimationFrame(step);
    else onDone();
  };
  raf = requestAnimationFrame(step);
  return () => cancelAnimationFrame(raf);
}

function SheetPanel({
  open,
  onClose,
  title,
  label,
  headerTrailing,
  headerLeading,
  footer,
  closeLabel = 'Close',
  children,
  onExited,
}: SheetProps & { onExited: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [desktop] = useState(() => window.matchMedia(DESKTOP_QUERY).matches);
  const [reduced] = useState(prefersReducedMotion);
  const y = useRef(0); // phone: px offset from the open position
  const p = useRef(0); // desktop / reduced motion: 0 hidden → 1 shown
  const cancel = useRef<() => void>(() => {});
  const closing = useRef(false);
  const drag = useRef<{ startY: number; fromY: number; id: number } | null>(null);
  const tracker = useRef(new VelocityTracker());

  const height = () => panel.current?.offsetHeight || window.innerHeight;
  const useY = !desktop && !reduced;

  const renderY = (v: number) => {
    y.current = v;
    if (panel.current) panel.current.style.transform = `translate3d(0, ${v}px, 0)`;
    if (scrim.current) scrim.current.style.opacity = String(Math.min(1, Math.max(0, 1 - v / height())));
  };
  const renderP = (v: number) => {
    p.current = v;
    if (panel.current) {
      panel.current.style.opacity = String(v);
      if (desktop && !reduced) panel.current.style.transform = `scale(${0.96 + 0.04 * v})`;
    }
    if (scrim.current) scrim.current.style.opacity = String(v);
  };

  const animateOut = (velocity = 0) => {
    closing.current = true;
    cancel.current();
    if (useY) {
      cancel.current = springTo(y.current, height(), velocity, { damping: 1, response: 0.3 }, renderY, onExited);
    } else {
      cancel.current = tween(p.current, 0, reduced ? 160 : 150, renderP, onExited);
    }
  };

  // Enter from wherever the panel is now: off-screen on mount, or part-way out when the parent
  // re-opens it during the exit. Critically damped (a tap carries no momentum).
  const animateIn = () => {
    closing.current = false;
    cancel.current();
    if (useY) {
      cancel.current = springTo(y.current, 0, 0, { damping: 1, response: 0.35 }, renderY);
    } else {
      cancel.current = desktop && !reduced
        ? springTo(p.current, 1, 0, { damping: 1, response: 0.3 }, (v) => renderP(Math.min(1, v)))
        : tween(p.current, 1, 200, renderP, () => {});
    }
  };

  useLayoutEffect(() => {
    if (useY) renderY(height());
    else renderP(0);
    animateIn();
    return () => cancel.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow the parent: exit when it closes (unless a drag already started the exit), and reverse
  // the exit when it re-opens before the exit has finished.
  useEffect(() => {
    const next = sheetTransition(open, closing.current);
    if (next === 'exit') animateOut();
    else if (next === 'enter') animateIn();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Modal behaviour: inert background, scroll lock, initial focus, focus return.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const release = lockPage();
    const first = panel.current?.querySelector<HTMLElement>('[data-autofocus], [autofocus]');
    (first ?? panel.current)?.focus({ preventScroll: true });
    return () => {
      release();
      previous?.focus?.({ preventScroll: true });
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  // ---- Drag to dismiss (phone) ----
  const onPointerDown = (e: PointerEvent) => {
    if (desktop || e.button !== 0 || closing.current) return;
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    cancel.current(); // grab mid-flight: continue from the on-screen value
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { startY: e.clientY, fromY: useY ? y.current : 0, id: e.pointerId };
    tracker.current.reset();
    tracker.current.add(e.clientY);
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    tracker.current.add(e.clientY);
    const raw = d.fromY + (e.clientY - d.startY);
    const v = raw < 0 ? -rubberband(-raw, height()) : raw;
    if (useY) renderY(v);
    else renderP(Math.max(0, 1 - Math.max(0, raw) / height()));
  };
  const endDrag = (e: PointerEvent, cancelled: boolean) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    tracker.current.add(e.clientY); // a pause before release means no momentum
    const v = cancelled ? 0 : tracker.current.velocity();
    const pos = useY ? y.current : (1 - p.current) * height();
    const projected = pos + project(v);
    const dismiss = !cancelled && ((projected > height() * 0.5 && v > -100) || v > 1100);
    if (dismiss) {
      animateOut(v);
      onClose();
    } else if (useY) {
      // Snap back. The finger carried momentum, so a touch of bounce is right here.
      cancel.current = springTo(y.current, 0, v, { damping: 0.8, response: 0.3 }, renderY);
    } else {
      cancel.current = tween(p.current, 1, 160, renderP, () => {});
    }
  };

  const hasHeader = title || headerLeading || headerTrailing !== null;

  return (
    <div className={desktop ? 'sheet-root is-dialog' : 'sheet-root is-sheet'}>
      <div ref={scrim} className="sheet-scrim" style={{ opacity: 0 }} onClick={onClose} aria-hidden="true" />
      <div
        ref={panel}
        className="sheet-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : label}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        style={useY ? { transform: 'translate3d(0, 100%, 0)' } : { opacity: 0 }}
      >
        <div
          className="sheet-header"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endDrag(e, false)}
          onPointerCancel={(e) => endDrag(e, true)}
        >
          {!desktop && <span className="sheet-grabber" aria-hidden="true" />}
          {hasHeader && (
            <div className="sheet-bar">
              <span className="sheet-bar-side">{headerLeading}</span>
              {title && (
                <h2 className="sheet-title" id={titleId}>
                  {title}
                </h2>
              )}
              <span className="sheet-bar-side is-end">
                {headerTrailing === undefined ? (
                  <IconButton icon="close" label={closeLabel} variant="filled" size="sm" onClick={onClose} />
                ) : (
                  headerTrailing
                )}
              </span>
            </div>
          )}
        </div>
        <div className="sheet-content">{children}</div>
        {footer && <div className="sheet-footer">{footer}</div>}
      </div>
    </div>
  );
}
