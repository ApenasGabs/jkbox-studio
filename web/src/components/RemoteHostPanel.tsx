import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { resolveRemoteAccessUrls } from '../lib/format';
import { DEFAULT_GESTURE_SETTINGS, type GestureSettings, normalizeGestureSettings } from '../lib/gestureEngine';
import { REMOTE_HOST_TABS, type RemoteHostTab } from '../lib/remoteRole';
import { describeSpotifyConnectError } from '../lib/spotifyConnect';
import { useModalDialog } from '../lib/useModalDialog';
import type {
  AppConfig,
  KioskControl,
  KioskSettings,
  KioskSettingsPatch,
  MdnsStatus,
  NetworkInfo,
  PlaybackOutput,
  PlaylistSummary,
  QrAddressMode,
} from '../lib/types';
import {
  AutoDjPanel,
  formatPlaybackToggleLabel,
  GestureControlPanel,
  LibraryMaintenancePanel,
  makeRun,
  SpotifyAccountPanel,
  toggleActivePlayback,
} from './HostControls';
import { HostPinPanel } from './HostPinPanel';
import { CloseIcon, EditIcon, EyeIcon, LibraryIcon, SkipIcon, SlidersIcon, SpeakerIcon, SparkleIcon } from './Icons';
import { KioskRemoteControls } from './KioskRemoteControls';
import { MdnsHostnamePanel } from './MdnsHostnamePanel';
import { DownloadQueuePanel } from './DownloadQueuePanel';
import { PlaylistManagerPanel } from './PlaylistManagerPanel';
import type { ImportPlaylistHandler } from './PlaylistImportForm';
import type { DownloadInfo } from '../lib/useJukebox';
import { PwaInstallPanel } from './PwaInstallPanel';
import { QrAccessCard } from './QrAccessCard';
import { SmartShuffleToggle } from './SmartShuffleToggle';
import { SpotifyConnectSelector } from './SpotifyConnectSelector';
import { SystemUpdatePanel } from './SystemUpdatePanel';
import { YoutubeMediaPanel } from './YoutubeMediaPanel';

export interface RemoteHostPanelProps {
  config: AppConfig | null;
  playbackOutput: PlaybackOutput;
  paused: boolean;
  currentTitle: string | null;
  spotifyVolume: number;
  onSpotifyVolumeChange: (volume: number) => void;
  localVolume?: number;
  onLocalVolumeChange?: (volume: number) => void;
  smartShuffleEnabled?: boolean;
  smartShuffleBusy?: boolean;
  onToggleSmartShuffle?: (enabled: boolean) => void | Promise<unknown>;
  kioskSettings?: KioskSettings | null;
  onUpdateKioskSettings?: (patch: KioskSettingsPatch) => Promise<unknown>;
  network?: NetworkInfo | null;
  downloadsActive?: number;
  /** Bumped by the `download_queue` WebSocket signal (#101). */
  downloadQueueVersion?: number;
  liveDownloads?: Record<string, DownloadInfo>;
  onImportPlaylist?: ImportPlaylistHandler;
  /** Reloads only the playlist summaries (offline progress), without reloading the catalog. */
  onRefreshPlaylists?: () => void;
  playlists: PlaylistSummary[];
  reloadKey: number;
  mdns: MdnsStatus | null | undefined;
  onMdnsUpdated: (mdns: MdnsStatus) => void;
  onToast: (message: string, error?: boolean) => void;
  onConfigChanged: () => void;
  onCatalogChanged: () => void;
  onPlaylistsChanged: () => void;
  onOpenCatalog: () => void;
  onOpenPlaylistsTab: () => void;
  onDiscoverVibe: () => void;
  onEditCurrentTrack?: () => void;
  onAddCurrentToPlaylist: () => void;
  onOpenYoutubeRemoteLogin?: () => void;
  onClose: () => void;
  /** Element to restore focus to when the panel closes. */
  returnFocusTo?: HTMLElement | null;
  initialTab?: RemoteHostTab;
  /** Overrides the TV transport (tests). */
  kioskSend?: (control: KioskControl) => Promise<unknown>;
}

