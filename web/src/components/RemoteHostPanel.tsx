import { api } from '../lib/api';
import { resolveRemoteAccessUrls } from '../lib/format';
import type { LegacyHostTab } from '../lib/remoteRole';
import type {
  AppConfig,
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
import type { ImportPlaylistHandler } from './PlaylistImportForm';
import { UnifiedHostSettings } from './UnifiedHostSettings';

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
  onLockHostMode?: () => void;
  onOpenYoutubeRemoteLogin?: () => void;
  /** Opens the alternative version picker for a failed download (Host). */
  onChooseAlternativeDownload?: (entry: DownloadQueueEntry) => void;
  /** Opens permanent track deletion confirmation for a failed download (Host). */
  onDeleteFailedDownload?: (entry: DownloadQueueEntry) => void;
  onClose: () => void;
  /** Element to restore focus to when the panel closes. */
  returnFocusTo?: HTMLElement | null;
  initialTab?: LegacyHostTab;
  /** Optional initial media health status (tests / SSR). */
  initialMediaStatus?: MediaStatus | null;
  /** Overrides the TV transport (tests). */
  kioskSend?: (control: KioskControl) => Promise<unknown>;
  standby?: boolean;
  powerStatus?: KioskPowerStatus | null;
  onToggleStandby?: (on: boolean) => Promise<unknown>;
  debugMode?: boolean;
  onToggleDebugMode?: (enabled: boolean) => Promise<void>;
}

/** Main Controller panel on `/remote`: full 4-pillar parity with Kiosk Desktop, responsive Mobile Bottom Sheet / Desktop Sidebar. */
export function RemoteHostPanel({
  config,
  network,
  kioskSettings,
  mdns,
  ...rest
}: RemoteHostPanelProps) {
  const effectiveKioskSettings = kioskSettings ?? config?.kioskSettings ?? null;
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

  const handleSelectQrMode = (mode: QrAddressMode) => {
    const persist = rest.onUpdateKioskSettings
      ? rest.onUpdateKioskSettings({ qrAddressMode: mode })
      : api.updateKioskSettings({ qrAddressMode: mode });
    void persist
      .then(() => rest.onToast(mode === 'mdns' ? 'QR da TV ajustado para .local' : 'QR da TV ajustado para IP direto'))
      .catch((err: Error) => rest.onToast(err.message, true));
  };

  const handleToggleQrMode = () => {
    const currentMode = effectiveKioskSettings?.qrAddressMode ?? (accessTargets.activeMode === 'mdns' ? 'mdns' : 'ip');
    handleSelectQrMode(currentMode === 'mdns' ? 'ip' : 'mdns');
  };

  return (
    <UnifiedHostSettings
      variant="remote"
      config={effectiveConfig}
      network={network}
      kioskSettings={effectiveKioskSettings}
      mdns={liveMdns}
      accessTargets={accessTargets}
      publicUrlWarning={publicUrlWarning}
      onSelectQrMode={handleSelectQrMode}
      onToggleQrMode={handleToggleQrMode}
      {...rest}
    />
  );
}
