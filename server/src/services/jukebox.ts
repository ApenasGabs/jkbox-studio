import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { KioskControl } from '../lib/kioskControl.js';
import {
  type ExplicitFilterPatch,
  mergeExplicitFilter,
  normalizeExplicitFilter,
} from '../lib/explicit.js';
import {
  type GuestLimitsConfig,
  type GuestLimitsPatch,
  mergeGuestLimits,
  normalizeGuestLimits,
} from '../lib/guestLimits.js';
import {
  type KioskSettings,
  type KioskSettingsPatch,
  mergeKioskSettings,
  normalizeKioskSettings,
} from '../lib/kioskSettings.js';
import type { Settings } from '../db.js';
import type { DebugLogger } from './debugLogger.js';
import {
  DEFAULT_AUTO_DJ_RECENT_WINDOW,
  isGospelGenre,
  isTrackCompatibleWithVibe,
  pickAutoDjTrack,
  pickVibeSeedTrack,
} from '../lib/autoDj.js';
import { parseInput } from '../lib/parseInput.js';
import {
  SMART_SHUFFLE_REQUESTER_ID,
  SMART_SHUFFLE_REQUESTER_NAME,
  computeSmartShuffleNeeded,
  isHumanOrAdoptedQueueEntry,
  isSmartShuffleItem,
  resolveSessionGospelScope,
} from '../lib/smartShuffle.js';
import { sanitizeResult } from '../lib/validate.js';
import type {
  AutoDjConfig,
  AutoDjMode,
  CoverReviewRequest,
  CoverReviewResult,
  CoverReviewScope,
  ExplicitFilterConfig,
  ExplicitLibraryStats,
  PlaybackOutput,
  PlaylistImportResult,
  PlaylistSummary,
  PlaylistSource,
  QueueEntryView,
  SearchResult,
  SmartShuffleState,
  SmartShuffleUpdateResponse,
  SpotifyDevice,
  SpotifyFollowState,
  SpotifyPlaybackState,
  Track,
  TrackLinksPatch,
  TrackSource,
  DownloadPriority,
  DownloadQueueEntry,
  PlaylistDownloadPriority,
} from '../types.js';
import { isCanonicalCategory, type AutocategorizeSummary, type ClassifierService } from './classifier.js';
import type { CoverCacheService } from './coverCache.js';
import { normalizeTrackDedupeKey, type DiscoveryService } from './discovery.js';
import { DisplayPowerService, type DisplayStatus, type KioskPowerStatus } from './displayPower.js';
import type { MediaHealthService } from './mediaHealth.js';
import type { YoutubeRemoteLoginService } from './youtubeRemoteLogin.js';
import { sanitizeYtdlpError, YtdlpError } from '../lib/ytdlpErrors.js';
import { isDownloadPriority, type DownloadManager } from './downloads.js';
import type { LyricsPrefetchSummary, LyricsService } from './lyrics.js';
import { PlaylistError, type PlaylistRepository } from './playlists.js';
import { QueueError, type QueueService } from './queue.js';
import {
  findSpotifyMatch,
  groupAndRankSearchResults,
  isSpotifyResultRelevant,
  scoreSpotifyCandidate,
} from '../lib/trackMatch.js';
import {
  pickYoutubeVideoCandidate,
  youtubeQueryFor,
  youtubeVideoQueryFor,
} from '../lib/youtubeMatch.js';
import { SpotifyError, type SpotifyService } from './spotify.js';
import type { TrackRepository } from './tracks.js';
import type { ExtractedPlaylist, MediaProvider } from './ytdlp.js';

export type SearchSource = 'all' | TrackSource;

export interface SearchResponse {
  results: SearchResult[];
  errors: Partial<Record<TrackSource, string>>;
}

export interface EnqueueRequest {
  /** Untrusted payload (validated by `sanitizeResult`). */
  result: unknown;
  requesterId: string;
  requesterName: string;
  /** Mirror the song into the shared Spotify playlist (false when it was imported from there). */
  syncSpotify?: boolean;
  /** Place the track at #1 of the Host sovereign block (requires Host authentication at the API boundary). */
  playNext?: boolean;
  /** True when the caller is authenticated as Host (bypasses guest request limits). */
  bypassGuestLimits?: boolean;
  /** True when the Host explicitly confirms overriding playback/content blocks. */
  force?: boolean;
}

export interface JukeboxEvents {
  output: [output: PlaybackOutput];
  follow: [state: SpotifyFollowState];
  follow_progress: [positionSec: number, paused: boolean];
  /** `targetClientId` limits the toast to one guest (e.g. who requested a skipped track, #94). */
  notice: [message: string, error: boolean, targetClientId?: string];
  kiosk_control: [control: KioskControl];
  kiosk_settings: [settings: KioskSettings];
  guest_limits: [limits: GuestLimitsConfig];
  explicit_filter: [filter: ExplicitFilterConfig];
  smart_shuffle: [state: SmartShuffleState];
  library_deleted: [trackIds: string[]];
  standby: [standby: boolean];
  debug_mode: [debugMode: boolean];
}

const MAX_BATCH = 50;
const MAX_ENQUEUE_ON_IMPORT = 50;
/** Queue entries right after now-playing that always download at `urgent`, even Smart Shuffle picks. */
const URGENT_LOOKAHEAD = 3;
const PLAYLIST_PRIORITIES: readonly PlaylistDownloadPriority[] = ['high', 'normal', 'low'];

function parsePlaylistPriority(raw: unknown, fallback: PlaylistDownloadPriority): PlaylistDownloadPriority {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string' && (PLAYLIST_PRIORITIES as readonly string[]).includes(raw)) {
    return raw as PlaylistDownloadPriority;
  }
  throw new PlaylistError('priority deve ser "high", "normal" ou "low"', 400);
}
const DEFAULT_PLAYLIST_IMPORT_MAX_TRACKS = 500;
const DEFAULT_SPOTIFY_POLL_MS = 10_000;
const DEFAULT_SPOTIFY_FOLLOW_IDLE_POLL_MS = 30_000;
const SPOTIFY_FOLLOW_QUEUE_REFRESH_MS = 25_000;
const SPOTIFY_FOLLOW_LOOKAHEAD_COUNT = 3;
const SPOTIFY_START_GRACE_MS = 5000;
/** Search results checked in parallel against the Spotify matcher, and how long search waits for them (#94). */
const AVAILABILITY_CONCURRENCY = 4;
const AVAILABILITY_BUDGET_MS = 2500;
const MAX_SPOTIFY_MATCH_CACHE = 500;
const PLAYLIST_NOT_FOUND_RE = /private|privad|does not exist|not exist|not found|404|unavailable|inacess|incomplete/i;

/** Official Spotify album art images always use the `ab67616d` media-type prefix (#124). */
const SPOTIFY_ALBUM_PREFIX = 'ab67616d';
/** Spotify playlist/mix/editorial hosts whose images never represent a single album (#85, #124). */
const SPOTIFY_PLAYLIST_HOST_RE =
  /(?:mosaic|daily-mix|seeded-session-images|lineup-images|newjams-images|charts-images)\.scdn\.co\/|(?:pickasso|thisis-images|wrapped-images|blend-playlist-covers)\.spotifycdn\.com\//i;
/** Known Spotify non-album image prefixes (custom playlist, editorial playlist, generated mix/radio). */
const SPOTIFY_PLAYLIST_PREFIX_RE = /\/image\/ab67(?:706c|706f|c0de)/i;
/** 40-char Spotify CDN image id: `<8-char type><8-char size><24-char asset id>`. */
const SPOTIFY_HEX40_IMAGE_RE = /(?:scdn\.co|spotifycdn\.com)\/image\/([a-f0-9]{8})([a-f0-9]{8})([a-f0-9]{24})/i;
const SPOTIFY_GENERIC_IMAGE_RE = /(?:scdn\.co|spotifycdn\.com)\/image\/([A-Za-z0-9]+)/i;

/** True when `url` is a known Spotify official album cover (`ab67616d...`). */
export function isSpotifyAlbumCover(url: string | null | undefined): boolean {
  if (!url) return false;
  const match = url.match(SPOTIFY_HEX40_IMAGE_RE);
  return Boolean(match && match[1]!.toLowerCase() === SPOTIFY_ALBUM_PREFIX);
}

/** True when `url` looks like a playlist/mix/mosaic/editorial cover rather than a track's own album art (#85, #124). */
export function isPlaylistStyleCover(url: string | null | undefined): boolean {
  if (!url) return false;
  if (SPOTIFY_PLAYLIST_HOST_RE.test(url) || SPOTIFY_PLAYLIST_PREFIX_RE.test(url)) return true;
  const hex40 = url.match(SPOTIFY_HEX40_IMAGE_RE);
  if (hex40 && hex40[1]!.toLowerCase() !== SPOTIFY_ALBUM_PREFIX) return true;
  return false;
}

/**
 * Resolution- and CDN-host-independent identity of a cover image (#85, #124).
 * Strips the 8-char size code inside 40-char Spotify hashes so 300px and 640px match.
 */
export function coverKey(url: string): string {
  const hex40 = url.match(SPOTIFY_HEX40_IMAGE_RE);
  if (hex40) return `${hex40[1]!.toLowerCase()}:${hex40[3]!.toLowerCase()}`;
  const generic = url.match(SPOTIFY_GENERIC_IMAGE_RE);
  return generic ? generic[1]!.toLowerCase() : url.trim();
}

const remoteCoverOf = (track: Track, isLocalUrl?: (u: string | null | undefined) => boolean): string | null => {
  if (track.thumbnailSource?.trim()) return track.thumbnailSource.trim();
  if (track.thumbnail?.trim() && !(isLocalUrl?.(track.thumbnail) ?? track.thumbnail.startsWith('/api/covers/'))) {
    return track.thumbnail.trim();
  }
  return null;
};

/**
 * Covers shared across different artists, different albums of the same artist, or >= 3 albumless
 * tracks (catches legacy playlist contamination including single-artist "This Is..." playlists, #124).
 */
function sharedAcrossAlbums(tracks: readonly Track[], isLocalUrl?: (u: string | null | undefined) => boolean): Set<string> {
  const groups = new Map<string, Track[]>();
  for (const track of tracks) {
    const remote = remoteCoverOf(track, isLocalUrl);
    if (!remote) continue;
    const key = coverKey(remote);
    const group = groups.get(key);
    if (group) group.push(track);
    else groups.set(key, [track]);
  }
  const shared = new Set<string>();
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    const artists = new Set(group.map((t) => t.artist.trim().toLowerCase()));
    const nonEmptyAlbums = new Set(group.map((t) => t.album?.trim().toLowerCase()).filter(Boolean));
    const hasNullAlbum = group.some((t) => !t.album?.trim());
    const sameAlbum = nonEmptyAlbums.size === 1 && !hasNullAlbum;
    if (artists.size > 1 && !sameAlbum) {
      shared.add(key);
      continue;
    }
    if (nonEmptyAlbums.size > 1) {
      shared.add(key);
      continue;
    }
    if (group.length >= 3 && nonEmptyAlbums.size === 0) {
      shared.add(key);
    }
  }
  return shared;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Raw diagnostic text for logs (yt-dlp stderr when available, otherwise the message). */
function errorDetail(err: unknown): string {
  return err instanceof YtdlpError ? `${err.kind}: ${err.detail}` : errorMessage(err);
}

/**
 * Resolves the boot-time playback output.
 * Always defaults to `spotify_follow` whenever Spotify is connected with `user-read-playback-state`
 * so the kiosk wakes up in "Aguardando Spotify" mode, regardless of the previous session's output.
 */
function resolveBootPlaybackOutput(spotifyConnected: boolean, spotifyReadAuthorized: boolean): PlaybackOutput {
  if (spotifyConnected && spotifyReadAuthorized) {
    return { type: 'spotify_follow', deviceName: null };
  }
  return { type: 'local' };
}

/** Orchestrates search, cache, downloads, queue and the Spotify shared playlist / Connect playback. */
export class Jukebox extends EventEmitter<JukeboxEvents> {
  private importTimer: NodeJS.Timeout | null = null;
  private spotifyPollTimer: NodeJS.Timeout | null = null;
  private spotifyPollIntervalMs = DEFAULT_SPOTIFY_POLL_MS;
  private spotifyPollInFlight = false;
  private followPollTimer: NodeJS.Timeout | null = null;
  private followPollInFlight = false;
  private followIdlePollMs = DEFAULT_SPOTIFY_FOLLOW_IDLE_POLL_MS;
  private followQueueRefreshMs = SPOTIFY_FOLLOW_QUEUE_REFRESH_MS;
  private followNowPlayingTrackId: string | null = null;
  private followNowPlayingUri: string | null = null;
  private followPositionSec = 0;
  private followPaused = true;
  private followUpdatedAt = 0;
  private followDeviceName: string | null = null;
  private followUpNextTrackIds: string[] = [];
  private followLastQueueFetchAtMs = 0;
  private spotifyPlaySeq = 0;
  private outputGen = 0;
  private outputSwitchChain: Promise<unknown> = Promise.resolve();
  private readonly spotifyUnavailableTrackIds = new Set<string>();
  /** `source:sourceId` → validated Spotify URI (null = no match), shared by search and enqueue (#94). */
  private readonly spotifyMatchCache = new Map<string, string | null>();
  private activeSpotifyQueueId: number | null = null;
  private activeSpotifyTrackUri: string | null = null;
  private suppressedSpotifyUri: string | null = null;
  private spotifyStartedAtMs = 0;
  private spotifySeenPlaying = false;
  private spotifyLastProgressMs = 0;
  private consecutiveSpotifyMisses = 0;
  private _autoDjEnabled: boolean;
  private _autoDjMode: AutoDjMode;
  private _autoDjCategory: string | null;
  private _autoDjSubgenre: string | null;
  private _autoDjPlaylistId: string | null;
  private pendingAutoDjTrackId: string | null = null;
  private pendingAutoDjSeedSignature: string | null = null;
  private suppressAutoDjDrainedOnce = false;
  private _smartShuffleEnabled: boolean;
  private smartShuffleGen = 0;
  private smartShuffleInFlight: Promise<Track[]> | null = null;
  private smartShuffleNeedsRecheck = false;
  private smartShuffleCooldownUntil = 0;
  private lastEmptyReplenishKey: string | null = null;
  private lastSmartShuffleVibeKey: string | null = null;
  public smartShuffleErrorCooldownMs = 15_000;
  private _playbackOutput: PlaybackOutput;
  private _kioskSettings: KioskSettings;
  private _guestLimits: GuestLimitsConfig;
  private _explicitFilter: ExplicitFilterConfig;
  private _standby: boolean;
  private autoStandbyTimer: NodeJS.Timeout | null = null;
  private standbyEnteredAtMs = 0;
  private standbyFollowSuppressWakeUri: string | null = null;
  private standbyPowerMonitorTimer: NodeJS.Timeout | null = null;
  private standbyPowerCheckInFlight = false;
  public standbyTransitionGraceMs = 5_000;
  public standbyPowerPollMs = 3_000;
  public standbySpotifyPollMs = 15_000;
  public displayPower: DisplayPowerService = new DisplayPowerService();
  private autocategorizeInFlight: Promise<AutocategorizeSummary> | null = null;
  private autocategorizeInFlightForce = false;
  private readonly classifyingPromises = new Map<string, Promise<void>>();
  private readonly pendingClassifications = new Set<Promise<void>>();
  public playlistImportMaxTracks = DEFAULT_PLAYLIST_IMPORT_MAX_TRACKS;
  /** Auto-prefetch lyrics after downloads/imports so tracks keep lyrics offline (#64). */
  public lyricsPrefetchEnabled = true;
  /** yt-dlp/YouTube diagnostics and cookies management for the Host panel (#92). */
  public mediaHealth?: MediaHealthService;
  /** Interactive YouTube login mirrored from TV Chromium to `/remote` via local CDP (#125). */
  public youtubeRemoteLogin?: YoutubeRemoteLoginService;
  /** Local disk cache for downloaded album covers (`/api/covers/...`) (#124). */
  public coverCache?: CoverCacheService;
  /** Minimum delay (ms) between consecutive Spotify lookups during cover backfill (#185). */
  public coverReviewSpotifyPacingMs = 250;
  /** Root data directory; disk deletions on track removal are strictly confined inside this path (#150). */
  public dataDir?: string;
  /** Structured local debug logger & telemetry (#193). */
  public debugLogger?: DebugLogger;
  private healthMonitorTimer: NodeJS.Timeout | null = null;
  private healthExtraProvider?: () => Record<string, unknown>;
  private lyricsBackfill: Promise<LyricsPrefetchSummary> | null = null;

