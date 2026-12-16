import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { formatUserError } from '../lib/errors';
import { DOWNLOAD_PRIORITY_LABEL } from '../lib/playlistImport';
import type { DownloadInfo } from '../lib/useJukebox';
import type { DownloadPriority, DownloadQueueEntry } from '../lib/types';
import { Cover } from './Cover';

const PAGE = 30;

const PRIORITY_CLASS: Record<DownloadPriority, string> = {
  urgent: 'border-amber-300/40 bg-amber-400/15 text-amber-100',
  high: 'border-accent/50 bg-accent/20 text-white',
  normal: 'border-white/15 bg-white/5 text-zinc-200',
  low: 'border-white/10 bg-black/30 text-zinc-400',
};

interface Props {
  /** Bumped by the `download_queue` WebSocket signal. */
  version: number;
  /** Live progress pushed over WebSocket, merged over the last fetch. */
  liveDownloads?: Record<string, DownloadInfo>;
  onToast: (message: string, error?: boolean) => void;
  /** Called after a priority change so playlist summaries can refresh. */
  onChanged?: () => void;
  /** Opens the alternative version picker for a failed download (Host). */
  onChooseAlternative?: (entry: DownloadQueueEntry) => void;
  /** Opens permanent track deletion confirmation for a failed download (Host). */
  onDeleteTrack?: (entry: DownloadQueueEntry) => void;
  /** Scrolls the panel into view on mount (opened from the header downloads badge). */
  autoFocus?: boolean;
  /** Optional initial entries (used by tests / SSR snapshots). */
  initialEntries?: DownloadQueueEntry[];
}

