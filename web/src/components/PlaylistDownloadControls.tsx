import { useState } from 'react';
import { api } from '../lib/api';
import { DOWNLOAD_PRIORITY_LABEL, formatPlaylistOfflineProgress } from '../lib/playlistImport';
import type { PlaylistDownloadPriority, PlaylistSummary } from '../lib/types';
import { DownloadPriorityPicker } from './DownloadPriorityPicker';

interface ProgressProps {
  playlist: PlaylistSummary;
  className?: string;
}

/** "18/45 baixadas · 27 na fila" plus a thin bar; renders nothing for older servers without counts. */
export function PlaylistOfflineProgress({ playlist, className = '' }: ProgressProps) {
  const text = formatPlaylistOfflineProgress(playlist);
  if (!text || playlist.trackCount === 0) return null;
  const ready = playlist.readyCount ?? 0;
  const pct = Math.round((ready / playlist.trackCount) * 100);
  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <p className="text-[11px] text-zinc-300" data-testid="playlist-offline-progress">
        {text}
      </p>
      {ready < playlist.trackCount && (
        <div
          className="h-1 overflow-hidden rounded-full bg-white/10"
          role="progressbar"
          aria-label={`Mídia offline da playlist ${playlist.name}`}
          aria-valuemin={0}
          aria-valuemax={playlist.trackCount}
          aria-valuenow={ready}
        >
          <div className="h-full rounded-full bg-accent-2" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

interface ControlsProps {
  playlist: PlaylistSummary;
  onChanged: () => void;
  onToast?: (message: string, error?: boolean) => void;
}

/** Host-only: progress + Alta/Normal/Baixa for a playlist's pending downloads and a retry for failures (#101). */
export function PlaylistDownloadControls({ playlist, onChanged, onToast }: ControlsProps) {
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<PlaylistDownloadPriority | null>(null);
  const pending = playlist.pendingCount ?? 0;
  const failed = playlist.errorCount ?? 0;
  const current = chosen ?? playlist.downloadPriority ?? null;

  const apply = async (priority: PlaylistDownloadPriority, retryFailed: boolean) => {
    setBusy(true);
    try {
      const res = await api.prioritizePlaylistDownloads(playlist.id, priority, retryFailed);
      setChosen(priority);
      const parts = [`Prioridade ${DOWNLOAD_PRIORITY_LABEL[priority].toLowerCase()} para "${playlist.name}"`];
      if (res.retried > 0) parts.push(`${res.retried} falha${res.retried === 1 ? '' : 's'} de novo na fila`);
      if (res.keptUrgent > 0) parts.push(`${res.keptUrgent} já na fila de reprodução continua${res.keptUrgent === 1 ? '' : 'm'} urgente${res.keptUrgent === 1 ? '' : 's'}`);
      onToast?.(parts.join(' · '));
      onChanged();
    } catch (err) {
      onToast?.((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <PlaylistOfflineProgress playlist={playlist} />
      {(pending > 0 || failed > 0) && (
        <div className="flex flex-wrap items-center gap-2">
          {pending > 0 && (
            <DownloadPriorityPicker
              value={current}
              disabled={busy}
              onChange={(priority) => void apply(priority, false)}
              caption="Baixar com prioridade:"
              label={`Prioridade de download da playlist ${playlist.name}`}
            />
          )}
          {failed > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void apply(current ?? 'normal', true)}
              className="min-h-11 rounded-full border border-red-400/30 bg-red-500/15 px-3 text-xs font-semibold text-red-100 transition hover:bg-red-500/25 disabled:opacity-50 sm:min-h-8"
            >
              Tentar {failed === 1 ? 'a falha' : `${failed} falhas`} de novo
            </button>
          )}
        </div>
      )}
    </div>
  );
}
