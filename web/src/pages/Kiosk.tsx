import { QRCodeSVG } from 'qrcode.react';
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AddToPlaylistModal } from '../components/AddToPlaylistModal';
import { AmbientCoverGlow } from '../components/AmbientCoverGlow';
import { SegmentedPills } from '../components/BoxlessPrimitives';
import { CatalogBrowser, type DiscoverSimilarRequest } from '../components/CatalogBrowser';
import { Cover } from '../components/Cover';
import { DiscoveryModal, type DiscoveryRequestContext } from '../components/DiscoveryModal';
import {
  CloseIcon,
  DiscIcon,
  DownloadIcon,
  EditIcon,
  EyeIcon,
  FilmIcon,
  LibraryIcon,
  MaximizeIcon,
  MicIcon,
  MinimizeIcon,
  MusicNoteIcon,
  PauseIcon,
  PlayIcon,
  QueueIcon,
  SettingsIcon,
  SkipIcon,
  SlidersIcon,
  SparkleIcon,
  SpeakerIcon,
  VolumeDownIcon,
  VolumeUpIcon,
} from '../components/Icons';
import { GenreBadges } from '../components/GenreBadges';
import { LyricsView } from '../components/LyricsView';
import { PalcoVivoCoverStage } from '../components/PalcoVivoCoverStage';
import { MdnsHostnamePanel } from '../components/MdnsHostnamePanel';
import { PwaInstallPanel } from '../components/PwaInstallPanel';
import { SystemUpdatePanel } from '../components/SystemUpdatePanel';
import { YoutubeMediaPanel } from '../components/YoutubeMediaPanel';
import { buildYoutubeLoginQrUrl } from '../components/YoutubeRemoteLoginModal';
import { PlaylistManagerPanel } from '../components/PlaylistManagerPanel';
import { QrAccessCard } from '../components/QrAccessCard';
import { QueueList } from '../components/QueueList';
import { SmartShuffleToggle } from '../components/SmartShuffleToggle';
import { SourceBadge } from '../components/SourceBadge';
import { SpotifyConnectSelector } from '../components/SpotifyConnectSelector';
import { SpotifyFollowSidebar } from '../components/SpotifyFollowSidebar';
import { useToast } from '../components/Toast';
import { TrackMetadataModal } from '../components/TrackMetadataModal';
import { VideoLyricsOverlay } from '../components/VideoLyricsOverlay';
import { VinylCoverFlow, VinylPeekBar } from '../components/VinylCoverFlow';
import { api, getHostPin, setHostPin } from '../lib/api';
import { takePinFromUrl } from '../lib/hostPin';
import { HostPinPanel } from '../components/HostPinPanel';
import { GestureHudOverlay } from '../components/GestureHudOverlay';
import { LiveReactionsOverlay } from '../components/LiveReactionsOverlay';
import {
  AutoDjPanel,
  GestureControlPanel,
  LibraryMaintenancePanel,
  type RunFn,
  SpotifyAccountPanel,
} from '../components/HostControls';
import {
  buildDiscoveryContext,
  type CatalogRoute,
  type CatalogTab,
  DEFAULT_CATEGORY_SUGGESTIONS,
  type EditableTrack,
  editableFromTrack,
  mergeCategorySuggestions,
  type PlaylistPickerTrack,
  playlistTrackFromTrack,
} from '../lib/catalog';
import {
  formatTime,
  type QrAddressMode,
  type RemoteAccessTargets,
  resolveRemoteAccessUrls,
} from '../lib/format';
import { computeStageLayoutFlags, type StageMode } from '../lib/immersiveStage';
import {
  appendPlaybackClockSample,
  formatLocalRadioDelaySec,
  LOCAL_RADIO_DEFAULT_DELAY_SEC,
  type PlaybackClockSample,
  resolveDelayedPlaybackState,
} from '../lib/localRadioDelay';
import { interpolatePlaybackSec } from '../lib/lrc';
import { usePwaAccessSync } from '../lib/pwa';
import { activateFocusedElement, findNextSpatialCandidate, getFocusableElements } from '../lib/spatialNav';
import { formatSpotifyOutputBadge, formatSpotifyVideoSyncBadge } from '../lib/spotifyConnect';
import {
  LOCAL_AUDIO_VIDEO_DRIFT_THRESHOLD_SEC,
  LOCAL_AUDIO_VIDEO_SEEK_COOLDOWN_MS,
  SPOTIFY_VIDEO_DRIFT_THRESHOLD_SEC,
  SPOTIFY_VIDEO_SEEK_COOLDOWN_MS,
  buildKioskVideoKey,
  clampVideoSeekSec,
  planMutedVideoSync,
  planSpotifyVideoSync,
  resolveKioskMediaTargets,
} from '../lib/videoSync';
import type {
  AppConfig,
  KioskCommand,
  KioskControl,
  MdnsStatus,
  PlaybackOutput,
  PlaylistSummary,
  QueueEntry,
  SearchResult,
  Track,
} from '../lib/types';
import { useInterpolatedTime } from '../lib/useInterpolatedTime';
import {
  type DownloadInfo,
  mergeAutoDjIntoConfig,
  mergeSmartShuffleIntoConfig,
  resolvePlaybackOutput,
  resolveSmartShuffleEnabled,
  useJukebox,
} from '../lib/useJukebox';
import { createDebugTelemetry, type DebugTelemetryClient } from '../lib/debugTelemetry';
import { useKioskInput } from '../lib/useKioskInput';
import { createStandbyWakeTrigger } from '../lib/kioskStandby';
import {
  type GestureAction,
  type GestureContextMode,
  type GestureSettings,
  loadGestureSettings,
  saveGestureSettings,
} from '../lib/gestureEngine';
import { useWebcamKioskInput } from '../lib/useWebcamKioskInput';
import { useSpotifyVolumeControl } from '../lib/useSpotifyVolume';
import { useTrackLyrics } from '../lib/useTrackLyrics';
import { type QueueListDragProps, useQueueReorder } from '../lib/queueReorder';
import { resolveVisibleQueue, useQueueRetryActions } from '../lib/queueRetry';
import { useClearQueueAction } from '../lib/useClearQueue';
import { resolveGuestModeAfterCommand } from '../lib/kioskGuestMode';
import {
  isAutoplayBlockedError,
  registerPassiveAudioUnlock,
} from '../lib/kioskAutoUnlock';
import { Remote } from './Remote';

type DefaultStageView = 'cover' | 'video' | 'video-lyrics' | 'lyrics';

const STAGE_MODE_KEY = 'jkbox.stageMode';
const VIDEO_OVERLAY_KEY = 'jkbox.videoLyricsOverlay';
const DEFAULT_VIEW_KEY = 'jkbox.defaultStageView';
const REACTIONS_ENABLED_KEY = 'jkbox.reactionsEnabled';

const STAGE_MODES: { id: StageMode; label: string }[] = [
  { id: 'cover', label: 'Capa' },
  { id: 'lyrics', label: 'Letra' },
  { id: 'video', label: 'Clipe' },
];

const DEFAULT_VIEW_OPTIONS: { id: DefaultStageView; label: string }[] = [
  { id: 'cover', label: 'Capa' },
  { id: 'video', label: 'Clipe' },
  { id: 'video-lyrics', label: 'Clipe + Letra' },
  { id: 'lyrics', label: 'Letra' },
];

const MAX_OFFSET_MS = 300_000;
const CINEMA_IDLE_MS = 5000;
const UP_NEXT_WINDOW_SEC = 15;

function readInitialDefaultView(): DefaultStageView {
  const saved = localStorage.getItem(DEFAULT_VIEW_KEY);
  if (saved === 'cover' || saved === 'video' || saved === 'video-lyrics' || saved === 'lyrics') return saved;
  return localStorage.getItem(STAGE_MODE_KEY) === 'lyrics' ? 'lyrics' : 'cover';
}

function readInitialStageMode(defaultView: DefaultStageView): StageMode {
  const saved = localStorage.getItem(STAGE_MODE_KEY);
  if (saved === 'cover' || saved === 'lyrics' || saved === 'video') return saved;
  return defaultView === 'video-lyrics' ? 'video' : defaultView;
}

function readInitialOverlay(defaultView: DefaultStageView): boolean {
  const saved = localStorage.getItem(VIDEO_OVERLAY_KEY);
  if (saved === 'true' || saved === 'false') return saved === 'true';
  return defaultView === 'video-lyrics';
}

function readInitialReactionsEnabled(): boolean {
  return localStorage.getItem(REACTIONS_ENABLED_KEY) !== 'false';
}

