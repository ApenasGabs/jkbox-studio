import type { DownloadInfo } from '../lib/useJukebox';
import type { SpotifyFollowState, Track } from '../lib/types';
import { ClearQueueActionButton } from './ClearQueueConfirmModal';
import { Cover } from './Cover';
import { DownloadIcon, EyeIcon, MusicNoteIcon, VideoIcon } from './Icons';

interface SpotifyFollowSidebarProps {
  follow: SpotifyFollowState;
  downloads: Record<string, DownloadInfo>;
  preservedQueueCount: number;
  canClearQueue?: boolean;
  onClearQueue?: () => void | Promise<unknown>;
  clearQueueBusy?: boolean;
  onOpenSettings: () => void;
}

type StatusKind = 'ready' | 'downloading' | 'fallback';

function trackVideoStatus(track: Track, download?: DownloadInfo): { kind: StatusKind; label: string; tone: string } {
  if (track.videoPath) {
    return {
      kind: 'ready',
      label: 'Vídeo pronto',
      tone: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200',
    };
  }
  const status = download?.status ?? track.status;
  if (status === 'error') {
    return {
      kind: 'fallback',
      label: 'Capa + Letra',
      tone: 'border-white/10 bg-white/5 text-zinc-400',
    };
  }
  const pct = typeof download?.progress === 'number' ? Math.round(download.progress * 100) : Math.round(track.progress * 100);
  if (status === 'downloading' && pct > 0 && pct < 100) {
    return {
      kind: 'downloading',
      label: `Baixando ${pct}%`,
      tone: 'border-amber-400/35 bg-amber-500/15 text-amber-200',
    };
  }
  return {
    kind: 'downloading',
    label: 'Preparando vídeo…',
    tone: 'border-amber-400/30 bg-amber-500/10 text-amber-200',
  };
}

function StatusIcon({ kind }: { kind: StatusKind }) {
  if (kind === 'ready') return <VideoIcon className="h-3 w-3" />;
  if (kind === 'fallback') return <MusicNoteIcon className="h-3 w-3" />;
  return <DownloadIcon className="h-3 w-3" />;
}

/**
 * Passive sidebar shown on the Kiosk while `spotify_follow` mode is active:
 * displays the mirrored Spotify device, video cache status of the active song,
 * and the next 3 lookahead tracks from the user's Spotify queue.
 */
export function SpotifyFollowSidebar({
  follow,
  downloads,
  preservedQueueCount,
  canClearQueue = false,
  onClearQueue,
  clearQueueBusy = false,
  onOpenSettings,
}: SpotifyFollowSidebarProps) {
  const currentTrack = follow.nowPlaying?.track ?? null;
  const currentBadge = currentTrack ? trackVideoStatus(currentTrack, downloads[currentTrack.id]) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4" data-testid="spotify-follow-sidebar">
      <div className="glass flex flex-col gap-2.5 border-emerald-400/30 bg-emerald-500/10 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-300">
            <EyeIcon className="h-3.5 w-3.5" />
            <span>Acompanhando Spotify</span>
          </span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="rounded-lg bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-zinc-200 transition hover:bg-white/20"
          >
            Trocar modo
          </button>
        </div>
        <p className="text-xs text-zinc-300">
          {follow.deviceName
            ? `Espelhando "${follow.deviceName}" em modo somente leitura.`
            : 'Aguardando reprodução em qualquer dispositivo da sua conta Spotify.'}
        </p>
        {currentTrack && currentBadge && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/30 px-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-white">{currentTrack.title}</p>
              <p className="truncate text-[11px] text-zinc-400">{currentTrack.artist || '—'}</p>
            </div>
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${currentBadge.tone}`}
            >
              <StatusIcon kind={currentBadge.kind} />
              <span>{currentBadge.label}</span>
            </span>
          </div>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-400">
            A seguir no Spotify ({follow.upNext.length})
          </h2>
        </div>

        {follow.upNext.length === 0 ? (
          <div className="glass flex flex-col items-center justify-center p-5 text-center text-xs text-zinc-400">
            <p>
              {currentTrack
                ? 'As próximas faixas da sua fila do Spotify serão pré-baixadas aqui automaticamente.'
                : 'Dê play no Spotify para iniciar o pré-download automático dos videoclipes.'}
            </p>
          </div>
        ) : (
          <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
            {follow.upNext.map((track, idx) => {
              const badge = trackVideoStatus(track, downloads[track.id]);
              return (
                <li
                  key={track.id}
                  className="glass flex items-center gap-3 border-white/10 bg-white/5 p-2.5"
                >
                  <span className="w-4 shrink-0 text-center text-xs font-semibold tabular-nums text-zinc-500">
                    {idx + 1}
                  </span>
                  <Cover src={track.thumbnail} alt={track.title} className="h-11 w-11 shrink-0 rounded-xl" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-white">{track.title}</p>
                    <p className="truncate text-xs text-zinc-400">{track.artist || '—'}</p>
                    <span
                      className={`mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.tone}`}
                    >
                      <StatusIcon kind={badge.kind} />
                      <span>{badge.label}</span>
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {preservedQueueCount > 0 && (
        <div
          data-testid="spotify-follow-preserved-queue"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-[11px] text-zinc-400"
        >
          <p className="min-w-0 flex-1">
            Sua fila da Jukebox ({preservedQueueCount} {preservedQueueCount === 1 ? 'faixa' : 'faixas'}) continua salva e intacta.
          </p>
          {canClearQueue && onClearQueue && (
            <ClearQueueActionButton
              queueCount={preservedQueueCount}
              clearQueueBusy={clearQueueBusy}
              onClearQueue={onClearQueue}
              testId="spotify-follow-clear-queue-button"
            />
          )}
        </div>
      )}
    </div>
  );
}
