import { useState } from 'react';
import { getClientId } from '../lib/api';
import { computeQueueEtas, formatEta } from '../lib/eta';
import { formatTime, splitDisplayTrackTitle } from '../lib/format';
import { moveQueueItem, type QueueListDragProps } from '../lib/queueReorder';
import { SMART_SHUFFLE_REQUESTER_ID, type QueueEntry } from '../lib/types';
import type { DownloadInfo } from '../lib/useJukebox';
import { ClearQueueConfirmModal } from './ClearQueueConfirmModal';
import { Cover } from './Cover';
import { ExplicitBadge } from './ExplicitBadge';
import { AlertIcon, ChevronDownIcon, ChevronUpIcon, GripIcon, HeartIcon, MoreHorizontalIcon, RefreshIcon, SkipIcon, TrashIcon, VideoIcon } from './Icons';

interface Props {
  queue: QueueEntry[];
  downloads: Record<string, DownloadInfo>;
  currentRemainingSec?: number | null;
  clientId?: string;
  onVote?: (entry: QueueEntry) => void;
  onRemove?: (entry: QueueEntry) => void;
  onRetry?: (entry: QueueEntry) => void | Promise<unknown>;
  canRemove?: (entry: QueueEntry) => boolean;
  canRetry?: (entry: QueueEntry) => boolean;
  retryingTrackIds?: Record<string, boolean>;
  canManageFailed?: boolean;
  onRetryAllFailed?: () => void | Promise<unknown>;
  onClearFailed?: () => void | Promise<unknown>;
  batchRetryBusy?: boolean;
  batchClearBusy?: boolean;
  canClearQueue?: boolean;
  onClearQueue?: () => void | Promise<unknown>;
  clearQueueBusy?: boolean;
  canReorder?: boolean;
  reorderBusy?: boolean;
  onPlayNext?: (entry: QueueEntry) => void | Promise<unknown>;
  onReorder?: (orderedIds: number[]) => void | Promise<unknown>;
  onMoveItem?: (entry: QueueEntry, toIndex: number) => void | Promise<unknown>;
  onMatchTrack?: (entry: QueueEntry) => void;
  onDeleteTrack?: (entry: QueueEntry) => void;
  drag?: QueueListDragProps;
  compact?: boolean;
  /** True when Spotify Connect is the active audio output (YouTube failures only affect the video clip, never audio). */
  isSpotifyOutput?: boolean;
  /** Optional custom empty-state message; pass `null` to hide when an "A seguir" preview is shown instead. */
  emptyMessage?: string | null;
  explicitFilterBlockActive?: boolean;
  onClearExplicitQueue?: () => void | Promise<unknown>;
  clearExplicitBusy?: boolean;
  onMarkExplicit?: (entry: QueueEntry, explicit: boolean, removeFromQueue?: boolean) => void | Promise<unknown>;
}

function readSafeClientId(override?: string): string {
  if (override !== undefined) return override;
  if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
    return getClientId();
  }
  return '';
}

function DownloadStatus({
  entry,
  live,
  retryControl,
  isSpotifyOutput = false,
}: {
  entry: QueueEntry;
  live?: DownloadInfo;
  retryControl?: React.ReactNode;
  isSpotifyOutput?: boolean;
}) {
  const status = live?.status ?? entry.track.status;
  const progress = live?.progress ?? entry.track.progress;
  if (status === 'ready') return null;
  if (status === 'error') {
    if (isSpotifyOutput) {
      return (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-xs text-zinc-400">áudio via Spotify Connect (sem vídeo/offline)</span>
          {retryControl}
        </div>
      );
    }
    return (
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-xs text-red-300">falha no download</span>
        {retryControl}
      </div>
    );
  }
  if (isSpotifyOutput && status === 'pending') return null;
  return (
    <div className="mt-1 flex items-center gap-2">
      <div className="h-1 w-24 overflow-hidden rounded-full bg-white/10">
        <div className="h-full bg-accent-2 transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
      </div>
      <span className="text-[10px] text-zinc-400">
        {status === 'pending' ? 'na fila de download' : `baixando ${Math.round(progress * 100)}%`}
      </span>
    </div>
  );
}

