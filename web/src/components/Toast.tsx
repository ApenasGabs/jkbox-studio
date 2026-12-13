import { useCallback, useEffect, useRef, useState } from 'react';

export interface ToastOptions {
  error?: boolean;
  durationMs?: number;
  actionLabel?: string;
  onAction?: () => void | Promise<unknown>;
}

export function ToastBanner({
  text,
  error = false,
  actionLabel,
  onAction,
}: {
  text: string;
  error?: boolean;
  actionLabel?: string;
  onAction?: () => void | Promise<unknown>;
}) {
  const [actionBusy, setActionBusy] = useState(false);

  const handleAction = async () => {
    if (!onAction || actionBusy) return;
    setActionBusy(true);
    try {
      await onAction();
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div
      role="status"
      className={`${onAction ? 'pointer-events-auto' : 'pointer-events-none'} fixed bottom-20 left-1/2 z-[60] flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-2xl px-4 py-2 text-center text-sm shadow-lg sm:bottom-6 ${
        error ? 'bg-red-600 text-white' : 'bg-white text-zinc-900'
      }`}
    >
      <span>{text}</span>
      {actionLabel && onAction && (
        <button
          type="button"
          disabled={actionBusy}
          onClick={() => void handleAction()}
          className={`shrink-0 rounded-lg px-2.5 py-1 text-xs font-bold transition disabled:opacity-50 ${
            error ? 'bg-white/20 text-white hover:bg-white/30' : 'bg-zinc-900 text-white hover:bg-zinc-700'
          }`}
        >
          {actionBusy ? 'Desfazendo…' : actionLabel}
        </button>
      )}
    </div>
  );
}

export function useToast() {
  const [message, setMessage] = useState<(ToastOptions & { text: string }) | null>(null);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const dismiss = useCallback(() => {
    clearTimer();
    setMessage(null);
  }, [clearTimer]);

  const show = useCallback(
    (text: string, options: boolean | ToastOptions = false) => {
      clearTimer();
      const normalized: ToastOptions = typeof options === 'boolean' ? { error: options } : options;
      const durationMs = normalized.durationMs ?? 3500;
      setMessage({ text, ...normalized });
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setMessage((current) => (current?.text === text ? null : current));
      }, durationMs);
    },
    [clearTimer],
  );

  useEffect(() => () => clearTimer(), [clearTimer]);

  const node = message ? (
    <ToastBanner
      text={message.text}
      error={message.error}
      actionLabel={message.actionLabel}
      onAction={message.onAction}
    />
  ) : null;

  return { show, dismiss, node };
}