  constructor(
    readonly tracks: TrackRepository,
    readonly queue: QueueService,
    readonly downloads: DownloadManager,
    readonly media: MediaProvider,
    readonly spotify: SpotifyService,
    readonly lyrics: LyricsService,
    private readonly log: (msg: string) => void = console.log,
    readonly settings?: Settings,
    readonly classifier?: ClassifierService,
    readonly playlists?: PlaylistRepository,
    public discovery?: DiscoveryService,
  ) {
    super();
    this._autoDjEnabled = this.settings?.get<boolean>('autoDjEnabled') ?? false;
    const savedMode = this.settings?.get<string>('autoDjMode');
    this._autoDjMode =
      savedMode === 'category' || savedMode === 'playlist' || savedMode === 'random' ? savedMode : 'vibe';
    this._autoDjCategory = this.settings?.get<string | null>('autoDjCategory') ?? null;
    this._autoDjSubgenre = this.settings?.get<string | null>('autoDjSubgenre') ?? null;
    this._autoDjPlaylistId = this.settings?.get<string | null>('autoDjPlaylistId') ?? null;
    this._smartShuffleEnabled = this.settings?.get<boolean>('smartShuffleEnabled') ?? false;
    if (this._autoDjMode === 'playlist' && this._autoDjPlaylistId && this.playlists && !this.playlists.get(this._autoDjPlaylistId)) {
      this._autoDjMode = 'vibe';
      this._autoDjPlaylistId = null;
      this.settings?.set('autoDjMode', 'vibe');
      this.settings?.set('autoDjPlaylistId', null);
    }
    this._playbackOutput = resolveBootPlaybackOutput(
      spotify.connected,
      spotify.playbackReadAuthorized,
    );
    this._kioskSettings = normalizeKioskSettings(this.settings?.get<unknown>('kiosk_settings'));
    this._guestLimits = normalizeGuestLimits(this.settings?.get<unknown>('guest_limits'));
    this._explicitFilter = normalizeExplicitFilter(this.settings?.get<unknown>('explicit_filter'));
    this._standby = this.settings?.get<boolean>('kiosk_standby') === true;
    if (this._standby) {
      this.standbyEnteredAtMs = Date.now();
    }
    queue.setPlayablePredicate((track) => this.isTrackPlayable(track));
    downloads.on('ready', (track) => {
      if (this._playbackOutput.type !== 'spotify_follow') {
        const advanced = queue.advanceIfIdle();
        if (!advanced && queue.isIdleWithoutPlayable() && !this.queue.hasActiveClearUndo()) {
          this.maybeEnqueueAutoDj();
        } else if (!advanced && this.hasActiveTrack(new Set([track.id]))) {
          this.scheduleUrgentPromotion();
        }
      } else if (this.isFollowTrackedId(track.id)) {
        const isCurrent = track.id === this.followNowPlayingTrackId;
        const isImmediateNext = track.id === this.followUpNextTrackIds[0];
        this.downloads.prioritizeVideo(track.id, isCurrent || isImmediateNext ? 'urgent' : 'high', { front: isCurrent });
        this.emit('follow', this.spotifyFollowState);
      }
      void this.classifyTrackInBackground(track.id);
      this.prefetchLyricsInBackground(track);
    });
    downloads.on('video', (track) => {
      if (this.isFollowTrackedId(track.id)) {
        this.emit('follow', this.spotifyFollowState);
      }
    });
    downloads.on('failed', (track) => {
      this.debugLogger?.recordError('ytdlp_error', 'ytdlp_download_failed', {
        trackId: track.id,
        youtubeId: track.youtubeId ?? null,
        title: track.title,
        error: track.error ?? 'Erro desconhecido no download',
      });
      if (
        this._playbackOutput.type !== 'spotify_follow' &&
        this.hasActiveTrack(new Set([track.id])) &&
        queue.isIdleWithoutPlayable() &&
        !this.queue.hasActiveClearUndo()
      ) {
        this.maybeEnqueueAutoDj();
      }
      if (this.isFollowTrackedId(track.id)) {
        this.emit('follow', this.spotifyFollowState);
      }
    });
    queue.on('started', (entry) => {
      if (this._playbackOutput.type === 'spotify') {
        if (this.activeSpotifyTrackUri) {
          this.suppressedSpotifyUri = this.activeSpotifyTrackUri;
        }
        this.resetSpotifyActiveState();
        void this.playCurrentOnSpotify(entry);
        this.ensureCurrentVideoForSpotify(entry.trackId);
      } else if (this._playbackOutput.type === 'local') {
        this.downloads.prioritizeVideo(entry.trackId, 'urgent', { front: true });
        if (this._standby) {
          if (entry.requesterId === 'spotify') {
            // Background Spotify shared-playlist import must not wake the TV in standby.
            this.queue.reportProgress(0, true);
          } else {
            this.wakeFromStandby('playback_started');
          }
        }
      }
      this.suppressAutoDjDrainedOnce = false;
      this.refreshAutoStandbyTimer();
      if (this._smartShuffleEnabled) {
        this.lastEmptyReplenishKey = null;
        void this.maybeReplenishSmartShuffle();
      }
    });
    queue.on('ended', (entry) => {
      this.suppressAutoDjDrainedOnce = false;
      const latest = this.tracks.get(entry.trackId);
      if (latest && !this.tracks.isCached(latest)) {
        try {
          this.downloads.ensure(latest.id, 'normal');
        } catch (err) {
          this.log(`[downloads] falha ao baixar faixa finalizada (${latest.title}): ${errorMessage(err)}`);
        }
      }
      if (this._smartShuffleEnabled) {
        void this.maybeReplenishSmartShuffle();
      }
    });
    queue.on('progress', (_positionSec, paused) => {
      if (this._standby && this._playbackOutput.type === 'local' && !paused) {
        this.wakeFromStandby('local_progress');
      }
      this.refreshAutoStandbyTimer();
    });
    queue.on('cleared', () => {
      // Cancel any in-flight Smart Shuffle pass and prevent immediate Auto-DJ refill on clearQueue.
      this.pendingAutoDjTrackId = null;
      this.pendingAutoDjSeedSignature = null;
      this.lastSmartShuffleVibeKey = null;
      this.lastEmptyReplenishKey = null;
      this.suppressAutoDjDrainedOnce = this.queue.isIdleWithoutPlayable();
      this.smartShuffleGen += 1;
      this.smartShuffleNeedsRecheck = false;
    });
    queue.on('change', () => {
      this.scheduleUrgentPromotion();
      this.refreshAutoStandbyTimer();
      if (this._smartShuffleEnabled) {
        void this.maybeReplenishSmartShuffle();
      }
    });
    queue.on('drained', () => {
      this.refreshAutoStandbyTimer();
      if (this._playbackOutput.type === 'spotify_follow') return;
      if (this.suppressAutoDjDrainedOnce) {
        this.suppressAutoDjDrainedOnce = false;
        return;
      }
      const autoAdded = this.maybeEnqueueAutoDj();
      if (!autoAdded && this._playbackOutput.type === 'spotify') {
        if (this.activeSpotifyTrackUri) {
          this.suppressedSpotifyUri = this.activeSpotifyTrackUri;
        }
        this.resetSpotifyActiveState();
        this.startSpotifyPolling();
      }
    });
  }

  get playbackOutput(): PlaybackOutput {
    return this._playbackOutput;
  }

  get spotifyFollowState(): SpotifyFollowState {
    if (this._playbackOutput.type !== 'spotify_follow') {
      return { active: false, deviceName: null, nowPlaying: null, upNext: [] };
    }
    const currentTrack = this.followNowPlayingTrackId ? this.tracks.get(this.followNowPlayingTrackId) : null;
    const upNext: Track[] = [];
    for (const id of this.followUpNextTrackIds) {
      const t = this.tracks.get(id);
      if (t) upNext.push(t);
    }
    const nowMs = Date.now();
    const elapsedSec =
      !this.followPaused && this.followUpdatedAt > 0
        ? Math.min(15, Math.max(0, (nowMs - this.followUpdatedAt) / 1000))
        : 0;
    const rawProjectedSec = this.followPositionSec + elapsedSec;
    const projectedPositionSec =
      currentTrack?.durationSec && currentTrack.durationSec > 0
        ? Math.min(currentTrack.durationSec, rawProjectedSec)
        : rawProjectedSec;
    return {
      active: true,
      deviceName: this.followDeviceName ?? this._playbackOutput.deviceName,
      nowPlaying: currentTrack
        ? {
            track: currentTrack,
            positionSec: projectedPositionSec,
            paused: this.followPaused,
            updatedAt: nowMs,
          }
        : null,
      upNext,
    };
  }

  private isFollowTrackedId(trackId: string): boolean {
    if (this._playbackOutput.type !== 'spotify_follow') return false;
    return this.followNowPlayingTrackId === trackId || this.followUpNextTrackIds.includes(trackId);
  }

  get kioskSettings(): KioskSettings {
    return {
      ...this._kioskSettings,
      gesture: { ...this._kioskSettings.gesture },
    };
  }

  get standby(): boolean {
    return this._standby;
  }

  /**
   * Transitions the Kiosk display into or out of standby (`os/jkbox-display.sh off|on`),
   * persisting the state in SQLite and broadcasting over WebSocket.
   * Display power commands run asynchronously so local audio playback never blocks.
   */
  setStandby(on: boolean, reason = 'manual'): boolean {
    const changed = this._standby !== on;
    this._standby = on;
    this.settings?.set('kiosk_standby', on);

    if (on) {
      this.standbyEnteredAtMs = Date.now();
      if (changed) {
        const alreadyPlayingFollow =
          this._playbackOutput.type === 'spotify_follow' &&
          this.followNowPlayingUri !== null &&
          !this.followPaused;
        this.standbyFollowSuppressWakeUri =
          reason !== 'auto_standby' && alreadyPlayingFollow ? this.followNowPlayingUri : null;
      }
      const np = this.queue.state().nowPlaying;
      if (this._playbackOutput.type === 'local' && np && !np.paused) {
        this.queue.reportProgress(np.positionSec, true);
      }
      if (this._playbackOutput.type === 'local') {
        this.emit('kiosk_control', { action: 'pause' });
      }
      void this.displayPower.setPower('off');
      this.startStandbyPowerMonitor();
    } else {
      this.standbyFollowSuppressWakeUri = null;
      this.stopStandbyPowerMonitor();
      void this.displayPower.setPower('on');
    }

    if (this.spotifyPollTimer) {
      this.stopSpotifyPolling();
      this.startSpotifyPolling();
    }
    if (this.followPollTimer && this._playbackOutput.type === 'spotify_follow') {
      const delayMs = on
        ? Math.max(this.followIdlePollMs, this.standbySpotifyPollMs)
        : this.followPaused
          ? this.followIdlePollMs
          : this.spotifyPollIntervalMs;
      this.scheduleSpotifyFollowPoll(delayMs);
    }

    this.refreshAutoStandbyTimer();
    if (changed) {
      this.log(`[standby] ${on ? 'ativado' : 'desativado'} (${reason})`);
    }
    this.emit('standby', on);
    return changed;
  }

  /** Wakes the Kiosk from standby if currently sleeping (idempotent, non-blocking). */
  wakeFromStandby(reason = 'playback'): boolean {
    if (!this._standby) return false;
    return this.setStandby(false, reason);
  }

  private shouldWakeFromDisplayStatus(status: DisplayStatus): boolean {
    if (!this._standby) return false;
    if (status.backend === 'none') return false;
    if (Date.now() - this.standbyEnteredAtMs < this.standbyTransitionGraceMs) return false;
    return status.drm.trim().toLowerCase() === 'on' || status.panel === 'on';
  }

  private startStandbyPowerMonitor(): void {
    if (this.standbyPowerMonitorTimer || this.standbyPowerPollMs <= 0) return;
    this.standbyPowerMonitorTimer = setInterval(() => {
      if (!this._standby) {
        this.stopStandbyPowerMonitor();
        return;
      }
      if (Date.now() - this.standbyEnteredAtMs < this.standbyTransitionGraceMs) return;
      if (this.standbyPowerCheckInFlight) return;
      this.standbyPowerCheckInFlight = true;
      void this.displayPower
        .getStatus()
        .then((status) => {
          if (this.shouldWakeFromDisplayStatus(status)) {
            this.wakeFromStandby('dpms_wake');
          }
        })
        .catch((err) => {
          this.log(`[standby] falha ao consultar status do display: ${errorMessage(err)}`);
        })
        .finally(() => {
          this.standbyPowerCheckInFlight = false;
        });
    }, this.standbyPowerPollMs);
    this.standbyPowerMonitorTimer.unref();
  }

  private stopStandbyPowerMonitor(): void {
    if (this.standbyPowerMonitorTimer) {
      clearInterval(this.standbyPowerMonitorTimer);
      this.standbyPowerMonitorTimer = null;
    }
  }

  async getPowerStatus(): Promise<KioskPowerStatus> {
    const status = await this.displayPower.getStatus();
    if (this.shouldWakeFromDisplayStatus(status)) {
      this.wakeFromStandby('dpms_wake');
    }
    return {
      standby: this._standby,
      ...status,
      lastError: this.displayPower.lastError,
    };
  }

  private isPlaybackIdleForAutoStandby(): boolean {
    if (this._playbackOutput.type === 'spotify_follow') {
      return !this.followNowPlayingTrackId || this.followPaused;
    }
    const np = this.queue.state().nowPlaying;
    return !np || np.paused;
  }

  private clearAutoStandbyTimer(): void {
    if (this.autoStandbyTimer) {
      clearTimeout(this.autoStandbyTimer);
      this.autoStandbyTimer = null;
    }
  }

  private refreshAutoStandbyTimer(reset = false): void {
    if (reset) this.clearAutoStandbyTimer();
    const minutes = this._kioskSettings.autoStandbyMinutes;
    if (this._standby || minutes <= 0 || !this.isPlaybackIdleForAutoStandby()) {
      this.clearAutoStandbyTimer();
      return;
    }
    if (this.autoStandbyTimer) return;
    const delayMs = Math.max(1, Math.round(minutes * 60_000));
    this.autoStandbyTimer = setTimeout(() => {
      this.autoStandbyTimer = null;
      if (!this._standby && this._kioskSettings.autoStandbyMinutes > 0 && this.isPlaybackIdleForAutoStandby()) {
        this.setStandby(true, 'auto_standby');
      }
    }, delayMs);
    this.autoStandbyTimer.unref();
  }

  updateKioskSettings(patch: KioskSettingsPatch): KioskSettings {
    const prevAutoStandby = this._kioskSettings.autoStandbyMinutes;
    this._kioskSettings = mergeKioskSettings(this._kioskSettings, patch);
    this.settings?.set('kiosk_settings', this._kioskSettings);
    if (this._kioskSettings.autoStandbyMinutes !== prevAutoStandby) {
      this.refreshAutoStandbyTimer(true);
    }
    const snapshot = this.kioskSettings;
    this.emit('kiosk_settings', snapshot);
    return snapshot;
  }

  get guestLimits(): GuestLimitsConfig {
    return { ...this._guestLimits };
  }

  updateGuestLimits(patch: GuestLimitsPatch): GuestLimitsConfig {
    this._guestLimits = mergeGuestLimits(this._guestLimits, patch);
    this.settings?.set('guest_limits', this._guestLimits);
    const snapshot = this.guestLimits;
    this.emit('guest_limits', snapshot);
    return snapshot;
  }

  get explicitFilter(): ExplicitFilterConfig {
    return { ...this._explicitFilter };
  }

  updateExplicitFilter(patch: ExplicitFilterPatch): {
    explicitFilter: ExplicitFilterConfig;
    removedFromQueue: number;
    skippedCurrent: boolean;
  } {
    const prevBlock = this._explicitFilter.blockExplicit;
    this._explicitFilter = mergeExplicitFilter(this._explicitFilter, patch);
    this.settings?.set('explicit_filter', this._explicitFilter);
    this.clearPendingAutoDj();

    let removedFromQueue = 0;
    let skippedCurrent = false;
    if (this._explicitFilter.blockExplicit) {
      const shouldRemoveQueued =
        patch.removeQueued === true ||
        (!prevBlock && this._explicitFilter.autoRemoveQueuedOnBlock);
      const shouldSkipCurrent = patch.skipCurrentIfExplicit === true;
      if (shouldRemoveQueued || shouldSkipCurrent) {
        const cleared = this.clearExplicitFromQueue({
          skipCurrent: shouldSkipCurrent,
          keepQueued: !shouldRemoveQueued,
        });
        removedFromQueue = cleared.removedFromQueue;
        skippedCurrent = cleared.skippedCurrent;
      }
    }

    const snapshot = this.explicitFilter;
    this.emit('explicit_filter', snapshot);
    this.queue.emit('change');
    return { explicitFilter: snapshot, removedFromQueue, skippedCurrent };
  }

  clearExplicitFromQueue(options: { skipCurrent?: boolean; keepQueued?: boolean } = {}): {
    removedFromQueue: number;
    skippedCurrent: boolean;
  } {
    const state = this.queue.state();
    let removedFromQueue = 0;
    if (!options.keepQueued) {
      for (const item of state.queue) {
        if (item.track.explicit) {
          this.queue.remove(item.id, 'host', true);
          removedFromQueue += 1;
        }
      }
    }
    let skippedCurrent = false;
    if (options.skipCurrent && state.nowPlaying?.item.track.explicit) {
      this.queue.skip();
      skippedCurrent = true;
    }
    return { removedFromQueue, skippedCurrent };
  }

  markTrackExplicit(
    trackId: string,
    options: { explicit: boolean; skipIfPlaying?: boolean; removeFromQueue?: boolean },
  ): { track: Track; removedFromQueue: number; skippedCurrent: boolean } {
    const track = this.tracks.get(trackId);
    if (!track) throw new QueueError('Faixa não encontrada', 404);
    this.tracks.update(track.id, {
      explicit: options.explicit,
      explicitManual: true,
      explicitSource: 'manual',
    });

    let removedFromQueue = 0;
    let skippedCurrent = false;
    if (options.explicit && (options.removeFromQueue || options.skipIfPlaying)) {
      const state = this.queue.state();
      if (options.removeFromQueue) {
        for (const item of state.queue) {
          if (item.trackId === track.id) {
            this.queue.remove(item.id, 'host', true);
            removedFromQueue += 1;
          }
        }
      }
      if (options.skipIfPlaying && state.nowPlaying?.item.trackId === track.id) {
        this.queue.skip();
        skippedCurrent = true;
      }
    }

    this.clearPendingAutoDj();
    this.queue.emit('change');
    return { track: this.tracks.get(track.id)!, removedFromQueue, skippedCurrent };
  }

  async detectExplicitForTrack(trackId: string, options: { force?: boolean } = {}) {
    const track = this.tracks.get(trackId);
    if (!track) throw new QueueError('Faixa não encontrada', 404);
    if (!this.classifier) throw new QueueError('Classificador indisponível', 500);
    const res = await this.classifier.detectExplicitForTrack(track, { force: options.force === true });
    if (res.updated && this.hasActiveTrack(new Set([trackId]))) {
      this.queue.emit('change');
    }
    return { ...res, track: this.tracks.get(trackId)! };
  }

  async detectExplicitLibrary(options: { force?: boolean; respectBudget?: boolean } = {}) {
    if (!this.classifier) throw new QueueError('Classificador indisponível', 500);
    const summary = await this.classifier.detectExplicitLibrary(options);
    return { ...summary, stats: this.tracks.getExplicitStats() };
  }

  getExplicitStats(): ExplicitLibraryStats {
    return this.tracks.getExplicitStats();
  }

  setSpotifyPollIntervalMs(ms: number): void {
    this.spotifyPollIntervalMs = Math.max(10, Math.round(ms));
    if (this.spotifyPollTimer) {
      this.stopSpotifyPolling();
      this.startSpotifyPolling();
    }
  }

  setSpotifyFollowPollIntervals(activeMs: number, idleMs?: number, queueRefreshMs?: number): void {
    this.spotifyPollIntervalMs = Math.max(10, Math.round(activeMs));
    if (idleMs !== undefined) this.followIdlePollMs = Math.max(10, Math.round(idleMs));
    if (queueRefreshMs !== undefined) this.followQueueRefreshMs = Math.max(0, Math.round(queueRefreshMs));
    if (this.followPollTimer) {
      this.stopSpotifyFollowPolling();
      this.scheduleSpotifyFollowPoll(this.followPaused ? this.followIdlePollMs : this.spotifyPollIntervalMs);
    }
  }

  async getSpotifyDevices(forceRefresh = false): Promise<{ devices: SpotifyDevice[]; playbackOutput: PlaybackOutput }> {
    const devices = await this.spotify.getDevices({ forceRefresh });
    return { devices, playbackOutput: this._playbackOutput };
  }

  setPlaybackOutput(deviceId: string | null): Promise<PlaybackOutput> {
    const run = this.outputSwitchChain.then(
      () => this.applyPlaybackOutput(deviceId),
      () => this.applyPlaybackOutput(deviceId),
    );
    this.outputSwitchChain = run.catch(() => undefined);
    return run;
  }

  setSpotifyFollowMode(): Promise<PlaybackOutput> {
    const run = this.outputSwitchChain.then(
      () => this.applySpotifyFollowMode(),
      () => this.applySpotifyFollowMode(),
    );
    this.outputSwitchChain = run.catch(() => undefined);
    return run;
  }

  private ensureCurrentVideoForSpotify(trackId: string): void {
    if (this._playbackOutput.type !== 'spotify') return;
    void this.downloads.ensureVideo(trackId).catch((err) => {
      this.log(`[video] falha ao preparar vídeo no modo Spotify Connect: ${errorMessage(err)}`);
    });
  }

  private commitSpotifyOutput(device: Pick<SpotifyDevice, 'id' | 'name'>): void {
    const wasFollow = this._playbackOutput.type === 'spotify_follow';
    this.stopSpotifyFollowPolling();
    if (wasFollow) {
      this.resetSpotifyFollowState();
    }
    this._playbackOutput = { type: 'spotify', deviceId: device.id, deviceName: device.name };
    this.settings?.set('playback_output', this._playbackOutput);
    this.suppressedSpotifyUri = null;
    this.consecutiveSpotifyMisses = 0;
    const current = this.queue.state().nowPlaying;
    if (current) {
      this.ensureCurrentVideoForSpotify(current.item.trackId);
    }
    this.emit('output', this._playbackOutput);
    if (wasFollow) {
      this.emit('follow', this.spotifyFollowState);
    }
    this.queue.emit('change');
  }

  private resetSpotifyActiveState(): void {
    this.activeSpotifyQueueId = null;
    this.activeSpotifyTrackUri = null;
    this.spotifySeenPlaying = false;
  }

  private resetSpotifyFollowState(): void {
    this.followNowPlayingTrackId = null;
    this.followNowPlayingUri = null;
    this.followPositionSec = 0;
    this.followPaused = true;
    this.followUpdatedAt = 0;
    this.followDeviceName = null;
    this.followUpNextTrackIds = [];
    this.followLastQueueFetchAtMs = 0;
  }

  private stopSpotifyFollowPolling(): void {
    if (this.followPollTimer) {
      clearTimeout(this.followPollTimer);
      this.followPollTimer = null;
    }
  }

