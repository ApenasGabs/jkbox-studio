import { type RefObject, useEffect, useRef } from 'react';

const MODAL_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function isElementHidden(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return true;
  if (el.closest('[hidden], [aria-hidden="true"]')) return true;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return true;
  }
  return false;
}

/** Collects enabled, visible focusable elements inside a modal dialog in DOM order. */
export function getDialogFocusableElements(dialog: ParentNode | null): HTMLElement[] {
  if (!dialog) return [];
  return Array.from(dialog.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR)).filter(
    (el) => !isElementHidden(el),
  );
}

/** Computes the target element to focus when pressing Tab/Shift+Tab at the dialog boundary, or null to allow native Tab. */
export function resolveModalTabTarget(
  dialog: HTMLElement,
  focusables: readonly HTMLElement[],
  activeElement: HTMLElement | null,
  shiftKey: boolean,
): HTMLElement | null {
  if (focusables.length === 0) return dialog;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const inside = Boolean(activeElement && dialog.contains(activeElement));

  if (shiftKey) {
    if (!inside || activeElement === first || activeElement === dialog) return last;
    return null;
  }
  if (!inside || activeElement === last) return first;
  return null;
}

export interface ModalKeyDownHandlerOptions {
  dialog: HTMLElement | null;
  activeElement: HTMLElement | null;
  closeDisabled?: boolean;
  onClose: () => void;
}

/** Handles Escape closing and Tab focus trapping for a modal dialog. Returns true if the key event was handled. */
export function handleModalKeyDown(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'defaultPrevented' | 'preventDefault' | 'stopPropagation'>,
  { dialog, activeElement, closeDisabled = false, onClose }: ModalKeyDownHandlerOptions,
): boolean {
  if (event.key === 'Escape') {
    if (event.defaultPrevented || closeDisabled) return false;
    event.preventDefault();
    event.stopPropagation();
    onClose();
    return true;
  }

  if (event.key === 'Tab' && dialog) {
    const focusables = getDialogFocusableElements(dialog);
    const next = resolveModalTabTarget(dialog, focusables, activeElement, event.shiftKey);
    if (next) {
      event.preventDefault();
      next.focus();
      return true;
    }
  }

  return false;
}

const openModalStack: symbol[] = [];

/** Registers a modal token at the top of the active modal stack. */
export function pushModalStackToken(token: symbol = Symbol('modal-dialog')): symbol {
  openModalStack.push(token);
  return token;
}

/** Removes a modal token from the active modal stack. */
export function removeModalStackToken(token: symbol): void {
  const idx = openModalStack.lastIndexOf(token);
  if (idx !== -1) openModalStack.splice(idx, 1);
}

/** Returns true when the given token is currently the topmost open modal. */
export function isTopModalStackToken(token: symbol): boolean {
  return openModalStack.length > 0 && openModalStack[openModalStack.length - 1] === token;
}

export interface UseModalDialogOptions {
  open: boolean;
  onClose: () => void;
  closeDisabled?: boolean;
  returnFocusTo?: HTMLElement | null;
}

/**
 * Provides Escape-to-close, Tab/Shift+Tab focus trapping, initial focus placement,
 * and focus restoration to the trigger element when a modal dialog closes.
 * When multiple dialogs are stacked, only the topmost open dialog handles Escape/focus.
 */
export function useModalDialog({
  open,
  onClose,
  closeDisabled = false,
  returnFocusTo,
}: UseModalDialogOptions): RefObject<HTMLDivElement | null> {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const closeDisabledRef = useRef(closeDisabled);
  const returnFocusToRef = useRef(returnFocusTo);

  onCloseRef.current = onClose;
  closeDisabledRef.current = closeDisabled;
  returnFocusToRef.current = returnFocusTo;

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    const modalToken = pushModalStackToken();

    const capturedTrigger =
      returnFocusToRef.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);

    const dialog = dialogRef.current;
    if (dialog) {
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!active || !dialog.contains(active)) {
        const [first] = getDialogFocusableElements(dialog);
        (first ?? dialog).focus({ preventScroll: true });
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopModalStackToken(modalToken)) return;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      handleModalKeyDown(event, {
        dialog: dialogRef.current,
        activeElement: active,
        closeDisabled: closeDisabledRef.current,
        onClose: () => onCloseRef.current(),
      });
    };

    const onFocusIn = (event: FocusEvent) => {
      if (!isTopModalStackToken(modalToken)) return;
      const currentDialog = dialogRef.current;
      if (!currentDialog) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (currentDialog.contains(target)) return;
      // Allow focus inside another top-layer dialog if stacked.
      if (target.closest('[role="dialog"]')) return;
      const [first] = getDialogFocusableElements(currentDialog);
      (first ?? currentDialog).focus({ preventScroll: true });
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);

    return () => {
      removeModalStackToken(modalToken);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      if (capturedTrigger && capturedTrigger !== document.body && capturedTrigger.isConnected) {
        capturedTrigger.focus({ preventScroll: true });
      }
    };
  }, [open]);

  return dialogRef;
}
