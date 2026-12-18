import { splitDisplayTrackTitle } from '../lib/format';
import type { ExplicitSource, SearchResult } from '../lib/types';
import { useModalDialog } from '../lib/useModalDialog';
import { Cover } from './Cover';
import { ExplicitBadge, formatExplicitSourceLabel } from './ExplicitBadge';
import { CloseIcon, PlayIcon } from './Icons';

export interface ExplicitOverrideTarget {
  result: SearchResult;
  playNext: boolean;
  explicitSource?: ExplicitSource | null;
}

interface ExplicitOverrideModalProps {
  target: ExplicitOverrideTarget | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (target: ExplicitOverrideTarget) => void | Promise<unknown>;
  onUnmarkExplicit?: (trackId: string, target: ExplicitOverrideTarget) => void | Promise<unknown>;
}

/**
 * Board 04 — Mobile Host override bottom-sheet / modal ("Tocar mesmo assim?").
 */
export function ExplicitOverrideModal({
  target,
  busy,
  onClose,
  onConfirm,
  onUnmarkExplicit,
}: ExplicitOverrideModalProps) {
  const dialogRef = useModalDialog({
    open: Boolean(target),
    onClose: () => {
      if (!busy) onClose();
    },
  });

  if (!target) return null;

  const display = splitDisplayTrackTitle(target.result.title, target.result.artist);
  const sourceLabel = formatExplicitSourceLabel(
    target.explicitSource ?? target.result.explicitSource ?? null,
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="explicit-override-modal-title"
        data-testid="explicit-override-modal"
        tabIndex={-1}
        className="jk-glass w-full max-w-md rounded-t-3xl p-5 text-white shadow-2xl sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="explicit-override-modal-title" className="jk-font-display text-base font-bold text-zinc-100">
              Conteúdo explícito bloqueado
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              O filtro está ativo para convidados e Auto-DJ.
            </p>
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

        <div className="mt-4 flex items-center gap-3 border-y border-[color:var(--jk-hairline)] py-3">
          <Cover src={target.result.thumbnail} alt={display.title} className="h-14 w-14 shrink-0 rounded-xl" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <ExplicitBadge variant="blocked" />
              <p className="truncate text-sm font-semibold text-zinc-100">{display.title}</p>
            </div>
            <p className="mt-0.5 truncate text-xs text-zinc-400">{display.artist || '—'}</p>
            <p className="mt-1 text-[11px] font-medium text-amber-300/90">{sourceLabel}</p>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-end">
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
            onClick={() => void onConfirm(target)}
            data-testid="explicit-override-confirm-btn"
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-[color:var(--jk-amber)] px-4 py-2 text-sm font-bold text-[color:var(--jk-amber-ink)] transition hover:brightness-110 disabled:opacity-50"
          >
            <PlayIcon className="h-4 w-4" />
            <span>{busy ? 'Adicionando…' : 'Tocar mesmo assim'}</span>
          </button>
        </div>

        {target.result.trackId && onUnmarkExplicit && (
          <div className="mt-3 border-t border-[color:var(--jk-hairline)] pt-3 text-center">
            <button
              type="button"
              disabled={busy}
              data-testid="explicit-override-unmark-btn"
              onClick={() => void onUnmarkExplicit(target.result.trackId!, target)}
              className="inline-flex min-h-11 items-center justify-center rounded-lg px-3 text-xs font-medium text-zinc-300 underline decoration-white/25 underline-offset-4 transition hover:text-white disabled:opacity-50"
            >
              Não é explícita? Remover marcação E desta faixa
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