  private scheduleSpotifyFollowPoll(delayMs: number): void {
    this.stopSpotifyFollowPolling();
    if (this._playbackOutput.type !== 'spotify_follow') return;
    this.followPollTimer = setTimeout(() => {
      this.followPollTimer = null;
      void this.pollSpotifyFollow();
    }, Math.max(10, delayMs));
    this.followPollTimer.unref();
  }

  private async applySpotifyFollowMode(): Promise<PlaybackOutput> {
    if (!this.spotify.configured) {
      throw new SpotifyError('Spotify não configurado (defina SPOTIFY_CLIENT_ID e SPOTIFY_CLIENT_SECRET)', 503);
    }
    if (!this.spotify.connected) {
      throw new SpotifyError('Conecte uma conta Spotify primeiro', 409);
    }
    if (!this.spotify.playbackReadAuthorized) {
      throw new SpotifyError(
        'Permissão de leitura do playback ausente no token. Clique em Reconectar Spotify.',
        403,
        'INSUFFICIENT_SCOPE',
      );
    }

    if (this._playbackOutput.type === 'spotify_follow') {
      void this.pollSpotifyFollow();
      return this._playbackOutput;
    }

    this.outputGen += 1;
    this.spotifyPlaySeq += 1;
    this.stopSpotifyPolling();
    this.resetSpotifyActiveState();
    this.suppressedSpotifyUri = null;
    this.consecutiveSpotifyMisses = 0;
    this.stopSpotifyFollowPolling();
    this.resetSpotifyFollowState();

    this._playbackOutput = { type: 'spotify_follow', deviceName: null };
    this.settings?.set('playback_output', this._playbackOutput);
    this.emit('output', this._playbackOutput);
    this.emit('follow', this.spotifyFollowState);
    this.queue.emit('change');

    await this.pollSpotifyFollow();
    return this._playbackOutput;
  }

  private resetToLocalOutput(pauseDeviceId?: string): PlaybackOutput {
    this.outputGen += 1;
    this.spotifyPlaySeq += 1;
    this.stopSpotifyPolling();
    this.stopSpotifyFollowPolling();
    const wasFollow = this._playbackOutput.type === 'spotify_follow';
    this.resetSpotifyFollowState();
    this._playbackOutput = { type: 'local' };
    this.settings?.set('playback_output', this._playbackOutput);
    this.resetSpotifyActiveState();
    this.suppressedSpotifyUri = null;
    this.consecutiveSpotifyMisses = 0;
    if (pauseDeviceId) {
      void this.spotify.pausePlayback(pauseDeviceId).catch((err) => {
        this.log(`[spotify-connect] falha ao pausar dispositivo anterior: ${errorMessage(err)}`);
      });
    }
    if (wasFollow) {
      const advanced = this.queue.advanceIfIdle();
      if (!advanced && this._autoDjEnabled && this.queue.isIdleWithoutPlayable()) {
        this.maybeEnqueueAutoDj();
      }
    }
    const current = this.queue.state().nowPlaying;
    if (current) {
      try {
        this.downloads.ensure(current.item.trackId);
        this.downloads.prioritizeVideo(current.item.trackId, 'urgent', { front: true });
      } catch (err) {
        this.log(`[spotify-connect] falha ao garantir download local: ${errorMessage(err)}`);
      }
    }
    this.emit('output', this._playbackOutput);
    this.emit('follow', this.spotifyFollowState);
    this.queue.emit('change');
    return this._playbackOutput;
  }

  private markSpotifyTrackPlaying(queueId: number, uri: string, positionMs: number): void {
    this.activeSpotifyQueueId = queueId;
    this.activeSpotifyTrackUri = uri;
    this.suppressedSpotifyUri = null;
    this.spotifyStartedAtMs = Date.now();
    this.spotifySeenPlaying = false;
    this.spotifyLastProgressMs = positionMs;
    this.queue.reportProgress(positionMs / 1000, false);
    this.startSpotifyPolling();
  }

  private async applyPlaybackOutput(deviceId: string | null): Promise<PlaybackOutput> {
    const prev = this._playbackOutput;
    if (deviceId === null) {
      return this.resetToLocalOutput(prev.type === 'spotify' ? prev.deviceId : undefined);
    }

    const gen = ++this.outputGen;
    const seq = ++this.spotifyPlaySeq;
    const restorePrevPollingIfNeeded = () => {
      if (this._playbackOutput.type === 'spotify_follow') {
        this.scheduleSpotifyFollowPoll(this.spotifyPollIntervalMs);
        return;
      }
      const current = this.queue.state().nowPlaying;
      if (
        this._playbackOutput.type === 'spotify' &&
        current &&
        !current.paused &&
        this.activeSpotifyQueueId === current.item.id
      ) {
        this.startSpotifyPolling();
      }
    };

    try {
      const devices = await this.spotify.getDevices();
      if (gen !== this.outputGen || !this.spotify.connected) {
        return this._playbackOutput;
      }

      const device = devices.find((d) => d.id === deviceId);
      if (!device) {
        throw new SpotifyError('Dispositivo Spotify Connect não encontrado ou indisponível', 404, 'NO_ACTIVE_DEVICE');
      }

      if (prev.type === 'spotify' && prev.deviceId === device.id) {
        if (prev.deviceName !== device.name) {
          this.commitSpotifyOutput(device);
        }
        return this._playbackOutput;
      }

      const nowPlaying = this.queue.state().nowPlaying;
      const shouldPlay = Boolean(nowPlaying && !nowPlaying.paused);
      this.stopSpotifyPolling();
      this.stopSpotifyFollowPolling();

      if (prev.type === 'spotify' && shouldPlay && nowPlaying && this.activeSpotifyQueueId === nowPlaying.item.id) {
        await this.spotify.transferPlayback(device.id, true);
        if (seq !== this.spotifyPlaySeq || gen !== this.outputGen || this._playbackOutput.type !== 'spotify') {
          return this._playbackOutput;
        }
        const positionMs = Math.round(nowPlaying.positionSec * 1000);
        this.spotifyStartedAtMs = Date.now();
        this.spotifySeenPlaying = false;
        this.spotifyLastProgressMs = positionMs;
        this.commitSpotifyOutput(device);
        this.startSpotifyPolling();
        return this._playbackOutput;
      }

      if (shouldPlay && nowPlaying) {
        const positionMs = Math.round(nowPlaying.positionSec * 1000);
        const uri = await this.resolveSpotifyUri(nowPlaying.item.track);
        if (seq !== this.spotifyPlaySeq || gen !== this.outputGen) {
          return this._playbackOutput;
        }

        if (!uri) {
          // Validate account/device permissions (e.g. 403 PREMIUM_REQUIRED / 404 NO_ACTIVE_DEVICE) before switching.
          await this.spotify.transferPlayback(device.id, false);
          if (seq !== this.spotifyPlaySeq || gen !== this.outputGen) {
            return this._playbackOutput;
          }
          this.commitSpotifyOutput(device);
          if (this.queue.state().nowPlaying?.item.id === nowPlaying.item.id) {
            this.skipUnavailableOnSpotify(nowPlaying.item);
          }
          return this._playbackOutput;
        }

        await this.spotify.playTrack(uri, device.id, positionMs);
        if (seq !== this.spotifyPlaySeq || gen !== this.outputGen) {
          return this._playbackOutput;
        }
        this.commitSpotifyOutput(device);
        const latest = this.queue.state().nowPlaying;
        if (latest?.item.id === nowPlaying.item.id) {
          this.markSpotifyTrackPlaying(nowPlaying.item.id, uri, positionMs);
        } else if (latest && !latest.paused) {
          void this.playCurrentOnSpotify(latest.item, Math.round(latest.positionSec * 1000));
        } else if (!latest) {
          this.queue.advanceIfIdle();
        }
        return this._playbackOutput;
      }

      await this.spotify.transferPlayback(device.id, false);
      if (seq !== this.spotifyPlaySeq || gen !== this.outputGen) {
        return this._playbackOutput;
      }
      this.commitSpotifyOutput(device);
      if (!this.queue.state().nowPlaying) {
        this.queue.advanceIfIdle();
      }
      if (!this.queue.state().nowPlaying) {
        this.startSpotifyPolling();
      }
      return this._playbackOutput;
    } catch (err) {
      if (seq === this.spotifyPlaySeq && gen === this.outputGen) {
        restorePrevPollingIfNeeded();
      }
      throw err;
    }
  }

  async pauseSpotifyPlayback(): Promise<void> {
    if (this._playbackOutput.type !== 'spotify') {
      throw new SpotifyError('Saída ativa não é um dispositivo Spotify Connect', 409);
    }
    await this.spotify.pausePlayback(this._playbackOutput.deviceId);
    const current = this.queue.state().nowPlaying;
    if (current) this.queue.reportProgress(current.positionSec, true);
  }

  async resumeSpotifyPlayback(): Promise<void> {
    if (this._playbackOutput.type !== 'spotify') {
      throw new SpotifyError('Saída ativa não é um dispositivo Spotify Connect', 409);
    }
    const current = this.queue.state().nowPlaying;
    if (current && this.activeSpotifyQueueId !== current.item.id) {
      await this.playCurrentOnSpotify(current.item, Math.round(current.positionSec * 1000));
      return;
    }
    await this.spotify.resumePlayback(this._playbackOutput.deviceId);
    if (current) {
      this.queue.reportProgress(current.positionSec, false);
      this.startSpotifyPolling();
    }
  }

  async setSpotifyVolume(volume: number): Promise<number> {
    if (this._playbackOutput.type !== 'spotify') {
      throw new SpotifyError('Saída ativa não é um dispositivo Spotify Connect', 409);
    }
    const clamped = Math.max(0, Math.min(100, Math.round(volume)));
    await this.spotify.setVolume(clamped, this._playbackOutput.deviceId);
    return clamped;
  }

  disconnectSpotify(): void {
    this.spotify.disconnect();
    if (this._playbackOutput.type === 'spotify' || this._playbackOutput.type === 'spotify_follow') {
      this.resetToLocalOutput();
    }
  }

  private isTrackPlayable(track: Track): boolean {
    return track.status === 'ready' || this._playbackOutput.type === 'spotify';
  }

  /** Resumes Spotify Connect playback/polling or starts Auto-DJ after a server restart when idle. */
  syncStartupPlayback(): void {
    if (this._standby) {
      this.standbyEnteredAtMs = Date.now();
      const np = this.queue.state().nowPlaying;
      if (this._playbackOutput.type === 'local' && np && !np.paused) {
        this.queue.reportProgress(np.positionSec, true);
      }
      // Re-apply display off on boot/OTA so a reboot never lights up the TV while in standby.
      void this.displayPower.setPower('off');
      this.startStandbyPowerMonitor();
      if (this._playbackOutput.type === 'spotify_follow') {
        void this.pollSpotifyFollow();
      } else if (this._playbackOutput.type === 'spotify' && !np) {
        this.startSpotifyPolling();
      }
      return;
    }
    this.refreshAutoStandbyTimer();
    if (this._playbackOutput.type === 'spotify_follow') {
      void this.pollSpotifyFollow();
      return;
    }
    this.queue.advanceIfIdle();
    this.promoteActiveQueueDownloads();
    if (this._smartShuffleEnabled) {
      void this.maybeReplenishSmartShuffle();
    }
    if (this._playbackOutput.type !== 'spotify') {
      if (this._autoDjEnabled && this.queue.isIdleWithoutPlayable()) {
        this.maybeEnqueueAutoDj();
      }
      return;
    }
    const current = this.queue.state().nowPlaying;
    if (!current) {
      if (this._autoDjEnabled && this.queue.isIdleWithoutPlayable() && this.maybeEnqueueAutoDj()) {
        return;
      }
      this.startSpotifyPolling();
      return;
    }
    this.ensureCurrentVideoForSpotify(current.item.trackId);
    if (this.activeSpotifyQueueId === current.item.id) return;
    void this.playCurrentOnSpotify(current.item, Math.round(current.positionSec * 1000));
  }

  private async resolveSpotifyUri(track: Track): Promise<string | null> {
    if (track.spotifyUri) return track.spotifyUri;
    if (track.source === 'spotify') return `spotify:track:${track.sourceId}`;
    const match = await findSpotifyMatch(track, this.spotify);
    if (match?.spotifyUri) {
      this.tracks.update(track.id, { spotifyUri: match.spotifyUri });
      return match.spotifyUri;
    }
    return null;
  }

  /** Skips a track Spotify can't play: kept out of "Já tocou" and the requester gets a direct toast (#94). */
  private skipUnavailableOnSpotify(entry: QueueEntryView): void {
    this.spotifyUnavailableTrackIds.add(entry.track.id);
    this.consecutiveSpotifyMisses += 1;
    const msg = `"${entry.track.title}" não está no Spotify e foi pulada.`;
    this.log(`[spotify-connect] ${msg}`);
    this.queue.skipUnavailable();
    this.emit('notice', msg, true, entry.requesterId);
  }

  /** Cheap availability on the active output from what is already known (no network). */
  private knownPlayable(result: SearchResult): boolean | undefined {
    if (this._playbackOutput.type !== 'spotify') return true;
    if (result.source === 'spotify' || result.spotifyUri) return true;
    const track = result.trackId ? this.tracks.get(result.trackId) : this.tracks.findBySource(result.source, result.sourceId);
    if (track?.spotifyUri) return true;
    if (track && this.spotifyUnavailableTrackIds.has(track.id)) return false;
    const key = `${result.source}:${result.sourceId}`;
    if (this.spotifyMatchCache.has(key)) return this.spotifyMatchCache.get(key) !== null;
    return undefined;
  }

  /**
   * Whether the active output can play `result` (#94). Spotify Connect needs a validated match
   * (`findSpotifyMatch`); `undefined` when Spotify couldn't be asked (don't block the guest on it).
   */
  async playableOnOutput(input: unknown): Promise<boolean | undefined> {
    const result = sanitizeResult(input);
    if (!result) return undefined;
    const known = this.knownPlayable(result);
    if (known !== undefined) return known;
    const key = `${result.source}:${result.sourceId}`;
    try {
      const match = await findSpotifyMatch(result, this.spotify);
      const uri = match?.spotifyUri ?? null;
      if (this.spotifyMatchCache.size >= MAX_SPOTIFY_MATCH_CACHE) {
        const oldest = this.spotifyMatchCache.keys().next().value;
        if (oldest !== undefined) this.spotifyMatchCache.delete(oldest);
      }
      this.spotifyMatchCache.set(key, uri);
      return uri !== null;
    } catch (err) {
      this.log(`[spotify-connect] falha ao verificar "${result.title}" no Spotify: ${errorMessage(err)}`);
      return undefined;
    }
  }