function QueueEntryMenu({
  title,
  showPlayNext,
  reorderBusy,
  onPlayNext,
  showMatchTrack,
  onMatchTrack,
  showRemove,
  onRemove,
  showDeleteTrack,
  onDeleteTrack,
  isExplicit,
  onMarkExplicit,
}: {
  title: string;
  showPlayNext: boolean;
  reorderBusy: boolean;
  onPlayNext?: () => void;
  showMatchTrack: boolean;
  onMatchTrack?: () => void;
  showRemove: boolean;
  onRemove?: () => void;
  showDeleteTrack: boolean;
  onDeleteTrack?: () => void;
  isExplicit?: boolean;
  onMarkExplicit?: (explicit: boolean, removeFromQueue?: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!showPlayNext && !showRemove && !showMatchTrack && !showDeleteTrack && !onMarkExplicit) return null;

  return (
    <div className="relative">
      <button
        type="button"
        aria-label={`Mais ações para ${title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-zinc-200 transition hover:bg-white/15 hover:text-white"
      >
        <MoreHorizontalIcon className="h-4 w-4" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label={`Ações de ${title}`}
          className="absolute right-0 top-12 z-30 flex min-w-44 flex-col gap-1 rounded-xl border border-white/15 bg-zinc-900/95 p-1.5 shadow-xl backdrop-blur"
        >
          {showPlayNext && onPlayNext && (
            <button
              type="button"
              role="menuitem"
              disabled={reorderBusy}
              aria-label={`Tocar a seguir ${title}`}
              onClick={() => {
                setOpen(false);
                onPlayNext();
              }}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-amber-100 hover:bg-amber-400/15 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <SkipIcon className="h-4 w-4 text-amber-300" />
              <span>Tocar a seguir</span>
            </button>
          )}
          {showMatchTrack && onMatchTrack && (
            <button
              type="button"
              role="menuitem"
              aria-label={`Corrigir / Casar ${title}`}
              onClick={() => {
                setOpen(false);
                onMatchTrack();
              }}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-zinc-100 hover:bg-white/10"
            >
              <VideoIcon className="h-4 w-4 text-zinc-300" />
              <span>Corrigir / Casar</span>
            </button>
          )}
          {onMarkExplicit && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onMarkExplicit(!isExplicit, false);
                }}
                className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-amber-200 hover:bg-amber-400/15"
              >
                <span>{isExplicit ? 'Remover marcação E' : 'Marcar explícita (E)'}</span>
              </button>
              {!isExplicit && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onMarkExplicit(true, true);
                  }}
                  className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-red-200 hover:bg-red-500/15"
                >
                  <span>Explícita e remover</span>
                </button>
              )}
            </>
          )}
          {showRemove && onRemove && (
            <button
              type="button"
              role="menuitem"
              aria-label={`Remover ${title} da fila`}
              onClick={() => {
                setOpen(false);
                onRemove();
              }}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-red-200 hover:bg-red-500/15"
            >
              <TrashIcon className="h-4 w-4 text-red-300" />
              <span>Remover da fila</span>
            </button>
          )}
          {showDeleteTrack && onDeleteTrack && (
            <button
              type="button"
              role="menuitem"
              aria-label={`Excluir ${title} do acervo`}
              onClick={() => {
                setOpen(false);
                onDeleteTrack();
              }}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-red-200 hover:bg-red-500/15"
            >
              <TrashIcon className="h-4 w-4 text-red-400" />
              <span>Excluir do acervo</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ClearQueueActionButton({
  queueCount,
  clearQueueBusy,
  onClearQueue,
}: {
  queueCount: number;
  clearQueueBusy: boolean;
  onClearQueue: () => void | Promise<unknown>;
}) {
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        data-testid="clear-queue-button"
        onClick={() => setConfirmClearOpen(true)}
        disabled={clearQueueBusy}
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200 transition hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <TrashIcon className="h-3.5 w-3.5" />
        <span>{clearQueueBusy ? 'Limpando…' : 'Limpar fila'}</span>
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

export function QueueList({
  queue,
  downloads,
  currentRemainingSec,
  clientId,
  onVote,
  onRemove,
  onRetry,
  canRemove,
  canRetry,
  retryingTrackIds,
  canManageFailed = false,
  onRetryAllFailed,
  onClearFailed,
  batchRetryBusy = false,
  batchClearBusy = false,
  canClearQueue = false,
  onClearQueue,
  clearQueueBusy = false,
  canReorder = false,
  reorderBusy = false,
  onPlayNext,
  onReorder,
  onMoveItem,
  onMatchTrack,
  onDeleteTrack,
  drag,
  compact,
  isSpotifyOutput = false,
  emptyMessage = 'A fila está vazia. Peça uma música!',
  explicitFilterBlockActive = false,
  onClearExplicitQueue,
  clearExplicitBusy = false,
  onMarkExplicit,
}: Props) {
  const me = readSafeClientId(clientId);
  if (queue.length === 0) {
    if (emptyMessage === null) return null;
    return <p className="py-6 text-center text-sm text-zinc-400">{emptyMessage}</p>;
  }

  const activeDrag = drag?.dragState ?? null;
  const displayQueue = activeDrag
    ? (() => {
        const currentIdx = queue.findIndex((item) => item.id === activeDrag.draggingId);
        const fromIdx = currentIdx >= 0 ? currentIdx : activeDrag.fromIndex;
        return moveQueueItem(queue, fromIdx, activeDrag.overIndex);
      })()
    : queue;

  const etas = currentRemainingSec !== undefined ? computeQueueEtas(displayQueue, currentRemainingSec) : null;
  const failedCount = displayQueue.reduce(
    (count, entry) => ((downloads[entry.trackId]?.status ?? entry.track.status) === 'error' ? count + 1 : count),
    0,
  );
  const showBatchActions = !isSpotifyOutput && canManageFailed && failedCount > 0 && Boolean(onRetryAllFailed || onClearFailed);
  const showClearQueueAction = canClearQueue && Boolean(onClearQueue) && displayQueue.length > 0;
  const explicitQueuedCount = displayQueue.filter((entry) => entry.track.explicit).length;
  const showClearExplicitBanner = explicitFilterBlockActive && explicitQueuedCount > 0 && Boolean(onClearExplicitQueue);
  const hasPositionHandlers = Boolean(onMoveItem || onReorder);
  const hasPlayNextHandler = Boolean(onPlayNext || onMoveItem || onReorder);

  return (
    <div className="flex flex-col gap-2.5">
      {showClearExplicitBanner && (
        <div
          data-testid="queue-explicit-banner"
          className="flex items-center justify-between gap-2 border-b border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <AlertIcon className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              {explicitQueuedCount === 1
                ? '1 música explícita pendente na fila'
                : `${explicitQueuedCount} músicas explícitas pendentes na fila`}
            </span>
          </span>
          <button
            type="button"
            disabled={clearExplicitBusy}
            data-testid="queue-clear-explicit-btn"
            onClick={() => void onClearExplicitQueue?.()}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl border border-amber-300/35 bg-amber-400/20 px-3 py-1.5 text-xs font-semibold text-amber-100 transition hover:bg-amber-400/30 disabled:opacity-50"
          >
            {clearExplicitBusy ? 'Limpando…' : 'Limpar'}
          </button>
        </div>
      )}
      {showClearQueueAction && (
        <div data-testid="queue-host-actions" className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-zinc-400">
            {displayQueue.length === 1 ? '1 música na fila' : `${displayQueue.length} músicas na fila`}
          </span>
          <ClearQueueActionButton
            queueCount={displayQueue.length}
            clearQueueBusy={clearQueueBusy}
            onClearQueue={onClearQueue!}
          />
        </div>
      )}
      {showBatchActions && (
        <div
          data-testid="queue-failed-actions"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2"
        >
          <span className="text-xs font-medium text-red-200">
            {failedCount === 1 ? '1 faixa com falha no download' : `${failedCount} faixas com falha no download`}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {onRetryAllFailed && (
              <button
                type="button"
                onClick={() => void onRetryAllFailed()}
                disabled={batchRetryBusy || batchClearBusy}
                className="inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-amber-300/30 bg-amber-400/15 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-400/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshIcon className={`h-3.5 w-3.5 ${batchRetryBusy ? 'animate-spin' : ''}`} />
                <span>{batchRetryBusy ? 'Tentando…' : 'Tentar novamente todas com falha'}</span>
              </button>
            )}
            {onClearFailed && (
              <button
                type="button"
                onClick={() => void onClearFailed()}
                disabled={batchClearBusy || batchRetryBusy}
                className="inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-lg border border-red-300/30 bg-red-500/15 px-3 py-2 text-xs font-semibold text-red-100 transition hover:bg-red-500/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {batchClearBusy ? 'Limpando…' : 'Limpar falhas da fila'}
              </button>
            )}
          </div>
        </div>
      )}
      <ol className="flex flex-col gap-2">
        {displayQueue.map((entry, index) => {
          const voted = entry.voters.includes(me);
          const isOwn = Boolean(me) && entry.requesterId === me;
          const isSmartShuffle = entry.requesterId === SMART_SHUFFLE_REQUESTER_ID;
          const isAdoptedSmartShuffle = isSmartShuffle && (entry.votes > 0 || entry.pinnedByHost);
          const failed = (downloads[entry.trackId]?.status ?? entry.track.status) === 'error';
          const retrying = Boolean(retryingTrackIds?.[entry.trackId]);
          const allowRetry =
            failed && Boolean(onRetry) && (canRetry ? canRetry(entry) : !isSpotifyOutput || canManageFailed);
          const etaLabel = etas ? formatEta(etas[index]) : null;
          const isDragging = activeDrag?.draggingId === entry.id;
          const boostChance = entry.boostChance ?? 0;
          const showBoostBadge = !entry.pinnedByHost && boostChance > 0 && index > 0;
          const displayTrack = splitDisplayTrackTitle(entry.track.title, entry.track.artist);
          const allowGuestCancelFailed = failed && !canManageFailed && Boolean(onRemove) && (canRemove?.(entry) ?? true);
          const failedHostActions =
            failed && canManageFailed ? (
              <>
                {onMatchTrack && (
                  <button
                    type="button"
                    onClick={() => onMatchTrack(entry)}
                    aria-label={`Escolher outra versão para ${displayTrack.title}`}
                    className="inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-accent/40 bg-accent/20 px-3 py-2 text-xs font-semibold text-white transition hover:bg-accent/35"
                  >
                    Escolher outra versão
                  </button>
                )}
                {onDeleteTrack && (
                  <button
                    type="button"
                    onClick={() => onDeleteTrack(entry)}
                    aria-label={`Remover ${displayTrack.title} do acervo`}
                    className="inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-red-400/35 bg-red-500/15 px-3 py-2 text-xs font-semibold text-red-200 transition hover:bg-red-500/25"
                  >
                    Remover
                  </button>
                )}
              </>
            ) : null;
          const guestCancelControl = allowGuestCancelFailed ? (
            <button
              type="button"
              onClick={() => onRemove!(entry)}
              aria-label={`Cancelar pedido ${displayTrack.title}`}
              className="inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-red-400/30 bg-red-500/15 px-3 py-2 text-xs font-semibold text-red-200 transition hover:bg-red-500/25"
            >
              Cancelar
            </button>
          ) : null;
          const retryControl =
            allowRetry || failedHostActions || guestCancelControl ? (
              <>
                {allowRetry && (
                  <button
                    type="button"
                    onClick={() => void onRetry!(entry)}
                    disabled={retrying || batchRetryBusy}
                    aria-label={`Tentar baixar novamente ${displayTrack.title}`}
                    className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-amber-300/25 bg-amber-400/10 px-3 py-2 text-xs font-medium text-amber-200 transition hover:bg-amber-400/20 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {retrying ? 'tentando…' : 'tentar de novo'}
                  </button>
                )}
                {failedHostActions}
                {guestCancelControl}
              </>
            ) : null;

          const surfaceStyle = isDragging
            ? 'z-10 rounded-xl bg-[color:var(--jk-amber)]/15 ring-2 ring-[color:var(--jk-amber)] shadow-lg shadow-black/40 px-2'
            : entry.pinnedByHost
              ? 'border-b border-[color:var(--jk-hairline)] bg-[color:var(--jk-amber)]/[0.04] px-1'
              : isSmartShuffle
                ? 'border-b border-[color:var(--jk-hairline)] bg-[color:var(--jk-emerald)]/[0.04] px-1'
                : isOwn
                  ? 'border-b border-[color:var(--jk-hairline)] bg-white/[0.03] px-1'
                  : 'border-b border-[color:var(--jk-hairline)] px-1';

          const itemCardClasses = canReorder
            ? `flex flex-col gap-2 py-3 transition ${
                compact ? '' : 'sm:flex-row sm:items-center sm:gap-3 sm:py-2.5'
              } ${surfaceStyle}`
            : `flex items-center gap-2.5 py-3 sm:gap-3 ${surfaceStyle}`;

          return (
            <li
              key={entry.id}
              ref={drag?.onRegisterSlot ? (el) => drag.onRegisterSlot!(index, el) : undefined}
              data-dragging={isDragging ? 'true' : undefined}
              className={itemCardClasses}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
                {canReorder && (
                  <button
                    type="button"
                    data-testid={`queue-drag-handle-${entry.id}`}
                    disabled={displayQueue.length <= 1 || reorderBusy}
                    aria-label={`Arrastar ${displayTrack.title} para reordenar`}
                    title="Segure e arraste para reordenar"
                    style={{ touchAction: 'none' }}
                    onPointerDown={(e) => drag?.onDragHandlePointerDown?.(entry, index, e)}
                    onPointerMove={(e) => drag?.onDragHandlePointerMove?.(e)}
                    onPointerUp={(e) => drag?.onDragHandlePointerUp?.(e)}
                    onPointerCancel={(e) => drag?.onDragHandlePointerCancel?.(e)}
                    className={`flex h-11 w-11 shrink-0 touch-none select-none items-center justify-center rounded-lg transition disabled:cursor-not-allowed disabled:opacity-35 ${
                      isDragging
                        ? 'cursor-grabbing bg-accent text-white'
                        : 'cursor-grab bg-white/5 text-zinc-400 hover:bg-white/15 hover:text-white active:cursor-grabbing'
                    }`}
                  >
                    <GripIcon className="h-4 w-4" />
                  </button>
                )}
                <span className="w-5 shrink-0 text-center text-sm tabular-nums text-zinc-400">{index + 1}</span>
                <Cover
                  src={entry.track.thumbnail}
                  alt={displayTrack.title}
                  className={`${compact ? 'h-10 w-10' : 'h-11 w-11 sm:h-12 sm:w-12'} shrink-0 rounded-lg`}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start gap-1.5 sm:gap-2">
                    {entry.track.explicit && (
                      <ExplicitBadge
                        variant={explicitFilterBlockActive ? 'blocked' : 'default'}
                        size="xs"
                        className="mt-0.5"
                      />
                    )}
                    <p className="min-w-0 flex-1 line-clamp-2 font-medium leading-snug">{displayTrack.title}</p>
                    {isSmartShuffle && (
                      <span
                        data-testid="smart-shuffle-badge"
                        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-200"
                      >
                        <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="h-3 w-3 text-emerald-300">
                          <path d="M8 1.5a.6.6 0 0 1 .57.42l.76 2.55 2.55.76a.6.6 0 0 1 0 1.14l-2.55.76-.76 2.55a.6.6 0 0 1-1.14 0l-.76-2.55-2.55-.76a.6.6 0 0 1 0-1.14l2.55-.76.76-2.55A.6.6 0 0 1 8 1.5Z" />
                        </svg>
                        Sugestão IA
                      </span>
                    )}
                    {etaLabel && (
                      <span
                        className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          isOwn ? 'bg-accent/25 text-purple-100' : 'bg-white/10 text-zinc-300'
                        }`}
                        title="Tempo estimado de espera"
                      >
                        {isOwn ? `o seu toca em ${etaLabel}` : etaLabel}
                      </span>
                    )}
                  </div>
                  <p className="truncate text-xs text-zinc-400">
                    {displayTrack.artist || '—'} · {formatTime(entry.track.durationSec)} ·{' '}
                    {isSmartShuffle
                      ? isAdoptedSmartShuffle
                        ? 'adotada pela galera'
                        : 'recomendada na vibe atual'
                      : `pedido por ${entry.requesterName}`}
                  </p>
                  {(entry.pinnedByHost || showBoostBadge || isDragging) && (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      {entry.pinnedByHost && (
                        <span
                          data-testid="queue-badge-pinned"
                          title="Fixada pelo Host — prioridade soberana no topo da fila"
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-amber-300/35 bg-amber-400/15 px-2 py-0.5 text-[11px] font-semibold text-amber-200"
                        >
                          <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="h-3 w-3 text-amber-300">
                            <path d="M2.2 4.6a.6.6 0 0 1 1-.2l2.3 2.5 2-3.5a.6.6 0 0 1 1 0l2 3.5 2.3-2.5a.6.6 0 0 1 1 .2l-.9 6.6a1 1 0 0 1-1 .8H4.1a1 1 0 0 1-1-.8l-.9-6.6Zm1.4 8.1h8.8a.6.6 0 0 1 0 1.2H3.6a.6.6 0 0 1 0-1.2Z" />
                          </svg>
                          Fixada
                        </span>
                      )}
                      {showBoostBadge && (
                        <span
                          data-testid="queue-badge-boost"
                          title={`${boostChance}% de chance de furar a fila para tocar a seguir`}
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-orange-400/35 bg-orange-500/15 px-2 py-0.5 text-[11px] font-semibold text-orange-200"
                        >
                          <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="h-3 w-3 text-orange-300">
                            <path d="M8.6 1.6c.3-.2.7 0 .7.4-.1 1.6.6 2.5 1.5 3.4 1.2 1.2 2.2 2.5 2.2 4.4A5 5 0 0 1 8 14.8a5 5 0 0 1-5-5c0-1.7.8-3.2 2.1-4.3.3-.2.7 0 .7.3 0 .8.3 1.4.8 1.7-.1-1.9 1-4.1 2-5.9Z" />
                          </svg>
                          {boostChance}%
                        </span>
                      )}
                      {isDragging && (
                        <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-accent/30 px-2 py-0.5 text-[11px] font-semibold text-purple-100">
                          Soltar em #{index + 1}
                        </span>
                      )}
                    </div>
                  )}
                  <DownloadStatus
                    entry={entry}
                    live={downloads[entry.trackId]}
                    retryControl={retryControl}
                    isSpotifyOutput={isSpotifyOutput}
                  />
                </div>
              </div>
              <div
                className={
                  canReorder
                    ? `flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-white/10 pt-1.5 ${
                        compact ? '' : 'sm:border-t-0 sm:pt-0'
                      }`
                    : 'flex shrink-0 items-center gap-2'
                }
              >
                {canReorder && hasPositionHandlers && (
                  <>
                    <button
                      type="button"
                      disabled={index === 0 || reorderBusy}
                      onClick={() => {
                        if (onMoveItem) void onMoveItem(entry, index - 1);
                        else if (onReorder) void onReorder(moveQueueItem(displayQueue, index, index - 1).map((x) => x.id));
                      }}
                      title="Mover para cima"
                      aria-label={`Mover ${displayTrack.title} para cima`}
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-white/10 text-zinc-200 transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <ChevronUpIcon className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      disabled={index >= displayQueue.length - 1 || reorderBusy}
                      onClick={() => {
                        if (onMoveItem) void onMoveItem(entry, index + 1);
                        else if (onReorder) void onReorder(moveQueueItem(displayQueue, index, index + 1).map((x) => x.id));
                      }}
                      title="Mover para baixo"
                      aria-label={`Mover ${displayTrack.title} para baixo`}
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-white/10 text-zinc-200 transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <ChevronDownIcon className="h-4 w-4" />
                    </button>
                  </>
                )}
                {onVote ? (
                  <button
                    type="button"
                    onClick={() => onVote(entry)}
                    disabled={entry.requesterId === me}
                    aria-pressed={voted}
                    aria-label={`Votar em ${displayTrack.title} (${entry.votes})`}
                    className={`flex min-h-11 min-w-11 shrink-0 flex-col items-center justify-center rounded-lg px-2.5 py-1 text-xs transition disabled:opacity-40 sm:min-w-12 ${
                      voted ? 'bg-accent text-white' : 'bg-white/10 hover:bg-white/20'
                    }`}
                  >
                    <HeartIcon filled={voted} className="h-3.5 w-3.5" />
                    <span className="font-semibold tabular-nums">{entry.votes}</span>
                  </button>
                ) : (
                  entry.votes > 0 && (
                    <span className="inline-flex items-center gap-1 shrink-0 text-xs font-semibold text-purple-300">
                      <HeartIcon filled className="h-3.5 w-3.5" />
                      <span>{entry.votes}</span>
                    </span>
                  )
                )}
                {onMarkExplicit && !entry.track.explicit && (entry.track.explicitSource == null || entry.track.explicitSource === 'unknown') && (
                  <button
                    type="button"
                    data-testid={`queue-mark-explicit-${entry.id}`}
                    onClick={() => void onMarkExplicit(entry, true, false)}
                    title="Sem tag nas bases — marcar como explícita (E)"
                    aria-label={`Marcar ${displayTrack.title} como explícita`}
                    className="jk-font-mono inline-flex h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-amber-400/30 bg-amber-500/10 px-2 text-xs font-bold text-amber-200 transition hover:bg-amber-500/20"
                  >
                    E?
                  </button>
                )}
                <QueueEntryMenu
                  title={displayTrack.title}
                  showPlayNext={canReorder && index > 0 && hasPlayNextHandler}
                  reorderBusy={reorderBusy}
                  onPlayNext={() => {
                    if (onPlayNext) void onPlayNext(entry);
                    else if (onMoveItem) void onMoveItem(entry, 0);
                    else if (onReorder) void onReorder(moveQueueItem(displayQueue, index, 0).map((x) => x.id));
                  }}
                  showMatchTrack={Boolean(onMatchTrack)}
                  onMatchTrack={onMatchTrack ? () => onMatchTrack(entry) : undefined}
                  showRemove={Boolean(onRemove && (canRemove?.(entry) ?? true))}
                  onRemove={() => onRemove?.(entry)}
                  showDeleteTrack={Boolean(onDeleteTrack)}
                  onDeleteTrack={onDeleteTrack ? () => onDeleteTrack(entry) : undefined}
                  isExplicit={Boolean(entry.track.explicit)}
                  onMarkExplicit={
                    onMarkExplicit ? (explicit, removeFromQueue) => void onMarkExplicit(entry, explicit, removeFromQueue) : undefined
                  }
                />
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
