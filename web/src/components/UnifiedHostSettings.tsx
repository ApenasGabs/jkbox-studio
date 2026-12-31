import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { api } from '../lib/api';
import { DEFAULT_GESTURE_SETTINGS, type GestureSettings, normalizeGestureSettings } from '../lib/gestureEngine';
import { DEFAULT_GUEST_LIMITS } from '../lib/guestLimits';
import type { RemoteAccessTargets } from '../lib/format';
import {
  HOST_PILLARS,
  normalizeHostPillar,
  type HostPillarId,
  type LegacyHostTab,
} from '../lib/remoteRole';
import { useModalDialog } from '../lib/useModalDialog';
import type {
  AppConfig,
  DefaultStageView,
  DownloadQueueEntry,
  ExplicitFilterConfig,
  ExplicitFilterPatch,
  GuestLimitsConfig,
  GuestLimitsPatch,
  KioskControl,
  KioskPowerStatus,
  KioskSettings,
  KioskSettingsPatch,
  MdnsStatus,
  MediaStatus,
  NetworkInfo,
  PlaybackOutput,
  PlaylistSummary,
  QrAddressMode,
} from '../lib/types';
import type { DownloadInfo } from '../lib/useJukebox';
import {
  DisclosureRow,
  SegmentedPills,
  SettingSectionHeader,
  StatusPill,
} from './BoxlessPrimitives';
import { ClearQueueActionButton } from './ClearQueueConfirmModal';
import { DebugPanel } from './DebugPanel';
import { DownloadQueuePanel } from './DownloadQueuePanel';
import {
  AutoDjPanel,
  GestureControlPanel,
  GuestLimitsPanel,
  LibraryMaintenancePanel,
  makeRun,
  SpotifyAccountPanel,
  type RunFn,
} from './HostControls';
import { HostPinPanel } from './HostPinPanel';
import {
  AlertIcon,
  CloseIcon,
  DiscIcon,
  DownloadIcon,
  EditIcon,
  EyeIcon,
  HandIcon,
  LockIcon,
  MonitorIcon,
  MusicNoteIcon,
  SettingsIcon,
  SlidersIcon,
  SmartphoneIcon,
  SpeakerIcon,
  SparkleIcon,
  UnlockIcon,
  VolumeIcon,
} from './Icons';
import { KioskRemoteControls } from './KioskRemoteControls';
import { MdnsHostnamePanel } from './MdnsHostnamePanel';
import type { ImportPlaylistHandler } from './PlaylistImportForm';
import { PlaylistManagerPanel } from './PlaylistManagerPanel';
import { PwaInstallPanel } from './PwaInstallPanel';
import { QrAccessCard } from './QrAccessCard';
import { SmartShuffleToggle } from './SmartShuffleToggle';
import { SpotifyConnectSelector } from './SpotifyConnectSelector';
import { SystemUpdatePanel } from './SystemUpdatePanel';
import { YoutubeMediaPanel } from './YoutubeMediaPanel';

const DEFAULT_VIEW_PILLS: Array<{ value: DefaultStageView; label: string }> = [
  { value: 'cover', label: 'Capa & Letra' },
  { value: 'video', label: 'Clipe (Vídeo)' },
  { value: 'lyrics', label: 'Só Letra' },
  { value: 'video-lyrics', label: 'Clipe + Letra' },
];

export interface UnifiedHostSettingsProps {
  variant: 'kiosk' | 'remote';
  config: AppConfig | null;
  playbackOutput: PlaybackOutput;
  paused?: boolean;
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
  defaultView?: DefaultStageView;
  onDefaultViewChange?: (view: DefaultStageView) => void;
  reactionsEnabled?: boolean;
  onToggleReactions?: () => void;
  gestureSettings?: GestureSettings;
  gestureStatus?: 'off' | 'loading' | 'ready' | 'error';
  gestureFps?: number;
  gestureDelegate?: 'GPU' | 'CPU' | null;
  onGestureSettingsChange?: (next: GestureSettings) => void;
  guestLimits?: GuestLimitsConfig | null;
  onUpdateGuestLimits?: (patch: GuestLimitsPatch) => Promise<unknown>;
  explicitFilter?: ExplicitFilterConfig | null;
  onUpdateExplicitFilter?: (patch: ExplicitFilterPatch) => Promise<unknown>;
  explicitQueuedCount?: number;
  currentTrackExplicit?: boolean;
  onClearExplicitQueue?: (options?: { skipCurrent?: boolean }) => Promise<unknown>;
  queueCount?: number;
  onClearQueue?: () => void | Promise<unknown>;
  clearQueueBusy?: boolean;
  network?: NetworkInfo | null;
  accessTargets: RemoteAccessTargets;
  publicUrlWarning?: string | null;
  onSelectQrMode: (mode: QrAddressMode) => void;
  onToggleQrMode: () => void;
  downloadsActive?: number;
  downloadQueueVersion?: number;
  liveDownloads?: Record<string, DownloadInfo>;
  onImportPlaylist?: ImportPlaylistHandler;
  onRefreshPlaylists?: () => void;
  playlists: PlaylistSummary[];
  reloadKey: number;
  mdns: MdnsStatus | null | undefined;
  onMdnsUpdated: (mdns: MdnsStatus) => void;
  onToast: (message: string, error?: boolean) => void;
  onConfigChanged: () => void;
  onCatalogChanged: () => void;
  onPlaylistsChanged: () => void;
  onOpenCatalog?: () => void;
  onOpenPlaylistsTab: () => void;
  onDiscoverVibe: () => void;
  onEditCurrentTrack?: () => void;
  onAddCurrentToPlaylist?: () => void;
  onOpenGuestMode?: () => void;
  onLockHostMode?: () => void;
  onOpenYoutubeRemoteLogin?: () => void;
  onChooseAlternativeDownload?: (entry: DownloadQueueEntry) => void;
  onDeleteFailedDownload?: (entry: DownloadQueueEntry) => void;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
  dialogRef?: RefObject<HTMLDivElement | null>;
  initialTab?: LegacyHostTab;
  initialMediaStatus?: MediaStatus | null;
  kioskSend?: (control: KioskControl) => Promise<unknown>;
  standby?: boolean;
  powerStatus?: KioskPowerStatus | null;
  onToggleStandby?: (on: boolean) => Promise<unknown>;
  debugMode?: boolean;
  onToggleDebugMode?: (enabled: boolean) => Promise<void>;
  hostUnlocked?: boolean;
  onHostPinChanged?: () => void;
  run?: RunFn;
}