/** Main Controller panel on `/remote`: full parity with the Kiosk `⚙︎ Host`, split in phone-friendly tabs. */
export function RemoteHostPanel({
  config,
  playbackOutput,
  paused,
  currentTitle,
  spotifyVolume,
  onSpotifyVolumeChange,
  localVolume,
  onLocalVolumeChange,
  smartShuffleEnabled,
  smartShuffleBusy = false,
  onToggleSmartShuffle,
  kioskSettings,
  onUpdateKioskSettings,
  network,
  downloadsActive = 0,
  downloadQueueVersion = 0,
  liveDownloads,
  onImportPlaylist,
  onRefreshPlaylists,
  playlists,
  reloadKey,
  mdns,
  onMdnsUpdated,
  onToast,
  onConfigChanged,
  onCatalogChanged,
  onPlaylistsChanged,
  onOpenCatalog,
  onOpenPlaylistsTab,
  onDiscoverVibe,
  onEditCurrentTrack,
  onAddCurrentToPlaylist,
  onOpenYoutubeRemoteLogin,
  onClose,
  returnFocusTo,
  initialTab = 'player',
  kioskSend,
}: RemoteHostPanelProps) {
  const [tab, setTab] = useState<RemoteHostTab>(initialTab);
  const [playbackBusy, setPlaybackBusy] = useState(false);
  const tabPanelRef = useRef<HTMLDivElement>(null);
  const dialogRef = useModalDialog({ open: true, onClose, returnFocusTo });
  const run = useMemo(() => makeRun(onToast), [onToast]);

  useEffect(() => {
    if (tabPanelRef.current) tabPanelRef.current.scrollTop = 0;
  }, [tab]);

  const effectiveKioskSettings = kioskSettings ?? config?.kioskSettings ?? null;
  const effectiveGesture: GestureSettings = normalizeGestureSettings({
    ...DEFAULT_GESTURE_SETTINGS,
    ...(effectiveKioskSettings?.gesture ?? {}),
  });
  const liveMdns = mdns ?? config?.mdns ?? null;
  const fallbackOrigin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const effectiveConfig = config
    ? {
        ...config,
        ...(network
          ? {
              publicUrl: network.publicUrl,
              lanIps: network.lanIps,
              lanUrl: network.lanUrl,
              publicUrlWarning: network.publicUrlWarning,
            }
          : {}),
      }
    : null;
  const accessTargets = resolveRemoteAccessUrls(
    effectiveConfig ?? network ?? null,
    liveMdns,
    fallbackOrigin,
    effectiveKioskSettings?.qrAddressMode ?? null,
  );
  const publicUrlWarning = network?.publicUrlWarning ?? config?.publicUrlWarning ?? null;

  const persistKioskPatch = async (patch: KioskSettingsPatch, okMessage?: string) => {
    try {
      if (onUpdateKioskSettings) {
        await onUpdateKioskSettings(patch);
      } else {
        await api.updateKioskSettings(patch);
      }
      if (okMessage) onToast(okMessage);
    } catch (err) {
      onToast((err as Error).message, true);
    }
  };

  const handleSelectQrMode = (mode: QrAddressMode) => {
    void persistKioskPatch({ qrAddressMode: mode }, mode === 'mdns' ? 'QR da TV ajustado para .local' : 'QR da TV ajustado para IP direto');
  };

  const handleToggleQrMode = () => {
    const currentMode = effectiveKioskSettings?.qrAddressMode ?? (accessTargets.activeMode === 'mdns' ? 'mdns' : 'ip');
    const nextMode: QrAddressMode = currentMode === 'mdns' ? 'ip' : 'mdns';
    handleSelectQrMode(nextMode);
  };

  const handleGestureChange = (next: GestureSettings) => {
    void persistKioskPatch(
      {
        gesture: {
          enabled: next.enabled,
          resolution: next.resolution,
          hudMode: next.hudMode,
          dwellMs: next.dwellMs,
          minHandScale: next.minHandScale,
          longRange: next.longRange,
        },
      },
      next.enabled !== effectiveGesture.enabled
        ? next.enabled
          ? 'Gestos pela webcam da TV ativados'
          : 'Gestos pela webcam da TV desativados'
        : next.longRange !== effectiveGesture.longRange
          ? next.longRange
            ? 'Modo longa distância (~2m+) ativado na TV'
            : 'Modo longa distância desativado na TV'
          : undefined,
    );
  };

  const playback = (action: () => Promise<unknown>) => {
    setPlaybackBusy(true);
    void action()
      .catch((err) => onToast(describeSpotifyConnectError(err).message, true))
      .finally(() => setPlaybackBusy(false));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="remote-host-panel-title"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-white/15 bg-panel shadow-2xl outline-none sm:rounded-3xl"
      >
        <div className="flex items-center justify-between gap-2 px-4 pt-4">
          <h2 id="remote-host-panel-title" className="min-w-0 truncate text-base font-bold">
            Configurações · Controlador Principal
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar controles do host"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-4 gap-2 px-4 pt-3" role="tablist" aria-label="Seções do Controlador Principal">
          {REMOTE_HOST_TABS.map((item) => {
            const TabIcon =
              item.id === 'player'
                ? SlidersIcon
                : item.id === 'autodj'
                  ? SparkleIcon
                  : item.id === 'spotify'
                    ? SpeakerIcon
                    : LibraryIcon;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={`inline-flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] font-semibold leading-tight transition sm:flex-row sm:gap-1.5 sm:text-xs ${
                  tab === item.id ? 'bg-white text-zinc-900' : 'bg-white/5 text-zinc-300 hover:text-white'
                }`}
              >
                <TabIcon className="h-3.5 w-3.5" />
                <span className="truncate max-w-full">{item.label}</span>
              </button>
            );
          })}
        </div>

        <div ref={tabPanelRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4" role="tabpanel">
          {tab === 'player' && (
            <>
              <PwaInstallPanel compact onToast={onToast} />
              {currentTitle && (
                <section className="glass flex flex-col gap-2 p-3">
                  <p className="truncate text-xs text-zinc-400">
                    {playbackOutput.type === 'spotify_follow' ? 'Acompanhando agora: ' : 'Tocando agora: '}
                    <span className="font-semibold text-white">{currentTitle}</span>
                  </p>
                  {playbackOutput.type === 'spotify_follow' ? (
                    <p
                      data-testid="host-panel-follow-readonly"
                      className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200"
                    >
                      <EyeIcon className="h-3.5 w-3.5 shrink-0" />
                      <span>Modo Espelho ativo — controle a reprodução diretamente no app do Spotify.</span>
                    </p>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={playbackBusy}
                        data-testid="host-panel-play-pause"
                        onClick={() => playback(() => toggleActivePlayback(playbackOutput, paused, kioskSend))}
                        className="min-h-[44px] min-w-0 flex-1 basis-auto rounded-xl bg-white px-3 py-2 text-xs font-semibold text-zinc-900 disabled:opacity-50"
                      >
                        {formatPlaybackToggleLabel(playbackOutput, paused)}
                      </button>
                      <button
                        type="button"
                        disabled={playbackBusy}
                        onClick={() => playback(api.skip)}
                        className="inline-flex min-h-[44px] min-w-0 shrink-0 items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-semibold text-white hover:bg-white/20 disabled:opacity-50"
                      >
                        <SkipIcon className="h-3.5 w-3.5" />
                        <span>Pular faixa</span>
                      </button>
                    </div>
                  )}
                  <div className="flex flex-col gap-2">
                    {onEditCurrentTrack && (
                      <button
                        type="button"
                        onClick={onEditCurrentTrack}
                        className="inline-flex min-h-11 items-center gap-2 truncate rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-left text-xs font-medium text-zinc-200 hover:bg-white/15"
                      >
                        <EditIcon className="h-3.5 w-3.5" />
                        <span className="truncate">Editar metadados da faixa atual ({currentTitle})</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onAddCurrentToPlaylist}
                      className="inline-flex min-h-11 items-center truncate rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-left text-xs font-medium text-zinc-200 hover:bg-white/15"
                    >
                      + Playlist na faixa atual ({currentTitle})
                    </button>
                  </div>
                </section>
              )}
              <KioskRemoteControls
                onToast={onToast}
                kioskSettings={effectiveKioskSettings}
                videoMode={config?.videoMode}
                onUpdateKioskSettings={onUpdateKioskSettings}
                volume={localVolume}
                onVolumeChange={onLocalVolumeChange}
                send={kioskSend}
              />
              <GestureControlPanel settings={effectiveGesture} onChange={handleGestureChange} />
              <SpotifyConnectSelector
                config={config}
                playbackOutput={playbackOutput}
                volume={spotifyVolume}
                onVolumeChange={onSpotifyVolumeChange}
                onToast={onToast}
              />
            </>
          )}

          {tab === 'autodj' && (
            <>
              <SmartShuffleToggle
                enabled={
                  smartShuffleEnabled ??
                  config?.smartShuffle?.enabled ??
                  Boolean(config?.smartShuffleEnabled)
                }
                isHost
                busy={smartShuffleBusy}
                onToggle={onToggleSmartShuffle}
              />
              <AutoDjPanel
                config={config}
                playlists={playlists}
                reloadKey={reloadKey}
                onDiscoverQueueVibe={onDiscoverVibe}
                onToast={onToast}
                onChanged={onConfigChanged}
                run={run}
              />
            </>
          )}

          {tab === 'spotify' && (
            <>
              <SpotifyAccountPanel spotify={config?.spotify} onChanged={onConfigChanged} run={run} />
              <SpotifyConnectSelector
                config={config}
                playbackOutput={playbackOutput}
                volume={spotifyVolume}
                onVolumeChange={onSpotifyVolumeChange}
                onToast={onToast}
              />
            </>
          )}

          {tab === 'library' && (
            <>
              <LibraryMaintenancePanel
                onCatalogChanged={onCatalogChanged}
                onOpenCatalog={onOpenCatalog}
                onDiscoverQueueVibe={onDiscoverVibe}
                run={run}
              />
              <DownloadQueuePanel
                autoFocus={initialTab === 'library'}
                version={downloadQueueVersion}
                liveDownloads={liveDownloads}
                onToast={onToast}
                onChanged={onRefreshPlaylists ?? onPlaylistsChanged}
              />
              <PlaylistManagerPanel
                playlists={playlists}
                onChanged={onPlaylistsChanged}
                onToast={onToast}
                onOpenPlaylistsTab={onOpenPlaylistsTab}
                onImportPlaylist={onImportPlaylist}
                downloadQueueVersion={downloadQueueVersion}
                onRefresh={onRefreshPlaylists}
              />
              <QrAccessCard
                heading="QR Code do Controle Remoto (TV)"
                targets={accessTargets}
                qrSize={68}
                variant="host"
                publicUrlWarning={publicUrlWarning}
                onSelectMode={handleSelectQrMode}
                onToggleMode={handleToggleQrMode}
              />
              <HostPinPanel remoteUrl={accessTargets.qrUrl} onToast={onToast} onChanged={onConfigChanged} />
              <YoutubeMediaPanel
                onToast={onToast}
                reloadKey={reloadKey}
                onOpenRemoteLogin={onOpenYoutubeRemoteLogin}
              />
              <MdnsHostnamePanel mdns={liveMdns} onUpdated={onMdnsUpdated} onToast={onToast} />
              <section className="glass flex flex-col gap-2 p-4" aria-label="Status do servidor Host">
                <h3 className="font-semibold">Servidor Host</h3>
                <dl className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg bg-black/25 px-3 py-2">
                    <dt className="text-[11px] text-zinc-400">Formato de áudio</dt>
                    <dd className="mt-0.5 font-mono font-semibold uppercase text-zinc-100">
                      {config?.audioFormat ?? '—'}
                    </dd>
                  </div>
                  <div className="rounded-lg bg-black/25 px-3 py-2">
                    <dt className="text-[11px] text-zinc-400">Modo de clipe</dt>
                    <dd className="mt-0.5 font-mono font-semibold uppercase text-zinc-100">
                      {config?.videoMode ?? '—'}
                    </dd>
                  </div>
                  <div className="rounded-lg bg-black/25 px-3 py-2">
                    <dt className="text-[11px] text-zinc-400">Downloads ativos</dt>
                    <dd className="mt-0.5 flex items-center justify-between gap-2 font-mono font-semibold text-zinc-100">
                      {downloadsActive}
                      <a
                        href="#download-queue"
                        className="inline-flex min-h-11 min-w-11 items-center justify-center px-1.5 font-sans text-xs font-semibold text-accent-2 underline-offset-2 hover:underline"
                      >
                        Ver fila
                      </a>
                    </dd>
                  </div>
                  <div className="rounded-lg bg-black/25 px-3 py-2">
                    <dt className="text-[11px] text-zinc-400">Proteção PIN</dt>
                    <dd className="mt-0.5 font-semibold text-zinc-100">
                      {config?.hostPinRequired ? 'Ativa' : 'Desativada'}
                    </dd>
                  </div>
                </dl>
                {(effectiveConfig?.lanUrl ?? accessTargets.qrUrl) && (
                  <p className="truncate text-[11px] text-zinc-400">
                    Rede local:{' '}
                    <code className="font-mono text-zinc-200">{effectiveConfig?.lanUrl ?? accessTargets.qrUrl}</code>
                  </p>
                )}
              </section>
              <PwaInstallPanel onToast={onToast} />
              <SystemUpdatePanel onToast={onToast} reloadKey={reloadKey} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
