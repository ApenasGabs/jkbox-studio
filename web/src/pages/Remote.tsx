import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AddToPlaylistModal } from '../components/AddToPlaylistModal';
import { AmbientCoverGlow } from '../components/AmbientCoverGlow';
import { CatalogBrowser, type DiscoverSimilarRequest } from '../components/CatalogBrowser';
import { Cover } from '../components/Cover';
import { DeleteTracksConfirmModal, type DeleteTracksTarget } from '../components/DeleteTracksConfirmModal';
import { DiscoveryModal, type DiscoveryRequestContext } from '../components/DiscoveryModal';
import { ExplicitBadge } from '../components/ExplicitBadge';
import {
  filterResultsByExplicit,
  GuestExplicitBanner,
  HostExplicitFilterBar,
  type HostExplicitFilter,
} from '../components/ExplicitFilterBanner';
import { ExplicitOverrideModal, type ExplicitOverrideTarget } from '../components/ExplicitOverrideModal';
import { GenreBadges } from '../components/GenreBadges';
import { persistGuestName, RemoteSettingsMenu } from '../components/RemoteSettingsMenu';
import { formatPlaybackToggleLabel, toggleActivePlayback } from '../components/HostControls';
import {
  formatLocalRadioDelaySec,
  LOCAL_RADIO_DELAY_STEP_SEC,
  LOCAL_RADIO_MAX_DELAY_SEC,
  LOCAL_RADIO_MIN_DELAY_SEC,
} from '../lib/localRadioDelay';
import { useLocalRadioDelayControl } from '../lib/useLocalRadioDelayControl';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  DownloadIcon,
  EyeIcon,
  EditIcon,
  FlameIcon,
  HistoryIcon,
  LibraryIcon,
  LockIcon,
  MicIcon,
  MonitorIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PlayIcon,
  PowerIcon,
  QueueIcon,
  RefreshIcon,
  SearchIcon,
  SkipIcon,
  SpeakerIcon,
  TrashIcon,
  VideoIcon,
  VolumeDownIcon,
  VolumeIcon,
  VolumeUpIcon,
} from '../components/Icons';
import { LyricsView } from '../components/LyricsView';
import { PlaylistImportDetectedCard, PlaylistImportFeedback } from '../components/PlaylistImportBanner';
import type { PlaylistImportOptions } from '../components/PlaylistImportForm';
import { RemoteHostPanel } from '../components/RemoteHostPanel';
import { QueueList } from '../components/QueueList';
import { SmartShuffleToggle } from '../components/SmartShuffleToggle';
import { SourceBadge } from '../components/SourceBadge';
import { useToast } from '../components/Toast';
import { TrackMatchModal } from '../components/TrackMatchModal';
import { TrackMetadataModal } from '../components/TrackMetadataModal';
import {
  takeYoutubeLoginParamFromUrl,
  YoutubeRemoteLoginModal,
} from '../components/YoutubeRemoteLoginModal';
import {
  api,
  ApiError,
  getClientId,
  getHostPin,
  getName,
  hasPromptedGuestName,
  markGuestNamePrompted,
  type SearchSource,
  setHostPin,
  setName,
} from '../lib/api';
import {
  buildDiscoveryContext,
  type CatalogRoute,
  type CatalogTab,
  DEFAULT_CATEGORY_SUGGESTIONS,
  type EditableTrack,
  editableFromResult,
  editableFromTrack,
  isResultCached,
  mergeCategorySuggestions,
  mergeMaterializedResult,
  type PlaylistPickerTrack,
  playlistTrackFromTrack,
  resolvePlaylistTrackForResult,
} from '../lib/catalog';
import { formatSearchSourceError, formatSourceDisplayName, formatUserError } from '../lib/errors';
import { formatTime, splitDisplayTrackTitle } from '../lib/format';
import { activateHostPin, takePinFromUrl } from '../lib/hostPin';
import { applyKaraokeFilter } from '../lib/karaoke';
import {
  matchTargetFromDownloadEntry,
  matchTargetFromTrack,
  type TrackMatchTab,
  type TrackMatchTarget,
} from '../lib/trackMatch';
import {
  describePlaylistImportError,
  detectPlaylistLink,
  formatPlaylistImportSummary,
  type PlaylistImportErrorInfo,
} from '../lib/playlistImport';
import {
  EMBEDDED_GUEST_RETURN_LABEL,
  resolveEffectiveRemoteRole,
  shouldShowReturnToKiosk,
  STANDALONE_KIOSK_RETURN_HREF,
  STANDALONE_KIOSK_RETURN_LABEL,
} from '../lib/kioskGuestMode';
import { canOfferPwaInstall, triggerPwaInstall, usePwaAccessSync } from '../lib/pwa';
import type { RemoteHostTab } from '../lib/remoteRole';
import { describeSpotifyConnectError, formatSpotifyOutputBadge } from '../lib/spotifyConnect';
import { useModalDialog } from '../lib/useModalDialog';
import { useQueueReorder } from '../lib/queueReorder';
import { canRetryQueueEntry, resolveVisibleQueue, useQueueRetryActions } from '../lib/queueRetry';
import { useClearQueueAction } from '../lib/useClearQueue';
import { evaluateGuestLimit, getVisibleSearchTabs } from '../lib/guestLimits';
import { buildGuestHistory } from '../lib/remoteGuestHistory';
import {
  buildGuestOrders,
  formatGuestOrdersSummary,
  formatGuestWaitMessage,
  readMyOrdersCollapsed,
  resolvePredictedUpNext,
  resolveQueueTabLabel,
  sliceGuestOrdersPreview,
  toggleMyOrdersCollapsedState,
  triggerGuestVibrate,
} from '../lib/remoteGuestOrders';
import {
  type AppConfig,
  type GuestLimitsPatch,
  type JukeboxState,
  type KioskPowerStatus,
  type KioskSettingsPatch,
  type PlaylistImportResult,
  type PlaylistSummary,
  type QueueEntry,
  REACTION_EMOJIS,
  type ReactionEmoji,
  type SearchResult,
  type Track,
} from '../lib/types';
import { useInterpolatedTime } from '../lib/useInterpolatedTime';
import { useSpotifyVolumeControl } from '../lib/useSpotifyVolume';
import {
  type DownloadInfo,
  mergeAutoDjIntoConfig,
  mergeSmartShuffleIntoConfig,
  resolvePlaybackOutput,
  resolveSmartShuffleEnabled,
  useJukebox,
} from '../lib/useJukebox';
import { createDebugTelemetry } from '../lib/debugTelemetry';
import { useTrackLyrics } from '../lib/useTrackLyrics';

function trackToSearchResult(track: Track): SearchResult {
  return {
    source: track.source,
    sourceId: track.sourceId,
    title: track.title,
    artist: track.artist,
    album: track.album,
    genre: track.genre,
    subgenre: track.subgenre,
    year: track.year,
    trackNumber: track.trackNumber,
    durationSec: track.durationSec,
    thumbnail: track.thumbnail,
    trackId: track.id,
    cached: track.status === 'ready',
  };
}