function youtubeEmbedUrl(youtubeId: string, startSec: number, autoplay: boolean): string {
  const params = new URLSearchParams({
    autoplay: autoplay ? '1' : '0',
    mute: '1',
    controls: '0',
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
    enablejsapi: '1',
    start: String(Math.max(0, Math.floor(startSec))),
  });
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtubeId)}?${params}`;
}

export function Kiosk() {
  const {
    state,
    playbackOutput: wsPlaybackOutput,
    livePlaybackOutput,
    spotifyFollow: wsSpotifyFollow,
    followPosition,
    autoDj,
    smartShuffle,
    setSmartShuffle,
    kioskSettings: liveKioskSettings,
    standby,
    setStandby,
    debugMode: wsDebugMode,
    position,
    downloads,
    lyricsOffset,
    mdns,
    setMdns,
    network,
    reactions,
    notice,
    youtubeLogin,
    connected,
    send,
    subscribeInput,
    subscribeKioskControl,
  } = useJukebox();
  const [config, setConfig] = useState<AppConfig | null>(null);
  const effectiveDebugMode = wsDebugMode ?? Boolean(config?.debugMode);
  const debugModeRef = useRef(effectiveDebugMode);
  debugModeRef.current = effectiveDebugMode;
  const telemetryRef = useRef<DebugTelemetryClient | null>(null);
  useEffect(() => {
    const telemetry = createDebugTelemetry({
      page: 'kiosk',
      isEnabled: () => debugModeRef.current,
    });
    telemetryRef.current = telemetry;
    return () => {
      telemetryRef.current = null;
      telemetry.destroy();
    };
  }, []);
  const [qrModeOverride, setQrModeOverride] = useState<QrAddressMode | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState({ current: 0, duration: 0 });
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('jkbox.volume') ?? 1));
  const [spotifyVolume, setSpotifyVolume] = useState(80);
  const [defaultView, setDefaultView] = useState<DefaultStageView>(readInitialDefaultView);
  const [stageMode, setStageMode] = useState<StageMode>(() => readInitialStageMode(readInitialDefaultView()));
  const [videoLyricsOverlay, setVideoLyricsOverlay] = useState<boolean>(() =>
    readInitialOverlay(readInitialDefaultView()),
  );
  const [followStageOverride, setFollowStageOverride] = useState<StageMode | null>(null);
  const [followOverlayOverride, setFollowOverlayOverride] = useState<boolean | null>(null);
  const [videoFailedQueueId, setVideoFailedQueueId] = useState<number | null>(null);
  const [embedSrc, setEmbedSrc] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [kioskHostAuthorized, setKioskHostAuthorized] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogViewMode, setCatalogViewMode] = useState<'coverflow' | 'browse'>('coverflow');
  const [coverFlowTracks, setCoverFlowTracks] = useState<SearchResult[]>([]);
  const [coverFlowLoading, setCoverFlowLoading] = useState(false);
  const [guestModeOpen, setGuestModeOpen] = useState(false);
  const [catalogTab, setCatalogTab] = useState<CatalogTab>('categories');
  const [catalogHistory, setCatalogHistory] = useState<CatalogRoute[]>([{ kind: 'root' }]);
  const [catalogFilter, setCatalogFilter] = useState('');
  const [catalogReloadKey, setCatalogReloadKey] = useState(0);
  const [categorySuggestions, setCategorySuggestions] = useState<string[]>([...DEFAULT_CATEGORY_SUGGESTIONS]);
  const [editingTrack, setEditingTrack] = useState<EditableTrack | null>(null);
  const [playlistPickerTrack, setPlaylistPickerTrack] = useState<PlaylistPickerTrack | null>(null);
  const [discoveryContext, setDiscoveryContext] = useState<DiscoveryRequestContext | null>(null);
  const [addingKey, setAddingKey] = useState<string | null>(null);
  const [addingNextKey, setAddingNextKey] = useState<string | null>(null);
  const [smartShuffleBusy, setSmartShuffleBusy] = useState(false);
  const [offsetBusy, setOffsetBusy] = useState(false);
  const [cinemaMode, setCinemaMode] = useState(false);
  const [cinemaIdle, setCinemaIdle] = useState(false);
  const [queueDrawerOpen, setQueueDrawerOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1024px)').matches
      : true,
  );
  const [reactionsEnabled, setReactionsEnabled] = useState<boolean>(readInitialReactionsEnabled);
  const [isFullscreen, setIsFullscreen] = useState(() =>
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false,
  );
  const [dismissedUpNextId, setDismissedUpNextId] = useState<number | null>(null);
  const kioskRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const queueDrawerRef = useRef<HTMLDivElement>(null);
  const hostDialogRef = useRef<HTMLDivElement>(null);
  const catalogDialogRef = useRef<HTMLDivElement>(null);
  const guestRemoteDialogRef = useRef<HTMLDivElement>(null);
  const passiveAudioUnlockCleanupRef = useRef<(() => void) | null>(null);
  const focusedElRef = useRef<HTMLElement | null>(null);
  const dpadActiveRef = useRef(false);
  const wakeCinemaRef = useRef<(() => void) | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const embedIframeRef = useRef<HTMLIFrameElement>(null);
  const lastSent = useRef(0);
  const loadedAudioIdRef = useRef<number | null>(null);
  const loadedVideoKeyRef = useRef<string | null>(null);
  const firstLoad = useRef(true);
  /** Position to restore on `<audio>` initial attach or Spotify->local handoff; applied on `loadedmetadata`. */
  const pendingAudioSeek = useRef<number | null>(null);
  /** Position to seek muted `<video>` when entering Clipe mode mid-track; applied on `loadedmetadata`. */
  const pendingVideoSeek = useRef<number | null>(null);
  const pendingOffsetRef = useRef<number | null>(null);
  const latestEmbedStartSecRef = useRef(0);
  const latestEmbedPlayingRef = useRef(false);
  const latestSpotifyTimeSecRef = useRef(0);
  const latestSpotifyPausedRef = useRef(false);
  const latestLocalTimeSecRef = useRef(0);
  const latestLocalPlayingRef = useRef(false);
  const latestVisualTimeSecRef = useRef(0);
  const latestVisualPausedRef = useRef(true);
  const clockHistoryRef = useRef<PlaybackClockSample<QueueEntry>[]>([]);
  const [clockTickMs, setClockTickMs] = useState(() => performance.now());
  const [videoReadyKey, setVideoReadyKey] = useState<string | null>(null);
  const lastVideoSeekMsRef = useRef(0);
  const lastSpotifyEmbedSeekMsRef = useRef(0);
  const embedSyncRef = useRef<{ queueId: number; lastTimeSec: number; updatedAtMs: number; paused: boolean } | null>(null);
  const wasSpotifyOutputRef = useRef(false);
  const followTrackSessionRef = useRef<{ trackId: string | null; id: number }>({ trackId: null, id: -1 });
  const toast = useToast();
  const { retryingIds, batchRetryBusy, batchClearBusy, retryEntry, retryAllFailed, clearFailed } = useQueueRetryActions(
    toast.show,
  );
  const { clearQueueBusy, clearQueue } = useClearQueueAction(toast.show, toast.dismiss);
  const visibleQueue = resolveVisibleQueue(state.queue, state.nowPlaying);
  const queueReorder = useQueueReorder(visibleQueue, toast.show);
  const listedQueue = queueReorder.orderedQueue;

  const playbackOutput = resolvePlaybackOutput(livePlaybackOutput, config, wsPlaybackOutput);
  const isSpotifyConnect = playbackOutput.type === 'spotify';
  const isSpotifyFollow = playbackOutput.type === 'spotify_follow';
  const isSpotifyOutput = isSpotifyConnect || isSpotifyFollow;
  const activeSpotifyFollow = wsSpotifyFollow ?? config?.spotifyFollow ?? null;
  const followSidebarState =
    activeSpotifyFollow ??
    (isSpotifyFollow
      ? { active: true, deviceName: playbackOutput.deviceName, nowPlaying: null, upNext: [] }
      : null);
  const spotifyBadge = formatSpotifyOutputBadge(playbackOutput);
  const spotifyVideoBadge = formatSpotifyVideoSyncBadge(playbackOutput);
  const followTrack = isSpotifyFollow ? activeSpotifyFollow?.nowPlaying?.track ?? null : null;
  if (followTrack?.id !== followTrackSessionRef.current.trackId) {
    followTrackSessionRef.current = {
      trackId: followTrack?.id ?? null,
      id: followTrackSessionRef.current.id - 1,
    };
  }
  const followSyntheticId = followTrackSessionRef.current.id;
  const followCurrentEntry = useMemo<QueueEntry | undefined>(() => {
    if (!isSpotifyFollow || !activeSpotifyFollow?.nowPlaying) return undefined;
    const track = activeSpotifyFollow.nowPlaying.track;
    return {
      id: followSyntheticId,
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
  }, [isSpotifyFollow, activeSpotifyFollow, followSyntheticId]);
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
  const nowPlaying = state.nowPlaying;
  const current = isSpotifyFollow ? followCurrentEntry : nowPlaying?.item;
  const syncedKioskSettings = liveKioskSettings ?? config?.kioskSettings ?? null;
  const localRadioMode = Boolean(syncedKioskSettings?.localRadioMode);
  const localRadioDelaySec = syncedKioskSettings?.localRadioDelaySec ?? LOCAL_RADIO_DEFAULT_DELAY_SEC;
  const localRadioActive = !isSpotifyOutput && localRadioMode;

  const recordClockSample = useCallback(
    (item: QueueEntry | null, positionSec: number, paused: boolean, atMs = performance.now()) => {
      appendPlaybackClockSample(clockHistoryRef.current, {
        atMs,
        queueId: item?.id ?? null,
        item,
        positionSec,
        paused,
        durationSec: item?.track.durationSec ?? null,
      });
    },
    [],
  );

  const spotifyTimeSec = useInterpolatedTime(
    activePosition,
    Boolean(current) && isSpotifyOutput && !standby,
    connected,
    current?.track.durationSec,
  );
  latestSpotifyTimeSecRef.current = spotifyTimeSec;
  latestSpotifyPausedRef.current = activePosition.paused;
  latestLocalTimeSecRef.current = time.current;
  latestLocalPlayingRef.current = playing;

  const delayedPlayback = useMemo(() => {
    if (!localRadioActive) return null;
    return resolveDelayedPlaybackState(clockHistoryRef.current, clockTickMs, localRadioDelaySec);
  }, [localRadioActive, clockTickMs, localRadioDelaySec]);

  const visualCurrent = isSpotifyFollow
    ? followCurrentEntry
    : localRadioActive
      ? delayedPlayback
        ? (delayedPlayback.item ?? undefined)
        : nowPlaying?.item
      : nowPlaying?.item;
  const visualTimeSec = isSpotifyOutput
    ? spotifyTimeSec
    : localRadioActive
      ? delayedPlayback
        ? delayedPlayback.positionSec
        : Math.max(0, time.current - localRadioDelaySec)
      : time.current;
  const visualPaused = isSpotifyOutput
    ? activePosition.paused
    : localRadioActive
      ? delayedPlayback
        ? delayedPlayback.paused
        : true
      : !playing;
  const visualHoldingStart = localRadioActive && Boolean(delayedPlayback?.holdingStart);

  latestVisualTimeSecRef.current = visualTimeSec;
  latestVisualPausedRef.current = visualPaused;

  const effectivePlaying = isSpotifyOutput ? !activePosition.paused : !visualPaused;
  const effectiveCurrentSec = visualTimeSec;
  latestEmbedStartSecRef.current = isSpotifyOutput
    ? spotifyTimeSec
    : localRadioActive
      ? visualTimeSec
      : (audioRef.current?.currentTime ?? 0);
  latestEmbedPlayingRef.current = isSpotifyOutput
    ? !activePosition.paused
    : localRadioActive
      ? !visualPaused
      : (audioRef.current ? !audioRef.current.paused : playing);
  const videoAvailableInCache =
    config?.videoMode === 'cache' && Boolean(visualCurrent?.track.videoPath) && videoFailedQueueId !== visualCurrent?.id;
  const videoAvailableInEmbed = !isSpotifyFollow && config?.videoMode === 'embed' && Boolean(visualCurrent?.track.youtubeId);
  const hasVideoAvailable = Boolean(visualCurrent) && (videoAvailableInCache || videoAvailableInEmbed);
  const activeStagePreference: StageMode = isSpotifyFollow ? (followStageOverride ?? 'video') : stageMode;
  const activeVideoLyricsOverlay = isSpotifyFollow ? (followOverlayOverride ?? true) : videoLyricsOverlay;
  const effectiveStageMode: StageMode =
    activeStagePreference === 'video' && !hasVideoAvailable
      ? activeVideoLyricsOverlay
        ? 'lyrics'
        : 'cover'
      : activeStagePreference;
  const mediaTargets = resolveKioskMediaTargets({
    isSpotifyOutput,
    hasConfig: Boolean(config),
    queueId: current?.id ?? null,
    trackId: current?.trackId ?? null,
    trackReady: current?.track.status === 'ready',
    // Only Local Radio (#163) drives the video from the delayed timeline; otherwise keep the
    // pre-#163 behaviour byte-for-byte (video follows the playing item and waits for its audio) (#175).
    visualQueueId: localRadioActive ? (visualCurrent?.id ?? null) : undefined,
    visualTrackId: localRadioActive ? (visualCurrent?.trackId ?? null) : undefined,
    videoAvailableInCache,
    effectiveStageMode,
  });

  const getActiveMedia = useCallback((): HTMLAudioElement | null => audioRef.current, []);

  const { lyrics, setLyrics, loading: lyricsLoading, error: lyricsError, reload: reloadLyrics } = useTrackLyrics(
    visualCurrent?.trackId,
    lyricsOffset,
  );

  const refreshConfig = useCallback(
    () =>
      api
        .config()
        .then((next) => {
          setConfig(next);
          if (typeof next.standby === 'boolean') setStandby(next.standby);
        })
        .catch((err) => {
          console.warn('[Kiosk] Falha ao atualizar configuração:', err);
        }),
    [setStandby],
  );
  usePwaAccessSync({
    hasHostAccess: Boolean(config && (!config.hostPinRequired || kioskHostAuthorized)) && !guestModeOpen,
  });
  const handleMdnsUpdated = useCallback(
    (nextMdns: MdnsStatus) => {
      setMdns(nextMdns);
      setQrModeOverride(null);
      setConfig((prev) => (prev ? { ...prev, mdns: nextMdns } : prev));
    },
    [setMdns],
  );

  useEffect(() => {
    refreshConfig();
    const urlPin = takePinFromUrl();
    if (urlPin) setHostPin(urlPin);
    // The Kiosk on the jukebox machine (loopback) or with a valid stored PIN learns the current
    // Host PIN, so the TV keeps full control even when the PIN is auto-generated.
    api
      .hostPinStatus()
      .then((status) => {
        if (status.pin && getHostPin() !== status.pin) setHostPin(status.pin);
        setKioskHostAuthorized(true);
      })
      .catch(() => {
        setKioskHostAuthorized(false);
      });
    const params = new URLSearchParams(window.location.search);
    const spotify = params.get('spotify');
    if (spotify) {
      toast.show(
        spotify === 'connected' ? 'Spotify conectado! Playlist compartilhada pronta.' : `Spotify: ${params.get('message') ?? 'erro'}`,
        spotify !== 'connected',
      );
      window.history.replaceState(null, '', '/');
    }
  }, [refreshConfig, toast.show]);

  useEffect(() => {
    setConfig((prev) => mergeAutoDjIntoConfig(prev, autoDj));
  }, [autoDj]);

  useEffect(() => {
    setConfig((prev) => mergeSmartShuffleIntoConfig(prev, smartShuffle));
  }, [smartShuffle]);

  useEffect(() => {
    if (notice) toast.show(notice.message, notice.error);
  }, [notice, toast.show]);

  useEffect(() => {
    setVideoFailedQueueId(null);
  }, [current?.id]);

  const clearMediaElement = useCallback((el: HTMLMediaElement | null) => {
    if (!el || !el.getAttribute('src')) return;
    el.pause();
    el.removeAttribute('src');
    el.load();
  }, []);

  const isSpotifyOutputRef = useRef(isSpotifyOutput);
  isSpotifyOutputRef.current = isSpotifyOutput;

  const clearPassiveAudioUnlock = useCallback(() => {
    if (passiveAudioUnlockCleanupRef.current) {
      passiveAudioUnlockCleanupRef.current();
      passiveAudioUnlockCleanupRef.current = null;
    }
  }, []);

  useEffect(() => clearPassiveAudioUnlock, [clearPassiveAudioUnlock]);

  const playLocalAudio = useCallback((media: HTMLMediaElement | null) => {
    if (!media) return;
    const playPromise = media.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise
        .then(() => {
          clearPassiveAudioUnlock();
        })
        .catch((err: unknown) => {
          if (media.paused) setPlaying(false);
          if (
            isAutoplayBlockedError(err) &&
            !passiveAudioUnlockCleanupRef.current &&
            !isSpotifyOutputRef.current &&
            Boolean(media.getAttribute('src'))
          ) {
            passiveAudioUnlockCleanupRef.current = registerPassiveAudioUnlock(() => {
              passiveAudioUnlockCleanupRef.current = null;
              if (isSpotifyOutputRef.current) return;
              const activeAudio = audioRef.current;
              if (activeAudio && activeAudio.getAttribute('src') && activeAudio.paused) {
                playLocalAudio(activeAudio);
              }
            });
          }
        });
    }
  }, [clearPassiveAudioUnlock]);

  // Authoritative local sound master: `<audio>` (`/api/tracks/:id/stream`) ALWAYS drives audio,
  // timeline, and `ended` events in local output mode, completely unaffected by `videoPath`
  // background downloads or stage switches (`Capa` / `Letra` / `Clipe`).
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (isSpotifyOutput) {
      clearPassiveAudioUnlock();
      wasSpotifyOutputRef.current = true;
      audio.muted = true;
      clearMediaElement(audio);
      loadedAudioIdRef.current = null;
      pendingAudioSeek.current = null;
      setPlaying(false);
      return;
    }

    audio.muted = localRadioActive;

    if (mediaTargets.audioQueueId === null || !mediaTargets.audioTrackId) {
      clearPassiveAudioUnlock();
      if (loadedAudioIdRef.current !== null || audio.getAttribute('src')) {
        clearMediaElement(audio);
        loadedAudioIdRef.current = null;
        pendingAudioSeek.current = null;
        setPlaying(false);
        if (!current) setTime({ current: 0, duration: 0 });
      }
      return;
    }

    const prevWasSpotify = wasSpotifyOutputRef.current;
    wasSpotifyOutputRef.current = false;

    if (loadedAudioIdRef.current === mediaTargets.audioQueueId) {
      if (prevWasSpotify) {
        audio.volume = volume;
        if (audio.paused) {
          playLocalAudio(audio);
        }
      }
      return;
    }

    pendingAudioSeek.current =
      (firstLoad.current || prevWasSpotify || loadedAudioIdRef.current === null) &&
      nowPlaying &&
      nowPlaying.positionSec > 0
        ? nowPlaying.positionSec
        : null;
    firstLoad.current = false;
    loadedAudioIdRef.current = mediaTargets.audioQueueId;
    audio.volume = volume;
    audio.src = api.streamUrl(mediaTargets.audioTrackId);
    playLocalAudio(audio);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaTargets.audioQueueId, mediaTargets.audioTrackId, isSpotifyOutput, !current, clearMediaElement, clearPassiveAudioUnlock, playLocalAudio]);

  useEffect(() => {
    if (audioRef.current && !isSpotifyOutput) {
      audioRef.current.muted = localRadioActive;
    }
  }, [localRadioActive, isSpotifyOutput]);

  // Reset failed-video and decoded-frame markers when the visual clip changes (#151, #163).
  useEffect(() => {
    setVideoFailedQueueId(null);
    setVideoReadyKey(null);
  }, [visualCurrent?.id, visualCurrent?.track.youtubeId]);

  // Muted `<video>` visual layer: cached `.video.mp4` is video-only DASH (`bestvideo`), so `<video>`
  // always stays muted and attaches only while `Clipe` stage is active (both local and Spotify Connect).
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    video.defaultMuted = true;

    const videoKey = buildKioskVideoKey(mediaTargets.videoQueueId, mediaTargets.videoTrackId, visualCurrent?.track.youtubeId);
    if (videoKey === null || !mediaTargets.videoTrackId) {
      clearMediaElement(video);
      loadedVideoKeyRef.current = null;
      pendingVideoSeek.current = null;
      return;
    }

    if (loadedVideoKeyRef.current === videoKey) {
      return;
    }

    const audio = audioRef.current;
    const initialTargetSec = isSpotifyOutput
      ? latestSpotifyTimeSecRef.current
      : localRadioActive
        ? latestVisualTimeSecRef.current
        : audio && audio.readyState >= 1
          ? audio.currentTime
          : latestLocalTimeSecRef.current;
    const initialPaused = isSpotifyOutput
      ? latestSpotifyPausedRef.current
      : localRadioActive
        ? latestVisualPausedRef.current
        : audio
          ? audio.paused
          : !latestLocalPlayingRef.current;

    loadedVideoKeyRef.current = videoKey;
    pendingVideoSeek.current = initialTargetSec > 0 ? initialTargetSec : null;
    lastVideoSeekMsRef.current = 0;
    video.muted = true;
    video.defaultMuted = true;
    video.src = api.videoUrl(mediaTargets.videoTrackId, visualCurrent?.track.youtubeId);
    if (!initialPaused && !standby) {
      video.play().catch((err) => {
        // Muted autoplay or rapid stage-switch abort is retried on the next sync tick.
        void err;
      });
    }
  }, [mediaTargets.videoQueueId, mediaTargets.videoTrackId, visualCurrent?.track.youtubeId, isSpotifyOutput, localRadioActive, clearMediaElement, standby]);

  useEffect(() => {
    setFollowStageOverride(null);
    setFollowOverlayOverride(null);
  }, [isSpotifyFollow]);

  // Continuously sync muted `<video>` play/pause & drift against `<audio>` (local), delayed clock (local radio), or Spotify Connect.
  useEffect(() => {
    const video = videoRef.current;
    if (mediaTargets.videoQueueId === null || !visualCurrent || !video) {
      return;
    }
    if (standby) {
      if (!video.paused) video.pause();
      return;
    }
    video.muted = true;
    video.defaultMuted = true;

    const audio = audioRef.current;
    const targetTimeSec = isSpotifyOutput
      ? spotifyTimeSec
      : localRadioActive
        ? visualTimeSec
        : audio && audio.readyState >= 1
          ? audio.currentTime
          : time.current;
    const targetPaused = isSpotifyOutput
      ? activePosition.paused
      : localRadioActive
        ? visualPaused
        : audio
          ? audio.paused
          : !playing;
    const nowMs = performance.now();

    const plan = planMutedVideoSync({
      readyState: video.readyState,
      seeking: video.seeking,
      ended: video.ended,
      currentTime: video.currentTime,
      duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : visualCurrent.track.durationSec,
      mediaPaused: video.paused,
      targetTimeSec,
      targetPaused,
      driftThresholdSec: isSpotifyOutput ? SPOTIFY_VIDEO_DRIFT_THRESHOLD_SEC : LOCAL_AUDIO_VIDEO_DRIFT_THRESHOLD_SEC,
      seekCooldownMs: isSpotifyOutput ? SPOTIFY_VIDEO_SEEK_COOLDOWN_MS : LOCAL_AUDIO_VIDEO_SEEK_COOLDOWN_MS,
      nowMs,
      lastSeekAtMs: lastVideoSeekMsRef.current,
    });
    if (plan.deferSeekSec !== null) {
      pendingVideoSeek.current = plan.deferSeekSec;
    }
    if (plan.seekSec !== null) {
      video.currentTime = plan.seekSec;
      lastVideoSeekMsRef.current = nowMs;
    }
    if (plan.pause) {
      video.pause();
    } else if (plan.play) {
      video.play().catch((err) => {
        // Muted video playback rejection/abort is non-fatal while <audio> drives sound.
        void err;
      });
    }
  }, [
    mediaTargets.videoQueueId,
    isSpotifyOutput,
    localRadioActive,
    visualCurrent?.id,
    visualCurrent?.track.durationSec,
    spotifyTimeSec,
    activePosition.paused,
    visualTimeSec,
    visualPaused,
    time.current,
    playing,
    standby,
  ]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
    localStorage.setItem('jkbox.volume', String(volume));
  }, [volume]);

  useEffect(() => {
    localStorage.setItem(STAGE_MODE_KEY, stageMode);
  }, [stageMode]);

  useEffect(() => {
    if (!catalogOpen) return;
    const controller = new AbortController();
    setCoverFlowLoading(true);
    api
      .library('', controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setCoverFlowTracks(res.results);
        }
      })
      .catch(() => {
        // Silent fallback: Cover Flow shows empty state or CatalogBrowser handles tabs.
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setCoverFlowLoading(false);
        }
      });
    return () => controller.abort();
  }, [catalogOpen, catalogReloadKey]);

  useEffect(() => {
    localStorage.setItem(VIDEO_OVERLAY_KEY, String(videoLyricsOverlay));
  }, [videoLyricsOverlay]);

  useEffect(() => {
    localStorage.setItem(DEFAULT_VIEW_KEY, defaultView);
  }, [defaultView]);

  useEffect(() => {
    localStorage.setItem(REACTIONS_ENABLED_KEY, String(reactionsEnabled));
  }, [reactionsEnabled]);

  useEffect(() => {
    pendingOffsetRef.current = null;
  }, [visualCurrent?.trackId]);

  // Manage YouTube embed URL only when entering/leaving Clipe mode in embed mode (never on time ticks).
  useEffect(() => {
    if (!standby && effectiveStageMode === 'video' && !videoAvailableInCache && videoAvailableInEmbed && visualCurrent?.track.youtubeId) {
      const startSec = latestEmbedStartSecRef.current;
      const shouldPlay = latestEmbedPlayingRef.current;
      embedSyncRef.current = {
        queueId: visualCurrent.id,
        lastTimeSec: startSec,
        updatedAtMs: performance.now(),
        paused: !shouldPlay,
      };
      lastSpotifyEmbedSeekMsRef.current = 0;
      setEmbedSrc(youtubeEmbedUrl(visualCurrent.track.youtubeId, startSec, shouldPlay));
    } else {
      embedSyncRef.current = null;
      setEmbedSrc(null);
    }
  }, [standby, effectiveStageMode, videoAvailableInCache, videoAvailableInEmbed, visualCurrent?.id, visualCurrent?.track.youtubeId, isSpotifyOutput]);

  // Listen to YouTube embed postMessage time reports when active so drift sync stays accurate.
  useEffect(() => {
    if (!embedSrc || !visualCurrent) return;
    const queueId = visualCurrent.id;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== 'https://www.youtube-nocookie.com' && event.origin !== 'https://www.youtube.com') {
        return;
      }
      if (typeof event.data !== 'string') return;
      let payload: { event?: string; info?: { currentTime?: unknown; playerState?: unknown } };
      try {
        payload = JSON.parse(event.data) as typeof payload;
      } catch {
        return;
      }
      if (payload.event !== 'infoDelivery' || !payload.info) return;
      const reportedTime = payload.info.currentTime;
      const playerState = payload.info.playerState;
      const prev = embedSyncRef.current;
      embedSyncRef.current = {
        queueId,
        lastTimeSec: typeof reportedTime === 'number' && Number.isFinite(reportedTime) ? reportedTime : (prev?.lastTimeSec ?? 0),
        updatedAtMs: performance.now(),
        paused: typeof playerState === 'number' ? playerState === 2 : (prev?.paused ?? false),
      };
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [embedSrc, visualCurrent?.id]);

  // Keep muted embed iframe play/pause (and Spotify Connect / local radio drift) synced with authoritative playback.
  useEffect(() => {
    if (!embedSrc || !embedIframeRef.current?.contentWindow) return;
    const win = embedIframeRef.current.contentWindow;
    const func = effectivePlaying ? 'playVideo' : 'pauseVideo';
    win.postMessage(JSON.stringify({ event: 'command', func, args: [] }), '*');
    if (embedSyncRef.current && visualCurrent && embedSyncRef.current.queueId === visualCurrent.id) {
      const nowMs = performance.now();
      const elapsedMs = embedSyncRef.current.paused ? 0 : Math.max(0, nowMs - embedSyncRef.current.updatedAtMs);
      embedSyncRef.current = {
        queueId: visualCurrent.id,
        lastTimeSec: interpolatePlaybackSec(embedSyncRef.current.lastTimeSec, elapsedMs, embedSyncRef.current.paused, visualCurrent.track.durationSec),
        updatedAtMs: nowMs,
        paused: !effectivePlaying,
      };
    }
  }, [effectivePlaying, embedSrc, visualCurrent?.id, visualCurrent?.track.durationSec]);

  useEffect(() => {
    const syncState = embedSyncRef.current;
    if (
      (!isSpotifyConnect && !localRadioActive) ||
      effectiveStageMode !== 'video' ||
      videoAvailableInCache ||
      !embedSrc ||
      !visualCurrent ||
      !embedIframeRef.current?.contentWindow ||
      !syncState ||
      syncState.queueId !== visualCurrent.id
    ) {
      return;
    }
    const nowMs = performance.now();
    const elapsedMs = syncState.paused ? 0 : Math.max(0, nowMs - syncState.updatedAtMs);
    const estimatedEmbedSec = interpolatePlaybackSec(
      syncState.lastTimeSec,
      elapsedMs,
      syncState.paused,
      visualCurrent.track.durationSec,
    );
    const plan = planSpotifyVideoSync({
      readyState: 1,
      currentTime: estimatedEmbedSec,
      duration: visualCurrent.track.durationSec,
      mediaPaused: syncState.paused,
      targetTimeSec: effectiveCurrentSec,
      targetPaused: !effectivePlaying,
      nowMs,
      lastSeekAtMs: lastSpotifyEmbedSeekMsRef.current,
    });
    if (plan.seekSec !== null) {
      embedIframeRef.current.contentWindow.postMessage(
        JSON.stringify({ event: 'command', func: 'seekTo', args: [plan.seekSec, true] }),
        '*',
      );
      lastSpotifyEmbedSeekMsRef.current = nowMs;
      embedSyncRef.current = {
        queueId: visualCurrent.id,
        lastTimeSec: plan.seekSec,
        updatedAtMs: nowMs,
        paused: !effectivePlaying,
      };
    }
  }, [isSpotifyConnect, localRadioActive, effectiveStageMode, videoAvailableInCache, embedSrc, visualCurrent?.id, visualCurrent?.track.durationSec, effectiveCurrentSec, effectivePlaying]);

  useEffect(() => {
    if (isSpotifyOutput) return;
    const media = getActiveMedia();
    const pos = current ? (media && media.readyState >= 1 ? media.currentTime : nowPlaying?.positionSec ?? 0) : 0;
    const paused = current ? (media ? media.paused : nowPlaying?.paused ?? !playing) : true;
    const nowMs = performance.now();
    recordClockSample(current ?? null, pos, paused, nowMs);
    setClockTickMs(nowMs);
  }, [isSpotifyOutput, current?.id, recordClockSample]);

  useEffect(() => {
    if (isSpotifyOutput || (!playing && !localRadioActive)) return;
    const id = window.setInterval(() => {
      const media = getActiveMedia();
      const nowMs = performance.now();
      if (media && !media.paused) {
        setTime((prev) => ({
          current: media.currentTime,
          duration: Number.isFinite(media.duration) && media.duration > 0 ? media.duration : prev.duration,
        }));
        recordClockSample(current ?? null, media.currentTime, false, nowMs);
      } else {
        const pos = current && media && media.readyState >= 1 ? media.currentTime : 0;
        recordClockSample(current ?? null, pos, true, nowMs);
      }
      if (localRadioActive) {
        setClockTickMs(nowMs);
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [isSpotifyOutput, playing, localRadioActive, getActiveMedia, current, recordClockSample]);

  const reportProgress = (force = false, mediaOverride?: HTMLMediaElement | null) => {
    if (isSpotifyOutput) return;
    const media = mediaOverride ?? getActiveMedia();
    if (!media || !current) return;
    const now = Date.now();
    if (!force && now - lastSent.current < 1000) return;
    lastSent.current = now;
    send({ type: 'progress', queueId: current.id, positionSec: media.currentTime, paused: media.paused });
  };

  const togglePlay = () => {
    if (!current || isSpotifyFollow) return;
    if (isSpotifyConnect) {
      void run(effectivePlaying ? api.spotifyPause : api.spotifyResume);
      return;
    }
    const media = getActiveMedia();
    if (!media) return;
    if (media.paused) playLocalAudio(media);
    else {
      clearPassiveAudioUnlock();
      media.pause();
    }
  };
  const togglePlayRef = useRef(togglePlay);
  togglePlayRef.current = togglePlay;

  const selectActiveStageMode = useCallback(
    (next: StageMode) => {
      if (isSpotifyFollow) setFollowStageOverride(next);
      else setStageMode(next);
    },
    [isSpotifyFollow],
  );
  const toggleActiveVideoLyricsOverlay = useCallback(() => {
    if (isSpotifyFollow) setFollowOverlayOverride((v) => !(v ?? true));
    else setVideoLyricsOverlay((v) => !v);
  }, [isSpotifyFollow]);
  const setActiveVideoLyricsOverlay = useCallback(
    (value: boolean) => {
      if (isSpotifyFollow) setFollowOverlayOverride(value);
      else setVideoLyricsOverlay(value);
    },
    [isSpotifyFollow],
  );

  const kioskControlRef = useRef<(control: KioskControl) => void>(() => {});
  kioskControlRef.current = (control: KioskControl) => {
    switch (control.action) {
      case 'play':
      case 'pause':
      case 'toggle': {
        if (!current || isSpotifyFollow) return;
        const wantPlay = control.action === 'toggle' ? !effectivePlaying : control.action === 'play';
        if (isSpotifyConnect) {
          if (wantPlay !== effectivePlaying) void run(wantPlay ? api.spotifyResume : api.spotifyPause);
          return;
        }
        const media = getActiveMedia();
        if (!media) return;
        if (wantPlay) playLocalAudio(media);
        else {
          clearPassiveAudioUnlock();
          media.pause();
        }
        return;
      }
      case 'volume':
        if (isSpotifyFollow) return;
        if (isSpotifyConnect) applyStageSpotifyVolume(control.value, true);
        else setVolume(Math.round(control.value) / 100);
        return;
      case 'stage':
        if (control.value === 'cinema') {
          setCinemaMode(true);
        } else {
          setCinemaMode(false);
          selectActiveStageMode(control.value);
        }
        return;
      case 'reactions':
        setReactionsEnabled(control.value);
        return;
      case 'videoLyricsOverlay':
        setActiveVideoLyricsOverlay(control.value);
        return;
    }
  };
  useEffect(() => subscribeKioskControl((control) => kioskControlRef.current(control)), [subscribeKioskControl]);

  const initialLocalDefaultViewRef = useRef(defaultView);
  const lastSyncedDefaultViewRef = useRef<DefaultStageView | null>(null);
  useEffect(() => {
    if (!syncedKioskSettings) return;
    if (lastSyncedDefaultViewRef.current !== syncedKioskSettings.defaultStageView) {
      const prevSynced = lastSyncedDefaultViewRef.current;
      lastSyncedDefaultViewRef.current = syncedKioskSettings.defaultStageView;
      setDefaultView(syncedKioskSettings.defaultStageView);
      if (prevSynced !== null || syncedKioskSettings.defaultStageView !== initialLocalDefaultViewRef.current) {
        setStageMode(
          syncedKioskSettings.defaultStageView === 'video-lyrics' ? 'video' : syncedKioskSettings.defaultStageView,
        );
      }
    }
    setVideoLyricsOverlay(syncedKioskSettings.videoLyricsOverlay);
    setReactionsEnabled(syncedKioskSettings.reactionsEnabled);
    setQrModeOverride(syncedKioskSettings.qrAddressMode);
    setGestureSettings((prev) => saveGestureSettings({ ...prev, ...syncedKioskSettings.gesture }));
  }, [syncedKioskSettings]);

  const handleStageVolumeError = useCallback(
    (info: { message: string }) => toast.show(info.message, true),
    [toast.show],
  );
  const applyStageSpotifyVolume = useSpotifyVolumeControl(setSpotifyVolume, handleStageVolumeError);

  const persistKioskSettings = useCallback((patch: Parameters<typeof api.updateKioskSettings>[0]) => {
    void api.updateKioskSettings(patch).catch((err) => {
      console.warn('[kiosk] falha ao sincronizar configuracao do Kiosk:', err);
    });
  }, []);

  const handleDefaultViewChange = (next: DefaultStageView) => {
    setDefaultView(next);
    setStageMode(next === 'video-lyrics' ? 'video' : next);
    setVideoLyricsOverlay(next === 'video-lyrics');
    persistKioskSettings({ defaultStageView: next, videoLyricsOverlay: next === 'video-lyrics' });
  };

  const run: RunFn = async (action, ok) => {
    try {
      const result = await action();
      const text = typeof ok === 'function' ? ok(result) : ok;
      if (text) toast.show(text);
    } catch (err) {
      toast.show((err as Error).message, true);
    }
  };

  const remove = (entry: QueueEntry) => run(() => api.remove(entry.id));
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
      toast.show((err as Error).message, true);
    } finally {
      setSmartShuffleBusy(false);
    }
  };

  const persistLyricsOffset = async (nextOffset: number) => {
    if (!lyrics) return;
    // Save the offset on the track whose lyrics are ON SCREEN. With Local Radio (#163) that is the
    // delayed track, which can differ from the one the (muted) audio clock is playing (#175).
    const targetTrackId = lyrics.trackId;
    const clamped = Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, Math.round(nextOffset)));
    const previous = lyrics.offsetMs;
    pendingOffsetRef.current = clamped;
    setLyrics((prev) => (prev && prev.trackId === targetTrackId ? { ...prev, offsetMs: clamped } : prev));
    setOffsetBusy(true);
    try {
      const updated = await api.updateLyricsOffset(targetTrackId, clamped);
      if (pendingOffsetRef.current === clamped) pendingOffsetRef.current = null;
      setLyrics((prev) => (prev && prev.trackId === updated.trackId ? updated : prev));
    } catch (err) {
      pendingOffsetRef.current = null;
      setLyrics((prev) => (prev && prev.trackId === targetTrackId ? { ...prev, offsetMs: previous } : prev));
      toast.show((err as Error).message, true);
    } finally {
      setOffsetBusy(false);
    }
  };

  const adjustLyricsOffset = (deltaMs: number) => {
    if (!lyrics) return;
    const base = pendingOffsetRef.current ?? lyrics.offsetMs;
    void persistLyricsOffset(base + deltaMs);
  };

  const resetLyricsOffset = () => {
    if (!lyrics || lyrics.offsetMs === 0) return;
    void persistLyricsOffset(0);
  };

  const liveMdns = mdns ?? config?.mdns ?? null;
  const effectiveConfig: AppConfig | null = config
    ? {
        ...config,
        mdns: liveMdns,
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
    effectiveConfig ?? network,
    liveMdns,
    window.location.origin,
    qrModeOverride,
  );
  const url = accessTargets.qrUrl;
  const publicUrlWarning = network?.publicUrlWarning ?? config?.publicUrlWarning ?? null;
  const handleSelectQrMode = useCallback(
    (mode: QrAddressMode) => {
      setQrModeOverride(mode);
      persistKioskSettings({ qrAddressMode: mode });
    },
    [persistKioskSettings],
  );
  const handleToggleQrMode = useCallback(() => {
    setQrModeOverride((prev) => {
      const currentMode = prev ?? (accessTargets.activeMode === 'mdns' ? 'mdns' : 'ip');
      const nextMode: QrAddressMode = currentMode === 'mdns' ? 'ip' : 'mdns';
      persistKioskSettings({ qrAddressMode: nextMode });
      return nextMode;
    });
  }, [accessTargets.activeMode, persistKioskSettings]);
  const effectiveDuration = isSpotifyOutput
    ? visualCurrent?.track.durationSec || 0
    : localRadioActive
      ? visualCurrent?.track.durationSec || time.duration || 0
      : time.duration || visualCurrent?.track.durationSec || 0;
  const progressPct = effectiveDuration > 0 ? Math.min(100, (effectiveCurrentSec / effectiveDuration) * 100) : 0;
  const remainingSec = effectiveDuration > 0 ? Math.max(0, effectiveDuration - effectiveCurrentSec) : Number.POSITIVE_INFINITY;
  const queueRemainingSec = current ? (effectiveDuration > 0 ? Math.max(0, effectiveDuration - effectiveCurrentSec) : null) : 0;
  const followNextTrack = isSpotifyFollow ? activeSpotifyFollow?.upNext[0] ?? null : null;
  const nextUp: QueueEntry | null = isSpotifyFollow
    ? followNextTrack
      ? {
          id: -999999,
          trackId: followNextTrack.id,
          requesterId: 'spotify-follow',
          requesterName: followNextTrack.videoPath ? 'Spotify · Vídeo pronto' : 'Spotify · Preparando vídeo',
          addedAt: 0,
          status: 'queued',
          votes: 0,
          voters: [],
          pinnedByHost: false,
          boostChance: 0,
          track: followNextTrack,
        }
      : null
    : localRadioActive && visualCurrent && current && visualCurrent.id !== current.id
      ? current
      : (isSpotifyConnect
          ? state.queue[0]
          : state.queue.find((entry) => entry.track.status === 'ready') ?? state.queue[0]) ?? null;
  const showUpNextBanner = Boolean(
    visualCurrent && nextUp && effectiveDuration > 0 && remainingSec <= UP_NEXT_WINDOW_SEC && dismissedUpNextId !== visualCurrent.id,
  );
  const {
    isDesktopImmersive,
    sidebarCollapsed,
    autoHideActive,
    controlsHidden,
  } = computeStageLayoutFlags({
    isDesktop,
    cinemaMode,
    stageMode: effectiveStageMode,
    hasTrack: Boolean(current),
    hasModalOpen: Boolean(
      settingsOpen || catalogOpen || guestModeOpen || queueDrawerOpen || editingTrack || playlistPickerTrack || discoveryContext,
    ),
    unlocked: true,
    idle: cinemaIdle,
  });

  const enqueueFromCatalog = async (result: SearchResult) => {
    const key = `${result.source}:${result.sourceId}`;
    setAddingKey(key);
    try {
      const outcome = await api.enqueue(result);
      toast.show(
        outcome.duplicate
          ? 'Essa já está na fila — voto registrado'
          : outcome.cached
            ? 'Adicionada à fila'
            : 'Adicionada! Baixando em segundo plano…',
      );
    } catch (err) {
      toast.show((err as Error).message, true);
    } finally {
      setAddingKey(null);
    }
  };

  const playNextFromCatalog = async (result: SearchResult) => {
    const key = `${result.source}:${result.sourceId}`;
    setAddingNextKey(key);
    try {
      const outcome = await api.enqueue(result, { playNext: true });
      toast.show(
        outcome.duplicate
          ? 'Movida para tocar a seguir'
          : outcome.cached
            ? 'Marcada para tocar a seguir'
            : 'Marcada para tocar a seguir! Baixando em segundo plano…',
      );
    } catch (err) {
      toast.show((err as Error).message, true);
    } finally {
      setAddingNextKey(null);
    }
  };

  const enqueuePlaylistFromCatalog = async (playlist: PlaylistSummary, shuffle: boolean) => {
    try {
      const outcome = await api.enqueuePlaylist(playlist.id, { shuffle });
      if (outcome.total === 0) {
        toast.show(`A playlist "${playlist.name}" está vazia`, true);
        return;
      }
      toast.show(
        outcome.enqueued > 0
          ? `${outcome.enqueued} música${outcome.enqueued === 1 ? '' : 's'} de "${playlist.name}" adicionada${outcome.enqueued === 1 ? '' : 's'}${shuffle ? ' (embaralhadas)' : ''}`
          : `As faixas de "${playlist.name}" já estavam na fila`,
      );
    } catch (err) {
      toast.show((err as Error).message, true);
    }
  };

  const enqueueAlbumFromCatalog = async (items: SearchResult[], albumName: string) => {
    try {
      let addedCount = 0;
      for (const item of items) {
        const outcome = await api.enqueue(item);
        if (!outcome.duplicate) addedCount += 1;
      }
      toast.show(
        addedCount > 0
          ? `${addedCount} música${addedCount === 1 ? '' : 's'} de "${albumName}" adicionada${addedCount === 1 ? '' : 's'} à fila`
          : `As faixas de "${albumName}" já estavam na fila`,
      );
    } catch (err) {
      toast.show((err as Error).message, true);
    }
  };

  const openDiscoverFromCatalog = useCallback((req: DiscoverSimilarRequest) => {
    setDiscoveryContext(buildDiscoveryContext(req));
  }, []);

  const activeScope = discoveryContext
    ? 'discovery'
    : playlistPickerTrack
      ? 'playlist-picker'
      : editingTrack
        ? 'metadata'
        : guestModeOpen
          ? 'guest-remote'
          : catalogOpen
            ? 'catalog'
            : settingsOpen
              ? 'host'
              : queueDrawerOpen
                ? 'queue-drawer'
                : 'main';

  const getActiveScopeElements = useCallback((): HTMLElement[] => {
    if (activeScope === 'discovery') {
      return getFocusableElements(document.querySelector('[data-kiosk-scope="discovery"]'));
    }
    if (activeScope === 'playlist-picker') {
      return getFocusableElements(document.querySelector('[data-kiosk-scope="playlist-picker"]'));
    }
    if (activeScope === 'metadata') {
      return getFocusableElements(document.querySelector('[data-kiosk-scope="metadata"]'));
    }
    if (activeScope === 'guest-remote') {
      return getFocusableElements(guestRemoteDialogRef.current);
    }
    if (activeScope === 'catalog') {
      return getFocusableElements(catalogDialogRef.current);
    }
    if (activeScope === 'host') {
      return getFocusableElements(hostDialogRef.current);
    }
    if (activeScope === 'queue-drawer') {
      return getFocusableElements(queueDrawerRef.current);
    }
    return [...getFocusableElements(mainRef.current), ...getFocusableElements(asideRef.current)];
  }, [activeScope]);

  const setKioskFocus = useCallback((el: HTMLElement | null) => {
    const prev = focusedElRef.current;
    if (prev && prev !== el) {
      prev.removeAttribute('data-kiosk-focused');
    }
    focusedElRef.current = el;
    if (el && dpadActiveRef.current) {
      el.setAttribute('data-kiosk-focused', 'true');
      el.focus({ preventScroll: true });
      el.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
  }, []);

  const focusDefaultInScope = useCallback(() => {
    const candidates = getActiveScopeElements();
    if (candidates.length === 0) {
      setKioskFocus(null);
      return null;
    }
    const preferred = candidates.find((c) => c.dataset.kioskDefault === 'true') ?? candidates[0];
    setKioskFocus(preferred);
    return preferred;
  }, [getActiveScopeElements, setKioskFocus]);

  useEffect(() => {
    const clearDpadOnPointer = () => {
      dpadActiveRef.current = false;
      if (focusedElRef.current) {
        focusedElRef.current.removeAttribute('data-kiosk-focused');
      }
    };
    window.addEventListener('pointerdown', clearDpadOnPointer, { passive: true });
    return () => window.removeEventListener('pointerdown', clearDpadOnPointer);
  }, []);

  useEffect(() => {
    if (!dpadActiveRef.current) return;
    const raf = window.requestAnimationFrame(() => {
      const candidates = getActiveScopeElements();
      if (!focusedElRef.current || !focusedElRef.current.isConnected || !candidates.includes(focusedElRef.current)) {
        focusDefaultInScope();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeScope, catalogHistory, catalogTab, current?.id, cinemaMode, queueDrawerOpen, effectiveStageMode, sidebarCollapsed, getActiveScopeElements, focusDefaultInScope]);

  useEffect(() => {
    const root = kioskRef.current;
    if (!root || typeof MutationObserver === 'undefined') return;
    const isUnavailableFocusTarget = (el: HTMLElement | null): boolean =>
      Boolean(el && (!el.isConnected || ('disabled' in el && Boolean((el as HTMLButtonElement).disabled))));
    let scheduled = false;
    const observer = new MutationObserver(() => {
      if (!dpadActiveRef.current || scheduled) return;
      if (isUnavailableFocusTarget(focusedElRef.current)) {
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (!dpadActiveRef.current) return;
          if (isUnavailableFocusTarget(focusedElRef.current)) {
            focusDefaultInScope();
          }
        });
      }
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled'],
    });
    return () => observer.disconnect();
  }, [focusDefaultInScope]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    setIsDesktop(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!sidebarCollapsed && queueDrawerOpen) {
      setQueueDrawerOpen(false);
    }
  }, [sidebarCollapsed, queueDrawerOpen]);

  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!autoHideActive) {
      setCinemaIdle(false);
      wakeCinemaRef.current = null;
      return;
    }
    setCinemaIdle(false);
    let timer = window.setTimeout(() => setCinemaIdle(true), CINEMA_IDLE_MS);
    const resetIdle = () => {
      setCinemaIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setCinemaIdle(true), CINEMA_IDLE_MS);
    };
    wakeCinemaRef.current = resetIdle;
    window.addEventListener('mousemove', resetIdle);
    window.addEventListener('mousedown', resetIdle);
    window.addEventListener('touchstart', resetIdle, { passive: true });
    window.addEventListener('keydown', resetIdle);
    return () => {
      wakeCinemaRef.current = null;
      window.clearTimeout(timer);
      window.removeEventListener('mousemove', resetIdle);
      window.removeEventListener('mousedown', resetIdle);
      window.removeEventListener('touchstart', resetIdle);
      window.removeEventListener('keydown', resetIdle);
    };
  }, [autoHideActive, effectiveStageMode, current?.id]);

  const standbyRef = useRef(standby);
  standbyRef.current = standby;
  const standbyEnteredAtRef = useRef(0);

  useEffect(() => {
    if (standby) {
      standbyEnteredAtRef.current = Date.now();
    }
  }, [standby]);

  const wakeFromStandbyViaApi = useMemo(
    () =>
      createStandbyWakeTrigger({
        isStandby: () => standbyRef.current,
        wakeApi: () => api.kioskStandby(false),
        onWakeResolved: setStandby,
      }),
    [setStandby],
  );

  useEffect(() => {
    if (!standby) return;
    const onWakeEvent = () => wakeFromStandbyViaApi();
    const onMouseMove = () => {
      if (Date.now() - standbyEnteredAtRef.current > 1000) {
        wakeFromStandbyViaApi();
      }
    };
    window.addEventListener('keydown', onWakeEvent);
    window.addEventListener('pointerdown', onWakeEvent, { passive: true });
    window.addEventListener('touchstart', onWakeEvent, { passive: true });
    window.addEventListener('mousemove', onMouseMove, { passive: true });
    return () => {
      window.removeEventListener('keydown', onWakeEvent);
      window.removeEventListener('pointerdown', onWakeEvent);
      window.removeEventListener('touchstart', onWakeEvent);
      window.removeEventListener('mousemove', onMouseMove);
    };
  }, [standby, wakeFromStandbyViaApi]);

  const handleKioskCommand = useCallback(
    (command: KioskCommand) => {
      if (standbyRef.current) {
        wakeFromStandbyViaApi();
        return;
      }
      wakeCinemaRef.current?.();

      dpadActiveRef.current = true;

      if (command === 'BACK') {
        if (discoveryContext) {
          setDiscoveryContext(null);
          return;
        }
        if (playlistPickerTrack) {
          setPlaylistPickerTrack(null);
          return;
        }
        if (editingTrack) {
          setEditingTrack(null);
          return;
        }
        if (guestModeOpen) {
          setGuestModeOpen(resolveGuestModeAfterCommand(guestModeOpen, command));
          return;
        }
        if (catalogOpen) {
          if (catalogHistory.length > 1) {
            setCatalogHistory((prev) => prev.slice(0, -1));
          } else {
            setCatalogOpen(false);
          }
          return;
        }
        if (settingsOpen) {
          setSettingsOpen(false);
          return;
        }
        if (queueDrawerOpen) {
          setQueueDrawerOpen(false);
          return;
        }
        if (cinemaMode && !document.fullscreenElement) {
          setCinemaMode(false);
        }
        return;
      }

      if (command === 'MENU') {
        if (discoveryContext) setDiscoveryContext(null);
        if (playlistPickerTrack) setPlaylistPickerTrack(null);
        if (editingTrack) setEditingTrack(null);
        if (guestModeOpen) setGuestModeOpen(resolveGuestModeAfterCommand(guestModeOpen, command));
        if (catalogOpen) setCatalogOpen(false);
        if (queueDrawerOpen) setQueueDrawerOpen(false);
        setSettingsOpen((v) => !v);
        return;
      }

      if (command === 'SKIP') {
        if (current && !isSpotifyFollow) void run(api.skip);
        return;
      }

      if (command === 'PLAY') {
        if (current) {
          togglePlayRef.current();
        } else {
          const candidates = getActiveScopeElements();
          const currentEl = focusedElRef.current;
          const target =
            currentEl && currentEl.isConnected && candidates.includes(currentEl) ? currentEl : focusDefaultInScope();
          activateFocusedElement(target);
        }
        return;
      }

      if (command === 'SELECT') {
        const candidates = getActiveScopeElements();
        const currentEl = focusedElRef.current;
        const target =
          currentEl && currentEl.isConnected && candidates.includes(currentEl) ? currentEl : focusDefaultInScope();
        activateFocusedElement(target);
        return;
      }

      // Spatial D-Pad directions: UP, DOWN, LEFT, RIGHT
      const candidates = getActiveScopeElements();
      if (candidates.length === 0) return;
      const currentEl = focusedElRef.current;
      if (!currentEl || !currentEl.isConnected || !candidates.includes(currentEl)) {
        focusDefaultInScope();
        return;
      }

      const next = findNextSpatialCandidate(
        currentEl.getBoundingClientRect(),
        candidates.map((el) => ({ el, rect: el.getBoundingClientRect() })),
        command,
      );
      if (next) setKioskFocus(next.el);
    },
    [
      discoveryContext,
      playlistPickerTrack,
      editingTrack,
      guestModeOpen,
      catalogOpen,
      catalogHistory.length,
      settingsOpen,
      queueDrawerOpen,
      cinemaMode,
      current,
      isSpotifyFollow,
      getActiveScopeElements,
      focusDefaultInScope,
      setKioskFocus,
    ],
  );

  const { holdState } = useKioskInput({
    onCommand: handleKioskCommand,
    subscribeInput,
  });

  const [gestureSettings, setGestureSettings] = useState<GestureSettings>(loadGestureSettings);

  const handleGestureSettingsChange = useCallback(
    (next: GestureSettings) => {
      const saved = saveGestureSettings(next);
      setGestureSettings(saved);
      persistKioskSettings({
        gesture: {
          enabled: saved.enabled,
          resolution: saved.resolution,
          hudMode: saved.hudMode,
          dwellMs: saved.dwellMs,
          minHandScale: saved.minHandScale,
          longRange: saved.longRange,
        },
      });
    },
    [persistKioskSettings],
  );

  const gestureContext: GestureContextMode =
    activeScope === 'main' ? 'stage' : 'modal';

  const handleGestureAction = useCallback(
    (action: GestureAction) => {
      if (standbyRef.current) {
        wakeFromStandbyViaApi();
        return;
      }
      wakeCinemaRef.current?.();

      if (action === 'VOL_UP') {
        if (isSpotifyFollow) return;
        if (isSpotifyConnect) {
          applyStageSpotifyVolume(spotifyVolume + 10, true);
        } else {
          setVolume((v) => Math.min(1, Math.round((v + 0.1) * 100) / 100));
        }
        return;
      }

      if (action === 'VOL_DOWN') {
        if (isSpotifyFollow) return;
        if (isSpotifyConnect) {
          applyStageSpotifyVolume(spotifyVolume - 10, true);
        } else {
          setVolume((v) => Math.max(0, Math.round((v - 0.1) * 100) / 100));
        }
        return;
      }

      if (action === 'OPEN_CATALOG') {
        dpadActiveRef.current = true;
        setCatalogOpen(true);
        return;
      }

      if (action === 'CYCLE_STAGE') {
        const availableModes: StageMode[] =
          effectiveConfig?.videoMode === 'off' ? ['cover', 'lyrics'] : ['cover', 'lyrics', 'video'];
        if (isSpotifyFollow) {
          setFollowStageOverride((prev) => {
            const currentMode = prev ?? 'video';
            const idx = availableModes.indexOf(currentMode);
            return availableModes[(idx + 1) % availableModes.length] ?? 'cover';
          });
        } else {
          setStageMode((prev) => {
            const idx = availableModes.indexOf(prev);
            return availableModes[(idx + 1) % availableModes.length] ?? 'cover';
          });
        }
        return;
      }

      if (action === 'CYCLE_TAB') {
        if (catalogOpen) {
          const tabs: CatalogTab[] = ['categories', 'playlists', 'albums', 'artists', 'all'];
          setCatalogTab((prev) => {
            const idx = tabs.indexOf(prev);
            return tabs[(idx + 1) % tabs.length] ?? 'categories';
          });
          setCatalogHistory([{ kind: 'root' }]);
          return;
        }
        handleKioskCommand('RIGHT');
        return;
      }

      handleKioskCommand(action);
    },
    [
      isSpotifyFollow,
      isSpotifyConnect,
      applyStageSpotifyVolume,
      spotifyVolume,
      effectiveConfig?.videoMode,
      catalogOpen,
      handleKioskCommand,
      wakeFromStandbyViaApi,
    ],
  );

  const gestureWebcam = useWebcamKioskInput({
    settings: gestureSettings,
    context: gestureContext,
    onAction: handleGestureAction,
  });

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        const target = kioskRef.current ?? document.documentElement;
        if (!target.requestFullscreen) {
          toast.show('Tela cheia não suportada neste navegador', true);
          return;
        }
        await target.requestFullscreen();
      }
    } catch {
      toast.show('Não foi possível alternar a tela cheia', true);
    }
  }, [toast.show]);

  const handleAudioPlay = (el: HTMLAudioElement) => {
    if (isSpotifyOutput) return;
    setPlaying(true);
    const nowMs = performance.now();
    recordClockSample(current ?? null, el.currentTime, false, nowMs);
    if (localRadioActive) setClockTickMs(nowMs);
    reportProgress(true, el);
  };

  const handleAudioPause = (el: HTMLAudioElement) => {
    if (isSpotifyOutput) return;
    setPlaying(false);
    const nowMs = performance.now();
    recordClockSample(current ?? null, el.currentTime, true, nowMs);
    if (localRadioActive) setClockTickMs(nowMs);
    reportProgress(true, el);
  };

  const handleAudioLoadedMetadata = (el: HTMLAudioElement) => {
    if (isSpotifyOutput) return;
    const seek = pendingAudioSeek.current;
    pendingAudioSeek.current = null;
    if (seek !== null && Number.isFinite(el.duration) && seek < el.duration) {
      el.currentTime = seek;
    }
  };

  const handleVideoLoadedMetadata = (el: HTMLVideoElement) => {
    el.muted = true;
    el.defaultMuted = true;
    const audio = audioRef.current;
    const fallbackTarget = isSpotifyOutput
      ? latestSpotifyTimeSecRef.current
      : localRadioActive
        ? latestVisualTimeSecRef.current
        : audio && audio.readyState >= 1
          ? audio.currentTime
          : latestLocalTimeSecRef.current;
    const target = pendingVideoSeek.current ?? fallbackTarget;
    pendingVideoSeek.current = null;
    const seek = clampVideoSeekSec(target, el.duration);
    if (seek > 0 && Number.isFinite(el.duration) && el.duration > 0) {
      el.currentTime = seek;
      lastVideoSeekMsRef.current = performance.now();
    }
    const wantPlay = isSpotifyOutput
      ? !latestSpotifyPausedRef.current
      : localRadioActive
        ? !latestVisualPausedRef.current
        : Boolean(audio && !audio.paused);
    if (wantPlay && el.paused) {
      el.play().catch((err) => {
        // Muted metadata-ready play rejection/abort is retried by the sync effect.
        void err;
      });
    }
  };

  const handleAudioTimeUpdate = (el: HTMLAudioElement) => {
    if (isSpotifyOutput) return;
    setTime({ current: el.currentTime, duration: el.duration || current?.track.durationSec || 0 });
    const nowMs = performance.now();
    recordClockSample(current ?? null, el.currentTime, el.paused, nowMs);
    if (localRadioActive) setClockTickMs(nowMs);
    reportProgress(false, el);
  };

  const handleAudioEnded = () => {
    if (isSpotifyOutput || !current) return;
    api.ended(current.id).catch((err) => {
      // Transient network error on ended notification; WS state sync reconciles.
      void err;
    });
  };

  return (
    // Mobile/tablet: natural page scroll so the QR code and queue stay reachable.
    // Desktop (lg+): fixed full-height split layout.
    <div
      ref={kioskRef}
      data-standby={standby ? 'true' : 'false'}
      className={`relative flex min-h-full flex-col overflow-x-hidden bg-[color:var(--jk-ink)] lg:h-full lg:flex-row lg:overflow-hidden ${
        controlsHidden ? 'cursor-none' : ''
      }`}
    >
      {/* Adaptive ambient halo from the album art (Palco Vivo v2) */}
      {!standby && (
        <AmbientCoverGlow
          src={visualCurrent?.track.thumbnail}
          intensity={effectiveStageMode === 'cover' ? 'vivid' : 'stage'}
        />
      )}

      <audio
        ref={audioRef}
        preload="auto"
        onPlay={(e) => handleAudioPlay(e.currentTarget)}
        onPause={(e) => handleAudioPause(e.currentTarget)}
        onLoadedMetadata={(e) => handleAudioLoadedMetadata(e.currentTarget)}
        onTimeUpdate={(e) => handleAudioTimeUpdate(e.currentTarget)}
        onEnded={handleAudioEnded}
        onError={() => {
          if (isSpotifyOutput || !current || current.track.status !== 'ready' || !audioRef.current?.getAttribute('src')) {
            return;
          }
          telemetryRef.current?.report({
            kind: 'error',
            event: 'media_audio_error',
            level: 'error',
            data: { trackId: current.trackId, title: current.track.title },
          });
          toast.show(`Não foi possível tocar "${current.track.title}". Pulando…`, true);
          const id = current.id;
          window.setTimeout(() => api.ended(id).catch(() => {}), 2000);
        }}
      />

      {/* Now playing */}
      <main
        ref={mainRef}
        className={
          isDesktopImmersive
            ? 'relative z-10 flex min-h-0 w-full flex-1 flex-col items-center justify-center p-0'
            : `relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-5 pt-4 sm:px-8 lg:justify-between lg:gap-3 lg:px-8 lg:pb-3 lg:pt-6 ${
                cinemaMode ? 'pb-24 sm:pb-14' : 'pb-12 sm:pb-14'
              }`
        }
      >
        {/* Top bar (+ compact track pill & stage tabs in desktop immersive mode) */}
        <div
          className={
            isDesktopImmersive
              ? `pointer-events-none lg:absolute lg:inset-x-0 lg:top-0 lg:z-20 lg:flex lg:flex-col lg:gap-2 lg:bg-gradient-to-b lg:from-black/85 lg:via-black/55 lg:to-transparent lg:px-6 lg:pb-8 lg:pt-4 transition-opacity duration-300 ${
                  controlsHidden ? 'opacity-0' : 'opacity-100'
                }`
              : `flex w-full shrink-0 flex-wrap items-center justify-between gap-2 transition-opacity duration-300 ${
                  controlsHidden ? 'pointer-events-none opacity-0' : 'opacity-100'
                }`
          }
        >
          <div
            className={`flex w-full items-center justify-between gap-3 ${
              isDesktopImmersive ? (controlsHidden ? 'pointer-events-none' : 'pointer-events-auto') : 'flex-wrap'
            }`}
          >
            <div className="flex min-w-0 items-center gap-3">
              <header className="flex shrink-0 items-center gap-3">
                <span className="text-2xl font-black tracking-tight">
                  jkbox<span className="text-accent">studio</span>
                </span>
                <span className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-400' : 'bg-red-500'}`} title={connected ? 'online' : 'reconectando'} />
              </header>
              {isDesktopImmersive && visualCurrent && (
                <div className="hidden min-w-0 items-center gap-2.5 border-l border-white/15 pl-3 lg:flex">
                  <Cover src={visualCurrent.track.thumbnail} alt={visualCurrent.track.title} className="h-9 w-9 shrink-0 rounded-lg" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold leading-tight text-white">{visualCurrent.track.title}</p>
                    <p className="truncate text-xs text-zinc-300">
                      {visualCurrent.track.artist}
                      {visualCurrent.track.album ? ` · ${visualCurrent.track.album}` : ''}
                      {` · pedido por ${visualCurrent.requesterName}`}
                    </p>
                  </div>
                </div>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2" role="toolbar" aria-label="Ações do Kiosk">
              {(Boolean(visualCurrent) || isSpotifyFollow || sidebarCollapsed) && (
                <div className="flex items-center gap-2" role="group" aria-label="Música e fila">
                  {(Boolean(visualCurrent) || isSpotifyFollow) && (
                    <button
                      type="button"
                      onClick={() => setCatalogOpen(true)}
                      className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white/10 px-3.5 text-xs font-medium transition hover:bg-white/20 sm:text-sm"
                      title="Explorar acervo local"
                    >
                      <LibraryIcon className="h-4 w-4" />
                      <span>Acervo</span>
                    </button>
                  )}
                  {sidebarCollapsed && (
                    <button
                      type="button"
                      aria-expanded={queueDrawerOpen}
                      onClick={() => setQueueDrawerOpen((v) => !v)}
                      className={`inline-flex min-h-11 items-center gap-2 rounded-full px-3.5 text-xs font-medium transition sm:text-sm ${
                        queueDrawerOpen ? 'bg-accent text-white shadow' : 'bg-white/10 hover:bg-white/20'
                      }`}
                      title={isSpotifyFollow ? 'Ver próximas faixas do Spotify' : 'Abrir fila de músicas e QR Code'}
                    >
                      {isSpotifyFollow ? (
                        <>
                          <EyeIcon className="h-4 w-4" />
                          <span>A seguir ({activeSpotifyFollow?.upNext.length ?? 0})</span>
                        </>
                      ) : (
                        <>
                          <QueueIcon className="h-4 w-4" />
                          <span>Fila ({listedQueue.length})</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}

              {(Boolean(visualCurrent) || isSpotifyFollow || sidebarCollapsed) && (
                <span className="hidden h-6 w-px bg-white/15 sm:block" aria-hidden="true" />
              )}

              <div className="flex items-center gap-2" role="group" aria-label="Tela e exibição">
                <button
                  type="button"
                  aria-pressed={cinemaMode}
                  onClick={() => setCinemaMode((v) => !v)}
                  className={`inline-flex min-h-11 items-center gap-2 rounded-full px-3.5 text-xs font-medium transition sm:text-sm ${
                    cinemaMode ? 'bg-accent text-white shadow' : 'bg-white/10 hover:bg-white/20'
                  }`}
                  title={cinemaMode ? 'Sair do Modo Cinema (Esc)' : 'Ocultar fila e controles após inatividade'}
                >
                  <FilmIcon className="h-4 w-4" />
                  <span>{cinemaMode ? 'Cinema ON' : 'Cinema'}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={isFullscreen}
                  onClick={() => void toggleFullscreen()}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white/10 px-3.5 text-xs font-medium transition hover:bg-white/20 sm:text-sm"
                  title={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
                >
                  {isFullscreen ? <MinimizeIcon className="h-4 w-4" /> : <MaximizeIcon className="h-4 w-4" />}
                  <span>{isFullscreen ? 'Sair' : 'Tela cheia'}</span>
                </button>
              </div>

              <span className="hidden h-6 w-px bg-white/15 sm:block" aria-hidden="true" />

              <button
                type="button"
                onClick={() => setSettingsOpen((v) => !v)}
                className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white/10 px-3.5 text-xs font-medium transition hover:bg-white/20 sm:text-sm"
                title="Abrir controles do host"
              >
                <SettingsIcon className="h-4 w-4" />
                <span>Host</span>
              </button>
            </div>
          </div>

          {isDesktopImmersive && visualCurrent && (
            <div className={`flex flex-wrap items-center justify-center gap-2 ${controlsHidden ? 'pointer-events-none' : 'pointer-events-auto'}`}>
              <StageTabsControls
                effectiveStageMode={effectiveStageMode}
                hasVideoAvailable={hasVideoAvailable}
                videoMode={config?.videoMode}
                videoLyricsOverlay={activeVideoLyricsOverlay}
                spotifyBadge={spotifyBadge}
                onSelectStageMode={selectActiveStageMode}
                onToggleVideoLyrics={toggleActiveVideoLyricsOverlay}
                onOpenSettings={() => setSettingsOpen(true)}
                onAddPlaylist={() => setPlaylistPickerTrack(playlistTrackFromTrack(visualCurrent.track))}
              />
            </div>
          )}
        </div>

        {showUpNextBanner && nextUp && visualCurrent && (
          <div
            role="status"
            aria-live="polite"
            className={`glass absolute inset-x-3 top-16 z-20 flex items-center gap-3 border-accent/40 bg-panel/90 p-3 shadow-2xl shadow-black/60 backdrop-blur-md sm:inset-x-auto sm:right-6 sm:w-80 ${
              isDesktopImmersive ? 'sm:top-28' : 'sm:top-20'
            }`}
          >
            <Cover src={nextUp.track.thumbnail} alt={nextUp.track.title} className="h-12 w-12 shrink-0 rounded-xl" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-accent-2">
                  A seguir · {Math.max(1, Math.ceil(remainingSec))}s
                </span>
                <button
                  type="button"
                  onClick={() => setDismissedUpNextId(visualCurrent.id)}
                  aria-label="Dispensar aviso A seguir"
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white"
                >
                  <CloseIcon className="h-4 w-4" />
                </button>
              </div>
              <p className="truncate text-sm font-semibold text-white">{nextUp.track.title}</p>
              <p className="truncate text-xs text-zinc-300">
                {nextUp.track.artist || '—'} · pedido por {nextUp.requesterName}
              </p>
            </div>
          </div>
        )}

        <div
          className={
            isDesktopImmersive
              ? 'relative flex min-h-0 h-full w-full flex-1 flex-col items-center justify-center'
              : 'flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-4 lg:gap-3 xl:gap-4'
          }
        >
          {visualCurrent ? (
            <>
              {!isDesktopImmersive && (
                <div
                  className={`flex shrink-0 flex-wrap items-center justify-center gap-2 transition-opacity duration-300 ${
                    controlsHidden ? 'pointer-events-none opacity-0' : 'opacity-100'
                  }`}
                >
                  <StageTabsControls
                    effectiveStageMode={effectiveStageMode}
                    hasVideoAvailable={hasVideoAvailable}
                    videoMode={config?.videoMode}
                    videoLyricsOverlay={activeVideoLyricsOverlay}
                    spotifyBadge={spotifyBadge}
                    onSelectStageMode={selectActiveStageMode}
                    onToggleVideoLyrics={toggleActiveVideoLyricsOverlay}
                    onOpenSettings={() => setSettingsOpen(true)}
                    onAddPlaylist={() => setPlaylistPickerTrack(playlistTrackFromTrack(visualCurrent.track))}
                  />
                </div>
              )}

            {effectiveStageMode === 'cover' ? (
              <PalcoVivoCoverStage
                track={visualCurrent.track}
                requesterName={visualCurrent.requesterName}
                cinemaMode={cinemaMode}
                playing={effectivePlaying}
                lyrics={lyrics}
                currentTimeSec={effectiveCurrentSec}
              />
            ) : effectiveStageMode === 'lyrics' ? (
              <>
                {!isDesktopImmersive && (
                  <CompactTrackHeader track={visualCurrent.track} requesterName={visualCurrent.requesterName} maxWidthClass="max-w-3xl" />
                )}
                <LyricsView
                  variant="kiosk"
                  immersive={isDesktopImmersive}
                  controlsHidden={controlsHidden}
                  lyrics={lyrics}
                  loading={lyricsLoading}
                  error={lyricsError}
                  currentTimeSec={effectiveCurrentSec}
                  onRetry={reloadLyrics}
                  onAdjustOffset={adjustLyricsOffset}
                  onResetOffset={resetLyricsOffset}
                  offsetBusy={offsetBusy}
                  className={
                    isDesktopImmersive
                      ? 'h-full w-full flex-1'
                      : 'h-[52vh] min-h-[280px] max-h-[500px] w-full max-w-3xl lg:h-auto lg:max-h-none lg:min-h-0 lg:flex-1'
                  }
                />
              </>
            ) : (
              !isDesktopImmersive && (
                <CompactTrackHeader track={visualCurrent.track} requesterName={visualCurrent.requesterName} maxWidthClass="max-w-4xl" />
              )
            )}

            {/* Persistent <video> stage wrapper: stays mounted across Capa/Letra/Clipe toggles so playback never resets */}
            <div
              data-kiosk-stage={effectiveStageMode === 'video' ? 'video' : undefined}
              className={
                effectiveStageMode === 'video'
                  ? isDesktopImmersive
                    ? 'relative flex h-full w-full flex-1 items-center justify-center overflow-hidden bg-black'
                    : `relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-3xl border border-white/10 bg-black shadow-2xl shadow-black/60 lg:min-h-0 lg:flex-1 ${
                        cinemaMode ? 'max-h-[56vh] max-w-6xl lg:max-h-[54vh]' : 'max-h-[48vh] max-w-4xl lg:max-h-[48vh]'
                      }`
                  : 'pointer-events-none fixed left-0 top-0 h-px w-px overflow-hidden opacity-0'
              }
              aria-hidden={effectiveStageMode !== 'video'}
            >
              {localRadioActive &&
                effectiveStageMode === 'video' &&
                videoAvailableInCache &&
                (visualHoldingStart ||
                  videoReadyKey !== buildKioskVideoKey(visualCurrent.id, visualCurrent.trackId, visualCurrent.track.youtubeId)) && (
                  <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/80">
                    <Cover
                      src={visualCurrent.track.thumbnail}
                      alt={visualCurrent.track.title}
                      className="h-full w-full object-contain opacity-90"
                    />
                  </div>
                )}
              <video
                ref={videoRef}
                muted
                playsInline
                preload="auto"
                poster={localRadioActive ? (visualCurrent.track.thumbnail ?? undefined) : undefined}
                className={
                  videoAvailableInCache
                    ? localRadioActive
                      ? 'relative z-10 h-full w-full object-contain'
                      : 'h-full w-full object-contain'
                    : 'hidden'
                }
                onLoadedMetadata={(e) => handleVideoLoadedMetadata(e.currentTarget)}
                onLoadedData={() => {
                  setVideoReadyKey(buildKioskVideoKey(visualCurrent.id, visualCurrent.trackId, visualCurrent.track.youtubeId));
                }}
                onError={() => {
                  if (
                    !visualCurrent ||
                    mediaTargets.videoQueueId !== visualCurrent.id ||
                    !videoRef.current?.getAttribute('src') ||
                    !videoAvailableInCache
                  ) {
                    return;
                  }
                  telemetryRef.current?.report({
                    kind: 'error',
                    event: 'media_video_error',
                    level: 'error',
                    data: { trackId: visualCurrent.trackId, title: visualCurrent.track.title },
                  });
                  setVideoFailedQueueId(visualCurrent.id);
                  toast.show(
                    isSpotifyOutput ? 'Videoclipe indisponível no momento.' : 'Videoclipe indisponível — reproduzindo áudio.',
                    true,
                  );
                }}
              />
              {effectiveStageMode === 'video' && !videoAvailableInCache && embedSrc && (
                <iframe
                  ref={embedIframeRef}
                  title={`Videoclipe de ${visualCurrent.track.title}`}
                  src={embedSrc}
                  allow="autoplay; encrypted-media; picture-in-picture"
                  className="h-full w-full border-0"
                  onLoad={() => {
                    const win = embedIframeRef.current?.contentWindow;
                    if (!win) return;
                    win.postMessage(JSON.stringify({ event: 'listening', id: 1 }), '*');
                    const func = effectivePlaying ? 'playVideo' : 'pauseVideo';
                    win.postMessage(JSON.stringify({ event: 'command', func, args: [] }), '*');
                  }}
                />
              )}
              {effectiveStageMode === 'video' && spotifyVideoBadge && (
                <div
                  role="status"
                  className={`pointer-events-none absolute left-3 z-20 max-w-[calc(100%-1.5rem)] truncate rounded-full border border-green-400/35 bg-black/65 px-3 py-1 text-[11px] font-semibold text-green-200 shadow-lg backdrop-blur-md transition-[top] duration-300 sm:text-xs ${
                    isDesktopImmersive && !controlsHidden ? 'top-3 lg:top-32' : 'top-3'
                  }`}
                >
                  {spotifyVideoBadge}
                </div>
              )}
              {effectiveStageMode === 'video' && activeVideoLyricsOverlay && (
                <VideoLyricsOverlay
                  lyrics={lyrics}
                  loading={lyricsLoading}
                  currentTimeSec={effectiveCurrentSec}
                  immersive={isDesktopImmersive}
                  controlsVisible={!controlsHidden}
                />
              )}
            </div>

            <div
              data-testid="kiosk-stage-dock"
              className={
                isDesktopImmersive
                  ? `pointer-events-none lg:absolute lg:inset-x-0 lg:bottom-0 lg:z-20 lg:flex lg:w-full lg:flex-col lg:items-center lg:gap-2 lg:bg-gradient-to-t lg:from-black/90 lg:via-black/65 lg:to-transparent lg:px-6 lg:pb-3 lg:pt-10 transition-opacity duration-300 ${
                      controlsHidden ? 'opacity-0' : 'opacity-100'
                    }`
                  : `jk-glass flex w-full max-w-2xl shrink-0 flex-col items-center gap-3 rounded-3xl px-4 py-3 shadow-[0_18px_48px_rgba(0,0,0,0.45)] transition-opacity duration-300 ${
                      controlsHidden ? 'pointer-events-none opacity-0' : 'opacity-100'
                    }`
              }
            >
              <div
                className={`w-full max-w-2xl shrink-0 transition-opacity duration-300 ${
                  controlsHidden ? 'pointer-events-none opacity-0' : 'opacity-100'
                }`}
              >
                <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-[color:var(--jk-amber)] transition-[width] duration-300 motion-reduce:transition-none"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <div className="jk-font-mono mt-1.5 flex items-center justify-between text-xs text-zinc-400">
                  <span>{formatTime(effectiveCurrentSec)}</span>
                  {localRadioActive && (
                    <span
                      data-testid="kiosk-local-radio-badge"
                      className="rounded-full border border-sky-400/35 bg-sky-500/15 px-2 py-0.5 font-sans text-[11px] font-medium text-sky-200"
                    >
                      Rádio Alexa · TV -{formatLocalRadioDelaySec(localRadioDelaySec)}
                    </span>
                  )}
                  <span>{formatTime(effectiveDuration)}</span>
                </div>
              </div>
              <div
                className={`flex shrink-0 flex-wrap items-center justify-center gap-3 transition-opacity duration-300 sm:gap-4 ${
                  controlsHidden
                    ? 'pointer-events-none opacity-0'
                    : isDesktopImmersive
                      ? 'pointer-events-auto opacity-100'
                      : 'opacity-100'
                }`}
              >
                {isSpotifyFollow ? (
                  <div
                    data-testid="kiosk-follow-readonly-bar"
                    className="flex flex-wrap items-center justify-center gap-2 rounded-full border border-emerald-400/30 bg-black/75 px-4 py-2 text-xs font-medium text-emerald-200"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <EyeIcon className="h-3.5 w-3.5" />
                      <span>
                        {effectivePlaying ? 'Acompanhando Spotify' : 'Pausado no Spotify'}
                        {activeSpotifyFollow?.deviceName ? ` · ${activeSpotifyFollow.deviceName}` : ''}
                      </span>
                    </span>
                    {!videoAvailableInCache && config?.videoMode === 'cache' && visualCurrent.track.status !== 'error' && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] text-amber-200">
                        <DownloadIcon className="h-3 w-3" />
                        <span>Baixando videoclipe…</span>
                      </span>
                    )}
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      data-kiosk-default="true"
                      onClick={togglePlay}
                      className="flex h-14 w-14 items-center justify-center rounded-full bg-white text-zinc-900 transition hover:scale-105"
                      aria-label={effectivePlaying ? 'Pausar' : 'Tocar'}
                    >
                      {effectivePlaying ? <PauseIcon className="h-6 w-6" /> : <PlayIcon className="h-6 w-6" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => run(api.skip)}
                      className="flex h-12 w-12 items-center justify-center rounded-full bg-white/10 transition hover:bg-white/20"
                      aria-label="Pular"
                    >
                      <SkipIcon className="h-5 w-5" />
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          isSpotifyConnect
                            ? applyStageSpotifyVolume(spotifyVolume - 10, true)
                            : setVolume((v) => Math.max(0, Math.round((v - 0.1) * 100) / 100))
                        }
                        aria-label="Diminuir volume"
                        className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 transition hover:bg-white/20"
                      >
                        <VolumeDownIcon className="h-5 w-5" />
                      </button>
                      <input
                        type="range"
                        data-kiosk-focus="skip"
                        min={0}
                        max={isSpotifyConnect ? 100 : 1}
                        step={isSpotifyConnect ? 5 : 0.05}
                        value={isSpotifyConnect ? spotifyVolume : volume}
                        onChange={(e) =>
                          isSpotifyConnect ? applyStageSpotifyVolume(Number(e.target.value), false) : setVolume(Number(e.target.value))
                        }
                        className={`w-24 sm:w-28 ${isSpotifyConnect ? 'accent-green-400' : 'accent-accent'}`}
                        aria-label={isSpotifyConnect ? 'Volume do Spotify Connect' : 'Volume'}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          isSpotifyConnect
                            ? applyStageSpotifyVolume(spotifyVolume + 10, true)
                            : setVolume((v) => Math.min(1, Math.round((v + 0.1) * 100) / 100))
                        }
                        aria-label="Aumentar volume"
                        className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 transition hover:bg-white/20"
                      >
                        <VolumeUpIcon className="h-5 w-5" />
                      </button>
                    </div>
                  </>
                )}
              </div>
              {isDesktopImmersive && (
                <KioskShortcutFooter controlsHidden={controlsHidden} isSpotifyFollow={isSpotifyFollow} />
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center text-center">
            {spotifyBadge && (
              <SpotifyOutputBadge
                label={spotifyBadge}
                onClick={() => setSettingsOpen(true)}
                className="mb-4 px-3 py-1"
              />
            )}
            {isSpotifyFollow ? (
              <>
                <span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-emerald-400/30 bg-emerald-500/10 text-emerald-300">
                  <EyeIcon className="h-9 w-9" />
                </span>
                <h1 className="mt-4 text-4xl font-bold">Aguardando Spotify…</h1>
                <p className="mt-2 max-w-lg text-lg text-zinc-400">
                  Dê play em qualquer dispositivo na sua conta Spotify — os videoclipes e letras sincronizadas aparecerão aqui automaticamente, sem interferir na reprodução.
                </p>
                <button
                  type="button"
                  data-kiosk-default="true"
                  onClick={() => setSettingsOpen(true)}
                  className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-2xl border border-white/15 bg-white/10 px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/20 sm:text-base"
                >
                  <SlidersIcon className="h-4 w-4" />
                  <span>Trocar modo de saída</span>
                </button>
              </>
            ) : (
              <>
                <span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/10 bg-white/5 text-accent-2">
                  <MusicNoteIcon className="h-9 w-9" />
                </span>
                <h1 className="mt-4 text-4xl font-bold">Nada tocando ainda</h1>
                <p className="mt-2 text-lg text-zinc-400">
                  {listedQueue.length > 0 ? 'Baixando a próxima música…' : 'Escaneie o QR Code ou escolha uma música no acervo local!'}
                </p>
                <button
                  type="button"
                  data-kiosk-default="true"
                  onClick={() => setCatalogOpen(true)}
                  className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-2xl bg-accent px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-accent/25 transition hover:brightness-110 sm:text-base"
                >
                  <LibraryIcon className="h-4 w-4" />
                  <span>Explorar Acervo Local</span>
                </button>
              </>
            )}
          </div>
        )}
        </div>

        {holdState && (
          <div
            role="status"
            aria-live="polite"
            className="glass pointer-events-none fixed bottom-12 left-1/2 z-40 flex -translate-x-1/2 flex-col items-center gap-1.5 border-accent-2/50 bg-panel/95 px-4 py-2 shadow-2xl backdrop-blur-md"
          >
            <span className="text-xs font-semibold text-white">
              {holdState.target === 'BACK'
                ? 'Segurando: Voltar…'
                : holdState.target === 'SKIP'
                  ? 'Segurando: Pular faixa…'
                  : 'Segurando: Menu do Host…'}
            </span>
            <div className="h-1.5 w-36 overflow-hidden rounded-full bg-white/15">
              <div
                key={`${holdState.target}-${holdState.startedAt}`}
                style={{ '--hold-duration': `${holdState.durationMs}ms` } as Record<string, string>}
                className="animate-hold-fill h-full rounded-full bg-gradient-to-r from-accent to-accent-2"
              />
            </div>
          </div>
        )}

        {!isDesktopImmersive && (
          <KioskShortcutFooter controlsHidden={controlsHidden} isSpotifyFollow={isSpotifyFollow} />
        )}
      </main>

      {/* Sidebar: QR + queue (collapsed in Modo Cinema or Desktop Immersive Clipe/Letra, replaced by discrete corner mini QR + Queue drawer) */}
      {!sidebarCollapsed ? (
        <aside ref={asideRef} className="relative z-10 flex w-full flex-col gap-4 border-t border-white/10 bg-black/30 p-5 sm:p-6 lg:w-[420px] lg:border-l lg:border-t-0">
          {isSpotifyFollow && followSidebarState ? (
            <SpotifyFollowSidebar
              follow={followSidebarState}
              downloads={downloads}
              preservedQueueCount={listedQueue.length}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          ) : (
            <QueueSidebarContent
              accessTargets={accessTargets}
              publicUrlWarning={publicUrlWarning}
              onSelectQrMode={handleSelectQrMode}
              onToggleQrMode={handleToggleQrMode}
              qrSize={112}
              queue={queueReorder.orderedQueue}
              downloads={downloads}
              currentRemainingSec={queueRemainingSec}
              smartShuffleEnabled={smartShuffleEnabled}
              smartShuffleBusy={smartShuffleBusy}
              onToggleSmartShuffle={toggleSmartShuffle}
              onVote={(entry) => run(() => api.vote(entry.id))}
              onRemove={remove}
              onRetry={retryEntry}
              retryingTrackIds={retryingIds}
              canManageFailed
              onRetryAllFailed={retryAllFailed}
              onClearFailed={clearFailed}
              batchRetryBusy={batchRetryBusy}
              batchClearBusy={batchClearBusy}
              canClearQueue={Boolean(config && (!config.hostPinRequired || kioskHostAuthorized))}
              onClearQueue={clearQueue}
              clearQueueBusy={clearQueueBusy}
              canReorder={Boolean(config && (!config.hostPinRequired || kioskHostAuthorized))}
              reorderBusy={queueReorder.reorderBusy}
              onPlayNext={queueReorder.playNextEntry}
              onReorder={queueReorder.reorderEntries}
              onMoveItem={queueReorder.moveEntry}
              drag={queueReorder.dragProps}
              isSpotifyOutput={isSpotifyOutput}
            />
          )}
        </aside>
      ) : (
        <div
          aria-label="QR Code para pedir música"
          className="glass fixed bottom-3 right-3 z-20 flex items-center gap-2.5 border-white/15 bg-black/60 p-2 opacity-75 shadow-xl transition-opacity hover:opacity-100 sm:bottom-5 sm:right-5 sm:p-2.5"
        >
          {accessTargets.canToggleMode ? (
            <button
              type="button"
              data-testid="qr-toggle-mini"
              onClick={handleToggleQrMode}
              aria-label="Alternar endereço do QR Code entre .local e IP direto"
              title="Clique para alternar entre .local e IP direto"
              className="rounded-lg bg-white p-1"
            >
              <QRCodeSVG value={url} size={56} />
            </button>
          ) : (
            <div className="rounded-lg bg-white p-1">
              <QRCodeSVG value={url} size={56} />
            </div>
          )}
          <div className="hidden max-w-[160px] pr-1 xl:block">
            <p className="text-xs font-semibold text-white">Peça sua música</p>
            <p className="truncate text-[11px] text-accent-2">{url}</p>
            {accessTargets.alternateUrl && (
              <p className="truncate text-[10px] text-zinc-400">{accessTargets.alternateUrl}</p>
            )}
          </div>
        </div>
      )}

      <LiveReactionsOverlay reactions={reactions} enabled={reactionsEnabled && !standby} />

      {queueDrawerOpen && sidebarCollapsed && (
        <div
          className="fixed inset-0 z-30 flex justify-end bg-black/50 backdrop-blur-[2px]"
          onClick={() => setQueueDrawerOpen(false)}
        >
          <div
            ref={queueDrawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Fila de músicas"
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-md flex-col gap-4 border-l border-white/10 bg-panel p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-xl font-bold">
                {isSpotifyFollow
                  ? `A seguir no Spotify (${activeSpotifyFollow?.upNext.length ?? 0})`
                  : `Fila (${listedQueue.length})`}
              </h2>
              <button
                type="button"
                data-kiosk-default="true"
                onClick={() => setQueueDrawerOpen(false)}
                aria-label="Fechar fila"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-zinc-300 hover:bg-white/10 hover:text-white"
              >
                <CloseIcon className="h-4 w-4" />
              </button>
            </div>
            {isSpotifyFollow && followSidebarState ? (
              <SpotifyFollowSidebar
                follow={followSidebarState}
                downloads={downloads}
                preservedQueueCount={listedQueue.length}
                onOpenSettings={() => {
                  setQueueDrawerOpen(false);
                  setSettingsOpen(true);
                }}
              />
            ) : (
              <QueueSidebarContent
                accessTargets={accessTargets}
                publicUrlWarning={publicUrlWarning}
                onSelectQrMode={handleSelectQrMode}
                onToggleQrMode={handleToggleQrMode}
                qrSize={84}
                queue={queueReorder.orderedQueue}
                downloads={downloads}
                currentRemainingSec={queueRemainingSec}
                smartShuffleEnabled={smartShuffleEnabled}
                smartShuffleBusy={smartShuffleBusy}
                onToggleSmartShuffle={toggleSmartShuffle}
                onVote={(entry) => run(() => api.vote(entry.id))}
                onRemove={remove}
                onRetry={retryEntry}
                retryingTrackIds={retryingIds}
                canManageFailed
                onRetryAllFailed={retryAllFailed}
                onClearFailed={clearFailed}
                batchRetryBusy={batchRetryBusy}
                batchClearBusy={batchClearBusy}
                canClearQueue={Boolean(config && (!config.hostPinRequired || kioskHostAuthorized))}
                onClearQueue={clearQueue}
                clearQueueBusy={clearQueueBusy}
                canReorder={Boolean(config && (!config.hostPinRequired || kioskHostAuthorized))}
                reorderBusy={queueReorder.reorderBusy}
                onPlayNext={queueReorder.playNextEntry}
                onReorder={queueReorder.reorderEntries}
                onMoveItem={queueReorder.moveEntry}
                drag={queueReorder.dragProps}
                isSpotifyOutput={isSpotifyOutput}
              />
            )}
          </div>
        </div>
      )}

      <GestureHudOverlay
        enabled={gestureSettings.enabled && !standby}
        hudMode={gestureSettings.hudMode}
        longRange={gestureSettings.longRange}
        context={gestureContext}
        status={gestureWebcam.status}
        error={gestureWebcam.error}
        powerMode={gestureWebcam.powerMode}
        wakeProgress={gestureWebcam.wakeProgress}
        dwellProgress={gestureWebcam.dwellProgress}
        pendingAction={gestureWebcam.pendingAction}
        tooFar={gestureWebcam.tooFar}
        fps={gestureWebcam.fps}
        videoRef={gestureWebcam.videoRef}
        canvasRef={gestureWebcam.canvasRef}
      />

      {standby && (
        <div
          data-testid="kiosk-standby-overlay"
          role="status"
          aria-label="Tela em standby"
          onClick={wakeFromStandbyViaApi}
          className="fixed inset-0 z-50 flex cursor-pointer items-center justify-center bg-black text-zinc-700 select-none"
        >
          <span className="sr-only">Tela em standby. Toque ou pressione qualquer tecla para acordar.</span>
        </div>
      )}

      {settingsOpen && (
        <HostPanel
          panelRef={hostDialogRef}
          remoteUrl={url}
          accessTargets={accessTargets}
          publicUrlWarning={publicUrlWarning}
          onSelectQrMode={handleSelectQrMode}
          onToggleQrMode={handleToggleQrMode}
          config={effectiveConfig}
          playbackOutput={playbackOutput}
          spotifyVolume={spotifyVolume}
          onSpotifyVolumeChange={setSpotifyVolume}
          smartShuffleEnabled={smartShuffleEnabled}
          smartShuffleBusy={smartShuffleBusy}
          onToggleSmartShuffle={toggleSmartShuffle}
          gestureSettings={gestureSettings}
          gestureStatus={gestureWebcam.status}
          gestureFps={gestureWebcam.fps}
          gestureDelegate={gestureWebcam.delegate}
          onGestureSettingsChange={handleGestureSettingsChange}
          onToast={toast.show}
          currentTrack={current?.track ?? null}
          defaultView={defaultView}
          onDefaultViewChange={handleDefaultViewChange}
          reactionsEnabled={reactionsEnabled}
          onToggleReactions={() =>
            setReactionsEnabled((prev) => {
              const next = !prev;
              persistKioskSettings({ reactionsEnabled: next });
              return next;
            })
          }
          onEditCurrentTrack={() => {
            if (!current) return;
            setSettingsOpen(false);
            setEditingTrack(editableFromTrack(current.track));
          }}
          onAddCurrentToPlaylist={() => {
            if (!current) return;
            setSettingsOpen(false);
            setPlaylistPickerTrack(playlistTrackFromTrack(current.track));
          }}
          onOpenCatalog={() => {
            setSettingsOpen(false);
            setCatalogOpen(true);
          }}
          onOpenPlaylistsTab={() => {
            setSettingsOpen(false);
            setCatalogTab('playlists');
            setCatalogHistory([{ kind: 'root' }]);
            setCatalogOpen(true);
          }}
          onDiscoverQueueVibe={() => {
            setSettingsOpen(false);
            setDiscoveryContext(buildDiscoveryContext({ mode: 'vibe' }));
          }}
          onOpenGuestMode={() => {
            setSettingsOpen(false);
            setGuestModeOpen(true);
          }}
          reloadKey={catalogReloadKey}
          onCatalogChanged={() => setCatalogReloadKey((k) => k + 1)}
          onClose={() => setSettingsOpen(false)}
          onChanged={refreshConfig}
          onMdnsUpdated={handleMdnsUpdated}
          run={run}
        />
      )}

      {catalogOpen && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-black/75 p-0 backdrop-blur-md sm:p-6"
          onClick={() => setCatalogOpen(false)}
        >
          <div
            ref={catalogDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="kiosk-catalog-title"
            onClick={(e) => e.stopPropagation()}
            className="jk-glass flex h-full w-full max-w-5xl flex-col gap-4 overflow-hidden bg-[color:var(--jk-surface-elevated)]/95 p-4 shadow-2xl sm:h-auto sm:max-h-[90vh] sm:rounded-3xl sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[color:var(--jk-hairline)] pb-3">
              <div>
                <h2 id="kiosk-catalog-title" className="jk-font-display text-xl font-bold text-white">
                  Estante de Vinil &amp; Acervo
                </h2>
                <p className="text-xs text-zinc-400">
                  Navegue pelas capas em destaque ou explore categorias, álbuns, playlists e artistas.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <SegmentedPills
                  ariaLabel="Modo de visualização do acervo"
                  value={catalogViewMode}
                  onChange={setCatalogViewMode}
                  options={[
                    { value: 'coverflow', label: 'Estante de Vinil', icon: <DiscIcon className="h-4 w-4" /> },
                    { value: 'browse', label: 'Explorar Acervo', icon: <LibraryIcon className="h-4 w-4" /> },
                  ]}
                />
                <button
                  type="button"
                  onClick={() => setCatalogOpen(false)}
                  aria-label="Fechar catálogo"
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-zinc-400 transition hover:bg-white/10 hover:text-white"
                >
                  <CloseIcon className="h-4 w-4" />
                </button>
              </div>
            </div>

            <input
              value={catalogFilter}
              onChange={(e) => setCatalogFilter(e.target.value)}
              placeholder="Filtrar músicas, artistas, álbuns ou categorias…"
              className="rounded-2xl border border-[color:var(--jk-hairline)] bg-white/[0.06] px-4 py-2.5 text-sm text-white placeholder:text-zinc-400 outline-none focus:ring-2 focus:ring-[color:var(--jk-amber)]"
            />

            <div className="min-h-0 flex-1 overflow-y-auto pr-1">
              {catalogViewMode === 'coverflow' ? (
                <VinylCoverFlow
                  tracks={coverFlowTracks}
                  loading={coverFlowLoading}
                  filterQuery={catalogFilter}
                  addingKey={addingKey}
                  addingNextKey={addingNextKey}
                  onPlayNow={playNextFromCatalog}
                  onAddToQueue={enqueueFromCatalog}
                />
              ) : (
                <CatalogBrowser
                  tab={catalogTab}
                  onTabChange={setCatalogTab}
                  history={catalogHistory}
                  onHistoryChange={setCatalogHistory}
                  filterQuery={catalogFilter}
                  onClearFilter={() => setCatalogFilter('')}
                  reloadKey={catalogReloadKey}
                  addingKey={addingKey}
                  addingNextKey={addingNextKey}
                  onAdd={enqueueFromCatalog}
                  onPlayNext={playNextFromCatalog}
                  onAddAlbum={enqueueAlbumFromCatalog}
                  onAddPlaylist={enqueuePlaylistFromCatalog}
                  onAddToPlaylist={setPlaylistPickerTrack}
                  onDiscoverSimilar={openDiscoverFromCatalog}
                  canEditMetadata
                  canEnqueueAlbum
                  onEditTrack={setEditingTrack}
                  onCategoriesLoaded={(cats) => setCategorySuggestions(mergeCategorySuggestions(cats))}
                  onPlaylistsChanged={() => setCatalogReloadKey((k) => k + 1)}
                  onToast={toast.show}
                />
              )}
            </div>

            {visualCurrent && (
              <VinylPeekBar
                track={visualCurrent.track}
                playing={effectivePlaying}
                progressPct={progressPct}
                isSpotifyFollow={isSpotifyFollow}
                onTogglePlay={togglePlay}
                onReturnToStage={() => setCatalogOpen(false)}
              />
            )}
          </div>
        </div>
      )}

      <KioskGuestOverlay
        open={guestModeOpen}
        dialogRef={guestRemoteDialogRef}
        onClose={() => setGuestModeOpen(false)}
      />

      <TrackMetadataModal
        track={editingTrack}
        categorySuggestions={categorySuggestions}
        onClose={() => setEditingTrack(null)}
        onSaved={(updated) => {
          toast.show(`Metadados de "${updated.title}" atualizados`);
          setCatalogReloadKey((k) => k + 1);
        }}
      />

      <AddToPlaylistModal
        track={playlistPickerTrack}
        onClose={() => setPlaylistPickerTrack(null)}
        onChanged={() => setCatalogReloadKey((k) => k + 1)}
        onToast={toast.show}
      />

      <DiscoveryModal
        context={discoveryContext}
        onClose={() => setDiscoveryContext(null)}
        onPopulated={() => setCatalogReloadKey((k) => k + 1)}
        onToast={toast.show}
        onSuggestionsLoaded={() => {
          if (!dpadActiveRef.current) return;
          window.requestAnimationFrame(() => {
            if (dpadActiveRef.current) focusDefaultInScope();
          });
        }}
      />

      {youtubeLogin?.active && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="kiosk-youtube-qr-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6"
        >
          <div className="glass flex w-full max-w-lg flex-col items-center gap-4 rounded-3xl border border-white/15 bg-panel/95 p-6 text-center shadow-lg">
            <h2 id="kiosk-youtube-qr-title" className="text-2xl font-bold text-white">
              Entrar no YouTube pelo celular
            </h2>
            <p className="max-w-md text-sm text-zinc-300">
              Escaneie o QR Code com o celular do Host para digitar e-mail, senha e 2FA pelo{' '}
              <code className="font-mono text-accent-2">/remote</code>. Esta tela fecha sozinha assim que o login terminar.
            </p>
            <div className="rounded-2xl bg-white p-4 shadow-lg">
              <QRCodeSVG value={buildYoutubeLoginQrUrl(accessTargets.qrUrl)} size={210} />
            </div>
            <p className="max-w-full font-mono text-xs text-accent-2 [overflow-wrap:anywhere]">
              {buildYoutubeLoginQrUrl(accessTargets.qrUrl)}
            </p>
            <button
              type="button"
              onClick={() => {
                void api.cancelYoutubeTvLogin().catch((err) => {
                  toast.show(err instanceof Error ? err.message : 'Falha ao cancelar login do YouTube', true);
                });
              }}
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/15 bg-white/10 px-4 py-2 text-xs font-semibold text-zinc-200 hover:bg-white/20"
            >
              Cancelar login
            </button>
          </div>
        </div>
      )}

      {toast.node}
    </div>
  );
}


/** Compact single-line track header shown above non-immersive Lyrics and Video stages. */
function CompactTrackHeader({
  track,
  requesterName,
  maxWidthClass,
}: {
  track: Track;
  requesterName: string;
  maxWidthClass: string;
}) {
  return (
    <div className={`flex w-full ${maxWidthClass} shrink-0 items-center gap-3 px-1`}>
      <Cover src={track.thumbnail} alt={track.title} className="h-12 w-12 shrink-0 rounded-xl sm:h-14 sm:w-14" />
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-lg font-bold leading-tight sm:text-2xl">{track.title}</h1>
        <p className="truncate text-sm text-zinc-300">
          {track.artist}
          {track.album ? ` · ${track.album}` : ''}
        </p>
      </div>
      <div className="hidden shrink-0 items-center gap-2 text-xs text-zinc-400 sm:flex">
        <SourceBadge source={track.source} />
        <GenreBadges genre={track.genre} subgenre={track.subgenre} variant="kiosk-compact" />
        <span>pedido por {requesterName}</span>
      </div>
    </div>
  );
}

export function StageTabsControls({
  effectiveStageMode,
  hasVideoAvailable,
  videoMode,
  videoLyricsOverlay,
  spotifyBadge,
  onSelectStageMode,
  onToggleVideoLyrics,
  onOpenSettings,
  onAddPlaylist,
}: {
  effectiveStageMode: StageMode;
  hasVideoAvailable: boolean;
  videoMode?: AppConfig['videoMode'];
  videoLyricsOverlay: boolean;
  spotifyBadge: string | null;
  onSelectStageMode: (mode: StageMode) => void;
  onToggleVideoLyrics: () => void;
  onOpenSettings: () => void;
  onAddPlaylist: () => void;
}) {
  return (
    <>
      <div
        role="tablist"
        aria-label="Modo de visualização do palco"
        className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 p-1 backdrop-blur"
      >
        {STAGE_MODES.map((mode) => {
          const disabled = mode.id === 'video' && !hasVideoAvailable;
          return (
            <button
              key={mode.id}
              type="button"
              role="tab"
              disabled={disabled}
              aria-selected={effectiveStageMode === mode.id}
              title={
                disabled
                  ? videoMode === 'off'
                    ? 'Modo videoclipe desativado (VIDEO_MODE=off)'
                    : 'Videoclipe indisponível para esta faixa'
                  : undefined
              }
              onClick={() => !disabled && onSelectStageMode(mode.id)}
              className={`min-h-11 rounded-full px-4 text-xs font-semibold transition sm:text-sm ${
                effectiveStageMode === mode.id
                  ? 'bg-white text-zinc-900 shadow'
                  : disabled
                    ? 'cursor-not-allowed text-zinc-500'
                    : 'text-zinc-300 hover:text-white'
              }`}
            >
              {mode.label}
            </button>
          );
        })}
      </div>

      {effectiveStageMode === 'video' && (
        <button
          type="button"
          aria-pressed={videoLyricsOverlay}
          onClick={onToggleVideoLyrics}
          className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-3.5 text-xs font-semibold transition sm:text-sm ${
            videoLyricsOverlay
              ? 'border-accent/60 bg-accent/25 text-white shadow'
              : 'border-white/10 bg-white/5 text-zinc-300 hover:bg-white/10 hover:text-white'
          }`}
        >
          <MicIcon className="h-4 w-4" />
          <span>Legenda {videoLyricsOverlay ? 'ON' : 'OFF'}</span>
        </button>
      )}
      {spotifyBadge && (
        <SpotifyOutputBadge
          label={spotifyBadge}
          onClick={onOpenSettings}
          className="inline-flex min-h-11 items-center px-3.5"
          title="Alterar saída de áudio ou volume no painel do Host"
        />
      )}
      <button
        type="button"
        onClick={onAddPlaylist}
        title="Adicionar faixa tocando agora a uma playlist interna"
        className="inline-flex min-h-11 items-center rounded-full border border-white/10 bg-white/5 px-3.5 text-xs font-semibold text-zinc-200 transition hover:bg-white/15 hover:text-white sm:text-sm"
      >
        + Playlist
      </button>
    </>
  );
}

function KioskShortcutFooter({
  controlsHidden,
  isSpotifyFollow = false,
}: {
  controlsHidden: boolean;
  isSpotifyFollow?: boolean;
}) {
  return (
    <footer
      aria-label="Atalhos de navegação"
      aria-hidden={controlsHidden}
      className={`pointer-events-none mt-2 flex w-full max-w-2xl shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center text-[11px] text-zinc-400/85 transition-opacity duration-300 lg:mx-auto lg:mt-0 ${
        controlsHidden ? 'opacity-0' : 'opacity-100'
      }`}
    >
      <span>↑↓←→ Navegar</span>
      <span>·</span>
      <span>Enter Escolher</span>
      {!isSpotifyFollow && (
        <>
          <span>·</span>
          <span>Espaço Tocar</span>
        </>
      )}
      <span className="hidden sm:inline">·</span>
      <span className="hidden sm:inline">Esc / Segurar Enter Voltar</span>
      {!isSpotifyFollow && (
        <>
          <span className="hidden md:inline">·</span>
          <span className="hidden md:inline">Segurar Espaço Pular</span>
        </>
      )}
      <span className="hidden md:inline">·</span>
      <span className="hidden md:inline">←+→ Menu</span>
    </footer>
  );
}

function QueueSidebarContent({
  accessTargets,
  publicUrlWarning,
  onSelectQrMode,
  onToggleQrMode,
  qrSize,
  queue,
  downloads,
  currentRemainingSec,
  smartShuffleEnabled,
  smartShuffleBusy,
  onToggleSmartShuffle,
  onVote,
  onRemove,
  onRetry,
  retryingTrackIds,
  canManageFailed,
  onRetryAllFailed,
  onClearFailed,
  batchRetryBusy,
  batchClearBusy,
  canClearQueue,
  onClearQueue,
  clearQueueBusy,
  canReorder,
  reorderBusy,
  onPlayNext,
  onReorder,
  onMoveItem,
  drag,
  isSpotifyOutput = false,
}: {
  accessTargets: RemoteAccessTargets;
  publicUrlWarning: string | null;
  onSelectQrMode: (mode: QrAddressMode) => void;
  onToggleQrMode: () => void;
  qrSize: number;
  queue: QueueEntry[];
  downloads: Record<string, DownloadInfo>;
  currentRemainingSec: number | null;
  smartShuffleEnabled: boolean;
  smartShuffleBusy: boolean;
  onToggleSmartShuffle: (enabled: boolean) => void | Promise<unknown>;
  onVote: (entry: QueueEntry) => void;
  onRemove: (entry: QueueEntry) => void;
  onRetry: (entry: QueueEntry) => void | Promise<unknown>;
  retryingTrackIds: Record<string, boolean>;
  canManageFailed?: boolean;
  onRetryAllFailed: () => void | Promise<unknown>;
  onClearFailed: () => void | Promise<unknown>;
  batchRetryBusy: boolean;
  batchClearBusy: boolean;
  canClearQueue?: boolean;
  onClearQueue?: () => void | Promise<unknown>;
  clearQueueBusy?: boolean;
  canReorder?: boolean;
  reorderBusy?: boolean;
  onPlayNext?: (entry: QueueEntry) => void | Promise<unknown>;
  onReorder?: (orderedIds: number[]) => void | Promise<unknown>;
  onMoveItem?: (entry: QueueEntry, toIndex: number) => void | Promise<unknown>;
  drag?: QueueListDragProps;
  isSpotifyOutput?: boolean;
}) {
  return (
    <>
      <QrAccessCard
        heading="Peça sua música"
        targets={accessTargets}
        qrSize={qrSize}
        variant="sidebar"
        publicUrlWarning={publicUrlWarning}
        onSelectMode={onSelectQrMode}
        onToggleMode={onToggleQrMode}
      />

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-400">Próximas ({queue.length})</h2>
          <SmartShuffleToggle
            enabled={smartShuffleEnabled}
            isHost
            compact
            busy={smartShuffleBusy}
            onToggle={onToggleSmartShuffle}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          <QueueList
            queue={queue}
            downloads={downloads}
            currentRemainingSec={currentRemainingSec}
            onVote={onVote}
            onRemove={onRemove}
            onRetry={onRetry}
            retryingTrackIds={retryingTrackIds}
            canManageFailed={canManageFailed}
            onRetryAllFailed={onRetryAllFailed}
            onClearFailed={onClearFailed}
            batchRetryBusy={batchRetryBusy}
            batchClearBusy={batchClearBusy}
            canClearQueue={canClearQueue}
            onClearQueue={onClearQueue}
            clearQueueBusy={clearQueueBusy}
            canReorder={canReorder}
            reorderBusy={reorderBusy}
            onPlayNext={onPlayNext}
            onReorder={onReorder}
            onMoveItem={onMoveItem}
            drag={drag}
            compact
            isSpotifyOutput={isSpotifyOutput}
          />
        </div>
      </div>
    </>
  );
}

function SpotifyOutputBadge({
  label,
  onClick,
  className = '',
  title,
}: {
  label: string;
  onClick: () => void;
  className?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border border-green-400/40 bg-green-500/15 text-xs font-semibold text-green-200 transition hover:bg-green-500/25 ${className}`}
      title={title}
    >
      {label}
    </button>
  );
}

export type KioskHostTab = 'player' | 'music' | 'spotify' | 'system';

const KIOSK_HOST_TABS: Array<{ id: KioskHostTab; label: string }> = [
  { id: 'player', label: 'Player & Tela' },
  { id: 'music', label: 'Música & DJ' },
  { id: 'spotify', label: 'Spotify' },
  { id: 'system', label: 'Sistema & Acesso' },
];

export interface HostPanelProps {
  panelRef: RefObject<HTMLDivElement | null>;
  remoteUrl: string;
  accessTargets: RemoteAccessTargets;
  publicUrlWarning: string | null;
  onSelectQrMode: (mode: QrAddressMode) => void;
  onToggleQrMode: () => void;
  config: AppConfig | null;
  playbackOutput: PlaybackOutput;
  spotifyVolume: number;
  onSpotifyVolumeChange: (volume: number) => void;
  smartShuffleEnabled: boolean;
  smartShuffleBusy: boolean;
  onToggleSmartShuffle: (enabled: boolean) => void | Promise<unknown>;
  gestureSettings: GestureSettings;
  gestureStatus: 'off' | 'loading' | 'ready' | 'error';
  gestureFps: number;
  gestureDelegate: 'GPU' | 'CPU' | null;
  onGestureSettingsChange: (next: GestureSettings) => void;
  onToast: (message: string, error?: boolean) => void;
  currentTrack: Track | null;
  defaultView: DefaultStageView;
  onDefaultViewChange: (view: DefaultStageView) => void;
  reactionsEnabled: boolean;
  onToggleReactions: () => void;
  onEditCurrentTrack: () => void;
  onAddCurrentToPlaylist: () => void;
  onOpenCatalog: () => void;
  onOpenPlaylistsTab: () => void;
  onDiscoverQueueVibe: () => void;
  onOpenGuestMode: () => void;
  reloadKey: number;
  onCatalogChanged: () => void;
  onClose: () => void;
  onChanged: () => void;
  onMdnsUpdated: (mdns: MdnsStatus) => void;
  run: RunFn;
  initialTab?: KioskHostTab;
}

export function HostPanel({
  panelRef,
  remoteUrl: qrUrl,
  accessTargets,
  publicUrlWarning,
  onSelectQrMode,
  onToggleQrMode,
  config,
  playbackOutput,
  spotifyVolume,
  onSpotifyVolumeChange,
  smartShuffleEnabled,
  smartShuffleBusy,
  onToggleSmartShuffle,
  gestureSettings,
  gestureStatus,
  gestureFps,
  gestureDelegate,
  onGestureSettingsChange,
  onToast,
  currentTrack,
  defaultView,
  onDefaultViewChange,
  reactionsEnabled,
  onToggleReactions,
  onEditCurrentTrack,
  onAddCurrentToPlaylist,
  onOpenCatalog,
  onOpenPlaylistsTab,
  onDiscoverQueueVibe,
  onOpenGuestMode,
  reloadKey,
  onCatalogChanged,
  onClose,
  onChanged,
  onMdnsUpdated,
  run,
  initialTab = 'player',
}: HostPanelProps) {
  const [tab, setTab] = useState<KioskHostTab>(initialTab);
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [pinUnlockTick, setPinUnlockTick] = useState(0);
  const [hostUnlocked, setHostUnlocked] = useState(() => config?.hostPinRequired === false);

  useEffect(() => {
    if (!config) {
      setHostUnlocked(false);
      return;
    }
    if (!config.hostPinRequired) {
      setHostUnlocked(true);
      return;
    }
    let cancelled = false;
    api
      .hostPinStatus()
      .then(() => {
        if (!cancelled) setHostUnlocked(true);
      })
      .catch(() => {
        if (!cancelled) setHostUnlocked(false);
      });
    return () => {
      cancelled = true;
    };
  }, [config, pinUnlockTick]);

  const loadPlaylists = useCallback((signal?: AbortSignal) => {
    api
      .playlists(undefined, signal)
      .then((res) => {
        if (!signal?.aborted) setPlaylists(res.playlists);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadPlaylists(controller.signal);
    return () => controller.abort();
  }, [loadPlaylists, reloadKey]);

  return (
    <div className="fixed inset-0 z-30 flex justify-end bg-black/50" onClick={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Controles do host"
        className="flex h-full w-full max-w-md flex-col gap-4 overflow-y-auto bg-panel p-5 sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xl font-bold">Controles do host</h2>
          <button
            type="button"
            data-kiosk-default="true"
            onClick={onClose}
            aria-label="Fechar controles do host"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-zinc-300 hover:bg-white/10 hover:text-white"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-4 gap-2" role="tablist" aria-label="Seções do Host">
          {KIOSK_HOST_TABS.map((item) => {
            const active = tab === item.id;
            const icon =
              item.id === 'player' ? (
                <SlidersIcon className="h-4 w-4" />
              ) : item.id === 'music' ? (
                <SparkleIcon className="h-4 w-4" />
              ) : item.id === 'spotify' ? (
                <SpeakerIcon className="h-4 w-4" />
              ) : (
                <SettingsIcon className="h-4 w-4" />
              );
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={`inline-flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1.5 py-1.5 text-[11px] font-semibold leading-tight transition ${
                  active ? 'bg-accent text-white shadow' : 'bg-white/5 text-zinc-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                {icon}
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>

        <div role="tabpanel" aria-label={KIOSK_HOST_TABS.find((t) => t.id === tab)?.label} className="flex flex-col gap-3">
          {tab === 'player' && (
            <>
              <section className="glass flex flex-col gap-3 p-4">
                <h3 className="font-semibold">Visualização padrão do palco</h3>
                <div className="grid grid-cols-2 gap-2">
                  {DEFAULT_VIEW_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={defaultView === option.id}
                      onClick={() => onDefaultViewChange(option.id)}
                      className={`min-h-11 rounded-lg px-3 py-2 text-sm font-semibold transition ${
                        defaultView === option.id ? 'bg-accent text-white' : 'bg-white/10 text-zinc-200 hover:bg-white/20'
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                {config?.videoMode === 'off' && (
                  <p className="text-xs text-zinc-400">
                    <code>VIDEO_MODE=off</code> no servidor — opções de Clipe usam fallback automático para Capa/Letra.
                  </p>
                )}
              </section>

              <section className="glass flex items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <h3 className="font-semibold">Reações ao vivo</h3>
                  <p className="text-xs text-zinc-400">
                    Exibe emojis enviados pelos convidados pelo celular flutuando na tela.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label="Mostrar reações ao vivo"
                  aria-checked={reactionsEnabled}
                  onClick={onToggleReactions}
                  className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center"
                >
                  <span
                    className={`relative inline-flex h-7 w-12 items-center rounded-full transition ${
                      reactionsEnabled ? 'bg-accent' : 'bg-white/20'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
                        reactionsEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </span>
                </button>
              </section>

              <GestureControlPanel
                settings={gestureSettings}
                status={gestureStatus}
                fps={gestureFps}
                delegate={gestureDelegate}
                onChange={onGestureSettingsChange}
              />

              <button
                type="button"
                onClick={onOpenGuestMode}
                className="min-h-11 rounded-xl border border-accent-2/35 bg-accent-2/10 px-4 py-2.5 text-left text-sm font-semibold text-accent-2 transition hover:bg-accent-2/20"
              >
                Abrir modo convidado nesta tela
              </button>
            </>
          )}

          {tab === 'music' && (
            <>
              <SmartShuffleToggle
                enabled={smartShuffleEnabled}
                isHost
                busy={smartShuffleBusy}
                onToggle={onToggleSmartShuffle}
              />

              <AutoDjPanel
                config={config}
                playlists={playlists}
                reloadKey={reloadKey}
                onDiscoverQueueVibe={onDiscoverQueueVibe}
                onToast={onToast}
                onChanged={onChanged}
                run={run}
              />

              <LibraryMaintenancePanel
                onCatalogChanged={onCatalogChanged}
                onOpenCatalog={onOpenCatalog}
                onDiscoverQueueVibe={onDiscoverQueueVibe}
                run={run}
              >
                {currentTrack && (
                  <div className="mt-1 flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={onEditCurrentTrack}
                      className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-left text-xs font-medium text-zinc-200 hover:bg-white/15"
                    >
                      <EditIcon className="h-4 w-4 shrink-0" />
                      <span>Editar metadados da faixa atual ({currentTrack.title})</span>
                    </button>
                    <button
                      type="button"
                      onClick={onAddCurrentToPlaylist}
                      className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-left text-xs font-medium text-zinc-200 hover:bg-white/15"
                    >
                      <span>+ Playlist na faixa atual ({currentTrack.title})</span>
                    </button>
                  </div>
                )}
              </LibraryMaintenancePanel>

              <PlaylistManagerPanel
                playlists={playlists}
                onChanged={() => {
                  loadPlaylists();
                  onCatalogChanged();
                  onChanged();
                }}
                onToast={onToast}
                onOpenPlaylistsTab={onOpenPlaylistsTab}
              />
            </>
          )}

          {tab === 'spotify' && (
            <>
              <SpotifyConnectSelector
                config={config}
                playbackOutput={playbackOutput}
                volume={spotifyVolume}
                onVolumeChange={onSpotifyVolumeChange}
                onToast={onToast}
              />

              <SpotifyAccountPanel spotify={config?.spotify} onChanged={onChanged} run={run} />
            </>
          )}

          {tab === 'system' && (
            <>
              <QrAccessCard
                heading="QR Code do Controle Remoto"
                targets={accessTargets}
                qrSize={68}
                variant="host"
                publicUrlWarning={publicUrlWarning}
                onSelectMode={onSelectQrMode}
                onToggleMode={onToggleQrMode}
              />

              <HostPinPanel
                remoteUrl={qrUrl}
                onToast={onToast}
                onChanged={() => {
                  setPinUnlockTick((t) => t + 1);
                  onChanged();
                }}
              />

              <MdnsHostnamePanel mdns={config?.mdns} onUpdated={onMdnsUpdated} onToast={onToast} />

              <YoutubeMediaPanel onToast={onToast} reloadKey={reloadKey + pinUnlockTick} />

              <PwaInstallPanel allowed={hostUnlocked} onToast={onToast} />

              <SystemUpdatePanel onToast={onToast} reloadKey={reloadKey + pinUnlockTick} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export interface KioskGuestOverlayProps {
  open: boolean;
  dialogRef?: RefObject<HTMLDivElement | null>;
  onClose: () => void;
}

/** Full-screen Guest Mode drawer rendered over `<Kiosk />` without unmounting `<audio>` or `<video>`. */
export const KioskGuestOverlay = ({ open, dialogRef, onClose }: KioskGuestOverlayProps) => {
  if (!open) return null;
  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Modo convidado na TV"
      data-kiosk-scope="guest-remote"
      className="fixed inset-0 z-30 overflow-x-hidden overflow-y-auto bg-ink"
    >
      <Remote embedded onClose={onClose} />
    </div>
  );
};
