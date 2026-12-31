import { useEffect, useState } from 'react';
import { useModalDialog } from '../lib/useModalDialog';
import { CloseIcon, TrashIcon } from './Icons';

interface ClearQueueConfirmModalProps {
  open: boolean;
  queueCount: number;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<unknown>;
}

/** Confirmation dialog before clearing all waiting items from the queue (current track keeps playing). */
export function ClearQueueConfirmModal({ open, queueCount, busy, onClose, onConfirm }: ClearQueueConfirmModalProps) {
  const isEffectiveOpen = open && queueCount > 0;
  const dialogRef = useModalDialog({
    open: isEffectiveOpen,
    onClose: () => {
      if (!busy) onClose();
    },
  });

  if (!isEffectiveOpen) return null;

  const countLabel = queueCount === 1 ? '1 música' : `${queueCount} músicas`;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="clear-queue-modal-title"
        tabIndex={-1}
        className="w-full max-w-md rounded-2xl border border-red-400/25 bg-zinc-900 p-5 text-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-500/20 text-red-300">
              <TrashIcon className="h-5 w-5" />
            </span>
            <h2 id="clear-queue-modal-title" className="text-base font-bold">
              Limpar fila?
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Fechar confirmação"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-zinc-300 transition hover:bg-white/15 hover:text-white disabled:opacity-50"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-2 text-sm text-zinc-200">
          <p>{`Remover ${countLabel} da fila? A música atual continua tocando.`}</p>
          <p className="text-xs text-zinc-400">As faixas continuam salvas no acervo.</p>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-sm font-semibold text-zinc-200 transition hover:bg-white/15 disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onConfirm()}
            data-testid="confirm-clear-queue-button"
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-500 disabled:opacity-50"
          >
            <TrashIcon className="h-4 w-4" />
            <span>{busy ? 'Limpando…' : 'Limpar fila'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export interface ClearQueueActionButtonProps {
  queueCount: number;
  clearQueueBusy: boolean;
  onClearQueue: () => void | Promise<unknown>;
  testId?: string;
  label?: string;
}

/** Trigger button + confirmation modal for clearing all queued tracks without interrupting playback. */
export function ClearQueueActionButton({
  queueCount,
  clearQueueBusy,
  onClearQueue,
  testId = 'clear-queue-button',
  label = 'Limpar fila',
}: ClearQueueActionButtonProps) {
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const disabled = clearQueueBusy || queueCount <= 0;

  useEffect(() => {
    if (queueCount <= 0) setConfirmClearOpen(false);
  }, [queueCount]);

  return (
    <>
      <button
        type="button"
        data-testid={testId}
        onClick={() => setConfirmClearOpen(true)}
        disabled={disabled}
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200 transition hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <TrashIcon className="h-3.5 w-3.5" />
        <span>{clearQueueBusy ? 'Limpando…' : label}</span>
      </button>
      <ClearQueueConfirmModal
        open={confirmClearOpen}
        queueCount={queueCount}
        busy={clearQueueBusy}
        onClose={() => setConfirmClearOpen(false)}
        onConfirm={async () => {
          await onClearQueue();
          setConfirmClearOpen(false);
        }}
      />
    </>
  );
}