function formatPlayedAt(finishedAt: number | null | undefined): string | null {
  if (finishedAt == null || !Number.isFinite(finishedAt)) return null;
  const diffMin = Math.floor(Math.max(0, Date.now() - finishedAt) / 60_000);
  if (diffMin < 1) return 'agora';
  if (diffMin < 60) return `há ${diffMin} min`;
  return new Date(finishedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export interface RemoteProps {
  embedded?: boolean;
  onClose?: () => void;
  locationHref?: string;
  initialView?: 'search' | 'queue' | 'lyrics' | 'history';
  initialState?: JukeboxState;
  initialDownloads?: Record<string, DownloadInfo>;
  initialConfig?: AppConfig | null;
  initialHostVerified?: boolean;
  initialHostPanelOpen?: boolean;
  initialPowerStatus?: KioskPowerStatus | null;
  initialOpenCardMenuKey?: string | null;
  initialResults?: SearchResult[];
  initialSearchedQuery?: string | null;
  initialHistory?: QueueEntry[];
  initialMyOrdersCollapsed?: boolean;
  initialMenuOpen?: boolean;
  initialGuestMenuOpen?: boolean;
  initialShowAllGuestOrders?: boolean;
  initialName?: string;
  clientId?: string;
}

const hasBrowserStorage = (): boolean =>
  typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function';

const readInitialGuestName = (): string => (hasBrowserStorage() ? getName() : '');

const readSafeClientId = (): string => (hasBrowserStorage() ? getClientId() : 'kiosk-guest-preview');

export const Remote = ({
  embedded = false,
  onClose,
  locationHref,
  initialView = 'search',
  initialState,
  initialDownloads,
  initialConfig = null,
  initialHostVerified = false,
  initialHostPanelOpen = false,
  initialPowerStatus,
  initialOpenCardMenuKey = null,
  initialResults = [],
  initialSearchedQuery = null,
  initialHistory = [],
  initialMyOrdersCollapsed,
  initialMenuOpen,
  initialGuestMenuOpen = false,
  initialShowAllGuestOrders = false,
  initialName,
  clientId: clientIdOverride,
}: RemoteProps = {}) => {
  const {
    state: liveState,
    playbackOutput: wsPlaybackOutput,
    livePlaybackOutput,
    spotifyFollow: wsSpotifyFollow,
    followPosition,
    autoDj,
    autoDjNext,
    smartShuffle,
    setSmartShuffle,
    kioskSettings,
    setKioskSettings,
    guestLimits,
    setGuestLimits,
    explicitFilter: liveExplicitFilter,
    standby,
    setStandby,
    debugMode: wsDebugMode,
    setDebugMode: setWsDebugMode,
    position,
    downloads: liveDownloads,
    downloadQueue,
    libraryVersion,
    lyricsOffset,
    mdns,
    setMdns,
    network,
    notice,
    connected,
    send,
  } = useJukebox();
  const state =
    liveState.nowPlaying || liveState.queue.length > 0 ? liveState : (initialState ?? liveState);
  const downloads =
    Object.keys(liveDownloads).length > 0 ? liveDownloads : (initialDownloads ?? liveDownloads);
  const [config, setConfig] = useState<AppConfig | null>(initialConfig);
  const effectiveDebugMode = wsDebugMode ?? Boolean(config?.debugMode);
  const debugModeRef = useRef(effectiveDebugMode);
  debugModeRef.current = effectiveDebugMode;
  useEffect(() => {
    const telemetry = createDebugTelemetry({
      page: 'remote',
      isEnabled: () => debugModeRef.current,
    });
    return () => telemetry.destroy();
  }, []);
  const [view, setView] = useState<'search' | 'queue' | 'lyrics' | 'history'>(initialView);
  const [name, setNameState] = useState(() => initialName ?? readInitialGuestName());
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<SearchSource>('all');
  const [karaoke, setKaraoke] = useState(false);
  const [results, setResults] = useState<SearchResult[]>(initialResults);
  const [searchedQuery, setSearchedQuery] = useState<string | null>(initialSearchedQuery);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [addingNext, setAddingNext] = useState<string | null>(null);
  const [downloadingToLibraryKey, setDownloadingToLibraryKey] = useState<string | null>(null);
  const [addingToPlaylistKey, setAddingToPlaylistKey] = useState<string | null>(null);
  /** Result the active output can't play, waiting for the guest/Host to decide (#94). */
  const [unavailableConfirm, setUnavailableConfirm] = useState<{ result: SearchResult; playNext: boolean } | null>(null);
  const [explicitOverrideTarget, setExplicitOverrideTarget] = useState<ExplicitOverrideTarget | null>(null);
  const [explicitOverrideBusy, setExplicitOverrideBusy] = useState(false);
  const [clearExplicitBusy, setClearExplicitBusy] = useState(false);
  const [markExplicitBusy, setMarkExplicitBusy] = useState(false);
  const [hostExplicitFilter, setHostExplicitFilter] = useState<HostExplicitFilter>('all');
  const [hideExplicitLocal, setHideExplicitLocal] = useState(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage?.getItem('jkbox.hideExplicitLocal') === '1';
    } catch {
      return false;
    }
  });
  const toggleHideExplicitLocal = useCallback((hide: boolean) => {
    setHideExplicitLocal(hide);
    try {
      window.localStorage?.setItem('jkbox.hideExplicitLocal', hide ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, []);
  const [history, setHistory] = useState<QueueEntry[]>(initialHistory);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [lastReactionEmoji, setLastReactionEmoji] = useState<ReactionEmoji | null>(null);
  const [catalogTab, setCatalogTab] = useState<CatalogTab>('categories');
  const [catalogHistory, setCatalogHistory] = useState<CatalogRoute[]>([{ kind: 'root' }]);
  const [catalogFilter, setCatalogFilter] = useState('');
  const [catalogReloadKey, setCatalogReloadKey] = useState(0);
  const [downloadQueueBump, setDownloadQueueBump] = useState(0);
  const [categorySuggestions, setCategorySuggestions] = useState<string[]>([...DEFAULT_CATEGORY_SUGGESTIONS]);
  const [editingTrack, setEditingTrack] = useState<EditableTrack | null>(null);
  const [matchingTrack, setMatchingTrack] = useState<TrackMatchTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTracksTarget | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [playlistPickerTrack, setPlaylistPickerTrack] = useState<PlaylistPickerTrack | null>(null);
  const [discoveryContext, setDiscoveryContext] = useState<DiscoveryRequestContext | null>(null);
  const [hostPlaylists, setHostPlaylists] = useState<PlaylistSummary[]>([]);
  const [importingPlaylist, setImportingPlaylist] = useState(false);
  const [importResult, setImportResult] = useState<PlaylistImportResult | null>(null);
  const [importError, setImportError] = useState<PlaylistImportErrorInfo | null>(null);
  const [hostVerified, setHostVerified] = useState(initialHostVerified);
  const [hostPinOpen, setHostPinOpen] = useState(false);
  const [hostPanelOpen, setHostPanelOpen] = useState(initialHostPanelOpen);
  const [youtubeLoginModalOpen, setYoutubeLoginModalOpen] = useState(false);
  const [openCardMenuKey, setOpenCardMenuKey] = useState<string | null>(initialOpenCardMenuKey);
  const [pendingYoutubeLogin, setPendingYoutubeLogin] = useState(() =>
    embedded ? false : takeYoutubeLoginParamFromUrl(locationHref),
  );
  const [mediaReloadKey, setMediaReloadKey] = useState(0);
  const [hostPanelTab, setHostPanelTab] = useState<RemoteHostTab>('stage');
  const [smartShuffleBusy, setSmartShuffleBusy] = useState(false);
  const [spotifyVolume, setSpotifyVolume] = useState(80);
  const [localVolume, setLocalVolume] = useState(80);
  const [reactionsOpen, setReactionsOpen] = useState(false);
  const [nameEditorOpen, setNameEditorOpen] = useState(false);
  const [myOrdersCollapsed, setMyOrdersCollapsed] = useState<boolean>(
    () => initialMyOrdersCollapsed ?? readMyOrdersCollapsed(),
  );
  const [showAllGuestOrders, setShowAllGuestOrders] = useState(initialShowAllGuestOrders);
  const [pendingGuestNameOrder, setPendingGuestNameOrder] = useState<{ result: SearchResult; force: boolean } | null>(
    null,
  );
  const [guestNameDraft, setGuestNameDraft] = useState('');
  const [playingAlert, setPlayingAlert] = useState<{ title: string; artist: string } | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [lyricsSyncBusy, setLyricsSyncBusy] = useState(false);
  const [cardPlaybackBusy, setCardPlaybackBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const reactionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const importsInFlightRef = useRef(new Set<string>());
  const hostPanelTriggerRef = useRef<HTMLElement | null>(null);
  const hostPinTriggerRef = useRef<HTMLElement | null>(null);
  const toast = useToast();
  const handleSaveGuestName = useCallback(
    (nextName: string) => {
      const normalized = persistGuestName(nextName, {
        setStorageName: (value) => {
          if (hasBrowserStorage()) setName(value);
        },
        markPrompted: () => {
          if (hasBrowserStorage()) markGuestNamePrompted();
        },
      });
      setNameState(normalized);
      toast.show(normalized ? `Nome atualizado para "${normalized}"` : 'Nome redefinido para Convidado');
    },
    [toast.show],
  );
  const { retryingIds, batchRetryBusy, batchClearBusy, retryEntry, retryAllFailed, clearFailed } = useQueueRetryActions(
    toast.show,
  );
  const { clearQueueBusy, clearQueue } = useClearQueueAction(toast.show, toast.dismiss);
  const playbackOutput = resolvePlaybackOutput(livePlaybackOutput, config, wsPlaybackOutput);
  const isSpotifyOutput = playbackOutput.type === 'spotify';
  const isSpotifyFollow = playbackOutput.type === 'spotify_follow';
  const activeSpotifyFollow = wsSpotifyFollow ?? config?.spotifyFollow ?? null;
  const activeAutoDjEnabled = Boolean(autoDj?.enabled ?? config?.autoDjEnabled);
  const activeAutoDjNext = autoDjNext ?? config?.autoDjNext ?? null;
  const predictedUpNext = useMemo(
    () =>
      resolvePredictedUpNext({
        isSpotifyFollow,
        spotifyFollow: activeSpotifyFollow,
        autoDjEnabled: activeAutoDjEnabled,
        autoDjNext: activeAutoDjNext,
      }),
    [isSpotifyFollow, activeSpotifyFollow, activeAutoDjEnabled, activeAutoDjNext],
  );
  const visibleQueue = resolveVisibleQueue(state.queue, state.nowPlaying);
  const queueReorder = useQueueReorder(visibleQueue, toast.show);
  const listedQueue = queueReorder.orderedQueue;
  const queueTabLabel = resolveQueueTabLabel(listedQueue.length, predictedUpNext?.tracks.length ?? 0);
  const me = clientIdOverride ?? readSafeClientId();
  const runtimeHref = locationHref ?? (typeof window !== 'undefined' ? window.location.href : '');
  const [latchedReturnToKiosk] = useState(() => !embedded && shouldShowReturnToKiosk(runtimeHref));
  const showReturnToKiosk = !embedded && (latchedReturnToKiosk || shouldShowReturnToKiosk(runtimeHref));
  const followCurrentEntry = useMemo<QueueEntry | undefined>(() => {
    if (!isSpotifyFollow || !activeSpotifyFollow?.nowPlaying) return undefined;
    const track = activeSpotifyFollow.nowPlaying.track;
    return {
      id: -1,
      trackId: track.id,
      requesterId: 'spotify-follow',
      requesterName: activeSpotifyFollow.deviceName ? `Spotify (${activeSpotifyFollow.deviceName})` : 'Spotify',
      addedAt: activeSpotifyFollow.nowPlaying.updatedAt,
      status: 'playing',
      votes: 0,
      voters: [],
      pinnedByHost: false,
      boostChance: 0,
      track,
    };
  }, [isSpotifyFollow, activeSpotifyFollow]);
  const current = isSpotifyFollow ? followCurrentEntry : state.nowPlaying?.item;
  const activePosition = useMemo(() => {
    if (!isSpotifyFollow) return position;
    if (wsSpotifyFollow) return followPosition;
    return {
      positionSec: activeSpotifyFollow?.nowPlaying?.positionSec ?? 0,
      paused: activeSpotifyFollow?.nowPlaying?.paused ?? true,
    };
  }, [
    isSpotifyFollow,
    position,
    wsSpotifyFollow,
    followPosition,
    activeSpotifyFollow?.nowPlaying?.positionSec,
    activeSpotifyFollow?.nowPlaying?.paused,
  ]);
  const duration = current?.track.durationSec ?? 0;
  const livePositionSec = useInterpolatedTime(activePosition, Boolean(current), connected, current?.track.durationSec);
  const queueRemainingSec = current ? (duration > 0 ? Math.max(0, duration - livePositionSec) : null) : 0;
  const guestOrders = useMemo(
    () =>
      buildGuestOrders({
        clientId: me,
        nowPlaying: state.nowPlaying,
        queue: listedQueue,
        downloads,
        currentRemainingSec: queueRemainingSec,
        isSpotifyOutput,
      }),
    [me, state.nowPlaying, listedQueue, downloads, queueRemainingSec, isSpotifyOutput],
  );
  const guestOrdersSummary = useMemo(() => formatGuestOrdersSummary(guestOrders), [guestOrders]);
  const guestOrdersPreview = useMemo(
    () => sliceGuestOrdersPreview(guestOrders, showAllGuestOrders),
    [guestOrders, showAllGuestOrders],
  );
  const toggleMyOrdersCollapsed = useCallback(() => {
    setMyOrdersCollapsed((prev) => toggleMyOrdersCollapsedState(prev));
  }, []);
  const activeGuestOrder = useMemo(
    () => guestOrders.find((order) => order.orderState === 'queued' || order.orderState === 'downloading') ?? null,
    [guestOrders],
  );
  const prevNowPlayingIdRef = useRef<number | null>(state.nowPlaying?.item.id ?? null);
  useEffect(() => {
    const nextId = state.nowPlaying?.item.id ?? null;
    if (nextId !== null && nextId !== prevNowPlayingIdRef.current) {
      const item = state.nowPlaying?.item;
      if (item && item.requesterId === me) {
        const display = splitDisplayTrackTitle(item.track.title, item.track.artist);
        setPlayingAlert({ title: display.title, artist: display.artist });
        triggerGuestVibrate([200, 100, 200]);
        toast.show(`Sua música começou a tocar: ${display.title}`);
      }
    }
    prevNowPlayingIdRef.current = nextId;
  }, [state.nowPlaying, me, toast]);
  const { lyrics, setLyrics, loading: lyricsLoading, error: lyricsError, reload: reloadLyrics } = useTrackLyrics(
    current?.trackId,
    lyricsOffset,
  );
  const effectiveKioskSettings = kioskSettings ?? config?.kioskSettings ?? null;
  const effectiveGuestLimits = guestLimits ?? config?.guestLimits ?? null;
  const effectiveStandby = standby || Boolean(!connected && config?.standby);
  const [powerStatus, setPowerStatus] = useState<KioskPowerStatus | null>(initialPowerStatus ?? null);
  const activeDownloadsCount = Object.values(downloads).filter(
    (d) => d.status === 'downloading' || d.status === 'pending',
  ).length;
  // Seeded from /api/health so the badge is right before the first `download_queue` signal arrives.
  const [initialDownloadsActive, setInitialDownloadsActive] = useState<number | null>(null);
  const hostDownloadsActive = downloadQueue.activeCount ?? initialDownloadsActive ?? activeDownloadsCount;
  const updateKioskSettings = useCallback(
    async (patch: KioskSettingsPatch) => {
      const res = await api.updateKioskSettings(patch);
      setKioskSettings(res.kioskSettings);
      setConfig((prev) => (prev ? { ...prev, kioskSettings: res.kioskSettings } : prev));
      return res.kioskSettings;
    },
    [setKioskSettings],
  );
  const saveLocalRadioDelay = useCallback(
    (nextSec: number) => updateKioskSettings({ localRadioDelaySec: nextSec }),
    [updateKioskSettings],
  );
  // Optimistic ± so quick taps accumulate before the WebSocket echo arrives (#175).
  const localRadioDelay = useLocalRadioDelayControl(effectiveKioskSettings?.localRadioDelaySec, saveLocalRadioDelay, {
    onSaved: (sec) => toast.show(`Atraso da TV: ${formatLocalRadioDelaySec(sec)}`),
    onError: (err) => toast.show(err.message, true),
  });
  const updateGuestLimits = useCallback(
    async (patch: GuestLimitsPatch) => {
      const res = await api.updateGuestLimits(patch);
      setGuestLimits(res.guestLimits);
      setConfig((prev) => (prev ? { ...prev, guestLimits: res.guestLimits } : prev));
      return res.guestLimits;
    },
    [setGuestLimits],
  );
  const adjustLyricsOffset = useCallback(
    async (nextOffsetMs: number) => {
      if (!current || lyricsSyncBusy) return;
      const clamped = Math.max(-300_000, Math.min(300_000, Math.round(nextOffsetMs)));
      setLyricsSyncBusy(true);
      try {
        const updated = await api.updateLyricsOffset(current.trackId, clamped);
        setLyrics(updated);
      } catch (err) {
        toast.show(formatUserError(err), true);
      } finally {
        setLyricsSyncBusy(false);
      }
    },
    [current, lyricsSyncBusy, setLyrics, toast.show],
  );
  const refreshTrackLyrics = useCallback(async () => {
    if (!current || lyricsSyncBusy) return;
    setLyricsSyncBusy(true);
    try {
      await api.clearLyrics(current.trackId);
      reloadLyrics();
      toast.show('Buscando letra novamente…');
    } catch (err) {
      toast.show(formatUserError(err), true);
    } finally {
      setLyricsSyncBusy(false);
    }
  }, [current, lyricsSyncBusy, reloadLyrics, toast.show]);
  const canEditMetadata = resolveEffectiveRemoteRole(config, hostVerified, embedded) === 'host';

  useEffect(() => {
    if (!canEditMetadata || initialPowerStatus !== undefined) return;
    let cancelled = false;
    api
      .kioskPower()
      .then((status) => {
        if (!cancelled) setPowerStatus(status);
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn('[Remote] Falha ao carregar status de energia do Kiosk:', err);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [canEditMetadata, initialPowerStatus, effectiveStandby]);

  const toggleStandby = useCallback(
    async (on: boolean) => {
      const res = await api.kioskStandby(on);
      setStandby(res.standby);
      setConfig((prev) => (prev ? { ...prev, standby: res.standby } : prev));
      api
        .kioskPower()
        .then((status) => setPowerStatus(status))
        .catch((err) => {
          console.warn('[Remote] Falha ao atualizar status de energia do Kiosk:', err);
        });
      return res;
    },
    [setStandby],
  );

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleteTarget.trackIds.length === 0) return;
    setDeleteBusy(true);
    try {
      const result =
        deleteTarget.trackIds.length === 1
          ? await api.deleteTrack(deleteTarget.trackIds[0]!)
          : await api.batchDeleteTracks(deleteTarget.trackIds);
      const removedSet = new Set(result.trackIds);
      setResults((prev) => prev.filter((item) => !item.trackId || !removedSet.has(item.trackId)));
      setHistory((prev) => prev.filter((entry) => !removedSet.has(entry.track.id)));
      setCatalogReloadKey((k) => k + 1);
      setDownloadQueueBump((n) => n + 1);
      toast.show(`${result.deletedCount} faixa(s) removida(s) do acervo`);
      setDeleteTarget(null);
    } catch (err) {
      toast.show(formatUserError(err), true);
    } finally {
      setDeleteBusy(false);
    }
  };
  useEffect(() => {
    if (!canEditMetadata) return;
    let cancelled = false;
    api
      .health()
      .then((res) => {
        if (!cancelled) setInitialDownloadsActive(res.downloadsActive);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [canEditMetadata]);
  usePwaAccessSync({ hasHostAccess: canEditMetadata, embedded });
  const spotifyBadge = formatSpotifyOutputBadge(playbackOutput);
  const cardToggleLabel = formatPlaybackToggleLabel(playbackOutput, activePosition.paused);
  const runCardPlayback = async (action: () => Promise<unknown>) => {
    if (cardPlaybackBusy) return;
    setCardPlaybackBusy(true);
    try {
      await action();
    } catch (err) {
      toast.show(describeSpotifyConnectError(err).message, true);
    } finally {
      setCardPlaybackBusy(false);
    }
  };
  const handleCardVolumeError = useCallback(
    (err: unknown) => {
      toast.show(describeSpotifyConnectError(err).message, true);
    },
    [toast.show],
  );
  const applyCardSpotifyVolume = useSpotifyVolumeControl(setSpotifyVolume, handleCardVolumeError);
  const applyCardLocalVolume = useCallback(
    (nextVolume: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(nextVolume)));
      setLocalVolume(clamped);
      api.kioskControl({ action: 'volume', value: clamped }).catch((err) => {
        toast.show(formatUserError(err), true);
      });
    },
    [toast.show],
  );
  useEffect(() => {
    if (!canEditMetadata || playbackOutput.type !== 'spotify') return;
    let cancelled = false;
    const activeId = playbackOutput.deviceId;
    api
      .spotifyDevices()
      .then((res) => {
        if (cancelled) return;
        const active = res.devices.find((d) => d.id === activeId);
        if (active?.volumePercent != null) {
          setSpotifyVolume(active.volumePercent);
        }
      })
      .catch((err) => {
        console.debug('[remote] spotifyDevices volume sync failed:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [canEditMetadata, playbackOutput]);
  const detectedPlaylist = detectPlaylistLink(query);

  const reloadConfig = useCallback(() => {
    api
      .config()
      .then(setConfig)
      .catch(() => {});
  }, []);

  useEffect(() => {
    // Main Controller QR (`/remote?pin=<PIN>`): validate, persist and clean the address bar right away.
    const urlPin = embedded ? null : takePinFromUrl();
    let cancelled = false;
    api
      .config()
      .then(async (cfg) => {
        if (cancelled) return;
        setConfig(cfg);
        if (typeof cfg.standby === 'boolean') setStandby(cfg.standby);
        if (embedded || !cfg.hostPinRequired) return;
        if (urlPin) {
          const ok = await activateHostPin(urlPin, { getPin: getHostPin, setPin: setHostPin, verify: api.verifyPin });
          if (cancelled) return;
          if (ok) {
            setHostVerified(true);
            toast.show('Modo Host ativado');
            return;
          }
          toast.show('PIN do Host inválido — entrando como convidado', true);
        }
        if (getHostPin()) {
          api
            .verifyPin()
            .then(({ ok }) => !cancelled && setHostVerified(ok))
            .catch(() => !cancelled && setHostVerified(false));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded]);

  useEffect(() => {
    if (!pendingYoutubeLogin || !config || embedded) return;
    if (canEditMetadata) {
      setPendingYoutubeLogin(false);
      setYoutubeLoginModalOpen(true);
    } else if (config.hostPinRequired && !hostPinOpen) {
      setHostPinOpen(true);
    }
  }, [pendingYoutubeLogin, config, embedded, canEditMetadata, hostPinOpen]);

  useEffect(() => {
    const timer = setTimeout(() => setCatalogFilter(detectPlaylistLink(query) ? '' : query), 250);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setConfig((prev) => mergeAutoDjIntoConfig(prev, autoDj));
  }, [autoDj]);

  useEffect(() => {
    setConfig((prev) => mergeSmartShuffleIntoConfig(prev, smartShuffle));
  }, [smartShuffle]);

  useEffect(() => {
    if (embedded || !notice) return;
    if (notice.targetClientId && notice.targetClientId !== me) return;
    toast.show(notice.message, notice.error);
  }, [embedded, notice, me, toast.show]);

  useEffect(() => {
    return () => {
      if (reactionTimerRef.current) clearTimeout(reactionTimerRef.current);
    };
  }, []);

  const loadHostPlaylists = useCallback((signal?: AbortSignal) => {
    api
      .playlists(undefined, signal)
      .then((res) => {
        if (!signal?.aborted) setHostPlaylists(res.playlists);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!hostPanelOpen || !canEditMetadata) return;
    const controller = new AbortController();
    loadHostPlaylists(controller.signal);
    return () => controller.abort();
  }, [hostPanelOpen, canEditMetadata, catalogReloadKey, loadHostPlaylists]);

  const loadHistory = useCallback(async (requesterId?: string) => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await api.history(30, requesterId);
      setHistory(res.history);
    } catch (err) {
      setHistoryError(formatUserError(err, 'Não foi possível carregar o histórico.'));
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (view === 'history') void loadHistory();
    else if (view === 'queue' && me) void loadHistory(me);
    else if (view === 'search' && !canEditMetadata) void loadHistory();
  }, [view, current?.id, me, canEditMetadata, loadHistory]);

  const sendReaction = (emoji: ReactionEmoji) => {
    if (!connected) return;
    const senderName = name.trim();
    send({
      type: 'reaction',
      emoji,
      ...(senderName ? { senderName } : {}),
      clientId: me,
    });
    setLastReactionEmoji(emoji);
    if (reactionTimerRef.current) clearTimeout(reactionTimerRef.current);
    reactionTimerRef.current = setTimeout(() => setLastReactionEmoji(null), 220);
  };

  const runSearch = async (q: string, src: SearchSource, displayQuery = q.trim()) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    try {
      const res = src === 'local' && !q.trim() ? { ...(await api.library()), errors: {} } : await api.search(q, src, controller.signal);
      setResults(res.results);
      setErrors(res.errors);
      setSearchedQuery(displayQuery || null);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') toast.show(formatUserError(err, 'Não foi possível buscar agora.'), true);
    } finally {
      if (abortRef.current === controller) setLoading(false);
    }
  };

  // The local catalog handles its own fetching via CatalogBrowser.
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const detected = detectPlaylistLink(query);
    if (detected) {
      if (source === 'local') setCatalogFilter('');
      void importPlaylistByUrl(detected.url, { enqueue: false, priority: 'normal' });
      return;
    }
    if (source === 'local') {
      setCatalogFilter(query);
      return;
    }
    if (query.trim()) void runSearch(applyKaraokeFilter(query, karaoke), source, query.trim());
  };

  const toggleKaraoke = () => {
    const nextKaraoke = !karaoke;
    const nextSource: SearchSource = nextKaraoke && (source === 'spotify' || source === 'local') ? 'youtube' : source;
    setKaraoke(nextKaraoke);
    if (nextSource !== source) setSource(nextSource);
    if (nextSource !== 'local' && query.trim() && !detectPlaylistLink(query)) {
      void runSearch(applyKaraokeFilter(query, nextKaraoke), nextSource, query.trim());
    }
  };

  const isUnavailableError = (err: unknown) =>
    err instanceof ApiError && err.status === 409 && err.code === 'unavailable_on_output';

  /** Remembers a 409 from the server so the card shows the badge from now on. */
  const markUnavailable = (result: SearchResult) =>
    setResults((prev) =>
      prev.map((r) => (r.source === result.source && r.sourceId === result.sourceId ? { ...r, playable: false } : r)),
    );

  /** With Spotify Connect, a result without match asks for confirmation before entering the queue (#94). */
  const needsUnavailableConfirm = (result: SearchResult, playNext: boolean, force: boolean) => {
    if (force || playbackOutput.type !== 'spotify' || result.playable !== false) return false;
    setUnavailableConfirm({ result, playNext });
    return true;
  };

  const isExplicitHostConfirmError = (err: unknown) =>
    err instanceof ApiError && err.status === 409 && err.code === 'explicit_blocked_host_confirm';

  const executeAdd = async (result: SearchResult, force = false) => {
    if (needsUnavailableConfirm(result, false, force)) return;
    const key = `${result.source}:${result.sourceId}`;
    setAdding(key);
    try {
      const outcome = await api.enqueue(result, force ? { force: true } : undefined);
      toast.show(
        outcome.duplicate
          ? 'Essa já está na fila — seu pedido contou como voto'
          : force
            ? 'Adicionada mesmo assim.'
            : outcome.cached
            ? 'Adicionada! Já está no acervo, pronta para tocar'
            : playbackOutput.type === 'spotify'
              ? 'Adicionada! Pronta para tocar via Spotify Connect'
              : 'Adicionada! Baixando em segundo plano…',
      );
    } catch (err) {
      if (isExplicitHostConfirmError(err)) {
        const apiErr = err as ApiError;
        setExplicitOverrideTarget({
          result,
          playNext: false,
          explicitSource: (apiErr.details?.explicitSource as SearchResult['explicitSource']) ?? result.explicitSource ?? null,
        });
      } else if (isUnavailableError(err)) {
        markUnavailable(result);
        setUnavailableConfirm({ result, playNext: false });
      } else {
        toast.show(formatUserError(err, 'Não foi possível adicionar a música.'), true);
      }
    } finally {
      setAdding(null);
    }
  };

  const add = async (result: SearchResult, force = false) => {
    if (!canEditMetadata && hasBrowserStorage() && !hasPromptedGuestName() && !name.trim()) {
      setGuestNameDraft('');
      setPendingGuestNameOrder({ result, force });
      return;
    }
    await executeAdd(result, force);
  };

  const addPlayNext = async (result: SearchResult, force = false) => {
    if (needsUnavailableConfirm(result, true, force)) return;
    const key = `${result.source}:${result.sourceId}`;
    setAddingNext(key);
    try {
      const outcome = await api.enqueue(result, { playNext: true, ...(force ? { force: true } : {}) });
      toast.show(
        outcome.duplicate
          ? 'Movida para tocar a seguir'
          : outcome.cached
            ? 'Marcada para tocar a seguir'
            : playbackOutput.type === 'spotify'
              ? 'Marcada para tocar a seguir via Spotify Connect'
              : 'Marcada para tocar a seguir! Baixando em segundo plano…',
      );
    } catch (err) {
      if (isExplicitHostConfirmError(err)) {
        const apiErr = err as ApiError;
        setExplicitOverrideTarget({
          result,
          playNext: true,
          explicitSource: (apiErr.details?.explicitSource as SearchResult['explicitSource']) ?? result.explicitSource ?? null,
        });
      } else if (isUnavailableError(err)) {
        markUnavailable(result);
        setUnavailableConfirm({ result, playNext: true });
      } else {
        toast.show(formatUserError(err, 'Não foi possível marcar para tocar a seguir.'), true);
      }
    } finally {
      setAddingNext(null);
    }
  };

  const handleConfirmExplicitOverride = async (target: ExplicitOverrideTarget) => {
    setExplicitOverrideBusy(true);
    try {
      setExplicitOverrideTarget(null);
      if (target.playNext) {
        await addPlayNext(target.result, true);
      } else {
        await executeAdd(target.result, true);
      }
    } finally {
      setExplicitOverrideBusy(false);
    }
  };

  const handleUnmarkExplicitOverride = async (trackId: string, target: ExplicitOverrideTarget) => {
    setExplicitOverrideBusy(true);
    try {
      await api.markTrackExplicit(trackId, { explicit: false });
      setResults((prev) =>
        prev.map((item) =>
          item.trackId === trackId ? { ...item, explicit: false, explicitSource: 'manual' } : item,
        ),
      );
      setCatalogReloadKey((k) => k + 1);
      setExplicitOverrideTarget(null);
      toast.show('Marcação explícita removida.');
      if (target.playNext) {
        await addPlayNext({ ...target.result, explicit: false }, false);
      } else {
        await executeAdd({ ...target.result, explicit: false }, false);
      }
    } catch (err) {
      toast.show(formatUserError(err, 'Não foi possível atualizar a faixa.'), true);
    } finally {
      setExplicitOverrideBusy(false);
    }
  };

  const handleClearExplicitQueue = async () => {
    setClearExplicitBusy(true);
    try {
      const outcome = await api.clearExplicitQueue();
      toast.show(
        outcome.removedFromQueue > 0
          ? `${outcome.removedFromQueue} música(s) explícita(s) removida(s) da fila.`
          : 'Nenhuma música explícita pendente na fila.',
      );
    } catch (err) {
      toast.show(formatUserError(err, 'Não foi possível limpar explícitas da fila.'), true);
    } finally {
      setClearExplicitBusy(false);
    }
  };

  const handleMarkTrackExplicit = async (
    trackId: string,
    explicit: boolean,
    options?: { skipIfPlaying?: boolean; removeFromQueue?: boolean },
  ) => {
    setMarkExplicitBusy(true);
    try {
      const outcome = await api.markTrackExplicit(trackId, { explicit, ...options });
      setCatalogReloadKey((k) => k + 1);
      if (outcome.skippedCurrent) {
        toast.show('Marcada como explícita e pulada.');
      } else if (outcome.removedFromQueue > 0) {
        toast.show('Marcada como explícita e removida da fila.');
      } else {
        toast.show(explicit ? 'Marcada como explícita (E).' : 'Marcação explícita removida.');
      }
    } catch (err) {
      toast.show(formatUserError(err, 'Não foi possível atualizar a marcação explícita.'), true);
    } finally {
      setMarkExplicitBusy(false);
    }
  };

  const downloadSearchResultToLibrary = async (result: SearchResult) => {
    const key = `${result.source}:${result.sourceId}`;
    setDownloadingToLibraryKey(key);
    try {
      const outcome = await api.downloadTrackToLibrary({ result });
      setResults((prev) =>
        prev.map((r) =>
          r.source === result.source && r.sourceId === result.sourceId
            ? mergeMaterializedResult(r, outcome)
            : r,
        ),
      );
      setCatalogReloadKey((k) => k + 1);
      setOpenCardMenuKey(null);
      toast.show(
        outcome.cached
          ? 'Já está no acervo, pronta para tocar'
          : 'Baixando para o acervo em segundo plano…',
      );
    } catch (err) {
      toast.show(formatUserError(err, 'Não foi possível baixar a faixa para o acervo.'), true);
    } finally {
      setDownloadingToLibraryKey(null);
    }
  };

  const openPlaylistPickerForSearchResult = async (result: SearchResult) => {
    const key = `${result.source}:${result.sourceId}`;
    setAddingToPlaylistKey(key);
    try {
      const { pickerTrack, outcome } = await resolvePlaylistTrackForResult(result, api.downloadTrackToLibrary);
      if (outcome) {
        setResults((prev) =>
          prev.map((r) =>
            r.source === result.source && r.sourceId === result.sourceId
              ? mergeMaterializedResult(r, outcome)
              : r,
          ),
        );
        setCatalogReloadKey((k) => k + 1);
      }
      setOpenCardMenuKey(null);
      setPlaylistPickerTrack(pickerTrack);
    } catch (err) {
      toast.show(formatUserError(err, 'Não foi possível preparar a faixa para a playlist.'), true);
    } finally {
      setAddingToPlaylistKey(null);
    }
  };

  const addAlbum = async (items: SearchResult[], albumName: string) => {
    let addedCount = 0;
    let votedCount = 0;
    let unavailableCount = 0;
    try {
      for (const item of items) {
        try {
          const outcome = await api.enqueue(item);
          if (outcome.duplicate) votedCount += 1;
          else addedCount += 1;
        } catch (err) {
          if (!isUnavailableError(err)) throw err;
          unavailableCount += 1;
        }
      }
      if (unavailableCount > 0) {
        toast.show(
          `${unavailableCount} faixa${unavailableCount === 1 ? '' : 's'} de "${albumName}" não ${unavailableCount === 1 ? 'está' : 'estão'} no Spotify e ${unavailableCount === 1 ? 'ficou' : 'ficaram'} de fora`,
          true,
        );
      }
      if (addedCount > 0) {
        toast.show(
          `${addedCount} música${addedCount === 1 ? '' : 's'} de "${albumName}" adicionada${addedCount === 1 ? '' : 's'} à fila`,
        );
      } else if (votedCount > 0) {
        toast.show(`As faixas de "${albumName}" já estavam na fila — votos registrados`);
      }
    } catch (err) {
      toast.show(formatUserError(err, 'Não foi possível adicionar o álbum.'), true);
    }
  };

  const addPlaylistToQueue = async (playlist: PlaylistSummary, shuffle: boolean) => {
    try {
      const outcome = await api.enqueuePlaylist(playlist.id, { shuffle });
      if (outcome.total === 0) {
        toast.show(`A playlist "${playlist.name}" está vazia`, true);
        return;
      }
      if (outcome.enqueued > 0) {
        toast.show(
          `${outcome.enqueued} música${outcome.enqueued === 1 ? '' : 's'} de "${playlist.name}" adicionada${outcome.enqueued === 1 ? '' : 's'}${shuffle ? ' (embaralhadas)' : ''}`,
        );
      } else if (outcome.duplicates > 0) {
        toast.show(`As faixas de "${playlist.name}" já estavam na fila`);
      }
    } catch (err) {
      toast.show(formatUserError(err, 'Não foi possível adicionar a playlist.'), true);
    }
  };

  // Several imports may run at once (#101): only the same URL is blocked while it is in flight.
  const importPlaylistByUrl = async (rawUrl: string, options?: PlaylistImportOptions): Promise<boolean> => {
    const trimmedUrl = rawUrl.trim();
    if (!trimmedUrl || importsInFlightRef.current.has(trimmedUrl)) return false;
    importsInFlightRef.current.add(trimmedUrl);
    setImportingPlaylist(true);
    setImportError(null);
    try {
      const outcome = await api.importPlaylist(trimmedUrl, {
        enqueue: options?.enqueue ?? false,
        priority: options?.priority ?? 'normal',
      });
      setImportResult(outcome);
      setQuery((prev) => (prev.trim() === trimmedUrl ? '' : prev));
      setCatalogFilter((prev) => (prev.trim() === trimmedUrl ? '' : prev));
      setCatalogReloadKey((k) => k + 1);
      if (canEditMetadata) loadHostPlaylists();
      toast.show(formatPlaylistImportSummary(outcome).toast);
      return true;
    } catch (err) {
      const info = describePlaylistImportError(err);
      setImportError(info);
      toast.show(info.message, true);
      return false;
    } finally {
      importsInFlightRef.current.delete(trimmedUrl);
      setImportingPlaylist(importsInFlightRef.current.size > 0);
    }
  };

  const openImportedPlaylist = (playlist: PlaylistSummary) => {
    setQuery('');
    setCatalogFilter('');
    setView('search');
    setSource('local');
    setCatalogTab('playlists');
    setCatalogHistory([{ kind: 'root' }, { kind: 'playlist', id: playlist.id, name: playlist.name }]);
  };

  const handleMetadataSaved = (updated: Track) => {
    toast.show(`Metadados de "${updated.title}" atualizados`);
    setCatalogReloadKey((k) => k + 1);
    setDownloadQueueBump((n) => n + 1);
    setResults((prev) =>
      prev.map((item) => (item.trackId === updated.id ? { ...item, ...trackToSearchResult(updated) } : item)),
    );
    if (view === 'history') void loadHistory();
  };

  const handleTrackMatchSaved = (updated: Track, tab: TrackMatchTab) => {
    toast.show(
      tab === 'youtube'
        ? `Clipe YouTube de "${updated.title}" atualizado`
        : `Faixa "${updated.title}" casada com Spotify`,
    );
    setCatalogReloadKey((k) => k + 1);
    setDownloadQueueBump((n) => n + 1);
    setResults((prev) =>
      prev.map((item) => (item.trackId === updated.id ? { ...item, ...trackToSearchResult(updated) } : item)),
    );
    setHistory((prev) =>
      prev.map((entry) => (entry.track.id === updated.id ? { ...entry, track: updated } : entry)),
    );
    if (view === 'history') void loadHistory();
  };

  const submitHostPin = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = pinInput.trim();
    if (!trimmed) {
      setPinError('Digite o PIN do host.');
      return;
    }
    setPinBusy(true);
    setPinError(null);
    const previous = getHostPin();
    try {
      setHostPin(trimmed);
      const { ok } = await api.verifyPin();
      if (!ok) {
        setHostPin(previous);
        setPinError('PIN incorreto.');
        return;
      }
      setHostVerified(true);
      setHostPinOpen(false);
      setPinInput('');
      if (pendingYoutubeLogin) {
        setPendingYoutubeLogin(false);
        setYoutubeLoginModalOpen(true);
      }
      toast.show('Modo Host ativado');
    } catch (err) {
      setHostPin(previous);
      setPinError(formatUserError(err, 'Não foi possível validar o PIN agora.'));
    } finally {
      setPinBusy(false);
    }
  };

  const openDiscoverFromCatalog = useCallback((req: DiscoverSimilarRequest) => {
    setDiscoveryContext(buildDiscoveryContext(req));
  }, []);

  const vote = (entry: QueueEntry) => api.vote(entry.id).catch((err) => toast.show(formatUserError(err), true));
  const remove = (entry: QueueEntry) => api.remove(entry.id).catch((err) => toast.show(formatUserError(err), true));
  const smartShuffleEnabled = resolveSmartShuffleEnabled(smartShuffle, config);

  const toggleSmartShuffle = async (nextEnabled: boolean) => {
    if (smartShuffleBusy) return;
    setSmartShuffleBusy(true);
    try {
      const res = await api.setSmartShuffle(nextEnabled);
      const nextState = { enabled: res.enabled };
      setSmartShuffle(nextState);
      setConfig((prev) => mergeSmartShuffleIntoConfig(prev, nextState));
      if (res.enabled) {
        toast.show('Mistura IA ativada — intercalando recomendações na vibe atual');
      } else if (res.removed > 0) {
        toast.show(
          `Mistura IA desativada — ${res.removed} sugest${res.removed === 1 ? 'ão removida' : 'ões removidas'}`,
        );
      } else {
        toast.show('Mistura IA desativada');
      }
    } catch (err) {
      toast.show(formatUserError(err), true);
    } finally {
      setSmartShuffleBusy(false);
    }
  };

  const tabs = getVisibleSearchTabs(canEditMetadata, Boolean(config?.spotify.configured));
  useEffect(() => {
    if (!canEditMetadata && (source === 'youtube' || source === 'spotify')) {
      setSource('all');
    }
  }, [canEditMetadata, source]);
  const effectiveExplicitFilter = liveExplicitFilter ?? config?.explicitFilter ?? null;
  const getGuestBlockReason = useCallback(
    (result: SearchResult) =>
      evaluateGuestLimit(result, {
        isHost: canEditMetadata,
        guestLimits: effectiveGuestLimits,
        explicitFilter: effectiveExplicitFilter,
        clientId: me,
        nowPlaying: state.nowPlaying,
        queue: state.queue,
        history,
      }),
    [canEditMetadata, effectiveGuestLimits, effectiveExplicitFilter, me, state.nowPlaying, state.queue, history],
  );
  const canInstallPwa = canOfferPwaInstall({ hasHostAccess: canEditMetadata, embedded });
  const handleInstallPwaFromMenu = useCallback(
    (trigger: HTMLButtonElement | null) => {
      void triggerPwaInstall(canInstallPwa).then((outcome) => {
        if (outcome === 'accepted') {
          toast.show('Instalando jkbox-studio! O ícone foi adicionado à sua tela inicial.');
        } else if (outcome === 'already-installed') {
          toast.show('O aplicativo já está instalado neste dispositivo.');
        } else if (outcome === 'manual') {
          hostPanelTriggerRef.current = trigger;
          setHostPanelTab('system');
          setHostPanelOpen(true);
        }
      });
    },
    [canInstallPwa, toast],
  );
  const currentDisplay = current ? splitDisplayTrackTitle(current.track.title, current.track.artist) : null;

  const progressPct = duration ? Math.min(100, (livePositionSec / duration) * 100) : 0;

  return (
    <div className="relative min-h-full bg-[color:var(--jk-ink)] text-zinc-100">
      <AmbientCoverGlow
        src={current?.track.thumbnail}
        intensity={view === 'lyrics' ? 'stage' : 'subtle'}
      />
      <div className="relative z-10 mx-auto flex min-h-full max-w-3xl flex-col pb-40 sm:pb-8 lg:max-w-7xl lg:px-6">
        <header className="sticky top-0 z-30 flex flex-col gap-2 border-b border-[color:var(--jk-hairline)] bg-[color:var(--jk-ink)]/90 px-4 py-3 backdrop-blur-xl sm:gap-3 sm:bg-ink sm:p-4 sm:backdrop-blur-none lg:px-0">
        {embedded && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-accent/40 bg-accent/15 p-2 sm:px-3.5 sm:py-2.5">
            <button
              type="button"
              data-kiosk-default="true"
              onClick={onClose}
              className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-accent px-4 py-2.5 text-center text-xs font-bold text-white shadow-md shadow-accent/30 transition hover:brightness-110 sm:w-auto sm:text-sm"
            >
              <CloseIcon className="h-4 w-4" />
              <span>{EMBEDDED_GUEST_RETURN_LABEL}</span>
            </button>
            <span className="hidden text-xs text-purple-100/90 sm:inline">
              Música continua tocando · Esc para voltar
            </span>
          </div>
        )}
        {showReturnToKiosk && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-accent-2/40 bg-accent-2/10 p-2 sm:px-3.5 sm:py-2">
            <a
              href={STANDALONE_KIOSK_RETURN_HREF}
              className="inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-white/15 px-3.5 py-2 text-center text-xs font-bold text-white transition hover:bg-white/25 sm:w-auto sm:text-sm"
            >
              {STANDALONE_KIOSK_RETURN_LABEL}
            </a>
            <span className="hidden text-xs text-cyan-100/85 sm:inline">
              Retornar para a tela principal da TV nesta aba
            </span>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="jk-font-display text-xl font-bold tracking-tight text-white">
            jkbox <span className="text-[color:var(--jk-amber)]">studio</span>
          </span>
          <div className="ml-auto flex items-center justify-end gap-2">
            <span
              data-testid="remote-header-connection"
              className={`inline-flex items-center gap-1.5 text-xs font-medium ${connected ? 'text-emerald-400' : 'text-red-400'}`}
            >
              <span aria-hidden="true" className={`h-2 w-2 rounded-full ${connected ? 'bg-[color:var(--jk-emerald)]' : 'bg-red-400'}`} />
              <span className="hidden sm:inline">{connected ? 'ao vivo' : 'reconectando'}</span>
            </span>
            <RemoteSettingsMenu
              name={name}
              onSaveName={handleSaveGuestName}
              connected={connected}
              isHost={canEditMetadata}
              hostVerified={hostVerified}
              canEnterHostMode={!embedded && Boolean(config?.hostPinRequired) && !hostVerified}
              onEnterHostMode={(trigger) => {
                hostPinTriggerRef.current = trigger;
                setPinInput('');
                setPinError(null);
                setHostPinOpen(true);
              }}
              canLockHostMode={!embedded && Boolean(config?.hostPinRequired) && hostVerified}
              onLockHostMode={() => {
                setHostPin('');
                setHostVerified(false);
                setHostPanelOpen(false);
                toast.show('Modo Host bloqueado — você está como convidado');
              }}
              onOpenHostTab={(tab, trigger) => {
                hostPanelTriggerRef.current = trigger;
                setHostPanelTab(tab);
                setHostPanelOpen(true);
              }}
              downloadsActive={hostDownloadsActive}
              spotifyBadge={spotifyBadge}
              standby={effectiveStandby}
              localRadioMode={Boolean(effectiveKioskSettings?.localRadioMode)}
              canInstallPwa={canInstallPwa}
              onInstallPwa={handleInstallPwaFromMenu}
              initialOpen={initialMenuOpen ?? initialGuestMenuOpen}
            />
          </div>
        </div>

        {effectiveStandby && (
          <div
            data-testid="remote-standby-status"
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-400/35 bg-amber-500/15 px-3 py-2 text-xs text-amber-100"
          >
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <PowerIcon className="h-3.5 w-3.5 shrink-0" />
              <span>Tela em standby</span>
            </span>
            {canEditMetadata && (
              <button
                type="button"
                data-testid="remote-header-wake-btn"
                disabled={powerStatus?.backend === 'none'}
                onClick={() =>
                  void toggleStandby(false).then(
                    () => toast.show('Tela ligada'),
                    (err) => toast.show((err as Error).message, true),
                  )
                }
                title={
                  powerStatus?.backend === 'none'
                    ? 'Controle de energia da tela indisponível neste ambiente'
                    : 'Acordar a tela da TV'
                }
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <PowerIcon className="h-3.5 w-3.5" />
                <span>Ligar tela</span>
              </button>
            )}
          </div>
        )}

        {canEditMetadata && effectiveKioskSettings?.localRadioMode && (
          <div
            data-testid="remote-local-radio-calibration"
            role="region"
            aria-label="Calibração ao vivo da Rádio local (Alexa)"
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-sky-400/35 bg-sky-500/15 px-3 py-2 text-xs text-sky-100"
          >
            <div className="min-w-0">
              <p className="font-semibold">Rádio local (Alexa)</p>
              <p className="text-[11px] text-sky-200/80">
                Atraso da TV:{' '}
                <span data-testid="remote-local-radio-delay-value" className="font-semibold tabular-nums">
                  {formatLocalRadioDelaySec(localRadioDelay.displayed)}
                </span>
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="remote-local-radio-delay-dec"
                disabled={localRadioDelay.displayed <= LOCAL_RADIO_MIN_DELAY_SEC}
                onClick={() => localRadioDelay.step(-LOCAL_RADIO_DELAY_STEP_SEC)}
                aria-label="Diminuir atraso da TV em 0,5 segundo"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-sky-300/35 bg-sky-500/20 px-3 text-xs font-semibold text-sky-100 transition hover:bg-sky-500/30 disabled:opacity-40"
              >
                − 0,5s
              </button>
              <button
                type="button"
                data-testid="remote-local-radio-delay-inc"
                disabled={localRadioDelay.displayed >= LOCAL_RADIO_MAX_DELAY_SEC}
                onClick={() => localRadioDelay.step(LOCAL_RADIO_DELAY_STEP_SEC)}
                aria-label="Aumentar atraso da TV em 0,5 segundo"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-sky-300/35 bg-sky-500/20 px-3 text-xs font-semibold text-sky-100 transition hover:bg-sky-500/30 disabled:opacity-40"
              >
                + 0,5s
              </button>
            </div>
          </div>
        )}

      </header>

      <div className="lg:grid lg:grid-cols-[minmax(340px,420px)_1fr] lg:items-start lg:gap-8 lg:pt-6">
        {/* Desktop Palco Vivo Stage (Board 05 — 1440px) */}
        <aside
          data-testid="remote-desktop-stage"
          aria-label="Palco ao vivo"
          className="hidden lg:sticky lg:top-24 lg:flex lg:flex-col lg:gap-4"
        >
          {current && currentDisplay ? (
            <div className="jk-glass flex flex-col gap-4 rounded-3xl p-5">
              <div className="flex items-center gap-4">
                <div className="relative flex shrink-0 items-center justify-center">
                  <div
                    aria-hidden="true"
                    className={`pointer-events-none absolute -right-4 h-20 w-20 rounded-full border border-white/10 bg-[radial-gradient(circle_at_center,#1b1f2c_0%,#050506_52%,#12151f_74%,#050506_100%)] transition-transform duration-700 motion-reduce:transition-none ${
                      activePosition.paused ? 'translate-x-0' : 'translate-x-1.5'
                    }`}
                  >
                    <div className="absolute inset-[36%] rounded-full bg-[color:var(--jk-amber)]/30" />
                  </div>
                  <Cover
                    src={current.track.thumbnail}
                    alt={currentDisplay.title}
                    className="relative z-10 h-24 w-24 shrink-0 rounded-2xl border border-white/10 shadow-xl"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[color:var(--jk-amber)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[color:var(--jk-emerald)]" />
                    <span>{activePosition.paused ? 'Pausado no palco' : 'Tocando na TV'}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    {current.track.explicit && (
                      <ExplicitBadge variant={effectiveExplicitFilter?.blockExplicit ? 'blocked' : 'default'} />
                    )}
                    <h2 className="jk-font-display line-clamp-2 text-lg font-bold leading-snug text-white">
                      {currentDisplay.title}
                    </h2>
                  </div>
                  <p className="truncate text-sm text-zinc-300">{currentDisplay.artist || '—'}</p>
                  {!canEditMetadata && (playbackOutput.type === 'spotify' || playbackOutput.type === 'spotify_follow') && (
                    <p className="mt-1 flex items-center gap-1 truncate text-xs font-medium text-emerald-300">
                      <SpeakerIcon className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">Tocando no Spotify</span>
                    </p>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-[color:var(--jk-amber)] transition-[width] duration-300 motion-reduce:transition-none"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <div className="jk-font-mono flex items-center justify-between text-[11px] tabular-nums text-zinc-400">
                  <span>{formatTime(livePositionSec)}</span>
                  <span>{duration ? formatTime(duration) : '--:--'}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 border-t border-[color:var(--jk-hairline)] pt-3">
                <button
                  type="button"
                  onClick={() => setView('lyrics')}
                  className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-[color:var(--jk-hairline)] bg-white/[0.06] px-3 text-xs font-semibold text-white transition hover:bg-white/[0.12]"
                >
                  <MicIcon className="h-4 w-4 text-[color:var(--jk-amber)]" />
                  <span>Abrir letra</span>
                </button>
                <button
                  type="button"
                  onClick={() => setReactionsOpen((open) => !open)}
                  aria-expanded={reactionsOpen}
                  aria-controls="remote-desktop-reactions-bar"
                  aria-label="Reagir na TV"
                  title="Enviar reação na TV"
                  className={`inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold transition ${
                    reactionsOpen
                      ? 'border-[color:var(--jk-amber)]/50 bg-[color:var(--jk-amber)]/15 text-[color:var(--jk-amber)]'
                      : 'border-[color:var(--jk-hairline)] bg-white/[0.06] text-zinc-100 hover:bg-white/[0.12]'
                  }`}
                >
                  <FlameIcon className="h-4 w-4" />
                  <span>Reagir na TV</span>
                </button>
              </div>

              {reactionsOpen && (
                <div
                  id="remote-desktop-reactions-bar"
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-[color:var(--jk-hairline)] pt-3"
                  role="group"
                  aria-label="Reações ao vivo"
                >
                  {REACTION_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      disabled={!connected}
                      aria-label={`Enviar reação ${emoji}`}
                      onClick={() => sendReaction(emoji)}
                      className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-lg transition active:scale-90 disabled:opacity-40 ${
                        lastReactionEmoji === emoji ? 'scale-110 bg-[color:var(--jk-amber)]/25' : 'bg-white/[0.07] hover:bg-white/15'
                      }`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              )}

              {canEditMetadata && (
                <div
                  data-testid="remote-now-playing-controls"
                  className="flex flex-col gap-3 border-t border-[color:var(--jk-hairline)] pt-3"
                  role="group"
                  aria-label="Controles do Host na faixa atual"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {!isSpotifyFollow && (
                      <>
                        <button
                          type="button"
                          data-testid="remote-card-play-pause"
                          disabled={cardPlaybackBusy}
                          onClick={() => void runCardPlayback(() => toggleActivePlayback(playbackOutput, position.paused))}
                          aria-label={cardToggleLabel}
                          title={cardToggleLabel}
                          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl bg-[color:var(--jk-amber)] px-3.5 text-xs font-semibold text-[color:var(--jk-amber-ink)] transition hover:brightness-110 disabled:opacity-50"
                        >
                          {position.paused ? <PlayIcon className="h-3.5 w-3.5" /> : <PauseIcon className="h-3.5 w-3.5" />}
                          <span>{position.paused ? 'Tocar' : 'Pausar'}</span>
                        </button>
                        <button
                          type="button"
                          data-testid="remote-card-skip"
                          disabled={cardPlaybackBusy}
                          onClick={() => void runCardPlayback(api.skip)}
                          aria-label="Pular faixa atual"
                          title="Pular faixa atual"
                          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl bg-white/10 px-3 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-50"
                        >
                          <SkipIcon className="h-3.5 w-3.5" />
                          <span>Pular</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setPlaylistPickerTrack(playlistTrackFromTrack(current.track))}
                      aria-label={`Adicionar ${currentDisplay.title} à playlist`}
                      title="Adicionar faixa tocando agora a uma playlist"
                      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-[color:var(--jk-hairline)] bg-white/[0.06] px-3 text-xs font-semibold text-zinc-100 transition hover:bg-white/[0.12]"
                    >
                      + Playlist
                    </button>
                    {!isSpotifyFollow && (
                      <button
                        type="button"
                        onClick={() =>
                          setMatchingTrack(matchTargetFromTrack(current.track, downloads[current.trackId]?.status))
                        }
                        aria-label={`Corrigir / Casar ${currentDisplay.title}`}
                        title="Corrigir clipe YouTube ou casar Spotify"
                        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[color:var(--jk-hairline)] bg-white/[0.06] px-3 text-xs font-semibold text-zinc-100 transition hover:bg-white/[0.12]"
                      >
                        <VideoIcon className="h-3.5 w-3.5 shrink-0" />
                        <span>Corrigir / Casar</span>
                      </button>
                    )}
                  </div>

                  {!isSpotifyFollow && (
                    <div
                      data-testid="desktop-host-explicit-actions"
                      className="flex flex-wrap items-center gap-2 border-t border-[color:var(--jk-hairline)] pt-2.5"
                    >
                      {!current.track.explicit &&
                        (current.track.explicitSource == null || current.track.explicitSource === 'unknown') && (
                          <span className="rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-1 text-[11px] font-medium text-zinc-300">
                            Sem tag nas bases
                          </span>
                        )}
                      <button
                        type="button"
                        disabled={markExplicitBusy}
                        data-testid="host-mark-explicit-btn"
                        onClick={() =>
                          void handleMarkTrackExplicit(current.track.id, !current.track.explicit, {
                            skipIfPlaying: false,
                          })
                        }
                        className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                      >
                        <span>{current.track.explicit ? 'Remover E' : 'Marcar explícita'}</span>
                      </button>
                      {!current.track.explicit && (
                        <button
                          type="button"
                          disabled={markExplicitBusy}
                          data-testid="host-mark-explicit-skip-btn"
                          onClick={() =>
                            void handleMarkTrackExplicit(current.track.id, true, { skipIfPlaying: true })
                          }
                          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-red-400/35 bg-red-500/15 px-3 text-xs font-semibold text-red-200 transition hover:bg-red-500/25 disabled:opacity-50"
                        >
                          <SkipIcon className="h-3.5 w-3.5" />
                          <span>Explícita e pular</span>
                        </button>
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 border-t border-[color:var(--jk-hairline)] pt-2.5">
                    {!isSpotifyFollow && (
                      <div
                        className="inline-flex shrink-0 items-center gap-1"
                        role="group"
                        aria-label={isSpotifyOutput ? 'Volume da saída Spotify Connect' : 'Volume da saída local da TV'}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            isSpotifyOutput
                              ? applyCardSpotifyVolume(spotifyVolume - 10, true)
                              : applyCardLocalVolume(localVolume - 10)
                          }
                          aria-label="Diminuir volume da saída ativa"
                          title="Diminuir volume"
                          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl bg-white/[0.06] text-zinc-200 transition hover:bg-white/15 hover:text-white"
                        >
                          <VolumeDownIcon className="h-4 w-4" />
                        </button>
                        <span className="jk-font-mono inline-flex min-w-14 items-center justify-center gap-1 text-xs font-semibold tabular-nums text-zinc-200">
                          <VolumeIcon className="h-3.5 w-3.5 text-zinc-400" />
                          <span>{isSpotifyOutput ? spotifyVolume : localVolume}%</span>
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            isSpotifyOutput
                              ? applyCardSpotifyVolume(spotifyVolume + 10, true)
                              : applyCardLocalVolume(localVolume + 10)
                          }
                          aria-label="Aumentar volume da saída ativa"
                          title="Aumentar volume"
                          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl bg-white/[0.06] text-zinc-200 transition hover:bg-white/15 hover:text-white"
                        >
                          <VolumeUpIcon className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      data-testid="remote-output-shortcut"
                      onClick={(e) => {
                        hostPanelTriggerRef.current = e.currentTarget;
                        setHostPanelTab('sources');
                        setHostPanelOpen(true);
                      }}
                      aria-label={`Saída de áudio ativa: ${
                        playbackOutput.type === 'spotify'
                          ? `${playbackOutput.deviceName} via Spotify Connect`
                          : playbackOutput.type === 'spotify_follow'
                            ? playbackOutput.deviceName || 'Acompanhando Spotify'
                            : 'TV Player local'
                      }. Clique para trocar`}
                      title="Trocar saída de áudio"
                      className={`inline-flex min-h-11 min-w-0 max-w-[160px] items-center gap-1.5 rounded-xl border px-2.5 text-xs font-semibold transition ${
                        playbackOutput.type === 'spotify'
                          ? 'border-[color:var(--jk-emerald)]/40 bg-[color:var(--jk-emerald)]/15 text-emerald-200 hover:bg-[color:var(--jk-emerald)]/25'
                          : playbackOutput.type === 'spotify_follow'
                            ? 'border-[color:var(--jk-emerald)]/40 bg-[color:var(--jk-emerald)]/15 text-emerald-200 hover:bg-[color:var(--jk-emerald)]/25'
                            : 'border-[color:var(--jk-hairline)] bg-white/[0.06] text-zinc-200 hover:bg-white/15'
                      }`}
                    >
                      {playbackOutput.type === 'spotify' ? (
                        <SpeakerIcon className="h-3.5 w-3.5 shrink-0" />
                      ) : playbackOutput.type === 'spotify_follow' ? (
                        <EyeIcon className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <MonitorIcon className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span className="truncate">
                        {playbackOutput.type === 'spotify'
                          ? playbackOutput.deviceName
                          : playbackOutput.type === 'spotify_follow'
                            ? playbackOutput.deviceName || 'Spotify'
                            : 'TV · Local'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="jk-glass flex flex-col items-center gap-2 rounded-3xl px-6 py-10 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-full border border-[color:var(--jk-hairline)] bg-white/[0.04]">
                <MicIcon className="h-7 w-7 text-[color:var(--jk-amber)]" />
              </div>
              <p className="jk-font-display text-base font-bold text-white">Palco pronto</p>
              <p className="text-xs leading-relaxed text-zinc-400">
                Busque uma música ao lado ou explore a estante para começar a tocar na TV.
              </p>
            </div>
          )}
        </aside>

        <div className="min-w-0 flex-1">
          <nav
            aria-label="Navegação principal"
            className="fixed inset-x-0 bottom-0 z-20 border-t border-[color:var(--jk-hairline)] bg-[color:var(--jk-ink)]/95 px-3 py-2 backdrop-blur-xl sm:static sm:z-auto sm:border-t-0 sm:bg-transparent sm:px-4 sm:pb-4 sm:pt-2 sm:backdrop-blur-none lg:px-0 lg:pt-0"
          >
            <div
              className="mx-auto grid max-w-3xl grid-cols-4 gap-2 rounded-full border border-[color:var(--jk-hairline)] bg-white/[0.04] p-1 text-[11px] sm:text-sm lg:max-w-none"
              role="tablist"
              aria-label="Abas do controle remoto"
            >
              {(
                [
                  { id: 'search', label: 'Buscar', icon: SearchIcon },
                  { id: 'queue', label: queueTabLabel, icon: QueueIcon },
                  { id: 'lyrics', label: 'Letra', icon: MicIcon },
                  { id: 'history', label: 'Histórico', icon: HistoryIcon },
                ] as const
              ).map(({ id, label, icon: TabIcon }) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={view === id}
                  onClick={() => setView(id)}
                  className={`inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-full px-2 py-2 font-semibold transition sm:px-3 ${
                    view === id
                      ? 'bg-[color:var(--jk-amber)] text-[color:var(--jk-amber-ink)] shadow-sm'
                      : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <TabIcon className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
                  <span className="truncate">{label}</span>
                </button>
              ))}
            </div>
          </nav>

      {playingAlert && (
        <div
          data-testid="my-track-playing-banner"
          role="status"
          aria-live="polite"
          className="mx-4 mb-3 flex items-center justify-between gap-2 rounded-2xl border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-2.5 text-xs text-emerald-100"
        >
          <div className="min-w-0">
            <p className="font-bold text-emerald-200">Sua música começou a tocar!</p>
            <p className="truncate text-emerald-100/90">
              {playingAlert.title}
              {playingAlert.artist ? ` — ${playingAlert.artist}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setPlayingAlert(null)}
            aria-label="Dispensar aviso de música tocando"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-emerald-200 hover:bg-emerald-500/20"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
      )}

      {view === 'search' && activeGuestOrder && (
        <div className="px-4 pb-2">
          <button
            type="button"
            data-testid="guest-order-summary-pill"
            onClick={() => setView('queue')}
            className="inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-accent/35 bg-accent/10 px-3 py-2 text-left text-xs text-purple-100 transition hover:bg-accent/20"
          >
            <span className="truncate font-medium">
              Seu pedido: <strong>{splitDisplayTrackTitle(activeGuestOrder.entry.track.title, activeGuestOrder.entry.track.artist).title}</strong>
            </span>
            <span className="shrink-0 font-semibold text-purple-200">
              {formatGuestWaitMessage(activeGuestOrder.position, activeGuestOrder.etaLabel) ?? activeGuestOrder.stateLabel}
            </span>
          </button>
        </div>
      )}

      {view === 'search' ? (
        <section className="flex flex-col gap-3 px-4 lg:px-0">
          <form onSubmit={submit} className="flex gap-2">
            <input
              value={query}
              onChange={(e) => {
                const nextValue = e.target.value;
                setQuery(nextValue);
                if (!nextValue.trim()) setSearchedQuery(null);
              }}
              placeholder={
                source === 'local'
                  ? 'Filtrar no acervo'
                  : 'Música, artista ou link'
              }
              aria-label={source === 'local' ? 'Filtrar no acervo' : 'Buscar música, artista ou link'}
              enterKeyHint="search"
              className="min-h-11 min-w-0 flex-1 rounded-2xl border border-[color:var(--jk-hairline)] bg-white/[0.07] px-4 py-2.5 text-base text-white placeholder:text-zinc-400 outline-none focus:border-[color:var(--jk-amber)] focus:ring-2 focus:ring-[color:var(--jk-amber)]/30 lg:text-sm"
            />
            <button
              type="submit"
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl bg-[color:var(--jk-amber)] px-4 font-semibold text-[color:var(--jk-amber-ink)] transition hover:brightness-110 disabled:opacity-50"
              disabled={loading && source !== 'local'}
            >
              {loading && source !== 'local' ? '…' : 'Buscar'}
            </button>
          </form>

          {detectedPlaylist && (
            <PlaylistImportDetectedCard
              detected={detectedPlaylist}
              importing={importingPlaylist}
              onImport={(options) => void importPlaylistByUrl(detectedPlaylist.url, options)}
            />
          )}

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Fonte da busca">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={source === tab.id}
                  onClick={() => {
                    setSource(tab.id);
                    if (tab.id !== 'local' && query.trim() && !detectPlaylistLink(query)) {
                      void runSearch(applyKaraokeFilter(query, karaoke), tab.id, query.trim());
                    }
                  }}
                  className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border px-3.5 py-2 text-sm font-medium transition ${
                    source === tab.id
                      ? 'border-white bg-white font-semibold text-zinc-900 shadow-sm'
                      : 'border-white/15 bg-white/5 text-zinc-200 hover:bg-white/15 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="flex items-center justify-between gap-2 border-b border-[color:var(--jk-hairline)] px-1 py-1.5">
              <div className="flex min-w-0 items-center gap-2 text-xs text-zinc-300">
                <MicIcon className="h-4 w-4 text-[color:var(--jk-amber)]" />
                <span className="truncate font-medium text-zinc-200">Modo Karaokê</span>
                <span className="hidden text-zinc-400 sm:inline">· prioriza versões karaokê no YouTube</span>
              </div>
              <button
                type="button"
                role="switch"
                data-testid="search-karaoke-toggle"
                aria-checked={karaoke}
                aria-label="Karaokê"
                onClick={toggleKaraoke}
                title="Adicionar filtro karaokê na busca do YouTube"
                className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full px-1.5 text-xs font-semibold text-zinc-200 transition hover:text-white"
              >
                <span>Karaokê</span>
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-6 w-11 items-center rounded-full transition ${
                    karaoke ? 'bg-accent-2' : 'bg-white/20'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                      karaoke ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </span>
              </button>
            </div>
          </div>

          <PlaylistImportFeedback
            result={importResult}
            error={importError}
            onOpenPlaylist={openImportedPlaylist}
            onDismissResult={() => setImportResult(null)}
            onDismissError={() => setImportError(null)}
          />

          {source === 'local' ? (
            <CatalogBrowser
              tab={catalogTab}
              onTabChange={setCatalogTab}
              history={catalogHistory}
              onHistoryChange={setCatalogHistory}
              filterQuery={catalogFilter}
              onClearFilter={() => {
                setQuery('');
                setCatalogFilter('');
              }}
              karaoke={karaoke}
              reloadKey={catalogReloadKey + libraryVersion}
              addingKey={adding}
              addingNextKey={addingNext}
              onAdd={add}
              getBlockReason={getGuestBlockReason}
              onPlayNext={canEditMetadata ? addPlayNext : undefined}
              onAddAlbum={addAlbum}
              onAddPlaylist={addPlaylistToQueue}
              onAddToPlaylist={setPlaylistPickerTrack}
              onDiscoverSimilar={canEditMetadata ? openDiscoverFromCatalog : undefined}
              onImportPlaylist={importPlaylistByUrl}
              downloadQueueVersion={downloadQueue.version}
              canEditMetadata={canEditMetadata}
              canEnqueueAlbum={canEditMetadata}
              onEditTrack={setEditingTrack}
              onMatchTrack={setMatchingTrack}
              onDeleteTracks={canEditMetadata ? (trackIds, label) => setDeleteTarget({ trackIds, label }) : undefined}
              onCategoriesLoaded={(cats) => setCategorySuggestions(mergeCategorySuggestions(cats))}
              onPlaylistsChanged={() => setCatalogReloadKey((k) => k + 1)}
              onToast={toast.show}
              explicitFilter={effectiveExplicitFilter}
              hideExplicitLocal={hideExplicitLocal}
              onToggleHideExplicitLocal={toggleHideExplicitLocal}
              hostExplicitFilter={hostExplicitFilter}
              onHostExplicitFilterChange={setHostExplicitFilter}
            />
          ) : (
            <>
              {Object.entries(errors)
                .filter(([src]) => canEditMetadata || src !== 'spotify')
                .map(([src, message]) => (
                  <div key={src} role="alert" className="rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2.5 text-xs text-red-200">
                    <span className="font-semibold text-red-100">{formatSourceDisplayName(src)}:</span>{' '}
                    {formatSearchSourceError(src, message)}
                  </div>
                ))}

              {loading && results.length === 0 && <p className="py-8 text-center text-sm text-zinc-400">Buscando…</p>}
              {!loading && results.length === 0 && (
                <div className="flex flex-col items-center gap-3 py-8 text-center">
                  <p className="text-sm text-zinc-400">
                    {searchedQuery
                      ? `Nenhum resultado para '${searchedQuery}'`
                      : `Busque por nome ou cole um link do YouTube${config?.spotify.configured ? ' ou Spotify' : ''}.`}
                  </p>
                  <button
                    type="button"
                    onClick={() => setSource('local')}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-white/15 hover:text-white"
                  >
                    <LibraryIcon className="h-4 w-4" />
                    <span>Explorar Acervo por Categorias, Álbuns e Artistas</span>
                  </button>
                </div>
              )}

              {(() => {
                const { visible: visibleSearchResults, hiddenExplicitCount } = filterResultsByExplicit(results, {
                  isHost: canEditMetadata,
                  explicitFilter: effectiveExplicitFilter,
                  hideExplicitLocal,
                  hostExplicitFilter,
                });
                return (
                  <>
                    {results.length > 0 &&
                      (canEditMetadata ? (
                        <HostExplicitFilterBar value={hostExplicitFilter} onChange={setHostExplicitFilter} />
                      ) : (
                        <GuestExplicitBanner
                          explicitFilter={effectiveExplicitFilter}
                          hideExplicitLocal={hideExplicitLocal}
                          onToggleHideLocal={toggleHideExplicitLocal}
                          hiddenCount={hiddenExplicitCount}
                        />
                      ))}
                    <ul className="flex flex-col">
                      {visibleSearchResults.map((result) => {
                        const key = `${result.source}:${result.sourceId}`;
                        const busy = adding === key || addingNext === key;
                        const libraryBusy = downloadingToLibraryKey === key || addingToPlaylistKey === key;
                        const cachedInLibrary = isResultCached(result);
                        const editable = canEditMetadata ? editableFromResult(result) : null;
                        const canDownloadToLibrary = canEditMetadata && !cachedInLibrary;
                        const canAddToPlaylist = canEditMetadata;
                        const hasCardMenu = Boolean(editable || canDownloadToLibrary || canAddToPlaylist);
                        const display = splitDisplayTrackTitle(result.title, result.artist);
                        const block = getGuestBlockReason(result);
                        const explicitBlocked = block?.reason === 'explicit_blocked';
                        return (
                          <li
                            key={key}
                            className={`${
                              canEditMetadata
                                ? 'flex flex-col gap-2 border-b border-[color:var(--jk-hairline)] px-1 py-3 transition hover:bg-white/[0.03] sm:flex-row sm:items-center sm:gap-3'
                                : 'flex items-center gap-3 border-b border-[color:var(--jk-hairline)] px-1 py-3 transition hover:bg-white/[0.03]'
                            }${explicitBlocked ? ' opacity-60' : ''}`}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-3">
                              <Cover src={result.thumbnail} alt={display.title} className="h-14 w-14 shrink-0 rounded-lg" />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  {result.explicit && (
                                    <ExplicitBadge variant={explicitBlocked ? 'blocked' : 'default'} size="xs" />
                                  )}
                                  <p className="line-clamp-2 font-medium leading-snug">{display.title}</p>
                                </div>
                                <p className="truncate text-xs text-zinc-400">
                                  {display.artist || '—'} · {formatTime(result.durationSec)}
                                </p>
                                {explicitBlocked && (
                                  <p className="mt-0.5 text-[11px] font-medium text-red-300/90">Bloqueada pelo Host</p>
                                )}
                                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                  {canEditMetadata && (
                                    <SourceBadge
                                      source={result.source}
                                      sources={result.availableSources}
                                      cached={result.cached}
                                      unavailable={result.playable === false}
                                    />
                                  )}
                                  {cachedInLibrary && (
                                    <span className="whitespace-nowrap rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                                      toca na hora
                                    </span>
                                  )}
                                  <GenreBadges genre={result.genre} subgenre={canEditMetadata ? result.subgenre : null} />
                                </div>
                              </div>
                            </div>
                            <div className="relative flex shrink-0 flex-wrap items-center justify-end gap-2">
                              {canEditMetadata && (
                                <button
                                  type="button"
                                  onClick={() => void addPlayNext(result)}
                                  disabled={busy}
                                  title="Tocar a seguir"
                                  aria-label={`Tocar a seguir ${display.title}`}
                                  className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-amber-300/35 bg-amber-400/15 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-400/25 disabled:opacity-50"
                                >
                                  {addingNext === key ? (
                                    '…'
                                  ) : (
                                    <>
                                      <SkipIcon className="h-3.5 w-3.5" />
                                      <span>A seguir</span>
                                    </>
                                  )}
                                </button>
                              )}
                              {explicitBlocked ? (
                                <button
                                  type="button"
                                  disabled
                                  title={block.title}
                                  aria-label={`${display.title} bloqueada pelo Host`}
                                  className="inline-flex min-h-11 min-w-11 shrink-0 cursor-not-allowed items-center justify-center rounded-xl border border-red-400/25 bg-red-500/10 text-red-300/80"
                                >
                                  <LockIcon className="h-4 w-4" />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => void add(result)}
                                  disabled={busy || Boolean(block)}
                                  title={block?.title}
                                  aria-label={block ? `${display.title} indisponível: ${block.title}` : undefined}
                                  className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-white px-3.5 py-2 text-sm font-semibold text-zinc-900 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-zinc-400"
                                >
                                  {adding === key ? '…' : block ? block.buttonLabel : '+ Fila'}
                                </button>
                              )}
                        {hasCardMenu && (
                          <div className="relative">
                            <button
                              type="button"
                              aria-label={`Mais ações para ${display.title}`}
                              aria-haspopup="menu"
                              aria-expanded={openCardMenuKey === `search:${key}`}
                              onClick={() =>
                                setOpenCardMenuKey((cur) => (cur === `search:${key}` ? null : `search:${key}`))
                              }
                              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-zinc-200 transition hover:bg-white/15 hover:text-white"
                            >
                              <MoreHorizontalIcon className="h-4 w-4" />
                            </button>
                            {openCardMenuKey === `search:${key}` && (
                              <div
                                role="menu"
                                aria-label={`Ações de ${display.title}`}
                                className="absolute right-0 top-12 z-30 flex min-w-48 flex-col gap-1 rounded-xl border border-white/15 bg-zinc-900/95 p-1.5 shadow-xl backdrop-blur"
                              >
                                {canDownloadToLibrary && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    disabled={busy || libraryBusy}
                                    onClick={() => void downloadSearchResultToLibrary(result)}
                                    className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-white/10 disabled:opacity-50"
                                  >
                                    <DownloadIcon className="h-4 w-4 text-zinc-300" />
                                    <span>{downloadingToLibraryKey === key ? 'Baixando…' : 'Baixar para o acervo'}</span>
                                  </button>
                                )}
                                {editable && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenCardMenuKey(null);
                                      setEditingTrack(editable);
                                    }}
                                    className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-white/10"
                                  >
                                    <EditIcon className="h-4 w-4 text-zinc-300" />
                                    <span>Editar metadados</span>
                                  </button>
                                )}
                                {canAddToPlaylist && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    disabled={busy || libraryBusy}
                                    aria-label={`Adicionar ${display.title} à playlist`}
                                    onClick={() => void openPlaylistPickerForSearchResult(result)}
                                    className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-white/10 disabled:opacity-50"
                                  >
                                    <span>{addingToPlaylistKey === key ? 'Preparando…' : '+ Playlist'}</span>
                                  </button>
                                )}
                                {canEditMetadata && result.trackId && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    aria-label={`Excluir ${display.title} do acervo`}
                                    onClick={() => {
                                      setOpenCardMenuKey(null);
                                      setDeleteTarget({ trackIds: [result.trackId!], label: display.title });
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
                        )}
                      </div>
                    </li>
                  );
                })}
                    </ul>
                  </>
                );
              })()}
            </>
          )}
        </section>
      ) : view === 'queue' ? (
        <section className="flex flex-col gap-3 px-4 lg:px-0">
          <SmartShuffleToggle
            enabled={smartShuffleEnabled}
            isHost={canEditMetadata}
            busy={smartShuffleBusy}
            onToggle={toggleSmartShuffle}
          />
          {guestOrders.length > 0 && (
            <div
              data-testid="my-orders-section"
              className="jk-glass flex flex-col gap-2 rounded-2xl p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  data-testid="my-orders-toggle"
                  aria-expanded={!myOrdersCollapsed}
                  aria-controls={!myOrdersCollapsed ? 'my-orders-list' : undefined}
                  onClick={toggleMyOrdersCollapsed}
                  className="inline-flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl px-1.5 text-left transition hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {myOrdersCollapsed ? (
                    <ChevronDownIcon className="h-4 w-4 shrink-0 text-purple-200" aria-hidden="true" />
                  ) : (
                    <ChevronUpIcon className="h-4 w-4 shrink-0 text-purple-200" aria-hidden="true" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-bold uppercase tracking-wide text-purple-200">
                      Meus pedidos ({guestOrders.length})
                    </span>
                    {myOrdersCollapsed && guestOrdersSummary && (
                      <span
                        data-testid="my-orders-summary"
                        className="mt-0.5 block text-[11px] font-medium leading-snug text-purple-100/80"
                      >
                        {guestOrdersSummary}
                      </span>
                    )}
                  </span>
                </button>
                {nameEditorOpen ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      value={name}
                      onChange={(e) => {
                        setNameState(e.target.value);
                        setName(e.target.value);
                      }}
                      maxLength={40}
                      placeholder="Convidado"
                      aria-label="Seu nome"
                      className="min-h-11 rounded-lg bg-white/10 px-2.5 py-1 text-xs text-white placeholder:text-zinc-400 outline-none focus:ring-2 focus:ring-accent"
                    />
                    <button
                      type="button"
                      onClick={() => setNameEditorOpen(false)}
                      className="inline-flex min-h-11 items-center rounded-lg bg-white/10 px-2.5 text-xs font-semibold text-zinc-100 hover:bg-white/20"
                    >
                      OK
                    </button>
                  </div>
                ) : (
                  (canEditMetadata || name.trim()) && (() => {
                    const visibleNameLabel = canEditMetadata
                      ? name.trim()
                        ? `Host · ${name.trim()}`
                        : 'Host'
                      : name.trim();
                    return (
                      <button
                        type="button"
                        data-testid="my-orders-edit-name"
                        aria-label={`${visibleNameLabel} — editar seu nome`}
                        onClick={() => setNameEditorOpen(true)}
                        className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-purple-200/80 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        <span>{visibleNameLabel}</span>
                        <EditIcon className="h-3 w-3" aria-hidden="true" />
                      </button>
                    );
                  })()
                )}
              </div>
              {!myOrdersCollapsed && (
                <>
                  <ul id="my-orders-list" className="flex flex-col divide-y divide-[color:var(--jk-hairline)]">
                    {guestOrdersPreview.visibleOrders.map((order) => {
                      const display = splitDisplayTrackTitle(order.entry.track.title, order.entry.track.artist);
                      const waitText = formatGuestWaitMessage(order.position, order.etaLabel);
                      const statePillClass =
                        order.orderState === 'playing'
                          ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                          : order.orderState === 'downloading'
                            ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                            : order.orderState === 'error'
                              ? 'border-red-400/40 bg-red-500/20 text-red-200'
                              : 'border-accent/40 bg-accent/20 text-purple-100';
                      return (
                        <li
                          key={`${order.orderState}-${order.entry.id}`}
                          data-testid={`my-order-item-${order.entry.id}`}
                          className="flex items-center gap-2.5 py-2.5 first:pt-1 last:pb-0"
                        >
                          <Cover src={order.entry.track.thumbnail} alt={display.title} className="h-10 w-10 shrink-0 rounded-lg" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-white">{display.title}</p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-300">
                              <span className={`inline-flex items-center rounded-full border px-2 py-0.5 font-semibold ${statePillClass}`}>
                                {order.orderState === 'downloading' && order.progress !== null
                                  ? `${order.stateLabel} ${order.progress}%`
                                  : order.stateLabel}
                              </span>
                              {waitText && <span className="text-purple-200">{waitText}</span>}
                            </div>
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-2">
                            {order.hasDownloadError && canEditMetadata && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMatchingTrack(
                                      matchTargetFromTrack(
                                        order.entry.track,
                                        order.hasDownloadError ? 'error' : downloads[order.entry.trackId]?.status,
                                      ),
                                    )
                                  }
                                  aria-label={`Escolher outra versão para ${display.title}`}
                                  className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-accent/40 bg-accent/20 px-3 text-xs font-semibold text-white transition hover:bg-accent/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                                >
                                  Escolher outra versão
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDeleteTarget({ trackIds: [order.entry.track.id], label: display.title })
                                  }
                                  aria-label={`Remover ${display.title} do acervo`}
                                  className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-red-400/35 bg-red-500/15 px-3 text-xs font-semibold text-red-200 transition hover:bg-red-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                                >
                                  Remover
                                </button>
                              </>
                            )}
                            {order.canCancel && (
                              <button
                                type="button"
                                onClick={() => void remove(order.entry)}
                                aria-label={`Cancelar pedido ${display.title}`}
                                className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-red-400/30 bg-red-500/15 px-3 text-xs font-semibold text-red-200 transition hover:bg-red-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                              >
                                Cancelar
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {guestOrdersPreview.hasMore && (
                    <button
                      type="button"
                      data-testid="my-orders-show-all"
                      aria-expanded={showAllGuestOrders}
                      onClick={() => setShowAllGuestOrders((prev) => !prev)}
                      className="inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-accent/25 bg-white/5 px-3 text-xs font-semibold text-purple-100 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      {showAllGuestOrders ? 'Mostrar menos' : `Ver todos (${guestOrders.length})`}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          <QueueList
            queue={listedQueue}
            downloads={downloads}
            currentRemainingSec={queueRemainingSec}
            clientId={me}
            onVote={vote}
            onRemove={remove}
            onRetry={retryEntry}
            canRemove={(e) => canEditMetadata || e.requesterId === me}
            canRetry={(e) => canRetryQueueEntry(e, { clientId: me, isHost: canEditMetadata, isSpotifyOutput })}
            retryingTrackIds={retryingIds}
            canManageFailed={canEditMetadata}
            onRetryAllFailed={retryAllFailed}
            onClearFailed={clearFailed}
            batchRetryBusy={batchRetryBusy}
            batchClearBusy={batchClearBusy}
            canClearQueue={canEditMetadata}
            onClearQueue={clearQueue}
            clearQueueBusy={clearQueueBusy}
            canReorder={canEditMetadata}
            reorderBusy={queueReorder.reorderBusy}
            onPlayNext={canEditMetadata ? queueReorder.playNextEntry : undefined}
            onReorder={canEditMetadata ? queueReorder.reorderEntries : undefined}
            onMoveItem={canEditMetadata ? queueReorder.moveEntry : undefined}
            onMatchTrack={
              canEditMetadata
                ? (entry) => setMatchingTrack(matchTargetFromTrack(entry.track, downloads[entry.trackId]?.status))
                : undefined
            }
            onDeleteTrack={
              canEditMetadata
                ? (entry) => setDeleteTarget({ trackIds: [entry.track.id], label: entry.track.title })
                : undefined
            }
            drag={canEditMetadata ? queueReorder.dragProps : undefined}
            isSpotifyOutput={isSpotifyOutput}
            emptyMessage={predictedUpNext ? null : 'A fila está vazia. Peça uma música!'}
            explicitFilterBlockActive={Boolean(effectiveExplicitFilter?.blockExplicit)}
            onClearExplicitQueue={canEditMetadata ? handleClearExplicitQueue : undefined}
            clearExplicitBusy={clearExplicitBusy}
            onMarkExplicit={
              canEditMetadata
                ? (entry, explicit, removeFromQueue) =>
                    handleMarkTrackExplicit(entry.trackId, explicit, { removeFromQueue })
                : undefined
            }
          />
          {predictedUpNext && (
            <div
              data-testid="up-next-section"
              className="jk-glass flex flex-col gap-2 rounded-2xl p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="jk-font-display text-xs font-bold uppercase tracking-wide text-zinc-300">
                  {predictedUpNext.label}
                </h2>
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                  {predictedUpNext.source === 'spotify_follow' ? 'Espelho Spotify' : 'Auto-DJ'}
                </span>
              </div>
              <ol className="flex flex-col divide-y divide-[color:var(--jk-hairline)]">
                {predictedUpNext.tracks.map((track, idx) => {
                  const display = splitDisplayTrackTitle(track.title, track.artist);
                  return (
                    <li
                      key={`${track.id}-${idx}`}
                      className="flex items-center gap-2.5 py-2 first:pt-1 last:pb-0"
                    >
                      <Cover src={track.thumbnail} alt={display.title} className="h-10 w-10 shrink-0 rounded-lg" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-white">{display.title}</p>
                        <p className="truncate text-xs text-zinc-400">
                          {display.artist || '—'} · {formatTime(track.durationSec)}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
        </section>
      ) : view === 'lyrics' ? (
        <section className="flex flex-col gap-3 px-4 lg:px-0">
          {current && currentDisplay ? (
            <>
              {/* Mobile/Tablet Stage Focus Header (Board 04) */}
              <div className="flex flex-col gap-2.5 border-b border-[color:var(--jk-hairline)] pb-3 lg:hidden">
                <div className="flex items-center gap-3">
                  <Cover
                    src={current.track.thumbnail}
                    alt={currentDisplay.title}
                    className="h-14 w-14 shrink-0 rounded-2xl border border-white/10 shadow-lg"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {current.track.explicit && (
                        <ExplicitBadge
                          variant={effectiveExplicitFilter?.blockExplicit ? 'blocked' : 'default'}
                          size="xs"
                        />
                      )}
                      <h2 className="jk-font-display line-clamp-1 text-base font-bold text-white">
                        {currentDisplay.title}
                      </h2>
                    </div>
                    <p className="truncate text-xs text-zinc-300">{currentDisplay.artist || '—'}</p>
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full bg-[color:var(--jk-amber)] transition-[width] duration-300 motion-reduce:transition-none"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                      <span className="jk-font-mono shrink-0 text-[11px] tabular-nums text-zinc-400">
                        {formatTime(livePositionSec)}
                      </span>
                    </div>
                  </div>
                  {canEditMetadata && !isSpotifyFollow && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={cardPlaybackBusy}
                        onClick={() => void runCardPlayback(() => toggleActivePlayback(playbackOutput, position.paused))}
                        aria-label={cardToggleLabel}
                        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[color:var(--jk-amber)] text-[color:var(--jk-amber-ink)] transition hover:brightness-110 disabled:opacity-50"
                      >
                        {position.paused ? <PlayIcon className="h-4 w-4" /> : <PauseIcon className="h-4 w-4" />}
                      </button>
                      <button
                        type="button"
                        disabled={cardPlaybackBusy}
                        onClick={() => void runCardPlayback(api.skip)}
                        aria-label="Pular faixa atual"
                        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20 disabled:opacity-50"
                      >
                        <SkipIcon className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </div>
                {canEditMetadata && !isSpotifyFollow && (
                  <div
                    data-testid="mobile-host-explicit-actions"
                    className="flex flex-wrap items-center gap-2 pt-0.5"
                  >
                    {!current.track.explicit &&
                      (current.track.explicitSource == null || current.track.explicitSource === 'unknown') && (
                        <span className="rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-1 text-[11px] font-medium text-zinc-300">
                          Sem tag nas bases
                        </span>
                      )}
                    <button
                      type="button"
                      disabled={markExplicitBusy}
                      onClick={() =>
                        void handleMarkTrackExplicit(current.track.id, !current.track.explicit, {
                          skipIfPlaying: false,
                        })
                      }
                      className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                    >
                      <span>{current.track.explicit ? 'Remover E' : 'Marcar explícita'}</span>
                    </button>
                    {!current.track.explicit && (
                      <button
                        type="button"
                        disabled={markExplicitBusy}
                        onClick={() =>
                          void handleMarkTrackExplicit(current.track.id, true, { skipIfPlaying: true })
                        }
                        className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-red-400/35 bg-red-500/15 px-3 text-xs font-semibold text-red-200 transition hover:bg-red-500/25 disabled:opacity-50"
                      >
                        <SkipIcon className="h-3.5 w-3.5" />
                        <span>Explícita e pular</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {canEditMetadata && (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-[color:var(--jk-hairline)] pb-2.5 text-xs"
                  aria-label="Sincronia da letra pelo Host"
                >
                  <span className="text-zinc-300">
                    Sincronia da letra:{' '}
                    <code className="jk-font-mono font-semibold text-white">
                      {((lyrics?.offsetMs ?? 0) / 1000 >= 0 ? '+' : '')}
                      {((lyrics?.offsetMs ?? 0) / 1000).toFixed(1)}s
                    </code>
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={lyricsSyncBusy}
                      onClick={() => void adjustLyricsOffset((lyrics?.offsetMs ?? 0) - 500)}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl bg-white/[0.08] px-3 py-2 font-semibold text-zinc-100 hover:bg-white/15 disabled:opacity-50"
                    >
                      -0.5s
                    </button>
                    <button
                      type="button"
                      disabled={lyricsSyncBusy || (lyrics?.offsetMs ?? 0) === 0}
                      onClick={() => void adjustLyricsOffset(0)}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl bg-white/[0.08] px-3 py-2 font-semibold text-zinc-100 hover:bg-white/15 disabled:opacity-50"
                    >
                      Zerar
                    </button>
                    <button
                      type="button"
                      disabled={lyricsSyncBusy}
                      onClick={() => void adjustLyricsOffset((lyrics?.offsetMs ?? 0) + 500)}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl bg-white/[0.08] px-3 py-2 font-semibold text-zinc-100 hover:bg-white/15 disabled:opacity-50"
                    >
                      +0.5s
                    </button>
                    <button
                      type="button"
                      disabled={lyricsSyncBusy}
                      onClick={() => void refreshTrackLyrics()}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[color:var(--jk-hairline)] bg-white/[0.05] px-3 py-2 font-semibold text-zinc-200 hover:bg-white/15 disabled:opacity-50"
                    >
                      Rebuscar
                    </button>
                  </div>
                </div>
              )}

              <LyricsView
                variant="remote"
                lyrics={lyrics}
                loading={lyricsLoading}
                error={lyricsError}
                currentTimeSec={livePositionSec}
                onRetry={reloadLyrics}
                className="h-[46dvh] min-h-[240px] max-h-[520px]"
              />

              {/* Dedicated Live Reactions Bar (Board 04 — never overlaps lyrics) */}
              <div
                id="remote-reactions-bar"
                data-testid="remote-reactions-bar"
                className="jk-glass flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3 py-2"
              >
                <span className="inline-flex items-center gap-1.5 pl-1 text-xs font-medium text-zinc-300">
                  <FlameIcon className="h-4 w-4 text-[color:var(--jk-amber)]" />
                  <span>Reagir na TV</span>
                </span>
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Reações ao vivo">
                  {REACTION_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      disabled={!connected}
                      aria-label={`Enviar reação ${emoji}`}
                      onClick={() => sendReaction(emoji)}
                      className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-lg transition active:scale-90 disabled:opacity-40 ${
                        lastReactionEmoji === emoji
                          ? 'scale-110 bg-[color:var(--jk-amber)]/30'
                          : 'bg-white/[0.08] hover:bg-white/20'
                      }`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <div className="jk-glass flex flex-col items-center gap-3 rounded-3xl px-6 py-12 text-center">
              <MicIcon className="h-10 w-10 text-[color:var(--jk-amber)]" />
              <p className="jk-font-display font-semibold">Nenhuma música tocando agora</p>
              <p className="text-sm text-zinc-400">Peça uma música para acompanhar a letra sincronizada em tempo real.</p>
              <button
                type="button"
                onClick={() => setView('search')}
                className="mt-1 inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-[color:var(--jk-amber)] px-4 py-2 text-sm font-semibold text-[color:var(--jk-amber-ink)]"
              >
                <SearchIcon className="h-4 w-4" />
                <span>Buscar música</span>
              </button>
            </div>
          )}
        </section>
      ) : (
        <section className="flex flex-col gap-3 px-4 lg:px-0">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-400">Já tocou</h2>
            <button
              type="button"
              onClick={() => void loadHistory()}
              disabled={historyLoading}
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg bg-white/10 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-white/20 disabled:opacity-50"
            >
              <RefreshIcon className={`h-3.5 w-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
              <span>{historyLoading ? 'Atualizando…' : 'Atualizar'}</span>
            </button>
          </div>
          {historyError && (
            <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {historyError}
            </p>
          )}
          {historyLoading && history.length === 0 ? (
            <p className="py-8 text-center text-sm text-zinc-400">Carregando histórico…</p>
          ) : history.length === 0 ? (
            <div className="glass flex flex-col items-center gap-3 px-6 py-12 text-center">
              <HistoryIcon className="h-10 w-10 text-purple-300" />
              <p className="font-semibold">Nenhuma música tocou ainda</p>
              <p className="text-sm text-zinc-400">As músicas finalizadas aparecem aqui para você pedir de novo com 1 toque.</p>
            </div>
          ) : (
            <ul className="flex flex-col">
              {(canEditMetadata ? history : buildGuestHistory(history)).map((entry) => {
                const key = `${entry.track.source}:${entry.track.sourceId}`;
                const busy = adding === key || addingNext === key;
                const playedAt = formatPlayedAt(entry.finishedAt);
                const display = splitDisplayTrackTitle(entry.track.title, entry.track.artist);
                const block = getGuestBlockReason(trackToSearchResult(entry.track));
                return (
                  <li
                    key={entry.id}
                    className={
                      canEditMetadata
                        ? 'flex flex-col gap-2 border-b border-[color:var(--jk-hairline)] px-1 py-3 transition hover:bg-white/[0.03] sm:flex-row sm:items-center sm:gap-3'
                        : 'flex items-center gap-3 border-b border-[color:var(--jk-hairline)] px-1 py-3 transition hover:bg-white/[0.03]'
                    }
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <Cover src={entry.track.thumbnail} alt={display.title} className="h-12 w-12 shrink-0 rounded-lg" />
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 font-medium leading-snug">{display.title}</p>
                        <p className="truncate text-xs text-zinc-400">
                          {display.artist || '—'} · {formatTime(entry.track.durationSec)}
                        </p>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-zinc-400">
                          <span className="break-words text-zinc-300">por {entry.requesterName}</span>
                          {playedAt && <span>· {playedAt}</span>}
                        </p>
                        {(canEditMetadata || entry.track.genre) && (
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {canEditMetadata && <SourceBadge source={entry.track.source} cached={entry.track.status === 'ready'} />}
                            <GenreBadges genre={entry.track.genre} subgenre={canEditMetadata ? entry.track.subgenre : null} />
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="relative flex shrink-0 flex-wrap items-center justify-end gap-2">
                      {canEditMetadata && (
                        <button
                          type="button"
                          onClick={() => void addPlayNext(trackToSearchResult(entry.track))}
                          disabled={busy}
                          title="Tocar a seguir"
                          aria-label={`Tocar a seguir ${display.title}`}
                          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-amber-300/35 bg-amber-400/15 px-3 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-400/25 disabled:opacity-50"
                        >
                          {addingNext === key ? (
                            '…'
                          ) : (
                            <>
                              <SkipIcon className="h-3.5 w-3.5" />
                              <span>A seguir</span>
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void add(trackToSearchResult(entry.track))}
                        disabled={busy || Boolean(block)}
                        title={block?.title}
                        aria-label={block ? `${display.title} indisponível: ${block.title}` : canEditMetadata ? undefined : `Pedir de novo ${display.title}`}
                        className={
                          canEditMetadata
                            ? 'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-white px-3.5 py-2 text-sm font-semibold text-zinc-900 disabled:opacity-50'
                            : 'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center whitespace-nowrap rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-zinc-100 transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-50'
                        }
                      >
                        {adding === key ? '…' : block ? block.buttonLabel : canEditMetadata ? '+ Fila' : 'Pedir de novo'}
                      </button>
                      {canEditMetadata && (
                        <div className="relative">
                          <button
                            type="button"
                            aria-label={`Mais ações para ${display.title}`}
                            aria-haspopup="menu"
                            aria-expanded={openCardMenuKey === `history:${entry.id}`}
                            onClick={() =>
                              setOpenCardMenuKey((cur) =>
                                cur === `history:${entry.id}` ? null : `history:${entry.id}`,
                              )
                            }
                            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-zinc-200 transition hover:bg-white/15 hover:text-white"
                          >
                            <MoreHorizontalIcon className="h-4 w-4" />
                          </button>
                          {openCardMenuKey === `history:${entry.id}` && (
                            <div
                              role="menu"
                              aria-label={`Ações de ${display.title}`}
                              className="absolute right-0 top-12 z-30 flex min-w-48 flex-col gap-1 rounded-xl border border-white/15 bg-zinc-900/95 p-1.5 shadow-xl backdrop-blur"
                            >
                              <button
                                type="button"
                                role="menuitem"
                                aria-label={`Corrigir / Casar ${display.title}`}
                                onClick={() => {
                                  setOpenCardMenuKey(null);
                                  setMatchingTrack(matchTargetFromTrack(entry.track, downloads[entry.track.id]?.status));
                                }}
                                className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-white/10"
                              >
                                <VideoIcon className="h-4 w-4 text-zinc-300" />
                                <span>Corrigir / Casar</span>
                              </button>
                              {entry.track.status === 'ready' && (
                                <>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenCardMenuKey(null);
                                      setEditingTrack(editableFromTrack(entry.track));
                                    }}
                                    className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-white/10"
                                  >
                                    <EditIcon className="h-4 w-4 text-zinc-300" />
                                    <span>Editar metadados</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenCardMenuKey(null);
                                      setPlaylistPickerTrack(playlistTrackFromTrack(entry.track));
                                    }}
                                    className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-white/10"
                                  >
                                    <span>Adicionar à playlist</span>
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                role="menuitem"
                                aria-label={`Excluir ${display.title} do acervo`}
                                onClick={() => {
                                  setOpenCardMenuKey(null);
                                  setDeleteTarget({ trackIds: [entry.track.id], label: entry.track.title });
                                }}
                                className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-red-200 hover:bg-red-500/15"
                              >
                                <TrashIcon className="h-4 w-4 text-red-400" />
                                <span>Excluir do acervo</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
        </div>
      </div>

      {/* Mobile/Tablet Vinyl Peek Mini-Player (Board 03 — frosted glass above bottom nav) */}
      {current && currentDisplay && view !== 'lyrics' && (
        <div
          data-testid="remote-vinyl-peek"
          className="fixed inset-x-3 bottom-[72px] z-20 sm:static sm:mx-4 sm:mt-4 lg:hidden"
        >
          <div className="jk-glass relative flex items-center justify-between gap-2 overflow-hidden rounded-2xl px-3 py-2 shadow-2xl">
            <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-white/10">
              <div
                className="h-full bg-[color:var(--jk-amber)] transition-[width] duration-300 motion-reduce:transition-none"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <button
              type="button"
              onClick={() => setView('lyrics')}
              title="Abrir letra e reações"
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 text-left"
            >
              <Cover
                src={current.track.thumbnail}
                alt={currentDisplay.title}
                className="h-10 w-10 shrink-0 rounded-xl"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  {current.track.explicit && (
                    <ExplicitBadge
                      variant={effectiveExplicitFilter?.blockExplicit ? 'blocked' : 'default'}
                      size="xs"
                    />
                  )}
                  <p className="jk-font-display truncate text-sm font-semibold text-white">{currentDisplay.title}</p>
                </div>
                <p className="truncate text-xs text-zinc-300">{currentDisplay.artist || '—'}</p>
              </div>
            </button>
            <div className="flex shrink-0 items-center gap-2">
              {canEditMetadata && !isSpotifyFollow && (
                <button
                  type="button"
                  disabled={cardPlaybackBusy}
                  onClick={() => void runCardPlayback(() => toggleActivePlayback(playbackOutput, position.paused))}
                  aria-label={cardToggleLabel}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20 disabled:opacity-50"
                >
                  {position.paused ? <PlayIcon className="h-4 w-4" /> : <PauseIcon className="h-4 w-4" />}
                </button>
              )}
              <button
                type="button"
                onClick={() => setView('lyrics')}
                aria-label="Abrir Letra e Reações"
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full bg-[color:var(--jk-amber)] px-3 text-xs font-semibold text-[color:var(--jk-amber-ink)] transition hover:brightness-110"
              >
                <FlameIcon className="h-4 w-4" />
                <span>Letra</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {unavailableConfirm && (
        <UnavailableConfirmDialog
          title={unavailableConfirm.result.title}
          canEditMetadata={canEditMetadata}
          onClose={() => setUnavailableConfirm(null)}
          onConfirm={() => {
            const { result, playNext } = unavailableConfirm;
            setUnavailableConfirm(null);
            void (playNext ? addPlayNext(result, true) : add(result, true));
          }}
        />
      )}
      {hostPinOpen && (
        <HostPinDialog
          pinInput={pinInput}
          pinBusy={pinBusy}
          pinError={pinError}
          returnFocusTo={hostPinTriggerRef.current}
          onPinChange={setPinInput}
          onClose={() => setHostPinOpen(false)}
          onSubmit={submitHostPin}
        />
      )}
      {hostPanelOpen && canEditMetadata && (
        <RemoteHostPanel
          config={config}
          playbackOutput={playbackOutput}
          paused={activePosition.paused}
          currentTitle={current?.track.title ?? null}
          localVolume={localVolume}
          onLocalVolumeChange={setLocalVolume}
          spotifyVolume={spotifyVolume}
          onSpotifyVolumeChange={setSpotifyVolume}
          smartShuffleEnabled={smartShuffleEnabled}
          smartShuffleBusy={smartShuffleBusy}
          onToggleSmartShuffle={toggleSmartShuffle}
          kioskSettings={effectiveKioskSettings}
          onUpdateKioskSettings={updateKioskSettings}
          standby={effectiveStandby}
          powerStatus={powerStatus}
          onToggleStandby={toggleStandby}
          guestLimits={effectiveGuestLimits}
          onUpdateGuestLimits={updateGuestLimits}
          explicitFilter={effectiveExplicitFilter}
          explicitQueuedCount={listedQueue.filter((e) => e.track.explicit).length}
          currentTrackExplicit={Boolean(current?.track.explicit)}
          queueCount={listedQueue.length}
          onClearQueue={clearQueue}
          clearQueueBusy={clearQueueBusy}
          network={network}
          downloadsActive={hostDownloadsActive}
          returnFocusTo={hostPanelTriggerRef.current}
          initialTab={hostPanelTab}
          downloadQueueVersion={downloadQueue.version + downloadQueueBump}
          liveDownloads={liveDownloads}
          onChooseAlternativeDownload={(entry) =>
            setMatchingTrack(matchTargetFromDownloadEntry(entry, downloads[entry.trackId]?.status))
          }
          onDeleteFailedDownload={(entry) => setDeleteTarget({ trackIds: [entry.trackId], label: entry.title })}
          onImportPlaylist={importPlaylistByUrl}
          onRefreshPlaylists={() => loadHostPlaylists()}
          playlists={hostPlaylists}
          reloadKey={catalogReloadKey + mediaReloadKey}
          onLockHostMode={
            !embedded && Boolean(config?.hostPinRequired) && hostVerified
              ? () => {
                  setHostPin('');
                  setHostVerified(false);
                  setHostPanelOpen(false);
                  toast.show('Modo Host bloqueado — você está como convidado');
                }
              : undefined
          }
          mdns={mdns}
          onMdnsUpdated={(nextMdns) => {
            setMdns(nextMdns);
            setConfig((prev) => (prev ? { ...prev, mdns: nextMdns } : prev));
          }}
          onToast={toast.show}
          onConfigChanged={reloadConfig}
          onCatalogChanged={() => setCatalogReloadKey((k) => k + 1)}
          onPlaylistsChanged={() => {
            loadHostPlaylists();
            setCatalogReloadKey((k) => k + 1);
          }}
          onOpenCatalog={() => {
            setHostPanelOpen(false);
            setView('search');
            setSource('local');
            setCatalogTab('categories');
            setCatalogHistory([{ kind: 'root' }]);
          }}
          onOpenPlaylistsTab={() => {
            setHostPanelOpen(false);
            setView('search');
            setSource('local');
            setCatalogTab('playlists');
            setCatalogHistory([{ kind: 'root' }]);
          }}
          onDiscoverVibe={() => {
            setHostPanelOpen(false);
            setDiscoveryContext(buildDiscoveryContext({ mode: 'vibe' }));
          }}
          onEditCurrentTrack={
            current
              ? () => {
                  setHostPanelOpen(false);
                  setEditingTrack(editableFromTrack(current.track));
                }
              : undefined
          }
          onAddCurrentToPlaylist={() => {
            if (!current) return;
            setHostPanelOpen(false);
            setPlaylistPickerTrack(playlistTrackFromTrack(current.track));
          }}
          onOpenYoutubeRemoteLogin={() => {
            setYoutubeLoginModalOpen(true);
          }}
          debugMode={effectiveDebugMode}
          onToggleDebugMode={async (enabled) => {
            const res = await api.updateHostSettings({ debugMode: enabled });
            setWsDebugMode(res.debugMode);
            setConfig((prev) =>
              prev ? { ...prev, debugMode: res.debugMode, debugModeSource: res.debugModeSource } : prev,
            );
          }}
          onClose={() => setHostPanelOpen(false)}
        />
      )}
      <YoutubeRemoteLoginModal
        open={youtubeLoginModalOpen}
        onClose={() => setYoutubeLoginModalOpen(false)}
        onCompleted={(next) => {
          setMediaReloadKey((k) => k + 1);
          toast.show(
            next.youtube?.status === 'ok'
              ? 'YouTube conectado e liberado'
              : next.kioskLogin?.connected
                ? 'Conta conectada, mas o YouTube ainda respondeu com restrição'
                : 'Login do YouTube finalizado',
            next.youtube?.status !== 'ok',
          );
        }}
        onToast={toast.show}
      />
      <TrackMetadataModal
        track={editingTrack}
        categorySuggestions={categorySuggestions}
        onClose={() => setEditingTrack(null)}
        onSaved={handleMetadataSaved}
      />
      <TrackMatchModal
        track={matchingTrack}
        spotifyConfigured={config?.spotify.configured ?? false}
        onClose={() => setMatchingTrack(null)}
        onSaved={handleTrackMatchSaved}
      />
      <AddToPlaylistModal
        track={playlistPickerTrack}
        onClose={() => setPlaylistPickerTrack(null)}
        onChanged={() => setCatalogReloadKey((k) => k + 1)}
        onToast={toast.show}
      />
      <ExplicitOverrideModal
        target={explicitOverrideTarget}
        busy={explicitOverrideBusy}
        onClose={() => setExplicitOverrideTarget(null)}
        onConfirm={handleConfirmExplicitOverride}
        onUnmarkExplicit={handleUnmarkExplicitOverride}
      />
      <DeleteTracksConfirmModal
        target={deleteTarget}
        busy={deleteBusy}
        onClose={() => {
          if (!deleteBusy) setDeleteTarget(null);
        }}
        onConfirm={() => void handleConfirmDelete()}
      />
      <DiscoveryModal
        context={discoveryContext}
        onClose={() => setDiscoveryContext(null)}
        onPopulated={() => setCatalogReloadKey((k) => k + 1)}
        onToast={toast.show}
      />
      {pendingGuestNameOrder && (
        <GuestNameDialog
          draft={guestNameDraft}
          onDraftChange={setGuestNameDraft}
          onConfirm={(chosenName) => {
            const pending = pendingGuestNameOrder;
            const trimmed = chosenName.trim();
            if (trimmed) {
              setNameState(trimmed);
              setName(trimmed);
            }
            markGuestNamePrompted();
            setPendingGuestNameOrder(null);
            if (pending) void executeAdd(pending.result, pending.force);
          }}
          onClose={() => setPendingGuestNameOrder(null)}
        />
      )}
      {toast.node}
      </div>
    </div>
  );
}

interface GuestNameDialogProps {
  draft: string;
  onDraftChange: (value: string) => void;
  onConfirm: (chosenName: string) => void;
  onClose: () => void;
}

function GuestNameDialog({ draft, onDraftChange, onConfirm, onClose }: GuestNameDialogProps) {
  const dialogRef = useModalDialog({ open: true, onClose });
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="guest-name-dialog-title"
        data-testid="guest-name-modal"
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-sm flex-col gap-3 rounded-3xl border border-white/15 bg-panel p-5 shadow-2xl outline-none"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="guest-name-dialog-title" className="text-base font-bold">
            Como você se chama?
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
        <p className="text-xs text-zinc-400">
          Seu nome aparece na fila para identificar seus pedidos. Pedimos só desta vez neste dispositivo.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onConfirm(draft);
          }}
          className="flex flex-col gap-3"
        >
          <input
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            maxLength={40}
            autoFocus
            aria-label="Seu nome"
            placeholder="Ex: Ana, João…"
            className="min-h-11 rounded-xl bg-white/10 px-3 py-2 text-base text-white placeholder:text-zinc-400 outline-none focus:ring-2 focus:ring-accent sm:text-sm"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => onConfirm('')}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-white/10 px-3 py-2 text-xs font-semibold text-zinc-200 hover:bg-white/20"
            >
              Continuar como Convidado
            </button>
            <button
              type="submit"
              disabled={!draft.trim()}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
            >
              Salvar e pedir
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface UnavailableConfirmDialogProps {
  title: string;
  canEditMetadata: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

function UnavailableConfirmDialog({ title, canEditMetadata, onClose, onConfirm }: UnavailableConfirmDialogProps) {
  const dialogRef = useModalDialog({ open: true, onClose });
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="unavailable-confirm-title"
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-sm flex-col gap-3 rounded-3xl border border-white/15 bg-panel p-5 shadow-2xl outline-none"
      >
        <h2 id="unavailable-confirm-title" className="text-base font-bold">
          Indisponível no Spotify
        </h2>
        <p className="text-sm text-zinc-300">
          “{title}” não foi encontrada no Spotify. Com a saída Spotify Connect ativa, ela seria pulada quando chegasse a
          vez dela.
        </p>
        {!canEditMetadata && (
          <p className="text-xs text-zinc-400">Tente outra versão da música — só o host pode adicionar mesmo assim.</p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm font-semibold text-zinc-200 hover:bg-white/15"
          >
            {canEditMetadata ? 'Cancelar' : 'Entendi'}
          </button>
          {canEditMetadata && (
            <button
              type="button"
              onClick={onConfirm}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-white px-4 py-2 text-sm font-semibold text-zinc-900"
            >
              Adicionar mesmo assim
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

interface HostPinDialogProps {
  pinInput: string;
  pinBusy: boolean;
  pinError: string | null;
  returnFocusTo: HTMLElement | null;
  onPinChange: (value: string) => void;
  onClose: () => void;
  onSubmit: (e: FormEvent) => void;
}

export function HostPinDialog({
  pinInput,
  pinBusy,
  pinError,
  returnFocusTo,
  onPinChange,
  onClose,
  onSubmit,
}: HostPinDialogProps) {
  const dialogRef = useModalDialog({
    open: true,
    onClose,
    closeDisabled: pinBusy,
    returnFocusTo,
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={() => !pinBusy && onClose()}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="host-pin-title"
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-sm flex-col gap-3 rounded-3xl border border-white/15 bg-panel p-5 shadow-2xl outline-none"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="host-pin-title" className="text-base font-bold">
            Host
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={pinBusy}
            aria-label="Fechar"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>
        <p className="text-xs text-zinc-400">
          Informe o PIN do Host (exibido no painel Host da TV) para liberar Player &amp; TV, Auto-DJ,
          Spotify e Acervo.
        </p>
        <form onSubmit={onSubmit} className="flex flex-col gap-3">
          <input
            value={pinInput}
            onChange={(e) => onPinChange(e.target.value)}
            type="password"
            inputMode="numeric"
            autoFocus
            aria-label="PIN do host"
            placeholder="PIN do host"
            className="min-h-11 rounded-xl bg-white/10 px-3 py-2 text-base text-white placeholder:text-zinc-400 outline-none focus:ring-2 focus:ring-accent sm:text-sm"
          />
          {pinError && <p className="rounded-lg bg-red-500/15 px-3 py-1.5 text-xs text-red-200">{pinError}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={pinBusy}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-white/10 px-4 py-2 text-xs font-semibold hover:bg-white/20"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={pinBusy}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
            >
              {pinBusy ? 'Verificando…' : 'Desbloquear'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
