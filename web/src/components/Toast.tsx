import { useCallback, useEffect, useRef, useState } from 'react';

export interface ToastOptions {
  error?: boolean;
  durationMs?: number;
  actionLabel?: string;
  onAction?: () => void | Promise<unknown>;
  /** Prevents normal toasts from replacing this toast while it is active (defaults to true when `onAction` is set). */
  protected?: boolean;
}

export interface ToastMessage {
  id: number;
  text: string;
  error: boolean;
  durationMs: number;
  actionLabel?: string;
  onAction?: () => void | Promise<unknown>;
  protected: boolean;
}

export interface ToastController {
  show: (text: string, options?: boolean | ToastOptions) => boolean;
  dismiss: () => void;
  setHovered: (hovered: boolean) => void;
  setFocused: (focused: boolean) => void;
  setActionBusy: (busy: boolean) => void;
  getState: () => ToastMessage | null;
  isPaused: () => boolean;
  getRemainingMs: () => number;
  destroy: () => void;
}

export function createToastController(
  onChange: (message: ToastMessage | null) => void,
  now: () => number = () => Date.now(),
): ToastController {
  let current: ToastMessage | null = null;
  let nextId = 1;
  let remainingMs = 0;
  let startedAt: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let hovered = false;
  let focused = false;
  let actionBusy = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const isPaused = () => hovered || focused || actionBusy;

  const dismiss = () => {
    clearTimer();
    startedAt = null;
    remainingMs = 0;
    hovered = false;
    focused = false;
    actionBusy = false;
    if (current !== null) {
      current = null;
      onChange(null);
    }
  };

  const schedule = () => {
    clearTimer();
    if (!current || isPaused()) return;
    if (remainingMs <= 0) {
      dismiss();
      return;
    }
    const targetId = current.id;
    startedAt = now();
    timer = setTimeout(() => {
      timer = null;
      startedAt = null;
      if (current?.id === targetId) {
        dismiss();
      }
    }, remainingMs);
  };

  const pause = () => {
    if (timer !== null && startedAt !== null) {
      const elapsed = Math.max(0, now() - startedAt);
      remainingMs = Math.max(0, remainingMs - elapsed);
      clearTimer();
      startedAt = null;
    }
  };

  const syncPauseState = () => {
    if (!current) return;
    if (isPaused()) {
      pause();
    } else if (timer === null) {
      schedule();
    }
  };

  const show = (text: string, options: boolean | ToastOptions = false): boolean => {
    const normalized: ToastOptions = typeof options === 'boolean' ? { error: options } : options;
    const isProtected = normalized.protected ?? Boolean(normalized.onAction);

    // Never replace an active protected toast (e.g. "Desfazer") with a routine notice.
    if (current?.protected && !isProtected) {
      return false;
    }

    clearTimer();
    startedAt = null;
    hovered = false;
    focused = false;
    actionBusy = false;

    const durationMs = normalized.durationMs ?? 3500;
    current = {
      id: nextId++,
      text,
      error: Boolean(normalized.error),
      durationMs,
      actionLabel: normalized.actionLabel,
      onAction: normalized.onAction,
      protected: isProtected,
    };
    remainingMs = durationMs;
    onChange(current);
    schedule();
    return true;
  };

  return {
    show,
    dismiss,
    setHovered: (value: boolean) => {
      if (hovered === value) return;
      hovered = value;
      syncPauseState();
    },
    setFocused: (value: boolean) => {
      if (focused === value) return;
      focused = value;
      syncPauseState();
    },
    setActionBusy: (value: boolean) => {
      if (actionBusy === value) return;
      actionBusy = value;
      syncPauseState();
    },
    getState: () => current,
    isPaused,
    getRemainingMs: () => {
      if (!current) return 0;
      if (timer !== null && startedAt !== null) {
        return Math.max(0, remainingMs - Math.max(0, now() - startedAt));
      }
      return remainingMs;
    },
    destroy: () => {
      clearTimer();
      startedAt = null;
    },
  };
}

export function ToastBanner({
  text,
  error = false,
  actionLabel,
  onAction,
  onHoverChange,
  onFocusChange,
  onActionBusyChange,
}: {
  text: string;
  error?: boolean;
  actionLabel?: string;
  onAction?: () => void | Promise<unknown>;
  onHoverChange?: (hovered: boolean) => void;
  onFocusChange?: (focused: boolean) => void;
  onActionBusyChange?: (busy: boolean) => void;
}) {
  const [actionBusy, setActionBusy] = useState(false);

  const handleAction = async () => {
    if (!onAction || actionBusy) return;
    setActionBusy(true);
    onActionBusyChange?.(true);
    try {
      await onAction();
    } finally {
      setActionBusy(false);
      onActionBusyChange?.(false);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      onMouseEnter={onHoverChange ? () => onHoverChange(true) : undefined}
      onMouseLeave={onHoverChange ? () => onHoverChange(false) : undefined}
      onFocus={onFocusChange ? () => onFocusChange(true) : undefined}
      onBlur={
        onFocusChange
          ? (e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                onFocusChange(false);
              }
            }
          : undefined
      }
      className={`${onAction ? 'pointer-events-auto' : 'pointer-events-none'} fixed bottom-20 left-1/2 z-[80] flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-2xl px-4 py-2 text-center text-sm shadow-lg sm:bottom-6 ${
        error ? 'bg-red-600 text-white' : 'bg-white text-zinc-900'
      }`}
    >
      <span>{text}</span>
      {actionLabel && onAction && (
        <button
          type="button"
          data-testid="toast-action-button"
          disabled={actionBusy}
          onClick={() => void handleAction()}
          className={`shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-50 ${
            error
              ? 'bg-white/20 text-white hover:bg-white/30 focus-visible:ring-white focus-visible:ring-offset-red-600'
              : 'bg-zinc-900 text-white hover:bg-zinc-700 focus-visible:ring-zinc-900 focus-visible:ring-offset-white'
          }`}
        >
          {actionBusy ? 'Desfazendo…' : actionLabel}
        </button>
      )}
    </div>
  );
}

export function useToast() {
  const [message, setMessage] = useState<ToastMessage | null>(null);
  const controllerRef = useRef<ToastController | null>(null);

  if (!controllerRef.current) {
    controllerRef.current = createToastController(setMessage);
  }

  const show = useCallback((text: string, options: boolean | ToastOptions = false) => {
    controllerRef.current?.show(text, options);
  }, []);

  const dismiss = useCallback(() => {
    controllerRef.current?.dismiss();
  }, []);

  const handleHoverChange = useCallback((hovered: boolean) => {
    controllerRef.current?.setHovered(hovered);
  }, []);

  const handleFocusChange = useCallback((focused: boolean) => {
    controllerRef.current?.setFocused(focused);
  }, []);

  const handleActionBusyChange = useCallback((busy: boolean) => {
    controllerRef.current?.setActionBusy(busy);
  }, []);

  useEffect(() => () => controllerRef.current?.destroy(), []);

  const node = message ? (
    <ToastBanner
      key={message.id}
      text={message.text}
      error={message.error}
      actionLabel={message.actionLabel}
      onAction={message.onAction}
      onHoverChange={handleHoverChange}
      onFocusChange={handleFocusChange}
      onActionBusyChange={handleActionBusyChange}
    />
  ) : null;

  return { show, dismiss, node };
}