function getPillarIcon(id: HostPillarId) {
  switch (id) {
    case 'stage':
      return <SlidersIcon className="h-4 w-4" />;
    case 'dj':
      return <SparkleIcon className="h-4 w-4" />;
    case 'sources':
      return <SpeakerIcon className="h-4 w-4" />;
    case 'system':
      return <SettingsIcon className="h-4 w-4" />;
  }
}

/**
 * Unified 4-pillar Host settings experience shared between Kiosk Desktop and Remote Mobile/Desktop.
 * Follows Boxless First (zero nested cards), >=44x44px touch targets, and optical SVG alignment.
 */
export function UnifiedHostSettings({
  variant,
  config,
  playbackOutput,
  currentTitle,
  spotifyVolume,
  onSpotifyVolumeChange,
  localVolume,
  onLocalVolumeChange,
  smartShuffleEnabled = false,
  smartShuffleBusy = false,
  onToggleSmartShuffle,
  kioskSettings,
  onUpdateKioskSettings,
  defaultView,
  onDefaultViewChange,
  reactionsEnabled: controlledReactions,
  onToggleReactions,
  gestureSettings: controlledGestureSettings,
  gestureStatus,
  gestureFps,
  gestureDelegate,
  onGestureSettingsChange,
  guestLimits,
  onUpdateGuestLimits,
  explicitFilter: controlledExplicitFilter,
  onUpdateExplicitFilter,
  explicitQueuedCount = 0,
  currentTrackExplicit = false,
  onClearExplicitQueue,
  queueCount = 0,
  onClearQueue,
  clearQueueBusy = false,
  network,
  accessTargets,
  publicUrlWarning,
  onSelectQrMode,
  onToggleQrMode,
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
  onOpenGuestMode,
  onLockHostMode,
  onOpenYoutubeRemoteLogin,
  onChooseAlternativeDownload,
  onDeleteFailedDownload,
  onClose,
  returnFocusTo,
  dialogRef: externalDialogRef,
  initialTab = 'stage',
  initialMediaStatus,
  kioskSend,
  standby,
  powerStatus,
  onToggleStandby,
  debugMode,
  onToggleDebugMode,
  hostUnlocked = true,
  onHostPinChanged,
  run: providedRun,
}: UnifiedHostSettingsProps) {
  const [tab, setTab] = useState<HostPillarId>(() => normalizeHostPillar(initialTab));
  const [mediaStatus, setMediaStatus] = useState<MediaStatus | null>(initialMediaStatus ?? null);
  const [gesturesOpen, setGesturesOpen] = useState(false);
  const [playlistsOpen, setPlaylistsOpen] = useState(false);
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const [ytdlpOpen, setYtdlpOpen] = useState(false);
  const [pinPanelOpen, setPinPanelOpen] = useState(false);
  const [mdnsOpen, setMdnsOpen] = useState(false);
  const [pwaOpen, setPwaOpen] = useState(false);
  const [serverStatusOpen, setServerStatusOpen] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [uncontrolledVolume, setUncontrolledVolume] = useState(localVolume ?? 80);

  const tabPanelRef = useRef<HTMLDivElement>(null);
  const internalDialogRef = useModalDialog({ open: variant === 'remote', onClose, returnFocusTo });
  const dialogRef = externalDialogRef ?? internalDialogRef;
  const run = useMemo(() => providedRun ?? makeRun(onToast), [providedRun, onToast]);

  useEffect(() => {
    setTab(normalizeHostPillar(initialTab));
  }, [initialTab]);

  useEffect(() => {
    if (typeof localVolume === 'number') {
      setUncontrolledVolume(localVolume);
    }
  }, [localVolume]);

  useEffect(() => {
    if (tabPanelRef.current) tabPanelRef.current.scrollTop = 0;
  }, [tab]);

  useEffect(() => {
    if (initialMediaStatus !== undefined && reloadKey === 0) return;
    let cancelled = false;
    api
      .mediaStatus()
      .then((next) => {
        if (!cancelled) setMediaStatus(next);
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn('[UnifiedHostSettings] Falha ao carregar status de mídia:', err);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialMediaStatus, reloadKey]);

  const effectiveKioskSettings = kioskSettings ?? config?.kioskSettings ?? null;
  const effectiveGuestLimits = guestLimits ?? config?.guestLimits ?? DEFAULT_GUEST_LIMITS;
  const effectiveGesture: GestureSettings = normalizeGestureSettings({
    ...DEFAULT_GESTURE_SETTINGS,
    ...(controlledGestureSettings ?? effectiveKioskSettings?.gesture ?? {}),
  });
  const effectiveDefaultView: DefaultStageView =
    defaultView ?? effectiveKioskSettings?.defaultStageView ?? 'cover';
  const effectiveReactions = controlledReactions ?? effectiveKioskSettings?.reactionsEnabled ?? true;
  const effectiveVolume = typeof localVolume === 'number' ? localVolume : uncontrolledVolume;
  const liveMdns = mdns ?? config?.mdns ?? null;
  const spotifyActive =
    playbackOutput.type !== 'local' ||
    Boolean(config?.spotify?.connected && config?.spotify?.playbackAuthorized);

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

  const handleDefaultViewSelect = (view: DefaultStageView) => {
    if (onDefaultViewChange) {
      onDefaultViewChange(view);
      return;
    }
    void persistKioskPatch({ defaultStageView: view }, 'Visualização padrão do palco atualizada');
  };

  const handleReactionsToggle = () => {
    if (onToggleReactions) {
      onToggleReactions();
      return;
    }
    const next = !effectiveReactions;
    void persistKioskPatch(
      { reactionsEnabled: next },
      next ? 'Reações ao vivo na TV ativadas' : 'Reações ao vivo na TV desativadas',
    );
  };

  const handleGestureChange = (next: GestureSettings) => {
    if (onGestureSettingsChange) {
      onGestureSettingsChange(next);
      return;
    }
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

  const handleVolumeInput = (nextVal: number) => {
    setUncontrolledVolume(nextVal);
    onLocalVolumeChange?.(nextVal);
  };

  const commitVolume = (nextVal: number) => {
    if (kioskSend) {
      void kioskSend({ action: 'volume', value: nextVal }).catch((err) =>
        onToast((err as Error).message, true),
      );
    }
  };

  const isKiosk = variant === 'kiosk';
  const activePillarMeta = HOST_PILLARS.find((p) => p.id === tab) ?? HOST_PILLARS[0];

  const youtubeBanner =
    mediaStatus?.youtube && mediaStatus.youtube.status !== 'ok' ? (
      <section
        data-testid="host-health-card"
        role="status"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/35 bg-amber-500/15 px-3.5 py-2.5 text-xs text-amber-100"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div className="min-w-0">
            <p className="font-semibold">
              {mediaStatus.youtube.status === 'bot_check'
                ? 'YouTube bloqueado: atualize os cookies'
                : mediaStatus.youtube.status === 'outdated'
                  ? 'yt-dlp desatualizado: atualize o sistema'
                  : mediaStatus.youtube.status === 'network'
                    ? 'Sem conexão com o YouTube'
                    : 'Atenção no YouTube / downloads'}
            </p>
            {mediaStatus.youtube.message && (
              <p className="mt-0.5 text-[11px] text-amber-100/80">{mediaStatus.youtube.message}</p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {mediaStatus.youtube.status === 'bot_check' && onOpenYoutubeRemoteLogin ? (
            <button
              type="button"
              onClick={onOpenYoutubeRemoteLogin}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-amber-400 px-3 text-xs font-semibold text-zinc-950 hover:brightness-105"
            >
              Atualizar cookies
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setTab('sources');
                setYtdlpOpen(true);
              }}
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-amber-400 px-3 text-xs font-semibold text-zinc-950 hover:brightness-105"
            >
              Verificar em Fontes
            </button>
          )}
        </div>
      </section>
    ) : null;

  return (
    <div
      className={
        isKiosk
          ? 'fixed inset-0 z-30 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm sm:p-6'
          : 'fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm md:items-center md:p-6'
      }
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="unified-host-panel-title"
        data-testid="unified-host-settings"
        onClick={(e) => e.stopPropagation()}
        className={`jk-glass flex w-full flex-col overflow-hidden border border-[color:var(--jk-hairline)] shadow-2xl outline-none ${
          isKiosk
            ? 'h-[min(88dvh,46rem)] max-w-4xl rounded-3xl'
            : 'max-h-[92dvh] max-w-lg rounded-t-3xl md:h-[min(86dvh,46rem)] md:max-w-4xl md:rounded-3xl'
        }`}
      >
        {/* Top Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[color:var(--jk-hairline)] px-4 py-3.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              aria-hidden="true"
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center text-[color:var(--jk-amber)]"
            >
              <SettingsIcon className="h-4 w-4" />
            </span>
            <h2
              id="unified-host-panel-title"
              className="jk-font-display min-w-0 truncate text-base font-bold text-zinc-100"
            >
              Configurações · Host
            </h2>
          </div>
          <button
            type="button"
            data-kiosk-default={isKiosk ? 'true' : undefined}
            onClick={onClose}
            aria-label="Fechar controles do host"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-zinc-400 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        {/* Mobile 4-Pill Navigation (Bottom Sheet Mobile, Board 08) */}
        {!isKiosk && (
          <div
            className="grid grid-cols-4 gap-1.5 border-b border-[color:var(--jk-hairline)] px-4 py-2.5 md:hidden"
            role="tablist"
            aria-label="Pilares de configuração do Host"
          >
            {HOST_PILLARS.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={item.label}
                  data-testid={`host-pillar-mobile-${item.id}`}
                  onClick={() => setTab(item.id)}
                  className={`relative inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-2 py-2 text-xs font-semibold leading-none whitespace-nowrap transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    active
                      ? 'bg-[color:var(--jk-amber)] text-[color:var(--jk-amber-ink)]'
                      : 'bg-white/[0.06] text-zinc-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center [&>svg]:h-3.5 [&>svg]:w-3.5"
                  >
                    {getPillarIcon(item.id)}
                  </span>
                  <span className="truncate">{item.mobileLabel}</span>
                  {item.id === 'dj' && downloadsActive > 0 && (
                    <span
                      data-testid="mobile-pillar-downloads-badge"
                      className={`jk-font-mono inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none tabular-nums ${
                        active
                          ? 'bg-black/25 text-zinc-950'
                          : 'bg-[color:var(--jk-amber)] text-[color:var(--jk-amber-ink)]'
                      }`}
                    >
                      {downloadsActive}
                    </span>
                  )}
                  {item.id === 'sources' && spotifyActive && (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[color:var(--jk-emerald)]"
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Body: Desktop Left Sidebar + Content Panel */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Desktop Left Sidebar (Boards 06/07) */}
          <aside
            aria-label="Pilares de configuração"
            className={
              isKiosk
                ? 'flex w-60 shrink-0 flex-col justify-between gap-4 border-r border-[color:var(--jk-hairline)] p-3.5'
                : 'hidden md:flex md:w-60 md:shrink-0 md:flex-col md:justify-between md:gap-4 md:border-r md:border-[color:var(--jk-hairline)] md:p-3.5'
            }
          >
            <nav className="flex flex-col gap-1" role="tablist" aria-label="Seções do Host">
              {HOST_PILLARS.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`host-pillar-desktop-${item.id}`}
                    onClick={() => setTab(item.id)}
                    className={`inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs font-semibold leading-none transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      active
                        ? 'bg-[color:var(--jk-amber)] text-[color:var(--jk-amber-ink)]'
                        : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span className="inline-flex min-w-0 items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className="inline-flex h-4 w-4 shrink-0 items-center justify-center [&>svg]:h-4 [&>svg]:w-4"
                      >
                        {getPillarIcon(item.id)}
                      </span>
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.id === 'dj' && downloadsActive > 0 && (
                      <span
                        data-testid="sidebar-downloads-badge"
                        className={`jk-font-mono inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold leading-none tabular-nums ${
                          active
                            ? 'bg-black/20 text-zinc-950'
                            : 'bg-[color:var(--jk-amber)] text-[color:var(--jk-amber-ink)]'
                        }`}
                      >
                        {downloadsActive}
                      </span>
                    )}
                    {item.id === 'sources' && spotifyActive && (
                      <span
                        aria-hidden="true"
                        data-testid="sidebar-sources-dot"
                        className="h-2 w-2 shrink-0 rounded-full bg-[color:var(--jk-emerald)]"
                      />
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="flex flex-col gap-1.5 border-t border-[color:var(--jk-hairline)] pt-3">
              {currentTitle && onEditCurrentTrack && (
                <button
                  type="button"
                  data-testid="sidebar-edit-current-track"
                  onClick={onEditCurrentTrack}
                  className="inline-flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-medium text-zinc-300 transition hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <EditIcon className="h-4 w-4 shrink-0 text-[color:var(--jk-amber)]" />
                  <span className="min-w-0 flex-1 truncate">Editar metadados</span>
                </button>
              )}

              {onOpenGuestMode && (
                <button
                  type="button"
                  data-testid="sidebar-guest-mode"
                  onClick={onOpenGuestMode}
                  className="inline-flex min-h-11 w-full items-center gap-2 rounded-xl border border-accent-2/35 bg-accent-2/10 px-3 py-2 text-left text-xs font-semibold text-accent-2 transition hover:bg-accent-2/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <SmartphoneIcon className="h-4 w-4 shrink-0" />
                  <span className="truncate">Modo convidado nesta tela</span>
                </button>
              )}

              {onLockHostMode && (
                <button
                  type="button"
                  data-testid="sidebar-lock-host"
                  onClick={() => {
                    onClose();
                    onLockHostMode();
                  }}
                  className="inline-flex min-h-11 w-full items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 py-2 text-left text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <UnlockIcon className="h-4 w-4 shrink-0 text-emerald-300" />
                  <span className="truncate">Bloquear modo Host</span>
                </button>
              )}
            </div>
          </aside>

          {/* Main TabPanel */}
          <div
            ref={tabPanelRef}
            role="tabpanel"
            aria-label={activePillarMeta.label}
            className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-6"
          >
            {youtubeBanner}

            {/* PILLAR 1: Palco & Festa */}
            {tab === 'stage' && (
              <div className="flex flex-col gap-6" data-testid="pillar-panel-stage">
                <SpotifyConnectSelector
                  config={config}
                  playbackOutput={playbackOutput}
                  volume={spotifyVolume}
                  onVolumeChange={onSpotifyVolumeChange}
                  onToast={onToast}
                />
                <div className="flex flex-col gap-4">
                  <SettingSectionHeader
                    id="pillar-stage-audio"
                    title="Áudio e visualização da TV"
                    description="Volume local, modo padrão do palco e energia da tela."
                    icon={<MonitorIcon />}
                  />

                  {currentTitle && playbackOutput.type === 'spotify_follow' && (
                    <div
                      data-testid="host-panel-follow-readonly"
                      className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200"
                    >
                      <EyeIcon className="h-3.5 w-3.5 shrink-0" />
                      <span>Modo Espelho ativo — controle a reprodução diretamente no app do Spotify.</span>
                    </div>
                  )}

                  <label className="flex min-h-11 items-center gap-3 border-b border-[color:var(--jk-hairline)] pb-3 text-xs text-zinc-200">
                    <span className="inline-flex shrink-0 items-center gap-2 font-medium">
                      <VolumeIcon className="h-4 w-4 text-zinc-300" />
                      <span>Volume da TV</span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={effectiveVolume}
                      aria-label="Volume do player local da TV"
                      onChange={(e) => handleVolumeInput(Number(e.target.value))}
                      onPointerUp={() => commitVolume(effectiveVolume)}
                      onKeyUp={() => commitVolume(effectiveVolume)}
                      className="min-h-11 min-w-0 flex-1 accent-[var(--jk-amber)]"
                    />
                    <span className="jk-font-mono w-9 shrink-0 text-right tabular-nums text-zinc-300">
                      {effectiveVolume}%
                    </span>
                  </label>

                  <div className="flex flex-col gap-2 border-b border-[color:var(--jk-hairline)] pb-4">
                    <span className="text-xs font-medium text-zinc-300">Visualização padrão do palco</span>
                    <SegmentedPills
                      options={DEFAULT_VIEW_PILLS}
                      value={effectiveDefaultView}
                      onChange={handleDefaultViewSelect}
                      ariaLabel="Visualização padrão do palco"
                    />
                    {config?.videoMode === 'off' && (
                      <p className="text-xs text-zinc-400">
                        <code>VIDEO_MODE=off</code> no servidor — opções de Clipe usam fallback automático para Capa/Letra.
                      </p>
                    )}
                  </div>

                  <KioskRemoteControls
                    onToast={onToast}
                    kioskSettings={effectiveKioskSettings}
                    videoMode={config?.videoMode}
                    onUpdateKioskSettings={onUpdateKioskSettings}
                    volume={effectiveVolume}
                    onVolumeChange={handleVolumeInput}
                    standby={standby}
                    powerStatus={powerStatus}
                    onToggleStandby={onToggleStandby}
                    send={kioskSend}
                  />
                </div>

                <div className="flex flex-col gap-4">
                  <SettingSectionHeader
                    id="pillar-stage-party"
                    title="Festa e convidados"
                    description="Reações na TV, limites por convidado e gestos por câmera."
                    icon={<HandIcon />}
                  />

                  <div className="flex items-center justify-between gap-3 border-b border-[color:var(--jk-hairline)] pb-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-zinc-100">Reações ao vivo na TV</p>
                      <p className="text-xs text-zinc-400">
                        Exibe emojis enviados pelos convidados pelo celular flutuando na tela.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label="Mostrar reações ao vivo"
                      aria-checked={effectiveReactions}
                      onClick={handleReactionsToggle}
                      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center"
                    >
                      <span
                        className={`relative inline-flex h-7 w-12 items-center rounded-full transition ${
                          effectiveReactions ? 'bg-[color:var(--jk-amber)]' : 'bg-white/20'
                        }`}
                      >
                        <span
                          className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                            effectiveReactions ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </span>
                    </button>
                  </div>

                  <GuestLimitsPanel
                    limits={effectiveGuestLimits}
                    onUpdate={(patch) =>
                      run(
                        () =>
                          onUpdateGuestLimits
                            ? onUpdateGuestLimits(patch)
                            : api.updateGuestLimits(patch),
                        'Limites para convidados atualizados',
                      )
                    }
                  />

                  {hostUnlocked && onClearQueue && (
                    <div
                      data-testid="settings-clear-queue-row"
                      className="flex flex-wrap items-center justify-between gap-3 border-t border-[color:var(--jk-hairline)] pt-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-zinc-100">Fila de espera</p>
                        <p className="text-xs text-zinc-400">
                          {queueCount === 0
                            ? 'Nenhuma música aguardando na fila.'
                            : queueCount === 1
                              ? '1 música aguardando na fila. A faixa atual continua tocando.'
                              : `${queueCount} músicas aguardando na fila. A faixa atual continua tocando.`}
                        </p>
                      </div>
                      <ClearQueueActionButton
                        queueCount={queueCount}
                        clearQueueBusy={clearQueueBusy}
                        onClearQueue={onClearQueue}
                        testId="settings-clear-queue-button"
                      />
                    </div>
                  )}

                  {(() => {
                    const effectiveExplicitFilter: ExplicitFilterConfig = controlledExplicitFilter ??
                      config?.explicitFilter ?? {
                        blockExplicit: false,
                        hideExplicitWhenBlocked: false,
                        autoRemoveQueuedOnBlock: false,
                      };
                    const applyExplicitPatch = (patch: ExplicitFilterPatch, msg: string) =>
                      run(
                        () =>
                          onUpdateExplicitFilter
                            ? onUpdateExplicitFilter(patch)
                            : api.updateContentFilter(patch),
                        msg,
                      );
                    return (
                      <section
                        aria-label="Conteúdo explícito (E)"
                        data-testid="settings-explicit-filter-section"
                        className="flex flex-col gap-3 border-t border-[color:var(--jk-hairline)] pt-4"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div>
                            <h4 className="jk-font-display text-sm font-semibold text-zinc-100">
                              Conteúdo explícito (E)
                            </h4>
                            <p className="text-xs text-zinc-400">
                              Controle de músicas explícitas para convidados, playlists e Auto-DJ.
                            </p>
                          </div>
                          <StatusPill variant={effectiveExplicitFilter.blockExplicit ? 'amber' : 'neutral'}>
                            {effectiveExplicitFilter.blockExplicit ? 'Bloqueado' : 'Liberado'}
                          </StatusPill>
                        </div>

                        <div className="flex items-center justify-between gap-3 py-1">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-zinc-100">Bloquear músicas explícitas</p>
                            <p className="text-xs text-zinc-400">
                              Impede pedidos de convidados e filtra o Auto-DJ (Host pode confirmar override).
                            </p>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={effectiveExplicitFilter.blockExplicit}
                            aria-label="Bloquear músicas explícitas"
                            data-testid="switch-block-explicit"
                            onClick={() =>
                              void applyExplicitPatch(
                                { blockExplicit: !effectiveExplicitFilter.blockExplicit },
                                !effectiveExplicitFilter.blockExplicit
                                  ? 'Músicas explícitas bloqueadas'
                                  : 'Músicas explícitas liberadas',
                              )
                            }
                            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition ${
                              effectiveExplicitFilter.blockExplicit ? 'bg-[color:var(--jk-amber)]' : 'bg-white/20'
                            }`}
                          >
                            <span
                              className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                                effectiveExplicitFilter.blockExplicit ? 'translate-x-6' : 'translate-x-1'
                              }`}
                            />
                          </button>
                        </div>

                        <div className="flex items-center justify-between gap-3 py-1">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-zinc-100">
                              Ocultar músicas explícitas para convidados
                            </p>
                            <p className="text-xs text-zinc-400">
                              Esconde faixas explícitas na busca e no acervo quando o bloqueio estiver ativo.
                            </p>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={effectiveExplicitFilter.hideExplicitWhenBlocked}
                            aria-label="Ocultar músicas explícitas para convidados"
                            data-testid="switch-hide-explicit"
                            onClick={() =>
                              void applyExplicitPatch(
                                { hideExplicitWhenBlocked: !effectiveExplicitFilter.hideExplicitWhenBlocked },
                                'Preferência de visibilidade atualizada',
                              )
                            }
                            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition ${
                              effectiveExplicitFilter.hideExplicitWhenBlocked
                                ? 'bg-[color:var(--jk-amber)]'
                                : 'bg-white/20'
                            }`}
                          >
                            <span
                              className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                                effectiveExplicitFilter.hideExplicitWhenBlocked ? 'translate-x-6' : 'translate-x-1'
                              }`}
                            />
                          </button>
                        </div>

                        <div className="flex items-center justify-between gap-3 py-1">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-zinc-100">
                              Remover explícitas da fila automaticamente ao bloquear
                            </p>
                            <p className="text-xs text-zinc-400">
                              Limpa itens explícitos pendentes assim que o bloqueio for ativado.
                            </p>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={effectiveExplicitFilter.autoRemoveQueuedOnBlock}
                            aria-label="Remover explícitas da fila automaticamente ao bloquear"
                            data-testid="switch-autoremove-explicit"
                            onClick={() =>
                              void applyExplicitPatch(
                                { autoRemoveQueuedOnBlock: !effectiveExplicitFilter.autoRemoveQueuedOnBlock },
                                'Limpeza automática atualizada',
                              )
                            }
                            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition ${
                              effectiveExplicitFilter.autoRemoveQueuedOnBlock
                                ? 'bg-[color:var(--jk-amber)]'
                                : 'bg-white/20'
                            }`}
                          >
                            <span
                              className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                                effectiveExplicitFilter.autoRemoveQueuedOnBlock ? 'translate-x-6' : 'translate-x-1'
                              }`}
                            />
                          </button>
                        </div>

                        {(currentTrackExplicit || explicitQueuedCount > 0) && (
                          <div
                            data-testid="settings-explicit-quick-actions"
                            className="flex flex-wrap items-center justify-between gap-2 border-t border-[color:var(--jk-hairline)] pt-3"
                          >
                            <span className="text-xs text-amber-200">
                              {currentTrackExplicit && explicitQueuedCount > 0
                                ? `Faixa atual + ${explicitQueuedCount} na fila são explícitas`
                                : currentTrackExplicit
                                  ? 'A música tocando agora é explícita'
                                  : `${explicitQueuedCount} música(s) explícita(s) na fila`}
                            </span>
                            <div className="flex flex-wrap items-center gap-2">
                              {currentTrackExplicit && (
                                <button
                                  type="button"
                                  data-testid="settings-skip-explicit-btn"
                                  onClick={() =>
                                    void run(
                                      () =>
                                        onClearExplicitQueue
                                          ? onClearExplicitQueue({ skipCurrent: true })
                                          : api.clearExplicitQueue({ skipCurrent: true }),
                                      'Faixa explícita atual pulada',
                                    )
                                  }
                                  className="inline-flex min-h-11 items-center rounded-xl border border-red-400/35 bg-red-500/15 px-3 text-xs font-semibold text-red-200 transition hover:bg-red-500/25"
                                >
                                  Pular atual
                                </button>
                              )}
                              {explicitQueuedCount > 0 && (
                                <button
                                  type="button"
                                  data-testid="settings-clear-explicit-btn"
                                  onClick={() =>
                                    void run(
                                      () =>
                                        onClearExplicitQueue
                                          ? onClearExplicitQueue({ skipCurrent: false })
                                          : api.clearExplicitQueue({ skipCurrent: false }),
                                      'Explícitas removidas da fila',
                                    )
                                  }
                                  className="inline-flex min-h-11 items-center rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 text-xs font-semibold text-amber-100 transition hover:bg-amber-500/25"
                                >
                                  Limpar fila
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </section>
                    );
                  })()}

                  <div>
                    <DisclosureRow
                      title="Controle por gestos (Webcam)"
                      description="Ativar câmera na TV para controlar sem tocar na tela"
                      icon={<HandIcon />}
                      value={
                        <StatusPill variant={effectiveGesture.enabled ? 'emerald' : 'neutral'}>
                          {effectiveGesture.enabled ? 'Ativo' : 'Desligado'}
                        </StatusPill>
                      }
                      expanded={gesturesOpen}
                      onClick={() => setGesturesOpen((o) => !o)}
                      testId="disclosure-gestures"
                    />
                    {gesturesOpen && (
                      <div className="pt-3">
                        <GestureControlPanel
                          settings={effectiveGesture}
                          status={gestureStatus}
                          fps={gestureFps}
                          delegate={gestureDelegate}
                          onChange={handleGestureChange}
                          defaultExpanded
                        />
                      </div>
                    )}
                  </div>

                  {onOpenGuestMode && (
                    <button
                      type="button"
                      onClick={onOpenGuestMode}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-accent-2/35 bg-accent-2/10 px-4 py-2.5 text-sm font-semibold text-accent-2 transition hover:bg-accent-2/20 md:hidden"
                    >
                      <SmartphoneIcon className="h-4 w-4 shrink-0" />
                      <span>Modo convidado nesta tela</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* PILLAR 2: DJ & Acervo */}
            {tab === 'dj' && (
              <div className="flex flex-col gap-6" data-testid="pillar-panel-dj">
                <div className="flex flex-col gap-3">
                  <SettingSectionHeader
                    id="pillar-dj-autodj"
                    title="Auto-DJ e Mistura IA"
                    description="Tocar sem pausas, modos de seleção e descoberta na vibe."
                    icon={<SparkleIcon />}
                  />

                  {onToggleSmartShuffle && (
                    <SmartShuffleToggle
                      enabled={smartShuffleEnabled}
                      isHost
                      busy={smartShuffleBusy}
                      onToggle={onToggleSmartShuffle}
                    />
                  )}

                  <AutoDjPanel
                    config={config}
                    playlists={playlists}
                    reloadKey={reloadKey}
                    onDiscoverQueueVibe={onDiscoverVibe}
                    onToast={onToast}
                    onChanged={onConfigChanged}
                    run={run}
                  />
                </div>

                <div className="flex flex-col gap-3">
                  <SettingSectionHeader
                    id="pillar-dj-downloads"
                    title="Fila de downloads"
                    description="Acompanhe downloads em andamento ou tente versões alternativas."
                    icon={<DownloadIcon />}
                    action={
                      downloadsActive > 0 ? (
                        <StatusPill variant="amber" testId="dj-downloads-badge">
                          {downloadsActive} {downloadsActive === 1 ? 'baixando' : 'baixando'}
                        </StatusPill>
                      ) : undefined
                    }
                  />
                  <DownloadQueuePanel
                    autoFocus={normalizeHostPillar(initialTab) === 'dj'}
                    version={downloadQueueVersion}
                    liveDownloads={liveDownloads}
                    onToast={onToast}
                    onChanged={onRefreshPlaylists ?? onPlaylistsChanged}
                    onChooseAlternative={onChooseAlternativeDownload}
                    onDeleteTrack={onDeleteFailedDownload}
                  />
                </div>

                <div className="flex flex-col">
                  <SettingSectionHeader
                    id="pillar-dj-library"
                    title="Acervo e playlists"
                    description="Organização de playlists, capas, letras e faixa atual."
                    icon={<DiscIcon />}
                  />

                  <DisclosureRow
                    title="Gerenciar playlists"
                    description="Importar, atualizar e editar playlists locais"
                    icon={<MusicNoteIcon />}
                    value={<StatusPill>{playlists.length}</StatusPill>}
                    expanded={playlistsOpen}
                    onClick={() => setPlaylistsOpen((o) => !o)}
                    testId="disclosure-playlists"
                  />
                  {playlistsOpen && (
                    <div className="border-b border-[color:var(--jk-hairline)] py-3">
                      <PlaylistManagerPanel
                        playlists={playlists}
                        onChanged={onPlaylistsChanged}
                        onToast={onToast}
                        onOpenPlaylistsTab={onOpenPlaylistsTab}
                        onImportPlaylist={onImportPlaylist}
                        downloadQueueVersion={downloadQueueVersion}
                        onRefresh={onRefreshPlaylists}
                      />
                    </div>
                  )}

                  <DisclosureRow
                    title="Sincronizar capas e letras"
                    description="Reescanear acervo, auto-categorizar e revisar capas"
                    icon={<DiscIcon />}
                    expanded={maintenanceOpen}
                    onClick={() => setMaintenanceOpen((o) => !o)}
                    testId="disclosure-maintenance"
                  />
                  {maintenanceOpen && (
                    <div className="border-b border-[color:var(--jk-hairline)] py-3">
                      <LibraryMaintenancePanel
                        onCatalogChanged={onCatalogChanged}
                        onOpenCatalog={onOpenCatalog}
                        onDiscoverQueueVibe={onDiscoverVibe}
                        run={run}
                      />
                    </div>
                  )}

                  {currentTitle && onEditCurrentTrack && (
                    <DisclosureRow
                      title="Editar faixa atual"
                      description={currentTitle}
                      icon={<EditIcon />}
                      onClick={onEditCurrentTrack}
                      testId="disclosure-edit-current-track"
                    />
                  )}

                  {currentTitle && onAddCurrentToPlaylist && (
                    <DisclosureRow
                      title="+ Playlist na faixa atual"
                      description={currentTitle}
                      icon={<MusicNoteIcon />}
                      onClick={onAddCurrentToPlaylist}
                      testId="disclosure-add-current-playlist"
                    />
                  )}
                </div>
              </div>
            )}

            {/* PILLAR 3: Fontes */}
            {tab === 'sources' && (
              <div className="flex flex-col gap-6" data-testid="pillar-panel-sources">
                <div className="flex flex-col gap-3">
                  <SettingSectionHeader
                    id="pillar-sources-spotify"
                    title="Spotify Connect"
                    description="Conta conectada, dispositivos de saída, volume e Modo Espelho."
                    icon={<SpeakerIcon />}
                    action={
                      spotifyActive ? (
                        <StatusPill variant="live" testId="sources-spotify-status-pill">
                          Ativo
                        </StatusPill>
                      ) : (
                        <StatusPill variant="neutral">Desconectado</StatusPill>
                      )
                    }
                  />
                  <SpotifyConnectSelector
                    config={config}
                    playbackOutput={playbackOutput}
                    volume={spotifyVolume}
                    onVolumeChange={onSpotifyVolumeChange}
                    onToast={onToast}
                  />
                  <SpotifyAccountPanel spotify={config?.spotify} onChanged={onConfigChanged} run={run} />
                </div>

                <div className="flex flex-col">
                  <SettingSectionHeader
                    id="pillar-sources-youtube"
                    title="YouTube & Downloads"
                    description="Cookies, qualidade de mídia e motor de extração (yt-dlp)."
                    icon={<DownloadIcon />}
                    action={
                      mediaStatus?.youtube ? (
                        <StatusPill
                          variant={mediaStatus.youtube.status === 'ok' ? 'emerald' : 'amber'}
                        >
                          {mediaStatus.youtube.status === 'ok' ? 'Operacional' : 'Atenção'}
                        </StatusPill>
                      ) : undefined
                    }
                  />

                  <DisclosureRow
                    title="Qualidade de mídia"
                    description="Formato de áudio e modo de vídeo configurados no servidor"
                    icon={<SlidersIcon />}
                    value={
                      <StatusPill variant="neutral">
                        {(config?.audioFormat ?? 'm4a').toUpperCase()} · {(config?.videoMode ?? 'cache').toUpperCase()}
                      </StatusPill>
                    }
                    expanded={qualityOpen}
                    onClick={() => setQualityOpen((o) => !o)}
                    testId="disclosure-media-quality"
                  />
                  {qualityOpen && (
                    <dl className="grid grid-cols-2 gap-3 border-b border-[color:var(--jk-hairline)] py-3 text-xs">
                      <div>
                        <dt className="text-zinc-400">Formato de áudio</dt>
                        <dd className="jk-font-mono mt-0.5 font-semibold uppercase text-zinc-100">
                          {config?.audioFormat ?? '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-zinc-400">Modo de clipe</dt>
                        <dd className="jk-font-mono mt-0.5 font-semibold uppercase text-zinc-100">
                          {config?.videoMode ?? '—'}
                        </dd>
                      </div>
                    </dl>
                  )}

                  <DisclosureRow
                    title="Motor de extração (yt-dlp)"
                    description="Cookies, PO Token e diagnóstico de downloads do YouTube"
                    icon={<DownloadIcon />}
                    expanded={ytdlpOpen || mediaStatus?.youtube?.status === 'bot_check'}
                    onClick={() => setYtdlpOpen((o) => !o)}
                    testId="disclosure-ytdlp"
                  />
                  {(ytdlpOpen || mediaStatus?.youtube?.status === 'bot_check') && (
                    <div id="youtube-media-panel" className="py-3">
                      <YoutubeMediaPanel
                        onToast={onToast}
                        reloadKey={reloadKey}
                        onOpenRemoteLogin={onOpenYoutubeRemoteLogin}
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* PILLAR 4: Acesso & Sistema */}
            {tab === 'system' && (
              <div className="flex flex-col gap-5" data-testid="pillar-panel-system">
                <SettingSectionHeader
                  id="pillar-system-access"
                  title="Acesso & Sistema"
                  description="QR da TV, proteção por PIN, rede local, PWA e atualizações."
                  icon={<SettingsIcon />}
                />

                {/* Compact Top Strip: QR da TV + Proteção por PIN */}
                <div
                  data-testid="system-access-compact-strip"
                  className="flex flex-col gap-3 border-b border-[color:var(--jk-hairline)] pb-4"
                >
                  <QrAccessCard
                    heading="QR da TV"
                    targets={accessTargets}
                    qrSize={64}
                    variant="host"
                    publicUrlWarning={publicUrlWarning}
                    onSelectMode={onSelectQrMode}
                    onToggleMode={onToggleQrMode}
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-2">
                      <LockIcon className="h-4 w-4 shrink-0 text-zinc-300" />
                      <span className="text-sm font-medium text-zinc-100">Proteção por PIN</span>
                      <StatusPill variant={config?.hostPinRequired ? 'emerald' : 'neutral'}>
                        {config?.hostPinRequired ? 'Ativa' : 'Desativada'}
                      </StatusPill>
                    </div>
                    <button
                      type="button"
                      data-testid="system-alter-pin-btn"
                      onClick={() => setPinPanelOpen((o) => !o)}
                      className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-[color:var(--jk-hairline)] bg-white/[0.06] px-3.5 py-2 text-xs font-semibold leading-none text-zinc-100 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <LockIcon className="h-3.5 w-3.5 shrink-0" />
                      <span>{pinPanelOpen ? 'Ocultar PIN' : 'Alterar PIN'}</span>
                    </button>
                  </div>

                  {pinPanelOpen && (
                    <div className="pt-2">
                      <HostPinPanel
                        remoteUrl={accessTargets.qrUrl}
                        onToast={onToast}
                        onChanged={() => {
                          onHostPinChanged?.();
                          onConfigChanged();
                        }}
                      />
                    </div>
                  )}
                </div>

                {/* Clean Disclosure List */}
                <div className="flex flex-col">
                  <DisclosureRow
                    title="Endereço na rede (.local)"
                    description={liveMdns?.hostname ? `${liveMdns.hostname}.local` : 'Configurar hostname mDNS'}
                    icon={<MonitorIcon />}
                    expanded={mdnsOpen}
                    onClick={() => setMdnsOpen((o) => !o)}
                    testId="disclosure-mdns"
                  />
                  {mdnsOpen && (
                    <div className="border-b border-[color:var(--jk-hairline)] py-3">
                      <MdnsHostnamePanel mdns={liveMdns} onUpdated={onMdnsUpdated} onToast={onToast} />
                    </div>
                  )}

                  <DisclosureRow
                    title="Instalar como aplicativo (PWA)"
                    description="Adicionar atalho na tela inicial para acesso rápido"
                    icon={<SmartphoneIcon />}
                    expanded={pwaOpen}
                    onClick={() => setPwaOpen((o) => !o)}
                    testId="disclosure-pwa"
                  />
                  {pwaOpen && (
                    <div className="border-b border-[color:var(--jk-hairline)] py-3">
                      {isKiosk ? (
                        <PwaInstallPanel allowed={hostUnlocked} onToast={onToast} />
                      ) : (
                        <PwaInstallPanel secondary onToast={onToast} />
                      )}
                    </div>
                  )}

                  <DisclosureRow
                    title="Status do servidor Host"
                    description="Formato de áudio, modo de clipe e endereço LAN"
                    icon={<SettingsIcon />}
                    expanded={serverStatusOpen}
                    onClick={() => setServerStatusOpen((o) => !o)}
                    testId="disclosure-server-status"
                  />
                  {serverStatusOpen && (
                    <section
                      aria-label="Status do servidor Host"
                      className="border-b border-[color:var(--jk-hairline)] py-3"
                    >
                      <dl className="grid grid-cols-2 gap-3 text-xs">
                        <div>
                          <dt className="text-[11px] text-zinc-400">Formato de áudio</dt>
                          <dd className="jk-font-mono mt-0.5 font-semibold uppercase text-zinc-100">
                            {config?.audioFormat ?? '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-zinc-400">Modo de clipe</dt>
                          <dd className="jk-font-mono mt-0.5 font-semibold uppercase text-zinc-100">
                            {config?.videoMode ?? '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-zinc-400">Proteção PIN</dt>
                          <dd className="mt-0.5 font-semibold text-zinc-100">
                            {config?.hostPinRequired ? 'Ativa' : 'Desativada'}
                          </dd>
                        </div>
                        {(network?.lanUrl ?? config?.lanUrl ?? accessTargets.qrUrl) && (
                          <div>
                            <dt className="text-[11px] text-zinc-400">Rede local</dt>
                            <dd className="jk-font-mono mt-0.5 truncate text-zinc-200">
                              {network?.lanUrl ?? config?.lanUrl ?? accessTargets.qrUrl}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </section>
                  )}

                  <DisclosureRow
                    title="Atualização do sistema"
                    description="Verificar e instalar novas versões do jkbox-studio"
                    icon={<DownloadIcon />}
                    expanded={updateOpen}
                    onClick={() => setUpdateOpen((o) => !o)}
                    testId="disclosure-system-update"
                  />
                  {updateOpen && (
                    <div className="border-b border-[color:var(--jk-hairline)] py-3">
                      <SystemUpdatePanel onToast={onToast} reloadKey={reloadKey} />
                    </div>
                  )}

                  <div className="pt-3">
                    <DebugPanel
                      debugMode={debugMode ?? Boolean(config?.debugMode)}
                      debugModeSource={config?.debugModeSource ?? 'settings'}
                      onToggleDebugMode={onToggleDebugMode}
                      onToast={onToast}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
