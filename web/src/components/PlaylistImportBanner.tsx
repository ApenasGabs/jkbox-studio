import { useState } from 'react';
import {
  type DetectedPlaylistLink,
  formatPlaylistImportSummary,
  type PlaylistImportErrorInfo,
} from '../lib/playlistImport';
import type { PlaylistDownloadPriority, PlaylistImportResult, PlaylistSummary } from '../lib/types';
import { Cover } from './Cover';
import { DownloadPriorityPicker } from './DownloadPriorityPicker';
import { CloseIcon } from './Icons';
import { SourceBadge } from './SourceBadge';

interface DetectedCardProps {
  detected: DetectedPlaylistLink;
  importing: boolean;
  onImport: (options: { enqueue: boolean; priority: PlaylistDownloadPriority }) => void;
}

export function PlaylistImportDetectedCard({ detected, importing, onImport }: DetectedCardProps) {
  const [priority, setPriority] = useState<PlaylistDownloadPriority>('normal');
  const platformName = detected.source === 'youtube' ? 'YouTube' : 'Spotify';
  const isAlbum = detected.kind === 'album';
  return (
    <div
      data-testid="playlist-import-detected"
      className="glass flex flex-col gap-3 border border-accent/35 bg-accent/10 p-3"
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <SourceBadge source={detected.source} />
          <p className="text-sm font-semibold text-white">
            {isAlbum ? `Álbum do ${platformName} detectado` : `Playlist do ${platformName} detectada`}
          </p>
        </div>
        <p className="mt-0.5 text-xs text-zinc-300">
          Salve no acervo para tocar depois (as faixas baixam em segundo plano) ou adicione direto à fila.
        </p>
      </div>
      <DownloadPriorityPicker
        value={priority}
        onChange={setPriority}
        disabled={importing}
        caption="Download:"
        label="Prioridade de download da playlist detectada"
      />
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <button
          type="button"
          disabled={importing}
          onClick={() => onImport({ enqueue: true, priority })}
          className="min-h-11 rounded-xl border border-white/15 bg-white/10 px-4 text-xs font-semibold text-white transition hover:bg-white/20 disabled:cursor-wait disabled:opacity-60 sm:text-sm"
        >
          Importar e adicionar à fila
        </button>
        <button
          type="button"
          disabled={importing}
          onClick={() => onImport({ enqueue: false, priority })}
          className="min-h-11 rounded-xl bg-accent px-4 text-xs font-semibold text-white shadow transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60 sm:text-sm"
        >
          {importing ? 'Importando…' : 'Salvar só no acervo'}
        </button>
      </div>
    </div>
  );
}

interface FeedbackProps {
  result: PlaylistImportResult | null;
  error: PlaylistImportErrorInfo | null;
  onOpenPlaylist?: (playlist: PlaylistSummary) => void;
  onDismissResult: () => void;
  onDismissError: () => void;
}

export function PlaylistImportFeedback({
  result,
  error,
  onOpenPlaylist,
  onDismissResult,
  onDismissError,
}: FeedbackProps) {
  if (!result && !error) return null;

  const summary = result ? formatPlaylistImportSummary(result) : null;
  const coverSrc = result ? (result.playlist.cover ?? result.playlist.thumbnail ?? null) : null;

  return (
    <div className="flex flex-col gap-2">
      {error && (
        <div
          role="alert"
          data-testid="playlist-import-error"
          className="flex items-start justify-between gap-3 rounded-2xl border border-red-400/30 bg-red-500/15 p-3 text-red-100"
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-bold uppercase tracking-wide text-red-200">{error.title}</p>
              {error.status != null && (
                <span className="rounded-full bg-red-500/25 px-2 py-0.5 text-[10px] font-semibold text-red-200">
                  HTTP {error.status}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-red-100/90">{error.message}</p>
          </div>
          <button
            type="button"
            onClick={onDismissError}
            aria-label="Fechar erro de importação"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-red-200 hover:bg-red-500/25"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
      )}

      {result && summary && (
        <div
          role="status"
          data-testid="playlist-import-summary"
          className="flex items-start justify-between gap-3 rounded-2xl border border-emerald-400/30 bg-emerald-500/10 p-3 text-emerald-50"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <Cover
              src={coverSrc}
              alt={result.playlist.name}
              className="h-12 w-12 shrink-0 rounded-xl"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="truncate text-sm font-semibold text-white">{summary.headline}</p>
                {result.playlist.source && <SourceBadge source={result.playlist.source} />}
              </div>
              <p className="mt-0.5 text-xs text-emerald-200/90">{summary.counts}</p>
              {onOpenPlaylist && (
                <button
                  type="button"
                  onClick={() => onOpenPlaylist(result.playlist)}
                  className="mt-1.5 inline-flex min-h-11 items-center rounded-lg border border-emerald-300/30 bg-emerald-500/20 px-3 py-2 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/30"
                >
                  Abrir no Catálogo →
                </button>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onDismissResult}
            aria-label="Fechar resumo da importação"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-emerald-200 hover:bg-emerald-500/20"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}
