import { useModalDialog } from '../lib/useModalDialog';
import { CloseIcon, TrashIcon } from './Icons';

export interface DeleteTracksTarget {
  trackIds: string[];
  label?: string;
}

interface DeleteTracksConfirmModalProps {
  target: DeleteTracksTarget | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

/** Explicit confirmation modal before permanently deleting one or more tracks from library & disk. */
export function DeleteTracksConfirmModal({ target, busy, onClose, onConfirm }: DeleteTracksConfirmModalProps) {
  const open = target !== null && target.trackIds.length > 0;
  const dialogRef = useModalDialog({
    open,
    onClose: () => {
      if (!busy) onClose();
    },
  });

  if (!open || !target) return null;

  const count = target.trackIds.length;
  const isSingle = count === 1;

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
        aria-labelledby="delete-tracks-modal-title"
        tabIndex={-1}
        className="w-full max-w-md rounded-2xl border border-red-400/25 bg-zinc-900 p-5 text-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-500/20 text-red-300">
              <TrashIcon className="h-5 w-5" />
            </span>
            <h2 id="delete-tracks-modal-title" className="text-base font-bold">
              {isSingle ? 'Excluir faixa do acervo?' : `Excluir ${count} faixas do acervo?`}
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
          {isSingle && target.label ? (
            <p>
              Tem certeza que deseja excluir definitivamente{' '}
              <strong className="text-white">“{target.label}”</strong>?
            </p>
          ) : (
            <p>
              Tem certeza que deseja excluir definitivamente{' '}
              <strong className="text-white">{count} faixa(s) selecionada(s)</strong>?
            </p>
          )}
          <p className="rounded-xl border border-red-400/20 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            Esta ação é definitiva: remove os arquivos de áudio e vídeo do disco, além de limpar fila, histórico e
            playlists.
          </p>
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
            onClick={onConfirm}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-500 disabled:opacity-50"
          >
            <TrashIcon className="h-4 w-4" />
            <span>{busy ? 'Excluindo…' : 'Excluir definitivamente'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