  /** Adds `playable` to search results, waiting at most `AVAILABILITY_BUDGET_MS` for Spotify lookups. */
  private async withPlayable(results: SearchResult[]): Promise<SearchResult[]> {
    const out = results.map((r) => ({ ...r }));
    if (this._playbackOutput.type !== 'spotify') return out.map((r) => ({ ...r, playable: true }));
    let next = 0;
    const worker = async () => {
      while (next < out.length) {
        const i = next++;
        const playable = await this.playableOnOutput(out[i]);
        if (playable !== undefined) out[i].playable = playable;
      }
    };
    let timer: NodeJS.Timeout | undefined;
    const budget = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, AVAILABILITY_BUDGET_MS);
      timer.unref();
    });
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(AVAILABILITY_CONCURRENCY, out.length) }, worker)),
      budget,
    ]);
    clearTimeout(timer);
    // Snapshot: lookups still running after the budget only warm the cache.
    return out.map((r) => ({ ...r }));
  }

  private async playCurrentOnSpotify(entry: QueueEntryView, positionMs = 0): Promise<void> {
    if (this._playbackOutput.type !== 'spotify') return;
    const deviceId = this._playbackOutput.deviceId;
    const seq = ++this.spotifyPlaySeq;
    this.stopSpotifyPolling();

    try {
      const uri = await this.resolveSpotifyUri(entry.track);
      if (
        seq !== this.spotifyPlaySeq ||
        this._playbackOutput.type !== 'spotify' ||
        this.queue.state().nowPlaying?.item.id !== entry.id
      ) {
        return;
      }

      if (!uri) {
        this.skipUnavailableOnSpotify(entry);
        return;
      }

      this.consecutiveSpotifyMisses = 0;
      await this.spotify.playTrack(uri, deviceId, positionMs);
      if (
        seq !== this.spotifyPlaySeq ||
        this._playbackOutput.type !== 'spotify' ||
        this.queue.state().nowPlaying?.item.id !== entry.id
      ) {
        return;
      }

      this.markSpotifyTrackPlaying(entry.id, uri, positionMs);
    } catch (err) {
      if (seq !== this.spotifyPlaySeq) return;
      const msg = errorMessage(err);
      this.log(`[spotify-connect] falha ao iniciar "${entry.track.title}": ${msg}`);
      this.stopSpotifyPolling();
      this.queue.reportProgress(positionMs / 1000, true);
      this.emit('notice', msg, true);
    }
  }

  private startSpotifyPolling(): void {
    if (this.spotifyPollTimer || this._playbackOutput.type !== 'spotify') return;
    const intervalMs = this._standby
      ? Math.max(this.spotifyPollIntervalMs, this.standbySpotifyPollMs)
      : this.spotifyPollIntervalMs;
    this.spotifyPollTimer = setInterval(() => {
      void this.pollSpotifyPlayback();
    }, intervalMs);
    this.spotifyPollTimer.unref();
  }

  private stopSpotifyPolling(): void {
    if (this.spotifyPollTimer) {
      clearInterval(this.spotifyPollTimer);
      this.spotifyPollTimer = null;
    }
  }

  private adoptSpotifyTrack(playback: SpotifyPlaybackState): void {
    if (this._playbackOutput.type !== 'spotify' || this._autoDjEnabled) return;
    if (!playback.isPlaying || !playback.track) return;
    if (playback.device?.id && playback.device.id !== this._playbackOutput.deviceId) return;
    const uri = playback.trackUri ?? playback.track.spotifyUri ?? `spotify:track:${playback.track.sourceId}`;
    if (this.suppressedSpotifyUri && uri === this.suppressedSpotifyUri) return;
    const { nowPlaying, queue: queued } = this.queue.state();
    if (nowPlaying || queued.length > 0) return;

    const track = this.tracks.upsertFromResult(playback.track);
    if (!track.spotifyUri && uri) {
      this.tracks.update(track.id, { spotifyUri: uri });
    }
    const adopted = this.queue.adoptPlaying(track.id, 'spotify-autoplay', 'Spotify Auto-DJ', playback.progressMs / 1000);
    if (!adopted) return;

    this.suppressedSpotifyUri = null;
    this.activeSpotifyQueueId = adopted.id;
    this.activeSpotifyTrackUri = uri;
    this.spotifyStartedAtMs = Date.now();
    this.spotifySeenPlaying = true;
    this.spotifyLastProgressMs = playback.progressMs;
    this.ensureCurrentVideoForSpotify(track.id);
  }

  private finishActiveSpotifyTrack(queueId: number): void {
    this.resetSpotifyActiveState();
    this.queue.ended(queueId);
  }

  async pollSpotifyPlayback(): Promise<void> {
    if (this.spotifyPollInFlight) return;
    if (this._playbackOutput.type !== 'spotify') {
      this.stopSpotifyPolling();
      return;
    }
    if (this.spotify.isRateLimited) return;

    const current = this.queue.state().nowPlaying;
    if (current && (current.item.id !== this.activeSpotifyQueueId || !this.activeSpotifyTrackUri)) {
      return;
    }

    const seq = this.spotifyPlaySeq;
    const gen = this.outputGen;
    const deviceId = this._playbackOutput.deviceId;
    const expectedQueueId = current?.item.id ?? null;
    this.spotifyPollInFlight = true;
    try {
      const playback = await this.spotify.getPlaybackState();
      if (
        seq !== this.spotifyPlaySeq ||
        gen !== this.outputGen ||
        this._playbackOutput.type !== 'spotify' ||
        this._playbackOutput.deviceId !== deviceId ||
        (this.queue.state().nowPlaying?.item.id ?? null) !== expectedQueueId
      ) {
        return;
      }

      if (!current) {
        const matchesSelectedDevice = !playback?.device?.id || playback.device.id === this._playbackOutput.deviceId;
        if (matchesSelectedDevice && playback?.trackUri && playback.trackUri !== this.suppressedSpotifyUri) {
          this.suppressedSpotifyUri = null;
        }
        if (playback) {
          this.adoptSpotifyTrack(playback);
        }
        return;
      }

      const inGrace = !this.spotifySeenPlaying && Date.now() - this.spotifyStartedAtMs < SPOTIFY_START_GRACE_MS;

      if (!playback) {
        if (inGrace) return;
        if (this.spotifySeenPlaying) {
          this.finishActiveSpotifyTrack(current.item.id);
        }
        return;
      }

      if (playback.trackUri && playback.trackUri !== this.activeSpotifyTrackUri) {
        if (inGrace) return;
        if (this.spotifySeenPlaying) {
          this.finishActiveSpotifyTrack(current.item.id);
          if (!this.queue.state().nowPlaying && playback.isPlaying && playback.track) {
            this.adoptSpotifyTrack(playback);
          }
        }
        return;
      }

      if (playback.isPlaying) {
        this.spotifySeenPlaying = true;
        this.spotifyLastProgressMs = playback.progressMs;
        this.queue.reportProgress(playback.progressMs / 1000, false);
        return;
      }

      if (this.spotifySeenPlaying && playback.progressMs === 0 && this.spotifyLastProgressMs > 3000) {
        this.finishActiveSpotifyTrack(current.item.id);
        return;
      }

      this.spotifyLastProgressMs = playback.progressMs;
      this.queue.reportProgress(playback.progressMs / 1000, true);
    } catch (err) {
      this.log(`[spotify-connect] falha ao consultar estado do player: ${errorMessage(err)}`);
    } finally {
      this.spotifyPollInFlight = false;
    }
  }

  private upsertSpotifyFollowTrack(result: SearchResult, fallbackUri?: string | null): Track {
    const track = this.tracks.upsertFromResult(result);
    const uri = result.spotifyUri ?? fallbackUri ?? (result.source === 'spotify' ? `spotify:track:${result.sourceId}` : null);
    if (!track.spotifyUri && uri) {
      this.tracks.update(track.id, { spotifyUri: uri });
      return this.tracks.get(track.id) ?? track;
    }
    return track;
  }

  private prepareSpotifyFollowTrack(track: Track, isCurrent: boolean, lookaheadIndex = 0): void {
    try {
      if (isCurrent) {
        if (!this.tracks.isVideoCached(track)) {
          void this.downloads.ensureVideo(track.id).catch((err) => {
            this.log(`[spotify-follow] falha ao baixar vídeo de "${track.title}": ${errorMessage(err)}`);
          });
        }
        if (!this.tracks.isCached(track)) {
          this.downloads.ensure(track.id, 'high');
        } else if (!this.tracks.isVideoCached(track)) {
          this.downloads.prioritizeVideo(track.id, 'urgent', { front: true });
        }
      } else {
        const audioPriority: DownloadPriority = lookaheadIndex === 0 ? 'high' : 'normal';
        const videoPriority: DownloadPriority = lookaheadIndex === 0 ? 'urgent' : 'high';
        const cached = this.downloads.ensure(track.id, audioPriority);
        if (cached && !this.tracks.isVideoCached(track)) {
          this.downloads.prioritizeVideo(track.id, videoPriority);
        }
      }
    } catch (err) {
      this.log(`[spotify-follow] falha ao enfileirar download de "${track.title}": ${errorMessage(err)}`);
    }
    this.prefetchLyricsInBackground(track);
  }

  private async refreshSpotifyFollowQueue(gen: number, currentUri: string): Promise<boolean> {
    if (this.spotify.isRateLimited) return false;
    this.followLastQueueFetchAtMs = Date.now();
    try {
      const queueState = await this.spotify.getPlaybackQueue();
      if (gen !== this.outputGen || this._playbackOutput.type !== 'spotify_follow') {
        return false;
      }
      const prevUpNextSet = new Set(this.followUpNextTrackIds);
      const nextIds: string[] = [];
      const seenUris = new Set<string>([currentUri]);
      for (const candidate of queueState?.queue ?? []) {
        if (nextIds.length >= SPOTIFY_FOLLOW_LOOKAHEAD_COUNT) break;
        const candidateUri = candidate.spotifyUri ?? `spotify:track:${candidate.sourceId}`;
        if (seenUris.has(candidateUri)) continue;
        seenUris.add(candidateUri);
        const track = this.upsertSpotifyFollowTrack(candidate, candidateUri);
        nextIds.push(track.id);
        const alreadyTracked = prevUpNextSet.has(track.id);
        if (!alreadyTracked && track.status !== 'error') {
          this.prepareSpotifyFollowTrack(track, false, nextIds.length - 1);
        } else if (alreadyTracked && nextIds.length === 1 && this.tracks.isCached(track) && !this.tracks.isVideoCached(track)) {
          this.downloads.prioritizeVideo(track.id, 'urgent');
        }
      }
      const changed =
        nextIds.length !== this.followUpNextTrackIds.length ||
        nextIds.some((id, idx) => this.followUpNextTrackIds[idx] !== id);
      this.followUpNextTrackIds = nextIds;
      return changed;
    } catch (err) {
      this.log(`[spotify-follow] falha ao consultar fila do Spotify: ${errorMessage(err)}`);
      return false;
    }
  }

  /**
   * Passively polls `GET /v1/me/player` (and `GET /v1/me/player/queue` on track changes / periodically)
   * without ever issuing write/control commands to Spotify or mutating the Jukebox queue.
   */
  async pollSpotifyFollow(): Promise<void> {
    if (this.followPollInFlight) return;
    if (this._playbackOutput.type !== 'spotify_follow') {
      this.stopSpotifyFollowPolling();
      return;
    }

    const gen = this.outputGen;
    this.followPollInFlight = true;
    let nextDelayMs = this.followIdlePollMs;
    try {
      if (this.spotify.isRateLimited) {
        nextDelayMs = Math.max(this.followIdlePollMs, this.spotify.rateLimitRemainingSec * 1000);
        return;
      }
      const playback = await this.spotify.getPlaybackState();
      if (gen !== this.outputGen || this._playbackOutput.type !== 'spotify_follow') {
        return;
      }

      if (!playback || !playback.track) {
        const nextDeviceName = playback?.device?.name ?? null;
        const hadState =
          this.followNowPlayingTrackId !== null ||
          this.followUpNextTrackIds.length > 0 ||
          this.followDeviceName !== nextDeviceName;
        this.followNowPlayingTrackId = null;
        this.followNowPlayingUri = null;
        this.followPositionSec = 0;
        this.followPaused = true;
        this.followUpdatedAt = Date.now();
        this.followDeviceName = nextDeviceName;
        this.followUpNextTrackIds = [];
        if (this._playbackOutput.deviceName !== nextDeviceName) {
          this._playbackOutput = { type: 'spotify_follow', deviceName: nextDeviceName };
          this.emit('output', this._playbackOutput);
        }
        if (hadState) {
          this.emit('follow', this.spotifyFollowState);
        }
        if (this._standby) {
          this.standbyFollowSuppressWakeUri = null;
        }
        this.refreshAutoStandbyTimer();
        nextDelayMs = this._standby ? Math.max(this.followIdlePollMs, this.standbySpotifyPollMs) : this.followIdlePollMs;
        return;
      }

      const uri = playback.trackUri ?? playback.track.spotifyUri ?? `spotify:track:${playback.track.sourceId}`;
      const track = this.upsertSpotifyFollowTrack(playback.track, uri);
      const nextDeviceName = playback.device?.name ?? null;
      const trackChanged = uri !== this.followNowPlayingUri || track.id !== this.followNowPlayingTrackId;
      const pausedChanged = !playback.isPlaying !== this.followPaused;
      const deviceChanged = nextDeviceName !== this.followDeviceName;

      this.followNowPlayingTrackId = track.id;
      this.followNowPlayingUri = uri;
      this.followPositionSec = playback.progressMs / 1000;
      this.followPaused = !playback.isPlaying;
      this.followUpdatedAt = Date.now();
      this.followDeviceName = nextDeviceName;

      if (this._playbackOutput.deviceName !== nextDeviceName) {
        this._playbackOutput = { type: 'spotify_follow', deviceName: nextDeviceName };
        this.emit('output', this._playbackOutput);
      }

      if (trackChanged) {
        this.prepareSpotifyFollowTrack(track, true);
      }

      let queueChanged = false;
      const shouldRefreshQueue =
        trackChanged ||
        (playback.isPlaying && Date.now() - this.followLastQueueFetchAtMs >= this.followQueueRefreshMs);
      if (shouldRefreshQueue) {
        queueChanged = await this.refreshSpotifyFollowQueue(gen, uri);
        if (gen !== this.outputGen || this._playbackOutput.type !== 'spotify_follow') {
          return;
        }
      }

      if (trackChanged || pausedChanged || deviceChanged || queueChanged) {
        this.emit('follow', this.spotifyFollowState);
      } else {
        this.emit('follow_progress', this.followPositionSec, this.followPaused);
      }

      if (this._standby) {
        if (!playback.isPlaying) {
          this.standbyFollowSuppressWakeUri = null;
        } else if (this.standbyFollowSuppressWakeUri !== null && uri === this.standbyFollowSuppressWakeUri) {
          // Manual standby started while this track was already playing: keep sleeping until pause/stop/track change.
        } else {
          this.standbyFollowSuppressWakeUri = null;
          this.wakeFromStandby('spotify_follow_playback');
        }
      }

      this.refreshAutoStandbyTimer();

      const baseDelayMs = playback.isPlaying ? this.spotifyPollIntervalMs : this.followIdlePollMs;
      nextDelayMs = this._standby ? Math.max(baseDelayMs, this.standbySpotifyPollMs) : baseDelayMs;
    } catch (err) {
      this.log(`[spotify-follow] falha ao consultar estado do Spotify: ${errorMessage(err)}`);
      nextDelayMs = this._standby ? Math.max(this.followIdlePollMs, this.standbySpotifyPollMs) : this.followIdlePollMs;
    } finally {
      this.followPollInFlight = false;
      if (this.spotify.isRateLimited) {
        nextDelayMs = Math.max(nextDelayMs, this.spotify.rateLimitRemainingSec * 1000);
      }
      if (gen === this.outputGen && this._playbackOutput.type === 'spotify_follow') {
        this.scheduleSpotifyFollowPoll(nextDelayMs);
      }
    }
  }

  get autoDjEnabled(): boolean {
    return this._autoDjEnabled;
  }

  get autoDjMode(): AutoDjMode {
    return this._autoDjMode;
  }

  get autoDjCategory(): string | null {
    return this._autoDjCategory;
  }

  get autoDjSubgenre(): string | null {
    return this._autoDjSubgenre;
  }

  get autoDjPlaylistId(): string | null {
    return this._autoDjPlaylistId;
  }

  private clearPendingAutoDj(): void {
    this.pendingAutoDjTrackId = null;
    this.pendingAutoDjSeedSignature = null;
  }

  private resolveAutoDjVibeSeed(
    nowPlaying: QueueEntryView | null,
    queued: readonly QueueEntryView[],
    recentEntries: readonly QueueEntryView[],
  ): Track | null {
    const humanQueuedReversed = queued.filter((e) => isHumanOrAdoptedQueueEntry(e)).reverse();
    const humanRecent = recentEntries.filter((e) => isHumanOrAdoptedQueueEntry(e));
    const humanCandidates: Track[] = [
      ...humanQueuedReversed.map((e) => e.track),
      ...(nowPlaying && isHumanOrAdoptedQueueEntry(nowPlaying) ? [nowPlaying.track] : []),
      ...humanRecent.map((e) => e.track),
    ];
    const fallbackCandidates: Track[] = [
      ...queued.slice().reverse().map((e) => e.track),
      ...(nowPlaying ? [nowPlaying.track] : []),
      ...recentEntries.map((e) => e.track),
    ];
    return pickVibeSeedTrack(humanCandidates) ?? pickVibeSeedTrack(fallbackCandidates);
  }

  private computeAutoDjSeedSignature(
    seedTrack: Track | null,
    queued: readonly QueueEntryView[],
    recentIds: readonly string[],
  ): string {
    const queuedKey = queued
      .map((e) => `${e.trackId}:${e.track.genre ?? ''}:${e.track.subgenre ?? ''}`)
      .join(',');
    const recentWindowKey = recentIds.slice(0, DEFAULT_AUTO_DJ_RECENT_WINDOW).join(',');
    return [
      this._autoDjMode,
      this._autoDjCategory ?? '',
      this._autoDjSubgenre ?? '',
      this._autoDjPlaylistId ?? '',
      this._explicitFilter.blockExplicit ? '1' : '0',
      seedTrack?.id ?? 'none',
      seedTrack?.genre ?? '',
      seedTrack?.subgenre ?? '',
      queuedKey,
      recentWindowKey,
    ].join('|');
  }

  get autoDjNextTrack(): Track | null {
    if (!this._autoDjEnabled) return null;
    if (this._playbackOutput.type === 'spotify_follow') return null;
    if (this._playbackOutput.type === 'spotify' && this.consecutiveSpotifyMisses >= 5) return null;
    if (this.queue.hasPlayableQueued()) {
      this.clearPendingAutoDj();
      return null;
    }

    const { nowPlaying, queue: queued } = this.queue.state();
    const excludeIds = new Set(queued.map((entry) => entry.trackId));
    if (nowPlaying?.item.trackId) excludeIds.add(nowPlaying.item.trackId);

    const cached = this.tracks
      .listCached()
      .filter(
        (t) =>
          !excludeIds.has(t.id) &&
          (this._playbackOutput.type !== 'spotify' || !this.spotifyUnavailableTrackIds.has(t.id)),
      );
    if (cached.length === 0) {
      this.clearPendingAutoDj();
      return null;
    }

    const recentEntries = this.queue.recentEntries(DEFAULT_AUTO_DJ_RECENT_WINDOW * 3);
    const recentIds = recentEntries.map((e) => e.trackId);
    const seedTrack = this.resolveAutoDjVibeSeed(nowPlaying?.item ?? null, queued, recentEntries);
    const seedSignature = this.computeAutoDjSeedSignature(seedTrack, queued, recentIds);

    if (this.pendingAutoDjTrackId && this.pendingAutoDjSeedSignature === seedSignature) {
      const existing = cached.find((t) => t.id === this.pendingAutoDjTrackId);
      if (existing && !(this._explicitFilter.blockExplicit && existing.explicit)) return existing;
    }
    this.clearPendingAutoDj();

    const playlistTrackIds =
      this._autoDjMode === 'playlist' && this._autoDjPlaylistId && this.playlists
        ? this.playlists.getTrackIds(this._autoDjPlaylistId)
        : undefined;
    const picked = pickAutoDjTrack(cached, recentIds, {
      recentWindow: DEFAULT_AUTO_DJ_RECENT_WINDOW,
      mode: this._autoDjMode,
      lastTrack: seedTrack,
      category: this._autoDjCategory,
      subgenre: this._autoDjSubgenre,
      playlistTrackIds,
      excludeExplicit: this._explicitFilter.blockExplicit,
    });
    this.pendingAutoDjTrackId = picked?.id ?? null;
    this.pendingAutoDjSeedSignature = picked ? seedSignature : null;
    return picked;
  }

  get autoDjConfig(): AutoDjConfig {
    return {
      enabled: this._autoDjEnabled,
      mode: this._autoDjMode,
      category: this._autoDjCategory,
      subgenre: this._autoDjSubgenre,
      playlistId: this._autoDjPlaylistId,
    };
  }

  setAutoDjEnabled(enabled: boolean): boolean {
    const changed = this._autoDjEnabled !== enabled;
    this._autoDjEnabled = enabled;
    if (changed) this.clearPendingAutoDj();
    this.settings?.set('autoDjEnabled', enabled);
    if (enabled && this._playbackOutput.type === 'local') {
      this.wakeFromStandby('auto_dj');
    }
    if (enabled && this.queue.isIdleWithoutPlayable()) {
      this.maybeEnqueueAutoDj();
    }
    if (changed) {
      this.queue.emit('change');
    }
    return this._autoDjEnabled;
  }

  setAutoDjConfig(patch: {
    enabled?: boolean;
    mode?: AutoDjMode;
    category?: string | null;
    subgenre?: string | null;
    playlistId?: string | null;
  }): AutoDjConfig {
    const prev = this.autoDjConfig;
    if (patch.enabled !== undefined) {
      this._autoDjEnabled = patch.enabled;
      this.settings?.set('autoDjEnabled', this._autoDjEnabled);
    }
    if (patch.mode !== undefined) {
      this._autoDjMode = patch.mode;
      this.settings?.set('autoDjMode', this._autoDjMode);
    }
    if (patch.category !== undefined) {
      const nextCategory = patch.category?.trim() || null;
      const categoryChanged = nextCategory !== this._autoDjCategory;
      this._autoDjCategory = nextCategory;
      this.settings?.set('autoDjCategory', this._autoDjCategory);
      if (patch.subgenre === undefined && (categoryChanged || !nextCategory)) {
        this._autoDjSubgenre = null;
        this.settings?.set('autoDjSubgenre', null);
      }
    }
    if (patch.subgenre !== undefined) {
      this._autoDjSubgenre = patch.subgenre?.trim() || null;
      this.settings?.set('autoDjSubgenre', this._autoDjSubgenre);
    }
    if (patch.playlistId !== undefined) {
      this._autoDjPlaylistId = patch.playlistId?.trim() || null;
      this.settings?.set('autoDjPlaylistId', this._autoDjPlaylistId);
    }
    const next = this.autoDjConfig;
    const changed =
      prev.enabled !== next.enabled ||
      prev.mode !== next.mode ||
      prev.category !== next.category ||
      prev.subgenre !== next.subgenre ||
      prev.playlistId !== next.playlistId;
    if (changed) this.clearPendingAutoDj();
    if (patch.enabled === true && this._playbackOutput.type === 'local') {
      this.wakeFromStandby('auto_dj');
    }
    if (this._autoDjEnabled && this.queue.isIdleWithoutPlayable()) {
      this.maybeEnqueueAutoDj();
    }
    if (changed) {
      this.queue.emit('change');
    }
    return next;
  }

  clearAutoDjPlaylistIfMatches(playlistId: string): void {
    if (this._autoDjPlaylistId !== playlistId) return;
    this.clearPendingAutoDj();
    this._autoDjPlaylistId = null;
    this.settings?.set('autoDjPlaylistId', null);
    if (this._autoDjMode === 'playlist') {
      this._autoDjMode = 'vibe';
      this.settings?.set('autoDjMode', 'vibe');
    }
    if (this._autoDjEnabled && this.queue.isIdleWithoutPlayable()) {
      this.maybeEnqueueAutoDj();
    }
    this.queue.emit('change');
  }

  get smartShuffleEnabled(): boolean {
    return this._smartShuffleEnabled;
  }

  get smartShuffleState(): SmartShuffleState {
    return { enabled: this._smartShuffleEnabled };
  }

  setSmartShuffleEnabled(enabled: boolean): SmartShuffleUpdateResponse {
    const changed = this._smartShuffleEnabled !== enabled;
    this._smartShuffleEnabled = enabled;
    this.smartShuffleGen += 1;
    this.settings?.set('smartShuffleEnabled', enabled);
    this.lastEmptyReplenishKey = null;

    let removed = 0;
    if (!enabled) {
      this.smartShuffleNeedsRecheck = false;
      this.lastSmartShuffleVibeKey = null;
      removed = this.queue.purgeUnvotedByRequester(SMART_SHUFFLE_REQUESTER_ID);
    } else {
      this.smartShuffleCooldownUntil = 0;
      void this.maybeReplenishSmartShuffle();
    }

    if (changed) {
      this.emit('smart_shuffle', this.smartShuffleState);
      if (removed === 0) {
        this.queue.emit('change');
      }
    }

    return { enabled: this._smartShuffleEnabled, removed };
  }

  /** Resolves once any in-flight Smart Shuffle replenishment pass has settled. */
  async smartShuffleIdle(): Promise<void> {
    while (this.smartShuffleInFlight) {
      try {
        await this.smartShuffleInFlight;
      } catch (err) {
        this.log(`[smart-shuffle] ciclo em andamento falhou: ${errorMessage(err)}`);
      }
    }
  }

  /**
   * Replenishes Smart Shuffle recommendations in background when enabled and an active session exists.
   * Guarded against concurrent invocations (`smartShuffleInFlight`) and error retry storms.
   */
  private isSpotifyFollowMode(): boolean {
    return this._playbackOutput.type === 'spotify_follow';
  }

  maybeReplenishSmartShuffle(): Promise<Track[]> {
    if (!this._smartShuffleEnabled || this.isSpotifyFollowMode() || this.queue.hasActiveClearUndo()) {
      return Promise.resolve([]);
    }
    if (this.smartShuffleInFlight) {
      this.smartShuffleNeedsRecheck = true;
      return this.smartShuffleInFlight;
    }

    const run = (async () => {
      const addedAll: Track[] = [];
      do {
        this.smartShuffleNeedsRecheck = false;
        if (this.isSpotifyFollowMode() || this.queue.hasActiveClearUndo()) break;
        const batch = await this.replenishSmartShuffleOnce();
        addedAll.push(...batch);
      } while (
        this._smartShuffleEnabled &&
        !this.isSpotifyFollowMode() &&
        !this.queue.hasActiveClearUndo() &&
        this.smartShuffleNeedsRecheck &&
        Date.now() >= this.smartShuffleCooldownUntil
      );
      return addedAll;
    })();

    this.smartShuffleInFlight = run;
    void run.finally(() => {
      if (this.smartShuffleInFlight === run) {
        this.smartShuffleInFlight = null;
      }
    });
    return run;
  }

  private async replenishSmartShuffleOnce(): Promise<Track[]> {
    if (
      !this._smartShuffleEnabled ||
      Date.now() < this.smartShuffleCooldownUntil ||
      this.queue.hasActiveClearUndo()
    ) {
      return [];
    }

    const gen = this.smartShuffleGen;
    const snapshot = this.queue.state();
    const humanQueuedSnapshot = snapshot.queue.filter((item) => isHumanOrAdoptedQueueEntry(item));
    const nowPlayingIsHuman = Boolean(snapshot.nowPlaying && isHumanOrAdoptedQueueEntry(snapshot.nowPlaying.item));
    const hasActiveSession = nowPlayingIsHuman || humanQueuedSnapshot.length > 0;
    if (!hasActiveSession) return [];

    // Classify the latest human/adopted requests first so vibe shifts are recognized even when
    // unvoted Smart Shuffle slots are currently full from the previous vibe.
    const seedTrackIds = [
      ...humanQueuedSnapshot
        .slice(-3)
        .reverse()
        .map((q) => q.trackId),
      ...(nowPlayingIsHuman && snapshot.nowPlaying ? [snapshot.nowPlaying.item.trackId] : []),
    ];
    for (const id of seedTrackIds) {
      const t = this.tracks.get(id);
      if (t && !t.genre) {
        await this.classifyTrackInBackground(id);
      }
      if (!this._smartShuffleEnabled || gen !== this.smartShuffleGen) return [];
    }

    const afterClassify = this.queue.state();
    const humanQueued = afterClassify.queue.filter((item) => isHumanOrAdoptedQueueEntry(item));
    const nowPlayingHuman = afterClassify.nowPlaying && isHumanOrAdoptedQueueEntry(afterClassify.nowPlaying.item)
      ? afterClassify.nowPlaying.item
      : null;
    const humanAnchors: Track[] = [
      ...humanQueued.slice().reverse().map((q) => q.track),
      ...(nowPlayingHuman ? [nowPlayingHuman.track] : []),
    ];
    const recentTracks = this.queue.recentTracks(DEFAULT_AUTO_DJ_RECENT_WINDOW * 2);
    const seedTracks = humanAnchors.length > 0 ? humanAnchors : recentTracks;
    const isGospelSession = resolveSessionGospelScope(seedTracks);
    const referenceSeed = pickVibeSeedTrack(seedTracks);
    const anchorGenreNorm = referenceSeed?.genre?.trim().toLowerCase() ?? '';
    const currentVibeKey = `${isGospelSession ? 'gospel' : 'secular'}:${anchorGenreNorm}`;
    const vibeShiftedBetweenGenres =
      Boolean(this.lastSmartShuffleVibeKey) &&
      Boolean(anchorGenreNorm) &&
      this.lastSmartShuffleVibeKey !== currentVibeKey &&
      !this.lastSmartShuffleVibeKey!.endsWith(':');

    // Purge unvoted, unpinned Smart Shuffle tracks that conflict with the current vibe.
    const staleSmartIds = afterClassify.queue
      .filter((item) => {
        if (!isSmartShuffleItem(item) || item.votes > 0 || item.pinnedByHost) return false;
        if (isGospelSession) {
          return !isGospelGenre(item.track.genre);
        }
        if (isGospelGenre(item.track.genre)) return true;
        if (!anchorGenreNorm) return false;
        if (vibeShiftedBetweenGenres && !item.track.genre?.trim()) return true;
        return !isTrackCompatibleWithVibe(item.track, referenceSeed, {
          strictGenreOnly: vibeShiftedBetweenGenres,
        });
      })
      .map((item) => item.id);

    const purgedStaleCount = staleSmartIds.length > 0 ? this.queue.clearQueuedByIds(staleSmartIds) : 0;
    if (anchorGenreNorm || isGospelSession) {
      this.lastSmartShuffleVibeKey = currentVibeKey;
    }

    const postPurgeState = purgedStaleCount > 0 ? this.queue.state() : afterClassify;
    const neededBeforeFetch = computeSmartShuffleNeeded({
      enabled: this._smartShuffleEnabled,
      nowPlaying: postPurgeState.nowPlaying?.item ?? null,
      queue: postPurgeState.queue,
    });
    if (neededBeforeFetch <= 0) {
      if (purgedStaleCount > 0) this.queue.emit('change');
      return [];
    }

    const postPurgeHuman = postPurgeState.queue.filter((item) => isHumanOrAdoptedQueueEntry(item));
    const seedSignature = `${postPurgeState.nowPlaying?.item.trackId ?? 'none'}|${currentVibeKey}|${postPurgeHuman
      .map((q) => `${q.trackId}:${q.track.genre ?? ''}`)
      .join(',')}`;
    if (this.lastEmptyReplenishKey === seedSignature) {
      if (purgedStaleCount > 0) this.queue.emit('change');
      return [];
    }

    let discoverySuggestions: SearchResult[] = [];
    let hadDiscoveryError = false;
    if (this.discovery) {
      try {
        const res = await this.discovery.suggest({
          mode: 'vibe',
          limit: Math.min(20, Math.max(4, neededBeforeFetch * 3)),
        });
        discoverySuggestions = res.suggestions;
      } catch (err) {
        hadDiscoveryError = true;
        this.log(`[smart-shuffle] falha na descoberta automática: ${errorMessage(err)}`);
      }
    }

    if (!this._smartShuffleEnabled || gen !== this.smartShuffleGen) return [];

    const liveState = this.queue.state();
    const activeTrackIds = new Set<string>([
      ...(liveState.nowPlaying ? [liveState.nowPlaying.item.trackId] : []),
      ...liveState.queue.map((q) => q.trackId),
    ]);
    const activeNormKeys = new Set<string>();
    const registerNormKey = (artist: string, title: string) => {
      const norm = normalizeTrackDedupeKey(artist, title);
      if (norm !== '::') activeNormKeys.add(norm);
    };
    if (liveState.nowPlaying) {
      registerNormKey(liveState.nowPlaying.item.track.artist, liveState.nowPlaying.item.track.title);
    }
    for (const entry of liveState.queue) {
      registerNormKey(entry.track.artist, entry.track.title);
    }

    const recentNormKeys = new Set<string>();
    for (const recent of recentTracks.slice(0, DEFAULT_AUTO_DJ_RECENT_WINDOW)) {
      const norm = normalizeTrackDedupeKey(recent.artist, recent.title);
      if (norm !== '::') recentNormKeys.add(norm);
    }

    const added: Track[] = [];
    const currentNeeded = () => {
      const cur = this.queue.state();
      return computeSmartShuffleNeeded({
        enabled: this._smartShuffleEnabled,
        nowPlaying: cur.nowPlaying?.item ?? null,
        queue: cur.queue,
      });
    };

    for (const candidate of discoverySuggestions) {
      if (!this._smartShuffleEnabled || gen !== this.smartShuffleGen) return added;
      if (currentNeeded() <= 0) break;

      if (isGospelSession) {
        if (!isGospelGenre(candidate.genre)) continue;
      } else if (isGospelGenre(candidate.genre)) {
        continue;
      }

      const normKey = normalizeTrackDedupeKey(candidate.artist, candidate.title);
      if (normKey !== '::' && (activeNormKeys.has(normKey) || recentNormKeys.has(normKey))) continue;

      const existingTrack = this.tracks.findBySource(candidate.source, candidate.sourceId);
      const track = existingTrack ?? this.tracks.upsertFromResult(candidate);
      if (activeTrackIds.has(track.id)) continue;

      if (track.genre?.trim()) {
        if (isGospelSession && !isGospelGenre(track.genre)) continue;
        if (!isGospelSession && isGospelGenre(track.genre)) continue;
      }

      try {
        this.downloads.ensure(track.id, 'low');
        void this.classifyTrackInBackground(track.id);
        const outcome = this.queue.enqueue(track.id, SMART_SHUFFLE_REQUESTER_ID, SMART_SHUFFLE_REQUESTER_NAME);
        activeTrackIds.add(track.id);
        if (normKey !== '::') activeNormKeys.add(normKey);
        if (!outcome.duplicate) {
          added.push(this.tracks.get(track.id) ?? track);
          this.log(`[smart-shuffle] sugerida: ${track.title}${track.artist ? ` — ${track.artist}` : ''}`);
        }
      } catch (err) {
        hadDiscoveryError = true;
        this.log(`[smart-shuffle] falha ao enfileirar sugestão (${track.title}): ${errorMessage(err)}`);
      }
    }

    // Fallback to local cached library via `pickAutoDjTrack` (e.g. offline mode or matching tracks already cached)
    if (this._smartShuffleEnabled && gen === this.smartShuffleGen && currentNeeded() > 0) {
      const recentIds = recentTracks.map((t) => t.id);
      const recentRemovedSmartIds = this.queue.recentRemovedTrackIds(SMART_SHUFFLE_REQUESTER_ID, 20);
      const avoidIds = [...recentIds, ...recentRemovedSmartIds];

      while (this._smartShuffleEnabled && gen === this.smartShuffleGen && currentNeeded() > 0) {
        const pool = this.tracks.listCached().filter((t) => {
          if (activeTrackIds.has(t.id)) return false;
          if (this._explicitFilter.blockExplicit && t.explicit) return false;
          if (this._playbackOutput.type === 'spotify' && this.spotifyUnavailableTrackIds.has(t.id)) return false;
          const norm = normalizeTrackDedupeKey(t.artist, t.title);
          if (norm !== '::' && activeNormKeys.has(norm)) return false;
          return isGospelSession ? isGospelGenre(t.genre) : !isGospelGenre(t.genre);
        });
        if (pool.length === 0) break;

        const picked = pickAutoDjTrack(pool, avoidIds, {
          recentWindow: DEFAULT_AUTO_DJ_RECENT_WINDOW,
          mode: 'vibe',
          lastTrack: referenceSeed,
          excludeExplicit: this._explicitFilter.blockExplicit,
        });
        if (!picked) break;
        if (isGospelSession ? !isGospelGenre(picked.genre) : isGospelGenre(picked.genre)) {
          activeTrackIds.add(picked.id);
          continue;
        }

        try {
          this.downloads.ensure(picked.id, 'low');
          void this.classifyTrackInBackground(picked.id);
          const outcome = this.queue.enqueue(picked.id, SMART_SHUFFLE_REQUESTER_ID, SMART_SHUFFLE_REQUESTER_NAME);
          activeTrackIds.add(picked.id);
          registerNormKey(picked.artist, picked.title);
          if (!outcome.duplicate) {
            added.push(picked);
            this.log(`[smart-shuffle:acervo] sugerida: ${picked.title}${picked.artist ? ` — ${picked.artist}` : ''}`);
          }
        } catch (err) {
          hadDiscoveryError = true;
          this.log(`[smart-shuffle] falha ao enfileirar faixa local (${picked.title}): ${errorMessage(err)}`);
          break;
        }
      }
    }

    if (added.length === 0) {
      if (hadDiscoveryError) {
        this.smartShuffleCooldownUntil = Date.now() + this.smartShuffleErrorCooldownMs;
      } else {
        this.lastEmptyReplenishKey = seedSignature;
      }
      if (purgedStaleCount > 0) {
        this.queue.emit('change');
      }
    } else {
      this.lastEmptyReplenishKey = null;
    }

    return added;
  }

  private hasActiveTrack(trackIds: ReadonlySet<string>): boolean {
    const { nowPlaying, queue: queued } = this.queue.state();
    if (nowPlaying && trackIds.has(nowPlaying.item.trackId)) return true;
    return queued.some((entry) => trackIds.has(entry.trackId));
  }

  async classifyTrackInBackground(trackId: string): Promise<void> {
    if (!this.classifier) return;
    const inFlight = this.classifyingPromises.get(trackId);
    if (inFlight) return inFlight;
    const track = this.tracks.get(trackId);
    if (!track) return;
    const needsGenre = !track.genreManual && !(isCanonicalCategory(track.genre) && track.subgenre?.trim());
    const needsExplicit = !track.explicitManual && track.explicitSource === null;
    if (!needsGenre && !needsExplicit) return;
    const task = (async () => {
      try {
        let updated = false;
        if (needsGenre) {
          const res = await this.classifier!.classifyTrack(track);
          if (res.updated) updated = true;
        }
        if (needsExplicit) {
          const freshTrack = this.tracks.get(trackId) ?? track;
          const expRes = await this.classifier!.detectExplicitForTrack(freshTrack, { respectBudget: true });
          if (expRes.updated) updated = true;
        }
        if (updated && this.hasActiveTrack(new Set([trackId]))) {
          this.queue.emit('change');
        }
      } catch (err) {
        this.log(`[classifier] falha em segundo plano (${track.title}): ${errorMessage(err)}`);
      } finally {
        this.classifyingPromises.delete(trackId);
      }
    })();
    this.classifyingPromises.set(trackId, task);
    return task;
  }

  private scheduleBatchClassification(trackIds: string[]): void {
    if (!this.classifier || trackIds.length === 0) return;
    const ids = [...new Set(trackIds)];
    const task = (async () => {
      for (const id of ids) {
        await this.classifyTrackInBackground(id);
      }
    })();
    this.pendingClassifications.add(task);
    void task.finally(() => {
      this.pendingClassifications.delete(task);
    });
  }

  /** Resolves once any background track classification tasks triggered by imports have settled. */
  async classificationIdle(): Promise<void> {
    while (this.pendingClassifications.size > 0) {
      await Promise.all([...this.pendingClassifications]);
    }
  }

  async autocategorizeLibrary(options: { force?: boolean } = {}): Promise<AutocategorizeSummary> {
    if (!this.classifier) {
      return { processed: 0, updated: 0, skippedManual: 0, failed: 0, updatedTrackIds: [] };
    }
    const force = options.force === true;
    while (this.autocategorizeInFlight) {
      if (!force || this.autocategorizeInFlightForce) {
        return this.autocategorizeInFlight;
      }
      await this.autocategorizeInFlight.catch(() => {});
    }
    const run = (async () => {
      const summary = await this.classifier!.autocategorizeAll({ force });
      if (summary.updatedTrackIds.length > 0 && this.hasActiveTrack(new Set(summary.updatedTrackIds))) {
        this.queue.emit('change');
      }
      return summary;
    })();
    this.autocategorizeInFlight = run;
    this.autocategorizeInFlightForce = force;
    try {
      return await run;
    } finally {
      if (this.autocategorizeInFlight === run) {
        this.autocategorizeInFlight = null;
        this.autocategorizeInFlightForce = false;
      }
    }
  }

  /** Enqueues a cached track when Auto-DJ is enabled and playback is idle with no playable tracks queued. */
  maybeEnqueueAutoDj(random?: () => number): Track | null {
    if (this._standby) return null;
    if (!this._autoDjEnabled) return null;
    if (this._playbackOutput.type === 'spotify_follow') return null;
    if (this._playbackOutput.type === 'spotify' && this.consecutiveSpotifyMisses >= 5) return null;
    const { nowPlaying, queue: queued } = this.queue.state();
    if (nowPlaying || queued.some((entry) => this.isTrackPlayable(entry.track))) return null;

    const queuedIds = new Set(queued.map((entry) => entry.trackId));
    const cached = this.tracks
      .listCached()
      .filter(
        (t) =>
          !queuedIds.has(t.id) &&
          (this._playbackOutput.type !== 'spotify' || !this.spotifyUnavailableTrackIds.has(t.id)),
      );
    if (cached.length === 0) return null;

    const recentEntries = this.queue.recentEntries(DEFAULT_AUTO_DJ_RECENT_WINDOW * 3);
    const recentIds = recentEntries.map((e) => e.trackId);
    const seedTrack = this.resolveAutoDjVibeSeed(null, queued, recentEntries);
    const seedSignature = this.computeAutoDjSeedSignature(seedTrack, queued, recentIds);
    const playlistTrackIds =
      this._autoDjMode === 'playlist' && this._autoDjPlaylistId && this.playlists
        ? this.playlists.getTrackIds(this._autoDjPlaylistId)
        : undefined;
    const preselectedCandidate =
      !random && this.pendingAutoDjTrackId && this.pendingAutoDjSeedSignature === seedSignature
        ? cached.find((t) => t.id === this.pendingAutoDjTrackId) ?? null
        : null;
    const preselected =
      preselectedCandidate && !(this._explicitFilter.blockExplicit && preselectedCandidate.explicit)
        ? preselectedCandidate
        : null;
    const picked =
      preselected ??
      pickAutoDjTrack(cached, recentIds, {
        recentWindow: DEFAULT_AUTO_DJ_RECENT_WINDOW,
        random,
        mode: this._autoDjMode,
        lastTrack: seedTrack,
        category: this._autoDjCategory,
        subgenre: this._autoDjSubgenre,
        playlistTrackIds,
        excludeExplicit: this._explicitFilter.blockExplicit,
      });
    this.clearPendingAutoDj();
    if (!picked) {
      this.notifyNoAutoDjCandidate();
      return null;
    }

    try {
      this.queue.enqueue(picked.id, 'auto-dj', 'Auto-DJ');
      this.log(`[auto-dj:${this._autoDjMode}] enfileirada: ${picked.title}${picked.artist ? ` — ${picked.artist}` : ''}`);
      return picked;
    } catch (err) {
      this.log(`[auto-dj] falha ao enfileirar faixa: ${errorMessage(err)}`);
      return null;
    }
  }

  private notifyNoAutoDjCandidate(): void {
    if (this._autoDjMode === 'category') {
      const label = this._autoDjCategory ?? 'selecionada';
      const msg = `Auto-DJ travado em "${label}", mas nenhuma faixa pronta corresponde no acervo.`;
      this.log(`[auto-dj:category] ${msg}`);
      this.emit('notice', msg, true);
      return;
    }
    if (this._autoDjMode === 'playlist') {
      const playlistName = this._autoDjPlaylistId ? this.playlists?.get(this._autoDjPlaylistId)?.name : null;
      const label = playlistName ? `"${playlistName}"` : 'selecionada';
      const msg = `Auto-DJ travado na playlist ${label}, mas nenhuma faixa dela está pronta no acervo.`;
      this.log(`[auto-dj:playlist] ${msg}`);
      this.emit('notice', msg, true);
      return;
    }
    if (this._autoDjMode === 'vibe') {
      const msg = 'Auto-DJ não encontrou nenhuma faixa compatível no acervo para continuar a vibe atual.';
      this.log(`[auto-dj:vibe] ${msg}`);
      this.emit('notice', msg, true);
    }
  }

  /** Marks results that are already in the local library so the UI can flag them as instant and display saved genres. */
  private annotate(results: SearchResult[]): SearchResult[] {
    return results.map((r) => {
      const track = this.tracks.findBySource(r.source, r.sourceId);
      if (!track) return r;
      return {
        ...r,
        title: track.title || r.title,
        artist: track.artist || r.artist,
        album: track.album ?? r.album ?? null,
        genre: track.genre,
        subgenre: track.subgenre,
        year: track.year ?? r.year ?? null,
        trackNumber: track.trackNumber ?? r.trackNumber ?? null,
        trackId: track.id,
        cached: this.tracks.isCached(track),
        explicit: track.explicit,
      };
    });
  }

  private libraryResults(query: string): SearchResult[] {
    return this.tracks.searchLibrary(query).map((t) => this.trackToResult(t));
  }

  trackToResult(t: Track): SearchResult {
    return {
      source: t.source,
      sourceId: t.sourceId,
      title: t.title,
      artist: t.artist,
      album: t.album,
      genre: t.genre,
      subgenre: t.subgenre,
      year: t.year,
      trackNumber: t.trackNumber,
      durationSec: t.durationSec,
      thumbnail: t.thumbnail,
      spotifyUri: t.spotifyUri,
      trackId: t.id,
      cached: this.tracks.isCached(t),
      explicit: t.explicit,
      ...this.playableField(t),
    };
  }

  private playableField(t: Track): { playable?: boolean } {
    const playable = this.knownPlayable({
      source: t.source,
      sourceId: t.sourceId,
      title: t.title,
      artist: t.artist,
      trackId: t.id,
      spotifyUri: t.spotifyUri,
    });
    return playable === undefined ? {} : { playable };
  }

  async search(rawQuery: string, source: SearchSource = 'all'): Promise<SearchResponse> {
    const query = rawQuery.trim();
    const errors: SearchResponse['errors'] = {};
    if (!query) return { results: source === 'local' || source === 'all' ? this.libraryResults('') : [], errors };

    // Pasted links are resolved directly regardless of the selected tab.
    const parsed = parseInput(query);
    if (parsed.kind !== 'query') {
      try {
        return { results: await this.withPlayable(this.annotate(await this.resolveLink(parsed))), errors };
      } catch (err) {
        const key: TrackSource = parsed.kind.startsWith('spotify') ? 'spotify' : 'youtube';
        this.log(`[search] falha ao resolver link (${key}): ${errorDetail(err)}`);
        return { results: [], errors: { [key]: errorMessage(err) } };
      }
    }

    const tasks: Promise<SearchResult[]>[] = [];
    const sources: TrackSource[] = [];
    if (source === 'all' || source === 'local') {
      tasks.push(Promise.resolve(this.libraryResults(query)));
      sources.push('local');
    }
    if (source === 'all' || source === 'youtube') {
      tasks.push(this.media.search(query, 10));
      sources.push('youtube');
    }
    if ((source === 'all' && this.spotify.configured) || source === 'spotify') {
      tasks.push(this.spotify.search(query, 10));
      sources.push('spotify');
    }

    const settled = await Promise.allSettled(tasks);
    const rawResults: SearchResult[] = [];
    const seen = new Set<string>();
    settled.forEach((outcome, i) => {
      if (outcome.status === 'rejected') {
        errors[sources[i]] = errorMessage(outcome.reason);
        this.log(`[search] falha na fonte ${sources[i]}: ${errorDetail(outcome.reason)}`);
        return;
      }
      for (const r of outcome.value) {
        if (r.source === 'spotify' && !isSpotifyResultRelevant(r, query)) continue;
        const key = `${r.source}:${r.sourceId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rawResults.push(r);
      }
    });
    const annotated = this.annotate(rawResults);
    const grouped = groupAndRankSearchResults(annotated, query, {
      activeOutput: this._playbackOutput.type,
    });
    return { results: await this.withPlayable(grouped), errors };
  }

  private async resolveLink(parsed: Exclude<ReturnType<typeof parseInput>, { kind: 'query' }>): Promise<SearchResult[]> {
    switch (parsed.kind) {
      case 'youtube': {
        const cached = this.tracks.findBySource('youtube', parsed.videoId);
        if (cached) return [this.trackToResult(cached)];
        return [await this.media.getVideo(parsed.videoId)];
      }
      case 'youtube-playlist':
        return this.media.getPlaylist(parsed.url, MAX_BATCH);
      case 'spotify-track': {
        const cached = this.tracks.findBySource('spotify', parsed.id);
        if (cached) return [this.trackToResult(cached)];
        return [await this.spotify.getTrack(parsed.id)];
      }
      case 'spotify-album':
        return this.spotify.getAlbumTracks(parsed.id, MAX_BATCH);
      case 'spotify-playlist':
        return this.spotify.getPlaylistTracks(parsed.id, MAX_BATCH);
    }
  }

  /**
   * Resolves the YouTube video for a Spotify track, prioritizing an official music video
   * with compatible duration and falling back to spotDL-style audio matching.
   */
  async resolveYoutubeId(track: Track): Promise<string | null> {
    try {
      const candidates = await this.media.search(youtubeVideoQueryFor(track), 5);
      const videoMatch = pickYoutubeVideoCandidate(candidates, track);
      if (videoMatch) return videoMatch.sourceId;
    } catch (err) {
      this.log(`[youtube] falha na busca de clipe para "${track.title}": ${errorMessage(err)}`);
    }
    const [best] = await this.media.search(youtubeQueryFor(track), 1);
    return best?.sourceId ?? null;
  }

  enqueue({
    result: input,
    requesterId,
    requesterName,
    syncSpotify = true,
    playNext = false,
    bypassGuestLimits = false,
    force = false,
  }: EnqueueRequest) {
    const result = sanitizeResult(input);
    if (!result) throw new QueueError('Faixa inválida');
    if (!requesterId) throw new QueueError('clientId obrigatório');

    const existingTrack = result.trackId
      ? this.tracks.get(result.trackId)
      : this.tracks.findBySource(result.source, result.sourceId);

    const isSystemRequester =
      requesterId === 'auto-dj' ||
      requesterId === SMART_SHUFFLE_REQUESTER_ID ||
      requesterId === 'spotify' ||
      requesterId === 'spotify-follow';

    const isExplicit = existingTrack ? existingTrack.explicit : result.explicit === true;
    const explicitSource = existingTrack ? existingTrack.explicitSource : result.explicit === true ? result.source : null;
    if (this._explicitFilter.blockExplicit && isExplicit && !isSystemRequester) {
      if (!bypassGuestLimits) {
        throw new QueueError('Conteúdo explícito desativado pelo Host.', 422, 'explicit_blocked');
      }
      if (!force) {
        throw new QueueError(
          'Esta música está marcada como explícita e o filtro está ativo. Deseja tocar mesmo assim?',
          409,
          'explicit_blocked_host_confirm',
          { explicit: true, explicitSource },
        );
      }
    }

    if (!bypassGuestLimits && !playNext && !isSystemRequester) {
      const alreadyQueued = existingTrack ? this.queue.isTrackQueued(existingTrack.id) : false;
      if (!alreadyQueued) {
        const durationSec = existingTrack?.durationSec ?? result.durationSec ?? null;
        const { maxDurationSec, maxActivePerGuest, repeatCooldownMin } = this._guestLimits;
        if (maxDurationSec != null && durationSec != null && durationSec > maxDurationSec) {
          const min = Math.floor(durationSec / 60);
          const sec = Math.round(durationSec % 60);
          const durLabel = `${min}:${String(sec).padStart(2, '0')}`;
          const maxMin = Math.round(maxDurationSec / 60);
          throw new QueueError(
            `Faixa muito longa (${durLabel}). Limite para convidados: ${maxMin} min.`,
            422,
            'guest_limit_duration',
          );
        }
        if (existingTrack && repeatCooldownMin != null) {
          const cooldown = this.queue.isTrackInRepeatCooldown(existingTrack.id, repeatCooldownMin);
          if (cooldown.blocked) {
            throw new QueueError(
              cooldown.reason === 'playing'
                ? `Esta música está tocando agora. Aguarde ${repeatCooldownMin} min para pedir novamente.`
                : `Esta música tocou há pouco tempo. Aguarde ${cooldown.remainingMin ?? repeatCooldownMin} min para pedir novamente.`,
              422,
              'guest_limit_repeat',
            );
          }
        }
        if (maxActivePerGuest != null) {
          const activeCount = this.queue.countActiveByRequester(requesterId);
          if (activeCount >= maxActivePerGuest) {
            throw new QueueError(
              `Você atingiu o limite de ${maxActivePerGuest} pedidos ativos na fila.`,
              422,
              'guest_limit_active',
            );
          }
        }
      }
    }

    let track: Track | null = existingTrack;
    if (!track) {
      if (result.source === 'local') throw new QueueError('Faixa local não encontrada', 404);
      track = this.tracks.upsertFromResult(result);
    }
    // Reuse the validated match from the availability check or grouped search so playback doesn't search Spotify again.
    const matchedUri = this.spotifyMatchCache.get(`${result.source}:${result.sourceId}`) ?? result.spotifyUri ?? null;
    if (!track.spotifyUri && matchedUri) this.tracks.update(track.id, { spotifyUri: matchedUri });
    const cached = this.downloads.ensure(track.id);
    void this.classifyTrackInBackground(track.id);
    const outcome = this.queue.enqueue(track.id, requesterId, requesterName, { playNext });
    if (!outcome.duplicate && syncSpotify) void this.syncToSpotify(this.tracks.get(track.id)!);
    return { ...outcome, cached };
  }

  /**
   * Materializes a track from a SearchResult or track URL directly into the library (`tracks` + `downloads.ensure`)
   * without inserting it into the playback queue (#141).
   */
  async downloadTrackToLibrary(input: {
    result?: unknown;
    url?: string;
    priority?: DownloadPriority;
  }): Promise<{ track: Track; cached: boolean }> {
    let clean: SearchResult | null = null;
    if (input.result !== undefined) {
      clean = sanitizeResult(input.result);
      if (!clean) throw new QueueError('Faixa inválida', 400);
    } else if (typeof input.url === 'string' && input.url.trim()) {
      const parsed = parseInput(input.url.trim());
      if (parsed.kind === 'youtube') {
        const existing = this.tracks.findBySource('youtube', parsed.videoId);
        clean = existing ? this.trackToResult(existing) : await this.media.getVideo(parsed.videoId);
      } else if (parsed.kind === 'spotify-track') {
        const existing = this.tracks.findBySource('spotify', parsed.id);
        clean = existing ? this.trackToResult(existing) : await this.spotify.getTrack(parsed.id);
      } else {
        throw new QueueError('URL de faixa inválida', 400);
      }
    } else {
      throw new QueueError('Informe result ou url da faixa', 400);
    }

    let track: Track | null = clean.trackId ? this.tracks.get(clean.trackId) : null;
    if (!track) {
      if (clean.source === 'local') throw new QueueError('Faixa local não encontrada', 404);
      track = this.tracks.upsertFromResult(clean);
    }
    const matchedUri = this.spotifyMatchCache.get(`${clean.source}:${clean.sourceId}`) ?? clean.spotifyUri ?? null;
    if (!track.spotifyUri && matchedUri) this.tracks.update(track.id, { spotifyUri: matchedUri });

    const cached = this.downloads.ensure(track.id, input.priority ?? 'normal');
    void this.classifyTrackInBackground(track.id);
    return { track: this.tracks.get(track.id)!, cached };
  }

  /**
   * Updates `youtubeId` (invalidating/removing any unshared previous `videoPath` and triggering video re-download)
   * and/or `spotifyUri` (optionally refreshing official Spotify cover/metadata) on an existing track (#141).
   */
  async updateTrackLinks(trackId: string, patch: TrackLinksPatch): Promise<{ track: Track }> {
    const track = this.tracks.get(trackId);
    if (!track) throw new QueueError('Faixa não encontrada', 404);

    const hasYoutube = Object.prototype.hasOwnProperty.call(patch, 'youtubeId');
    const hasSpotify = Object.prototype.hasOwnProperty.call(patch, 'spotifyUri');
    if (!hasYoutube && !hasSpotify) {
      throw new QueueError('Informe youtubeId ou spotifyUri', 400);
    }

    let nextYoutubeId: string | null | undefined;
    if (hasYoutube) {
      nextYoutubeId = normalizeYoutubeIdInput(patch.youtubeId);
    }

    let nextSpotifyUri: string | null | undefined;
    if (hasSpotify) {
      nextSpotifyUri = normalizeSpotifyUriInput(patch.spotifyUri);
    }

    const youtubeChanged = hasYoutube && nextYoutubeId !== track.youtubeId;
    if (youtubeChanged) {
      const oldVideoPath = track.videoPath;
      this.downloads.invalidateVideo(track.id);
      this.downloads.invalidateAudio(track.id);
      this.tracks.update(track.id, { youtubeId: nextYoutubeId ?? null, videoPath: null });
      if (oldVideoPath && !this.tracks.isVideoPathShared(oldVideoPath, track.id)) {
        fs.rmSync(oldVideoPath, { force: true });
      }
    }

    if (hasSpotify) {
      this.tracks.update(track.id, { spotifyUri: nextSpotifyUri ?? null });
      if (nextSpotifyUri) {
        this.spotifyMatchCache.set(`${track.source}:${track.sourceId}`, nextSpotifyUri);
      } else {
        this.spotifyMatchCache.delete(`${track.source}:${track.sourceId}`);
      }

      if (patch.updateSpotifyMetadata && nextSpotifyUri && this.spotify.configured) {
        const spotifyId = nextSpotifyUri.slice('spotify:track:'.length);
        try {
          const spTrack = await this.spotify.getTrack(spotifyId);
          const metaPatch: Partial<
            Pick<Track, 'title' | 'artist' | 'album' | 'durationSec' | 'thumbnail' | 'thumbnailSource'>
          > = {};
          if (spTrack.title?.trim()) metaPatch.title = spTrack.title.trim();
          if (spTrack.artist?.trim()) metaPatch.artist = spTrack.artist.trim();
          if (spTrack.album !== undefined) metaPatch.album = spTrack.album;
          if (spTrack.durationSec !== undefined && spTrack.durationSec !== null) {
            metaPatch.durationSec = spTrack.durationSec;
          }
          if (spTrack.thumbnail) {
            let cachedLocalUrl: string | null = null;
            if (this.coverCache) {
              cachedLocalUrl = await this.coverCache.ensureDownloaded(spTrack.thumbnail, {
                dedupeKey: coverKey(spTrack.thumbnail),
              });
            }
            metaPatch.thumbnail = cachedLocalUrl ?? spTrack.thumbnail;
            if (/^https?:\/\//i.test(spTrack.thumbnail)) {
              metaPatch.thumbnailSource = spTrack.thumbnail;
            }
          }
          if (Object.keys(metaPatch).length > 0) {
            this.tracks.update(track.id, metaPatch);
          }
        } catch (err) {
          this.log(`[spotify] falha ao buscar metadados da faixa ${spotifyId} (vínculo preservado): ${errorMessage(err)}`);
        }
      }
    }

    const latest = this.tracks.get(track.id);
    if (!latest) throw new QueueError('Faixa não encontrada', 404);

    const spotifyRetryingFailed = Boolean(
      hasSpotify && nextSpotifyUri && !hasYoutube && (track.status === 'error' || latest.status === 'error'),
    );
    if (spotifyRetryingFailed) {
      const oldVideoPath = latest.videoPath;
      this.downloads.invalidateVideo(track.id);
      this.downloads.invalidateAudio(track.id);
      if (latest.youtubeId !== null || latest.videoPath !== null) {
        this.tracks.update(track.id, { youtubeId: null, videoPath: null });
      }
      if (oldVideoPath && !this.tracks.isVideoPathShared(oldVideoPath, track.id)) {
        fs.rmSync(oldVideoPath, { force: true });
      }
    }

    const shouldRedownload =
      Boolean(nextYoutubeId && (youtubeChanged || track.status === 'error' || latest.status === 'error')) ||
      spotifyRetryingFailed;
    if (shouldRedownload) {
      const queueState = this.queue.state();
      const inPlaybackQueue =
        queueState.nowPlaying?.item.trackId === track.id ||
        queueState.queue.some((entry) => entry.trackId === track.id);
      this.downloads.ensure(track.id, inPlaybackQueue ? 'urgent' : 'high', { forceVideo: true });
    }

    this.queue.emit('change');
    return { track: this.tracks.get(track.id)! };
  }

  /**
   * Permanently deletes tracks from the database (cancelling active/pending downloads, skipping `nowPlaying`
   * if needed, cascading queue/history/playlists/lyrics) and removes associated files strictly inside `dataDir`.
   */
  deleteTracks(rawTrackIds: string[]): { deletedCount: number; trackIds: string[] } {
    const uniqueIds = Array.from(
      new Set(rawTrackIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)),
    );
    if (uniqueIds.length === 0) return { deletedCount: 0, trackIds: [] };

    const existing = this.tracks.getMany(uniqueIds);
    if (existing.length === 0) return { deletedCount: 0, trackIds: [] };

    const targetIds = existing.map((t) => t.id);
    const targetSet = new Set(targetIds);

    for (const id of targetIds) {
      this.downloads.cancel(id);
    }

    // Remove queued occurrences first so skipping a deleted nowPlaying track cannot advance into another deleted track.
    this.queue.removeQueuedByTrackIds(targetIds);

    const nowPlaying = this.queue.state().nowPlaying?.item ?? null;
    let skippedNowPlaying = false;
    if (nowPlaying && targetSet.has(nowPlaying.track.id)) {
      this.queue.remove(nowPlaying.id, nowPlaying.requesterId, true);
      skippedNowPlaying = true;
    }

    const deletedCount = this.tracks.deleteMany(targetIds);

    if (this.dataDir) {
      const rootDir = this.dataDir;
      for (const track of existing) {
        if (track.filePath && !this.tracks.isPathReferenced('file_path', track.filePath)) {
          safeUnlinkWithinDir(track.filePath, rootDir);
        }
        if (track.videoPath && !this.tracks.isPathReferenced('video_path', track.videoPath)) {
          safeUnlinkWithinDir(track.videoPath, rootDir);
        }
        if (
          track.thumbnail &&
          this.coverCache?.isLocalUrl(track.thumbnail) &&
          !this.tracks.isPathReferenced('thumbnail', track.thumbnail)
        ) {
          const filename = track.thumbnail.slice('/api/covers/'.length);
          const coverPath = this.coverCache.resolveFilePath(filename);
          if (coverPath) {
            safeUnlinkWithinDir(coverPath, rootDir);
          }
        }
      }
    }

    if (deletedCount > 0) {
      if (!skippedNowPlaying) {
        this.queue.emit('change');
      }
      this.emit('library_deleted', targetIds);
    }

    return { deletedCount, trackIds: targetIds };
  }

  /** Retries downloading a track and updates connected clients / advances idle playback. */
  retryTrack(trackId: string): { cached: boolean } {
    const track = this.tracks.get(trackId);
    if (!track) throw new QueueError('Faixa não encontrada', 404);
    const wasError = track.status === 'error';
    const cached = this.downloads.ensure(trackId, 'urgent', { forceVideo: true });
    if (cached) {
      this.queue.advanceIfIdle();
    }
    if (wasError || cached) {
      this.queue.emit('change');
    }
    return { cached };
  }

  /** Retries all queued tracks currently in `error` status. */
  retryFailedQueue(): { retried: number; cached: number } {
    const failedEntries = this.queue.state().queue.filter((entry) => entry.track.status === 'error');
    const seen = new Set<string>();
    let retried = 0;
    let cached = 0;
    for (const entry of failedEntries) {
      if (seen.has(entry.trackId)) continue;
      seen.add(entry.trackId);
      const isCached = this.downloads.ensure(entry.trackId);
      retried += 1;
      if (isCached) cached += 1;
    }
    if (cached > 0) {
      this.queue.advanceIfIdle();
    }
    if (retried > 0) {
      this.queue.emit('change');
    }
    return { retried, cached };
  }

  enqueuePlaylist(
    playlistId: string,
    options: { requesterId?: string; requesterName?: string; shuffle?: boolean; count?: number } = {},
  ) {
    if (!this.playlists) throw new PlaylistError('Serviço de playlists indisponível', 500);
    const detail = this.playlists.getDetail(playlistId);
    if (!detail) throw new PlaylistError('Playlist não encontrada', 404);

    const requesterId = options.requesterId?.trim() || 'playlist';
    const requesterName = options.requesterName?.trim() || detail.summary.name;

    const items = [...detail.items];
    if (options.shuffle) {
      for (let i = items.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
      }
    }
    const selected =
      typeof options.count === 'number' && options.count > 0 ? items.slice(0, options.count) : items;

    let enqueued = 0;
    let duplicates = 0;
    let skippedExplicit = 0;
    const queuedItems: QueueEntryView[] = [];
    const tracksToSync: Track[] = [];
    for (const entry of selected) {
      if (this._explicitFilter.blockExplicit && entry.track.explicit) {
        skippedExplicit += 1;
        continue;
      }
      const outcome = this.enqueue({
        result: this.trackToResult(entry.track),
        requesterId,
        requesterName,
        syncSpotify: false,
        bypassGuestLimits: true,
        force: true,
      });
      if (outcome.duplicate) duplicates += 1;
      else {
        enqueued += 1;
        const freshTrack = this.tracks.get(entry.track.id);
        if (freshTrack) tracksToSync.push(freshTrack);
      }
      queuedItems.push(outcome.item);
    }

    if (tracksToSync.length > 0 && this.spotify.connected) {
      void this.syncBatchToSpotify(tracksToSync);
    }

    return {
      playlistId: detail.summary.id,
      playlistName: detail.summary.name,
      total: selected.length,
      enqueued,
      duplicates,
      skippedExplicit,
      items: queuedItems,
    };
  }

  /** Mirrors a batch of newly queued tracks (e.g. from discovery) to the shared Spotify playlist. */
  syncQueuedBatch(tracks: Track[]): void {
    if (tracks.length > 0 && this.spotify.connected) {
      void this.syncBatchToSpotify(tracks);
    }
  }

  private async extractYoutubePlaylist(playlistId: string, limit: number): Promise<ExtractedPlaylist> {
    const canonicalUrl = `https://www.youtube.com/playlist?list=${playlistId}`;
    try {
      if (this.media.getPlaylistDetails) {
        return await this.media.getPlaylistDetails(canonicalUrl, limit);
      }
      const tracks = await this.media.getPlaylist(canonicalUrl, limit);
      return {
        title: `Playlist YouTube (${playlistId})`,
        description: null,
        thumbnail: tracks[0]?.thumbnail ?? null,
        totalCount: tracks.length,
        tracks,
      };
    } catch (err) {
      const msg = errorMessage(err);
      if (PLAYLIST_NOT_FOUND_RE.test(msg)) {
        throw new PlaylistError('Playlist do YouTube não encontrada, privada ou inacessível', 404);
      }
      throw new PlaylistError(`Falha ao ler playlist do YouTube: ${msg}`, 502);
    }
  }

  private async extractSpotifyPlaylist(playlistId: string, limit: number): Promise<ExtractedPlaylist> {
    try {
      return await this.spotify.getPlaylistDetails(playlistId, limit);
    } catch (err) {
      if (err instanceof SpotifyError && err.code === 'SPOTIFY_EDITORIAL_BLOCKED') {
        throw new PlaylistError(err.message, 404);
      }
      if (
        err instanceof SpotifyError &&
        (err.status === 404 || (err.status === 403 && err.code !== 'INSUFFICIENT_SCOPE'))
      ) {
        throw new PlaylistError('Playlist do Spotify não encontrada, privada ou inacessível', 404);
      }
      throw err;
    }
  }

  private async extractSpotifyAlbum(albumId: string, limit: number): Promise<ExtractedPlaylist> {
    try {
      return await this.spotify.getAlbumDetails(albumId, limit);
    } catch (err) {
      if (err instanceof SpotifyError && (err.status === 404 || err.status === 403)) {
        throw new PlaylistError('Álbum do Spotify não encontrado ou inacessível', 404);
      }
      throw err;
    }
  }

  /**
   * Backfills lyrics for every cached track lacking a SQLite entry (#64).
   * Concurrent calls share the same run; transient failures stay uncached for a later retry.
   */
  prefetchMissingLyrics(): Promise<LyricsPrefetchSummary> {
    if (!this.lyricsBackfill) {
      this.lyricsBackfill = this.lyrics.prefetchMissing(this.tracks.listCached()).finally(() => {
        this.lyricsBackfill = null;
      });
    }
    return this.lyricsBackfill;
  }

  private prefetchLyricsInBackground(track: Track): void {
    if (!this.lyricsPrefetchEnabled) return;
    void this.lyrics.prefetch(track);
  }

  /**
   * Imports a YouTube/Spotify playlist or Spotify album by URL:
   * persists tracks + playlist idempotently by `(source, sourceId)`,
   * enqueues tracks with deduplication, triggers video-first background downloads,
   * and runs background auto-categorization without overwriting manual genres.
   */
  async importPlaylist(input: {
    url: unknown;
    requesterId?: string;
    requesterName?: string;
    enqueue?: unknown;
    priority?: unknown;
  }): Promise<PlaylistImportResult> {
    if (!this.playlists) throw new PlaylistError('Serviço de playlists indisponível', 500);
    if (typeof input.url !== 'string' || !input.url.trim()) {
      throw new PlaylistError('Informe a URL da playlist (YouTube/Spotify) ou álbum do Spotify', 400);
    }
    if (input.enqueue !== undefined && typeof input.enqueue !== 'boolean') {
      throw new PlaylistError('enqueue deve ser booleano', 400);
    }
    const shouldEnqueue = input.enqueue ?? true;
    const downloadPriority = parsePlaylistPriority(input.priority, 'normal');

    const parsed = parseInput(input.url);
    if (
      parsed.kind !== 'youtube-playlist' &&
      parsed.kind !== 'spotify-playlist' &&
      parsed.kind !== 'spotify-album'
    ) {
      throw new PlaylistError(
        'URL inválida ou não suportada. Cole um link de playlist do YouTube/Spotify ou álbum do Spotify.',
        400,
      );
    }

    const source: PlaylistSource = parsed.kind === 'youtube-playlist' ? 'youtube' : 'spotify';
    const sourceId =
      parsed.kind === 'youtube-playlist'
        ? parsed.playlistId
        : parsed.kind === 'spotify-album'
          ? `album:${parsed.id}`
          : parsed.id;
    const maxImportTracks = Math.max(1, this.playlistImportMaxTracks);
    const extracted =
      parsed.kind === 'youtube-playlist'
        ? await this.extractYoutubePlaylist(parsed.playlistId, maxImportTracks)
        : parsed.kind === 'spotify-album'
          ? await this.extractSpotifyAlbum(parsed.id, maxImportTracks)
          : await this.extractSpotifyPlaylist(parsed.id, maxImportTracks);

    const totalRemote = Math.max(extracted.totalCount ?? 0, extracted.tracks.length);
    const truncated = totalRemote > maxImportTracks;
    const candidateTracks = extracted.tracks.slice(0, maxImportTracks);

    const validResults: SearchResult[] = [];
    const seenKeys = new Set<string>();
    let skipped = 0;
    for (const candidate of candidateTracks) {
      const clean = sanitizeResult(candidate);
      if (!clean || /^\[(Private|Deleted) video\]$/i.test(clean.title)) {
        skipped += 1;
        continue;
      }
      const key = `${clean.source}:${clean.sourceId}`;
      if (seenKeys.has(key)) {
        skipped += 1;
        continue;
      }
      seenKeys.add(key);
      validResults.push(clean);
    }

    if (extracted.tracks.length === 0 || validResults.length === 0) {
      throw new PlaylistError('A playlist está vazia ou não possui faixas importáveis', 422);
    }

    const persistedTracks: Track[] = validResults.map((res) => {
      const track = this.tracks.upsertFromResult(res);
      const patch: Partial<Pick<Track, 'thumbnail' | 'thumbnailSource' | 'spotifyUri' | 'durationSec' | 'album'>> = {};
      // Self-heal tracks contaminated by older imports that copied the playlist cover onto every track (#63, #124).
      const currentRemote = remoteCoverOf(track, (u) => this.coverCache?.isLocalUrl(u) ?? false);
      const matchesPlaylistCover =
        Boolean(extracted.thumbnail && currentRemote && coverKey(currentRemote) === coverKey(extracted.thumbnail)) &&
        Boolean(res.thumbnail && coverKey(res.thumbnail) !== coverKey(extracted.thumbnail!));
      const contaminated = matchesPlaylistCover || (Boolean(currentRemote) && isPlaylistStyleCover(currentRemote) && Boolean(res.thumbnail && !isPlaylistStyleCover(res.thumbnail)));
      if ((!track.thumbnail || contaminated) && res.thumbnail) {
        patch.thumbnail = res.thumbnail;
        if (/^https?:\/\//i.test(res.thumbnail)) patch.thumbnailSource = res.thumbnail;
      }
      if (contaminated && res.album) patch.album = res.album;
      if (!track.spotifyUri && res.spotifyUri) patch.spotifyUri = res.spotifyUri;
      if (track.durationSec === null && res.durationSec != null) patch.durationSec = res.durationSec;
      if (!track.album && res.album) patch.album = res.album;
      if (Object.keys(patch).length > 0) {
        this.tracks.update(track.id, patch);
        return this.tracks.get(track.id)!;
      }
      return track;
    });

    const { playlist, created } = this.playlists.upsertImported({
      source,
      sourceId,
      name: extracted.title,
      description: extracted.description ?? null,
      thumbnail: extracted.thumbnail ?? persistedTracks.find((t) => t.thumbnail)?.thumbnail ?? null,
      trackIds: persistedTracks.map((t) => t.id),
    });

    const requesterId = input.requesterId?.trim() || 'playlist-import';
    const requesterName = input.requesterName?.trim() || playlist.name;
    let alreadyCached = 0;
    let downloading = 0;
    let queued = 0;

    for (const track of persistedTracks) {
      // Tracks going into the active queue are `urgent`; the rest only fill the library.
      const goesToQueue = shouldEnqueue && queued < MAX_ENQUEUE_ON_IMPORT;
      const cached = this.downloads.ensure(track.id, goesToQueue ? 'urgent' : downloadPriority);
      if (cached) {
        alreadyCached += 1;
        this.prefetchLyricsInBackground(track);
      } else downloading += 1;

      if (goesToQueue) {
        const outcome = this.queue.enqueue(track.id, requesterId, requesterName);
        if (outcome.duplicate) skipped += 1;
        else queued += 1;
      }
    }

    this.scheduleBatchClassification(persistedTracks.map((t) => t.id));

    const detail = this.playlists.getDetail(playlist.id)!;
    return {
      playlist: detail.summary,
      created,
      imported: persistedTracks.length,
      alreadyCached,
      queued,
      downloading,
      skipped,
      downloadPriority,
      truncated,
      totalRemote,
      tracks: detail.items.map((item) => ({
        ...this.trackToResult(item.track),
        position: item.position,
        addedAt: item.addedAt,
      })),
    };
  }

  private urgentPromotionPending = false;

  /** Coalesces queue changes, then promotes what is about to play to `urgent` downloads. */
  private scheduleUrgentPromotion(): void {
    if (this.urgentPromotionPending) return;
    this.urgentPromotionPending = true;
    setImmediate(() => {
      this.urgentPromotionPending = false;
      this.promoteActiveQueueDownloads();
    });
  }

  /**
   * Guarantees library/playlist downloads never delay the party: now-playing, the next few entries
   * and every guest/host request in the active queue are lifted to `urgent` if still pending.
   * Smart Shuffle picks further down the queue keep their `low` prefetch level.
   */
  promoteActiveQueueDownloads(): number {
    if (this._playbackOutput.type === 'spotify_follow') return 0;
    const state = this.queue.state();
    let promoted = 0;
    const lift = (trackId: string) => {
      if (this.downloads.promote(trackId, 'urgent')) promoted += 1;
    };
    if (state.nowPlaying) {
      lift(state.nowPlaying.item.trackId);
      if (this._playbackOutput.type !== 'spotify') {
        this.downloads.prioritizeVideo(state.nowPlaying.item.trackId, 'urgent', { front: true });
      }
    }
    state.queue.forEach((entry, index) => {
      if (index < URGENT_LOOKAHEAD || entry.requesterId !== SMART_SHUFFLE_REQUESTER_ID) lift(entry.trackId);
      if (index < URGENT_LOOKAHEAD) {
        this.downloads.prioritizeVideo(entry.trackId, 'urgent');
      }
    });
    return promoted;
  }

  /** Audio download queue in real execution order, plus recent failures, labeled by playlist. */
  downloadQueue(): DownloadQueueEntry[] {
    const slots = this.downloads.snapshot();
    const failed = this.tracks.listFailedDownloads(50);
    const trackIds = [...slots.map((s) => s.trackId), ...failed.map((t) => t.id)];
    const membership = this.playlists?.membership(trackIds) ?? new Map<string, { id: string; name: string }[]>();
    const toEntry = (track: Track, priority: DownloadPriority, queuePosition: number | null): DownloadQueueEntry => {
      const lists = membership.get(track.id) ?? [];
      return {
        trackId: track.id,
        title: track.title,
        artist: track.artist,
        thumbnail: track.thumbnail,
        status: track.status,
        progress: track.progress,
        error: sanitizeYtdlpError(track.error),
        priority,
        queuePosition,
        youtubeId: track.youtubeId,
        spotifyUri: track.spotifyUri,
        playlistIds: lists.map((p) => p.id),
        playlistNames: lists.map((p) => p.name),
      };
    };
    const entries: DownloadQueueEntry[] = [];
    for (const slot of slots) {
      const track = this.tracks.get(slot.trackId);
      if (track) entries.push(toEntry(track, slot.priority, slot.queuePosition));
    }
    for (const track of failed) {
      if (slots.some((s) => s.trackId === track.id)) continue;
      entries.push(toEntry(track, this.tracks.getDownloadPriority(track.id) ?? 'normal', null));
    }
    return entries;
  }

  /** Changes the download level of one track (Host). `urgent` lets the Host jump the line. */
  setTrackDownloadPriority(trackId: string, rawPriority: unknown, retryFailed = true) {
    if (!isDownloadPriority(rawPriority)) {
      throw new QueueError('priority deve ser "urgent", "high", "normal" ou "low"', 400);
    }
    const track = this.tracks.get(trackId);
    if (!track) throw new QueueError('Faixa não encontrada', 404);
    const result = this.downloads.setPriority(trackId, rawPriority, { retryFailed });
    if (result === 'retried' || result === 'ready') this.queue.emit('change');
    return { trackId, priority: rawPriority, result };
  }

  /** Re-enqueues all failed downloads (up to 50) preserving their stored priority (Host). */
  retryFailedDownloads(): { requeued: number } {
    const failed = this.tracks.listFailedDownloads(50);
    let requeued = 0;
    for (const track of failed) {
      const priority = this.tracks.getDownloadPriority(track.id) ?? 'normal';
      const result = this.downloads.setPriority(track.id, priority, { retryFailed: true });
      if (result === 'retried') requeued++;
    }
    if (requeued > 0) this.queue.emit('change');
    return { requeued };
  }

  /** Changes the download level of every pending (and optionally failed) track of a playlist (Host). */
  prioritizePlaylistDownloads(playlistId: string, rawPriority: unknown, retryFailed: unknown) {
    if (!this.playlists) throw new PlaylistError('Serviço de playlists indisponível', 500);
    if (rawPriority === undefined || rawPriority === null) {
      throw new PlaylistError('Informe a prioridade: "high", "normal" ou "low"', 400);
    }
    const priority = parsePlaylistPriority(rawPriority, 'normal');
    if (retryFailed !== undefined && typeof retryFailed !== 'boolean') {
      throw new PlaylistError('retryFailed deve ser booleano', 400);
    }
    const summary = this.playlists.get(playlistId);
    if (!summary) throw new PlaylistError('Playlist não encontrada', 404);

    const activeQueueIds = new Set(this.queue.state().queue.map((entry) => entry.trackId));
    const nowPlayingId = this.queue.state().nowPlaying?.item.trackId;
    if (nowPlayingId) activeQueueIds.add(nowPlayingId);

    let updated = 0;
    let retried = 0;
    let keptUrgent = 0;
    for (const trackId of this.playlists.getTrackIds(summary.id)) {
      const track = this.tracks.get(trackId);
      if (!track || track.status === 'ready') continue;
      // Never demote what the party is about to hear.
      if (activeQueueIds.has(trackId) && this.downloads.priorityOf(trackId) === 'urgent') {
        keptUrgent += 1;
        continue;
      }
      const result = this.downloads.setPriority(trackId, priority, { retryFailed: retryFailed === true });
      if (result === 'retried') retried += 1;
      else if (result === 'moved' || result === 'unchanged' || result === 'active') updated += 1;
    }
    if (retried > 0) this.queue.emit('change');
    return { playlist: this.playlists.get(summary.id)!, priority, updated, retried, keptUrgent };
  }

  /**
   * Re-validates and caches the official cover of every track in a playlist (#85, #124).
   * Covers both Spotify and YouTube playlists (preferring official Spotify album art for YouTube tracks too).
   */
  async reviewPlaylistCovers(
    playlistId: string,
    options: { force?: boolean } = {},
  ): Promise<CoverReviewResult & { playlist: PlaylistSummary }> {
    if (!this.playlists) throw new PlaylistError('Serviço de playlists indisponível', 500);
    const detail = this.playlists.getDetail(playlistId);
    if (!detail) throw new PlaylistError('Playlist não encontrada', 404);
    const result = await this.reviewTrackCovers(detail.items.map((item) => item.track), {
      revalidateSpotify: true,
      force: options.force ?? true,
    });
    return { ...result, playlist: this.playlists.get(playlistId)! };
  }

  /** Repairs missing/contaminated covers and caches covers locally across the whole library (#85, #124). */
  async reviewLibraryCovers(options: { force?: boolean } = {}): Promise<CoverReviewResult> {
    const force = options.force === true;
    return this.reviewTrackCovers(this.tracks.listRemoteTracks(), {
      revalidateSpotify: force,
      force,
    });
  }

  /**
   * Unified scoped cover review (#124): lets the Host select a playlist, category, artist, album,
   * custom track selection or the entire library to repair covers and download them to local disk.
   */
  async reviewCovers(req: CoverReviewRequest): Promise<CoverReviewResult> {
    const force = req.force === true;
    const scope: CoverReviewScope = req.scope;
    let targetTracks: Track[];

    switch (scope) {
      case 'library':
        targetTracks = this.tracks.listRemoteTracks();
        break;
      case 'playlist': {
        if (!this.playlists) throw new PlaylistError('Serviço de playlists indisponível', 500);
        const playlistId = req.playlistId?.trim();
        if (!playlistId) throw new PlaylistError('Informe playlistId para revisar capas da playlist', 400);
        const detail = this.playlists.getDetail(playlistId);
        if (!detail) throw new PlaylistError('Playlist não encontrada', 404);
        targetTracks = detail.items.map((item) => item.track);
        break;
      }
      case 'category': {
        const category = req.category?.trim();
        if (!category) throw new PlaylistError('Informe a categoria para revisar capas', 400);
        targetTracks = this.tracks.listRemoteTracksByCategory(category, req.subgenre);
        break;
      }
      case 'artist': {
        const artist = req.artist?.trim();
        if (!artist) throw new PlaylistError('Informe o artista para revisar capas', 400);
        targetTracks = this.tracks.listRemoteTracksByArtist(artist);
        break;
      }
      case 'album': {
        const album = req.album?.trim();
        if (!album) throw new PlaylistError('Informe o álbum para revisar capas', 400);
        targetTracks = this.tracks.listRemoteTracksByAlbum(album, req.artist);
        break;
      }
      case 'tracks': {
        const ids = Array.isArray(req.trackIds) ? req.trackIds.filter((id): id is string => typeof id === 'string') : [];
        if (ids.length === 0) throw new PlaylistError('Selecione ao menos uma música para revisar capas', 400);
        targetTracks = this.tracks.listByIds(ids);
        break;
      }
      default:
        throw new PlaylistError('Escopo de revisão de capas inválido', 400);
    }

    return this.reviewTrackCovers(targetTracks, {
      revalidateSpotify: force || scope !== 'library',
      force,
    });
  }

  private async reviewTrackCovers(
    tracks: readonly Track[],
    options: { revalidateSpotify: boolean; force: boolean },
  ): Promise<CoverReviewResult> {
    const isLocal = (u: string | null | undefined) => this.coverCache?.isLocalUrl(u) ?? Boolean(u?.startsWith('/api/covers/'));
    // Covers of imported playlists (Spotify or YouTube, excluding Spotify albums) never belong on individual tracks.
    const playlistCovers = new Set(
      (this.playlists?.list() ?? [])
        .filter((p) => p.thumbnail && !(p.source === 'spotify' && p.sourceId?.startsWith('album:')))
        .map((p) => coverKey(p.thumbnail!)),
    );
    const shared = sharedAcrossAlbums(tracks, isLocal);
    const isSuspect = (track: Track) => {
      const remote = remoteCoverOf(track, isLocal);
      if (!remote) return true;
      if (isPlaylistStyleCover(remote)) return true;
      const key = coverKey(remote);
      return playlistCovers.has(key) || shared.has(key);
    };

    const spotifyTrackIdsToResolve = new Set<string>();
    const youtubeTracksNeedingMatch: Track[] = [];
    const youtubeSpotifyIdByTrack = new Map<string, string>();

    for (const track of tracks) {
      const suspect = isSuspect(track);
      const remote = remoteCoverOf(track, isLocal);
      if (track.source === 'spotify') {
        if (options.revalidateSpotify || options.force || suspect) {
          spotifyTrackIdsToResolve.add(track.sourceId);
        }
      } else if (track.source === 'youtube') {
        const uriMatch = track.spotifyUri?.match(/^spotify:track:([A-Za-z0-9]+)$/);
        const wantsSpotifyUpgrade = options.force || suspect || !isSpotifyAlbumCover(remote);
        if (uriMatch?.[1]) {
          if (wantsSpotifyUpgrade) {
            youtubeSpotifyIdByTrack.set(track.id, uriMatch[1]);
            spotifyTrackIdsToResolve.add(uriMatch[1]);
          }
        } else if (this.spotify.configured && wantsSpotifyUpgrade) {
          youtubeTracksNeedingMatch.push(track);
        }
      }
    }

    const resolvedSpotify =
      spotifyTrackIdsToResolve.size > 0 ? await this.spotify.resolveTrackCovers([...spotifyTrackIdsToResolve]) : new Map();

    // Match YouTube tracks lacking a spotifyUri against Spotify sequentially with pacing to respect API limits (#185, #191).
    const youtubeMatched = new Map<string, SearchResult>();
    if (youtubeTracksNeedingMatch.length > 0 && this.spotify.configured && this.spotify.hasBackgroundBudget()) {
      for (let i = 0; i < youtubeTracksNeedingMatch.length; i += 1) {
        if (!this.spotify.hasBackgroundBudget()) break;
        if (i > 0 && this.coverReviewSpotifyPacingMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.coverReviewSpotifyPacingMs));
          if (!this.spotify.hasBackgroundBudget()) break;
        }
        const track = youtubeTracksNeedingMatch[i]!;
        try {
          const match = await findSpotifyMatch(track, this.spotify);
          if (match?.thumbnail) youtubeMatched.set(track.id, match);
        } catch {
          // Keep YouTube thumbnail fallback on Spotify lookup failures.
        }
        if (!this.spotify.hasBackgroundBudget()) break;
      }
    }

    const result: CoverReviewResult = { checked: tracks.length, updated: 0, downloaded: 0, unchanged: 0, failed: 0 };
    for (const track of tracks) {
      const suspect = isSuspect(track);
      const currentRemote = remoteCoverOf(track, isLocal);
      let official: { thumbnail: string | null; album: string | null; spotifyUri?: string | null } | undefined;

      if (track.source === 'spotify') {
        official = resolvedSpotify.get(track.sourceId);
      } else if (track.source === 'youtube') {
        const linkedSpotifyId = youtubeSpotifyIdByTrack.get(track.id);
        const fromLinked = linkedSpotifyId ? resolvedSpotify.get(linkedSpotifyId) : undefined;
        const fromMatch = youtubeMatched.get(track.id);
        if (fromLinked?.thumbnail) {
          official = fromLinked;
        } else if (fromMatch?.thumbnail) {
          official = {
            thumbnail: fromMatch.thumbnail,
            album: fromMatch.album ?? null,
            spotifyUri: fromMatch.spotifyUri ?? null,
          };
        } else if (suspect) {
          official = { thumbnail: `https://i.ytimg.com/vi/${track.youtubeId ?? track.sourceId}/hqdefault.jpg`, album: null };
        }
      }

      // If official lookup failed on a suspect track, record failure and keep existing state.
      if (official && !official.thumbnail) {
        if (suspect) result.failed += 1;
        else result.unchanged += 1;
        continue;
      }

      const targetRemote = official?.thumbnail ?? currentRemote;
      if (!targetRemote) {
        if (suspect) result.failed += 1;
        else result.unchanged += 1;
        continue;
      }

      const remoteChanged = !currentRemote || coverKey(currentRemote) !== coverKey(targetRemote);
      const hasValidLocal = this.coverCache ? this.coverCache.hasValidLocalFile(track.thumbnail) : false;
      const shouldCacheLocally = Boolean(this.coverCache) && (remoteChanged || !hasValidLocal || options.force);

      let cachedLocalUrl: string | null = null;
      if (shouldCacheLocally && this.coverCache) {
        cachedLocalUrl = await this.coverCache.ensureDownloaded(targetRemote, {
          force: options.force,
          dedupeKey: coverKey(targetRemote),
        });
      }

      const patch: Partial<Pick<Track, 'thumbnail' | 'thumbnailSource' | 'album' | 'spotifyUri'>> = {};
      if (cachedLocalUrl) {
        if (track.thumbnail !== cachedLocalUrl) patch.thumbnail = cachedLocalUrl;
        if (track.thumbnailSource !== targetRemote) patch.thumbnailSource = targetRemote;
        if (!hasValidLocal || remoteChanged || options.force) result.downloaded += 1;
      } else if (remoteChanged || (!track.thumbnail && targetRemote)) {
        patch.thumbnail = targetRemote;
        if (/^https?:\/\//i.test(targetRemote)) patch.thumbnailSource = targetRemote;
      } else if (!track.thumbnailSource && /^https?:\/\//i.test(targetRemote)) {
        patch.thumbnailSource = targetRemote;
      }

      if (official?.album && official.album !== track.album && (!track.album || suspect || options.force)) {
        patch.album = official.album;
      }
      if (official?.spotifyUri && !track.spotifyUri) {
        patch.spotifyUri = official.spotifyUri;
      }

      if (Object.keys(patch).length === 0) {
        result.unchanged += 1;
        continue;
      }

      this.tracks.update(track.id, patch);
      result.updated += 1;
    }

    // Queue/now-playing/catalog views embed track covers: push them to the TV and phones.
    if (result.updated > 0 || result.downloaded > 0) this.queue.emit('change');
    this.log(
      `[covers] revisão: ${result.checked} verificadas, ${result.updated} atualizadas, ${result.downloaded} baixadas, ${result.failed} sem capa oficial`,
    );
    return result;
  }

  /** Mirrors a batch of newly enqueued playlist tracks to Spotify without concurrent bursts. */
  private async syncBatchToSpotify(tracks: Track[]): Promise<void> {
    if (!this.spotify.connected || tracks.length === 0) return;
    try {
      const uris: string[] = [];
      for (const track of tracks) {
        const uri = await this.resolveSpotifyUri(track);
        if (uri) uris.push(uri);
      }
      if (uris.length > 0) await this.spotify.addToPlaylist(uris);
    } catch (err) {
      this.log(`[spotify] falha ao sincronizar playlist em lote: ${errorMessage(err)}`);
    }
  }

  /** Best-effort: mirror enqueued songs into the shared Spotify playlist. */
  async syncToSpotify(track: Track): Promise<void> {
    if (!this.spotify.connected) return;
    try {
      const uri = await this.resolveSpotifyUri(track);
      if (uri) await this.spotify.addToPlaylist([uri]);
    } catch (err) {
      this.log(`[spotify] falha ao sincronizar playlist: ${errorMessage(err)}`);
    }
  }

  private spotifyBackfillInFlight: Promise<{
    checked: number;
    valid: number;
    updated: number;
    cleared: number;
  }> | null = null;

  /**
   * Boot-time idempotent backfill (#93): revalidates `spotifyUri` saved on `source='youtube'` tracks.
   * When a saved URI does not pass `scoreSpotifyCandidate` (or cannot be resolved), clears it and
   * attempts a validated re-match via `findSpotifyMatch`.
   */
  revalidateYoutubeSpotifyUris(options: { force?: boolean } = {}): Promise<{
    checked: number;
    valid: number;
    updated: number;
    cleared: number;
  }> {
    if (!this.spotify.configured || this.spotify.isRateLimited) {
      return Promise.resolve({ checked: 0, valid: 0, updated: 0, cleared: 0 });
    }
    if (this.spotifyBackfillInFlight) {
      return this.spotifyBackfillInFlight;
    }

    const BACKFILL_KEY = 'spotify_uri_backfill_v1';
    const run = (async () => {
      const candidates = this.tracks.listYoutubeWithSpotifyUri();
      const validatedMap =
        options.force
          ? {}
          : (this.settings?.get<Record<string, string>>(BACKFILL_KEY) ?? {});
      const nextValidatedMap: Record<string, string> = { ...validatedMap };

      const toInspect = candidates.filter((t) => {
        if (!t.spotifyUri) return false;
        if (options.force) return true;
        return validatedMap[t.id] !== t.spotifyUri;
      });

      if (toInspect.length === 0) {
        return { checked: 0, valid: 0, updated: 0, cleared: 0 };
      }

      const trackIdByUri = new Map<string, string>();
      const spotifyIds: string[] = [];
      for (const t of toInspect) {
        const m = t.spotifyUri?.match(/^spotify:track:([A-Za-z0-9]+)$/);
        if (m?.[1]) {
          trackIdByUri.set(t.spotifyUri!, m[1]);
          spotifyIds.push(m[1]);
        }
      }

      let remoteById = new Map<string, SearchResult>();
      if (spotifyIds.length > 0) {
        try {
          remoteById = await this.spotify.getTracks(spotifyIds);
        } catch (err) {
          this.log(`[spotify-backfill] falha ao consultar lote de faixas no Spotify: ${errorMessage(err)}`);
          return { checked: 0, valid: 0, updated: 0, cleared: 0 };
        }
      }

      let valid = 0;
      let updated = 0;
      let cleared = 0;

      for (const track of toInspect) {
        if (this.spotify.isRateLimited) break;
        const currentUri = track.spotifyUri!;
        const spId = trackIdByUri.get(currentUri);
        let remoteTrack = spId ? remoteById.get(spId) ?? null : null;
        if (!remoteTrack && spId) {
          try {
            remoteTrack = await this.spotify.getTrack(spId);
          } catch {
            remoteTrack = null;
          }
        }

        if (remoteTrack && scoreSpotifyCandidate(track, remoteTrack) !== null) {
          valid += 1;
          nextValidatedMap[track.id] = currentUri;
          continue;
        }

        // Invalid or non-matching saved URI: clear it and try to re-resolve with validation
        this.tracks.update(track.id, { spotifyUri: null });
        delete nextValidatedMap[track.id];

        try {
          const freshMatch = await findSpotifyMatch(track, this.spotify);
          if (freshMatch?.spotifyUri) {
            this.tracks.update(track.id, { spotifyUri: freshMatch.spotifyUri });
            nextValidatedMap[track.id] = freshMatch.spotifyUri;
            updated += 1;
            this.log(
              `[spotify-backfill] corrigido "${track.title}" (${track.artist || 'sem artista'}): ${currentUri} -> ${freshMatch.spotifyUri} ("${freshMatch.title}" — ${freshMatch.artist})`,
            );
          } else {
            cleared += 1;
            this.log(
              `[spotify-backfill] removido spotifyUri inválido de "${track.title}" (${track.artist || 'sem artista'}): ${currentUri} (sem match confiável)`,
            );
          }
        } catch (err) {
          cleared += 1;
          this.log(
            `[spotify-backfill] removido spotifyUri inválido de "${track.title}" (${currentUri}); falha ao re-resolver: ${errorMessage(err)}`,
          );
        }
      }

      this.settings?.set(BACKFILL_KEY, nextValidatedMap);
      this.log(
        `[spotify-backfill] concluído: ${toInspect.length} verificada(s), ${valid} válida(s), ${updated} corrigida(s), ${cleared} limpa(s)`,
      );

      if (updated > 0 || cleared > 0) {
        this.queue.emit('change');
      }

      return { checked: toInspect.length, valid, updated, cleared };
    })();

    this.spotifyBackfillInFlight = run.finally(() => {
      this.spotifyBackfillInFlight = null;
    });
    return this.spotifyBackfillInFlight;
  }

  /** Imports songs added to the shared playlist from the Spotify app into the jukebox queue. */
  async importFromSpotify(): Promise<number> {
    const fresh = await this.spotify.fetchNewPlaylistTracks();
    let imported = 0;
    for (const result of fresh) {
      // The track already lives in the shared playlist: don't mirror it back (would duplicate it).
      try {
        this.enqueue({ result, requesterId: 'spotify', requesterName: 'Spotify', syncSpotify: false });
        imported++;
      } catch (err) {
        this.log(`[spotify] faixa ignorada na importação (${result.title}): ${errorMessage(err)}`);
      }
    }
    return imported;
  }

  startSpotifyImport(intervalSec: number): void {
    if (intervalSec <= 0 || !this.spotify.configured) return;
    this.importTimer = setInterval(() => {
      if (this._standby || !this.spotify.connected || !this.spotify.playlistId || !this.spotify.hasBackgroundBudget()) return;
      this.importFromSpotify()
        .then((n) => n > 0 && this.log(`[spotify] ${n} faixa(s) importada(s) da playlist compartilhada`))
        .catch((err) => this.log(`[spotify] falha ao importar playlist: ${errorMessage(err)}`));
    }, intervalSec * 1000);
    this.importTimer.unref();
  }

  get debugMode(): boolean {
    return this.debugLogger?.isEnabled() ?? false;
  }

  get debugModeSource(): 'env' | 'settings' {
    return this.debugLogger?.source() ?? 'settings';
  }

  setDebugMode(enabled: boolean): boolean {
    if (!this.debugLogger) return false;
    const effective = this.debugLogger.setEnabled(enabled);
    this.emit('debug_mode', effective);
    return effective;
  }

  collectHealthSnapshot(extra?: Record<string, unknown>): Record<string, unknown> {
    const mem = process.memoryUsage();
    const queueState = this.queue.state();
    const spotifyStatus = this.spotify.status();
    return {
      memoryMb: {
        rss: Math.round(mem.rss / (1024 * 1024)),
        heapUsed: Math.round(mem.heapUsed / (1024 * 1024)),
        heapTotal: Math.round(mem.heapTotal / (1024 * 1024)),
      },
      queueSize: queueState.queue.length + (queueState.nowPlaying ? 1 : 0),
      downloadsActive: this.downloads.activeCount,
      standby: this._standby,
      playbackOutput: this._playbackOutput.type,
      spotify: {
        configured: spotifyStatus.configured,
        connected: spotifyStatus.connected,
        rateLimitedUntil: spotifyStatus.rateLimitedUntil ?? null,
      },
      ...(this.healthExtraProvider ? this.healthExtraProvider() : {}),
      ...(extra ?? {}),
    };
  }

  startHealthMonitor(intervalMs = 5 * 60 * 1000, extraProvider?: () => Record<string, unknown>): void {
    if (this.healthMonitorTimer) clearInterval(this.healthMonitorTimer);
    this.healthExtraProvider = extraProvider;
    this.healthMonitorTimer = setInterval(() => {
      if (!this.debugLogger?.isEnabled()) return;
      this.debugLogger.record('health', 'health_snapshot', 'info', this.collectHealthSnapshot());
    }, intervalMs);
    this.healthMonitorTimer.unref();
  }

  stop(): void {
    if (this.importTimer) clearInterval(this.importTimer);
    if (this.healthMonitorTimer) {
      clearInterval(this.healthMonitorTimer);
      this.healthMonitorTimer = null;
    }
    this.clearAutoStandbyTimer();
    this.stopStandbyPowerMonitor();
    this.stopSpotifyPolling();
    this.stopSpotifyFollowPolling();
    this.youtubeRemoteLogin?.stop();
  }
}

const YOUTUBE_ID_RE = /^[\w-]{11}$/;
const SPOTIFY_TRACK_ID_RE = /^[A-Za-z0-9]{22}$/;

function normalizeYoutubeIdInput(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new QueueError('youtubeId inválido', 400);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (YOUTUBE_ID_RE.test(trimmed)) return trimmed;
  const parsed = parseInput(trimmed);
  if (parsed.kind === 'youtube') return parsed.videoId;
  throw new QueueError('youtubeId inválido', 400);
}

function normalizeSpotifyUriInput(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new QueueError('spotifyUri inválido', 400);
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = parseInput(trimmed);
  if (parsed.kind === 'spotify-track') return `spotify:track:${parsed.id}`;
  if (SPOTIFY_TRACK_ID_RE.test(trimmed)) return `spotify:track:${trimmed}`;
  throw new QueueError('spotifyUri inválido', 400);
}

/** Unlinks `candidatePath` only when its resolved and real paths stay strictly inside `rootDir`. */
function safeUnlinkWithinDir(candidatePath: string, rootDir: string): boolean {
  const trimmed = candidatePath.trim();
  if (!trimmed) return false;
  try {
    const resolvedRoot = fs.existsSync(rootDir) ? fs.realpathSync(rootDir) : path.resolve(rootDir);
    const resolvedCandidate = path.resolve(trimmed);
    if (!resolvedCandidate.startsWith(resolvedRoot + path.sep)) return false;
    if (!fs.existsSync(resolvedCandidate)) return false;
    const realCandidate = fs.realpathSync(resolvedCandidate);
    if (!realCandidate.startsWith(resolvedRoot + path.sep)) return false;
    const stat = fs.lstatSync(resolvedCandidate);
    if (stat.isDirectory()) return false;
    fs.unlinkSync(resolvedCandidate);
    return true;
  } catch {
    return false;
  }
}
