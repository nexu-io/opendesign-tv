import { use, useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { PortalContainer } from '../../productRoot';
import { Dialog } from '@base-ui/react/dialog';
import RiAlertLine from 'open-design-ui/icons/alert-line';
import { Alert } from 'open-design-ui/alert';
import { Button, type ButtonVariant } from 'open-design-ui/button';
import { ModalCloseButton } from './ModalCloseButton';
import './confirm-dialog.css';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  details?: ReactNode;
  error?: string | null;
  confirmLabel: string;
  loadingLabel?: string;
  cancelLabel: string;
  closeLabel: string;
  confirmVariant?: ButtonVariant;
  loading?: boolean;
  testId?: string;
  popupAttrs?: Record<string, string | undefined>;
  finalFocusRef?: RefObject<HTMLElement | null>;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  details,
  error,
  confirmLabel,
  loadingLabel,
  cancelLabel,
  closeLabel,
  confirmVariant = 'danger',
  loading = false,
  testId = 'confirm-dialog',
  popupAttrs,
  finalFocusRef,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);

  // Ensure the safe Cancel button reliably receives focus even when opened from
  // a closing Popover whose own focus-return runs on the same frame.
  useEffect(() => {
    if (!open) return;
    let frame2 = 0;
    const frame1 = window.requestAnimationFrame(() => {
      if (popupRef.current && !popupRef.current.contains(document.activeElement)) {
        cancelBtnRef.current?.focus();
      }
      frame2 = window.requestAnimationFrame(() => {
        if (popupRef.current && !popupRef.current.contains(document.activeElement)) {
          cancelBtnRef.current?.focus();
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(frame1);
      if (frame2) window.cancelAnimationFrame(frame2);
    };
  }, [open]);

  // Guard against dismissing or mutating the canvas behind the modal when
  // disabling the focused control moves focus back to document.body.
  useEffect(() => {
    if (!open || !loading) return;
    const guard = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const target = e.target as Node | null;
      if (!popupRef.current || !target || !popupRef.current.contains(target)) {
        if (e.key !== 'Tab') {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    };
    window.addEventListener('keydown', guard, true);
    return () => window.removeEventListener('keydown', guard, true);
  }, [open, loading]);

  // Stop non-Escape native keydown events from bubbling out of the document.body
  // portal into window-level canvas shortcuts (Space pan, V/H tool, Cmd+Z, etc.).
  useEffect(() => {
    if (!open) return;
    const popupEl = popupRef.current;
    if (!popupEl) return;
    const stopCanvasKeys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (loading) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      e.stopPropagation();
    };
    popupEl.addEventListener('keydown', stopCanvasKeys);
    return () => popupEl.removeEventListener('keydown', stopCanvasKeys);
  }, [open, loading]);

  return (
    <Dialog.Root
      open={open}
      modal={true}
      disablePointerDismissal={loading}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !loading) {
          onCancel();
        }
      }}
    >
      <Dialog.Portal container={use(PortalContainer)}>
        <Dialog.Backdrop className="otv-modal-backdrop otv-confirm-backdrop" />
        <Dialog.Viewport className="otv-confirm-viewport">
          <Dialog.Popup
            ref={popupRef}
            className="otv-modal otv-modal-sm otv-confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            initialFocus={cancelBtnRef}
            finalFocus={finalFocusRef ?? true}
            data-testid={testId}
            {...popupAttrs}
          >
            <div className="otv-modal-header">
              <div className="otv-confirm-header-title">
                <RiAlertLine
                  size={16}
                  className="otv-confirm-icon-danger"
                  aria-hidden="true"
                />
                <Dialog.Title className="otv-modal-title">{title}</Dialog.Title>
              </div>
              <ModalCloseButton
                disabled={loading}
                aria-label={closeLabel}
                onClick={onCancel}
                data-testid={`${testId}-close`}
              />
            </div>

            <div className="otv-modal-body otv-confirm-body">
              {details}
              <Dialog.Description className="otv-confirm-description">
                {description}
              </Dialog.Description>
              {error && (
                <Alert
                  variant="error"
                  className="otv-confirm-error"
                  description={error}
                  data-testid={`${testId}-error`}
                />
              )}
            </div>

            <div className="otv-modal-footer">
              <Button
                ref={cancelBtnRef}
                type="button"
                variant="secondary"
                size="sm"
                disabled={loading}
                onClick={onCancel}
                data-testid={`${testId}-cancel`}
              >
                {cancelLabel}
              </Button>
              <Button
                type="button"
                variant={confirmVariant}
                size="sm"
                loading={loading}
                disabled={loading}
                onClick={onConfirm}
                data-testid={`${testId}-confirm`}
              >
                {loading && loadingLabel ? loadingLabel : confirmLabel}
              </Button>
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
