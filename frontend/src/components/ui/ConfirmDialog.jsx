import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import Button from './Button';

// Rendered through a portal so it always sits above whatever surface mounts
// it (AppShell's nav rail, SupervisorLayout's mobile chrome, a Card list
// row, ...) regardless of that ancestor's own stacking/overflow context.
//
// Minimal accessible-dialog pattern: focus moves onto the panel on open,
// Escape and a click on the backdrop both cancel, and focus is restored to
// whatever triggered the dialog on close. Not a full focus trap (Tab can
// still leave the panel) — acceptable for a two-button confirm/cancel
// dialog with no other focusable content.
export default function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  onConfirm,
  onCancel,
}) {
  const panelRef = useRef(null);
  const previouslyFocused = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    previouslyFocused.current = document.activeElement;
    panelRef.current?.focus();

    function onKeyDown(e) {
      if (e.key === 'Escape') onCancel?.();
    }
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused.current?.focus?.();
    };
  }, [open, onCancel]);

  if (!open) return null;

  return createPortal(
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(22, 33, 31, 0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'var(--space-4)',
        zIndex: 1000,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel?.();
      }}
    >
      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby="confirm-dialog-title"
        aria-describedby={message ? 'confirm-dialog-message' : undefined}
        style={{
          width: '100%',
          maxWidth: 400,
          background: 'var(--surface-1)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-lg)',
          border: '1px solid var(--border-hairline)',
          padding: 'var(--space-5)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-3)',
        }}
      >
        <h2
          id="confirm-dialog-title"
          className="display"
          style={{ margin: 0, fontSize: 'var(--text-lg)', color: 'var(--ink-primary)' }}
        >
          {title}
        </h2>
        {message && (
          <p
            id="confirm-dialog-message"
            style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--ink-secondary)', lineHeight: 'var(--leading-relaxed)' }}
          >
            {message}
          </p>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)', marginTop: 'var(--space-2)' }}>
          <Button variant="secondary" onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