/** Host view of the real download order with per-track priority controls (#101). */
export function DownloadQueuePanel({
  version,
  liveDownloads = {},
  onToast,
  onChanged,
  onChooseAlternative,
  onDeleteTrack,
  autoFocus = false,
  initialEntries,
}: Props) {
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!autoFocus) return;
    // Wait for the host panel to finish its own mount/scroll effects (parents run after children).
    const timer = setTimeout(() => {
      const el = sectionRef.current;
      el?.scrollIntoView({ block: 'start' });
      el?.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true });
    }, 60);
    return () => clearTimeout(timer);
  }, [autoFocus]);
  const [entries, setEntries] = useState<DownloadQueueEntry[] | null>(initialEntries ?? null);
  const [error, setError] = useState<string | null>(null);
  const [playlistFilter, setPlaylistFilter] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [retryingAll, setRetryingAll] = useState(false);
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const res = await api.downloads();
      if (seq !== requestSeq.current) return;
      setEntries(res.downloads);
      setError(null);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError((err as Error).message);
    }
  }, []);

  // Initial load + refetch when the server signals a queue change (already throttled server-side).
  useEffect(() => {
    void load();
  }, [load, version]);

  const playlists = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of entries ?? []) {
      entry.playlistIds.forEach((id, i) => map.set(id, entry.playlistNames[i] ?? id));
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));
  }, [entries]);

  const filtered = useMemo(
    () => (entries ?? []).filter((e) => !playlistFilter || e.playlistIds.includes(playlistFilter)),
    [entries, playlistFilter],
  );
  const running = filtered.filter((e) => e.queuePosition === 0).length;
  const waiting = filtered.filter((e) => (e.queuePosition ?? 0) > 0).length;
  const failed = filtered.filter((e) => e.queuePosition === null).length;

  const change = async (entry: DownloadQueueEntry, priority: DownloadPriority) => {
    setBusyId(entry.trackId);
    try {
      await api.setDownloadPriority(entry.trackId, priority);
      onToast(
        entry.status === 'error'
          ? `"${entry.title}" de volta na fila de downloads`
          : `"${entry.title}" agora com prioridade ${DOWNLOAD_PRIORITY_LABEL[priority].toLowerCase()}`,
      );
      await load();
      onChanged?.();
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setBusyId(null);
    }
  };

  const retryAllFailed = async () => {
    setRetryingAll(true);
    try {
      const res = await api.retryFailedDownloads();
      onToast(
        res.requeued > 0
          ? `${res.requeued} ${res.requeued === 1 ? 'download recolocado' : 'downloads recolocados'} na fila`
          : 'Nenhum download com erro para tentar de novo',
      );
      await load();
      onChanged?.();
    } catch (err) {
      onToast(formatUserError(err, 'Não foi possível recolocar os downloads na fila.'), true);
    } finally {
      setRetryingAll(false);
    }
  };

  return (
    <section ref={sectionRef} id="download-queue" className="flex flex-col gap-3 rounded-2xl bg-white/[0.04] p-4" aria-labelledby="download-queue-title">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id="download-queue-title" tabIndex={-1} className="font-semibold outline-none">
            Fila de downloads
          </h3>
          <p className="text-xs text-zinc-400">
            Ordem real de execução. O que está na fila de reprodução baixa sempre primeiro (Urgente).
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="min-h-11 shrink-0 rounded-lg bg-white/10 px-3 text-xs font-semibold text-zinc-200 hover:bg-white/20"
        >
          Atualizar
        </button>
      </div>

      {entries && entries.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-zinc-300" aria-live="polite">
            {running} baixando · {waiting} na espera{failed > 0 ? ` · ${failed} com erro` : ''}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {failed > 0 && (
              <button
                type="button"
                disabled={retryingAll}
                onClick={() => void retryAllFailed()}
                className="min-h-11 shrink-0 rounded-lg border border-amber-400/35 bg-amber-500/15 px-3 text-xs font-semibold text-amber-100 hover:bg-amber-500/25 disabled:opacity-50"
              >
                {retryingAll ? 'Recolocando…' : 'Tentar todos de novo'}
              </button>
            )}
            {playlists.length > 0 && (
            <label className="flex items-center gap-1.5 text-xs text-zinc-400">
              Playlist
              <select
                aria-label="Filtrar downloads por playlist"
                value={playlistFilter}
                onChange={(e) => {
                  setPlaylistFilter(e.target.value);
                  setLimit(PAGE);
                }}
                className="min-h-11 max-w-48 rounded-lg bg-white/10 px-2 text-xs text-white outline-none focus:ring-2 focus:ring-accent"
              >
                <option value="">Todas</option>
                {playlists.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          </div>
        </div>
      )}

      {error ? (
        <div role="alert" className="flex items-center justify-between gap-2 rounded-lg bg-red-500/15 px-3 py-2 text-xs text-red-200">
          <span>Não foi possível carregar a fila de downloads: {error}</span>
          <button type="button" onClick={() => void load()} className="min-h-11 shrink-0 font-semibold underline sm:min-h-0">
            Tentar de novo
          </button>
        </div>
      ) : entries === null ? (
        <p className="py-4 text-center text-xs text-zinc-400">Carregando fila de downloads…</p>
      ) : filtered.length === 0 ? (
        <p className="rounded-lg bg-black/25 px-3 py-4 text-center text-xs text-zinc-400">
          {playlistFilter ? 'Nada pendente nesta playlist.' : 'Nenhum download na fila — todo o acervo está offline.'}
        </p>
      ) : (
        <ol className="flex flex-col gap-1.5">
          {filtered.slice(0, limit).map((entry) => {
            const live = liveDownloads[entry.trackId];
            const status = live?.status ?? entry.status;
            const progress = live?.progress ?? entry.progress;
            const isRunning = entry.queuePosition === 0 || status === 'downloading';
            const isFailed = entry.queuePosition === null || status === 'error';
            const busy = busyId === entry.trackId;
            return (
              <li key={entry.trackId} className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <Cover src={entry.thumbnail} alt="" className="h-10 w-10 shrink-0 rounded-lg" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-white" title={entry.title}>
                      {entry.title}
                    </p>
                    <p className="truncate text-[11px] text-zinc-400">
                      {[entry.artist, entry.playlistNames.join(', ')].filter(Boolean).join(' · ')}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${PRIORITY_CLASS[entry.priority]}`}>
                        {DOWNLOAD_PRIORITY_LABEL[entry.priority]}
                      </span>
                      <span className="text-[11px] text-zinc-300">
                        {isFailed
                          ? 'Erro no download'
                          : isRunning
                            ? `Baixando ${Math.round(progress * 100)}%`
                            : `#${entry.queuePosition} na espera`}
                      </span>
                    </div>
                    {isFailed && entry.error && (
                      <p className="mt-0.5 line-clamp-2 text-[11px] text-red-300">
                        {formatUserError(entry.error, 'Não foi possível baixar esta faixa agora.')}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 empty:hidden" role="group" aria-label={`Ações de download de ${entry.title}`}>
                  {isFailed ? (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void change(entry, entry.priority)}
                        aria-label={`Tentar baixar de novo: ${entry.title}`}
                        className="min-h-11 rounded-lg bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/20 disabled:opacity-50"
                      >
                        Tentar de novo
                      </button>
                      {onChooseAlternative && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onChooseAlternative(entry)}
                          aria-label={`Escolher outra versão para ${entry.title}`}
                          className="min-h-11 rounded-lg border border-accent/40 bg-accent/20 px-3 text-xs font-semibold text-white hover:bg-accent/35 disabled:opacity-50"
                        >
                          Escolher outra versão
                        </button>
                      )}
                      {onDeleteTrack && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onDeleteTrack(entry)}
                          aria-label={`Remover ${entry.title} do acervo`}
                          className="min-h-11 rounded-lg border border-red-400/35 bg-red-500/15 px-3 text-xs font-semibold text-red-200 hover:bg-red-500/25 disabled:opacity-50"
                        >
                          Remover
                        </button>
                      )}
                    </>
                  ) : isRunning ? null : (
                    <>
                      {entry.priority !== 'urgent' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void change(entry, 'urgent')}
                          aria-label={`Baixar agora: ${entry.title}`}
                          className="min-h-11 rounded-lg bg-accent px-3 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
                        >
                          Baixar agora
                        </button>
                      )}
                      {entry.priority !== 'high' && entry.priority !== 'urgent' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void change(entry, 'high')}
                          aria-label={`Subir prioridade: ${entry.title}`}
                          className="min-h-11 rounded-lg bg-white/10 px-3 text-xs font-semibold text-zinc-100 hover:bg-white/20 disabled:opacity-50"
                        >
                          Subir
                        </button>
                      )}
                      {entry.priority !== 'low' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void change(entry, 'low')}
                          aria-label={`Deixar por último: ${entry.title}`}
                          className="min-h-11 rounded-lg bg-white/10 px-3 text-xs font-semibold text-zinc-200 hover:bg-white/20 disabled:opacity-50"
                        >
                          Deixar por último
                        </button>
                      )}
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {filtered.length > limit && (
        <button
          type="button"
          onClick={() => setLimit((n) => n + PAGE)}
          className="min-h-11 self-center rounded-lg px-3 text-xs font-semibold text-zinc-300 hover:text-white"
        >
          Mostrar mais {Math.min(PAGE, filtered.length - limit)} de {filtered.length - limit}
        </button>
      )}
    </section>
  );
}
