// Mirrors server/src/types.ts (kept minimal on purpose).
export type TrackSource = 'youtube' | 'spotify' | 'local' | 'deezer';
export type TrackStatus = 'pending' | 'downloading' | 'ready' | 'error';
export type VideoMode = 'off' | 'cache' | 'embed';
export type ExplicitSource = 'manual' | 'spotify' | 'deezer' | 'itunes' | 'youtube' | 'lyrics' | 'unknown';

export interface ExplicitFilterConfig {
  blockExplicit: boolean;
  hideExplicitWhenBlocked: boolean;
  autoRemoveQueuedOnBlock: boolean;
}

export interface ExplicitFilterPatch {
  blockExplicit?: boolean;
  hideExplicitWhenBlocked?: boolean;
  autoRemoveQueuedOnBlock?: boolean;
  removeQueued?: boolean;
  skipCurrentIfExplicit?: boolean;
}

export interface ExplicitDetectSummary {
  processed: number;
  markedExplicit: number;
  markedClean: number;
  unknown: number;
  skippedManual: number;
  bySource: Partial<Record<ExplicitSource, number>>;
}

export interface ExplicitLibraryStats {
  total: number;
  explicit: number;
  clean: number;
  unknown: number;
  pending: number;
  manual: number;
}

export interface Track {
  id: string;
  source: TrackSource;
  sourceId: string;
  title: string;
  artist: string;
  album: string | null;
  genre?: string | null;
  subgenre?: string | null;
  genreManual?: boolean;
  explicit?: boolean;
  explicitManual?: boolean;
  explicitSource?: ExplicitSource | null;
  year?: number | null;
  trackNumber?: number | null;
  durationSec: number | null;
  thumbnail: string | null;
  youtubeId?: string | null;
  spotifyUri?: string | null;
  videoPath?: string | null;
  status: TrackStatus;
  progress: number;
  error: string | null;
}

export interface SearchResult {
  source: TrackSource;
  sourceId: string;
  title: string;
  artist: string;
  album?: string | null;
  genre?: string | null;
  subgenre?: string | null;
  year?: number | null;
  trackNumber?: number | null;
  durationSec?: number | null;
  thumbnail?: string | null;
  spotifyUri?: string | null;
  trackId?: string;
  cached?: boolean;
  /** False when the active output (Spotify Connect) has no validated match for this result (#94). */
  playable?: boolean;
  /** All available sources for this song when grouped in unified search (#95). */
  availableSources?: TrackSource[];
  explicit?: boolean;
  explicitSource?: ExplicitSource | null;
}

export interface TrackMetadataPatch {
  title?: string;
  artist?: string;
  album?: string | null;
  genre?: string | null;
  subgenre?: string | null;
  year?: number | null;
  trackNumber?: number | null;
  explicit?: boolean;
}

export interface TrackLinksPatch {
  youtubeId?: string | null;
  spotifyUri?: string | null;
  updateSpotifyMetadata?: boolean;
}

export interface DownloadTrackOutcome {
  track: Track;
  cached: boolean;
}

export interface CatalogSubcategory {
  name: string;
  trackCount: number;
  cover: string | null;
}

export interface CatalogCategory {
  name: string;
  trackCount: number;
  albumCount: number;
  artistCount: number;
  cover: string | null;
  subcategories?: CatalogSubcategory[];
}

export type AutoDjMode = 'vibe' | 'category' | 'playlist' | 'random';

export type PlaylistSource = 'youtube' | 'spotify';

/** Download scheduler levels, most urgent first (#101). */
export type DownloadPriority = 'urgent' | 'high' | 'normal' | 'low';
/** Levels selectable for a whole playlist (`urgent` is reserved for the active queue). */
export type PlaylistDownloadPriority = Exclude<DownloadPriority, 'urgent'>;

export interface DownloadQueueEntry {
  trackId: string;
  title: string;
  artist: string;
  thumbnail: string | null;
  status: TrackStatus;
  progress: number;
  error: string | null;
  priority: DownloadPriority;
  /** 0 = downloading now; 1..n = pending order; null = failed. */
  queuePosition: number | null;
  youtubeId?: string | null;
  spotifyUri?: string | null;
  playlistIds: string[];
  playlistNames: string[];
}

export interface PlaylistSummary {
  id: string;
  name: string;
  description: string | null;
  source?: PlaylistSource | null;
  sourceId?: string | null;
  thumbnail?: string | null;
  trackCount: number;
  readyCount?: number;
  pendingCount?: number;
  errorCount?: number;
  /** Most common level among the playlist's pending/failed downloads (`urgent` excluded). */
  downloadPriority?: PlaylistDownloadPriority | null;
  cover: string | null;
  createdAt: number;
  updatedAt: number;
  containsTrack?: boolean;
}

export type CoverReviewScope = 'library' | 'playlist' | 'category' | 'artist' | 'album' | 'tracks';

export interface CoverReviewRequest {
  scope: CoverReviewScope;
  playlistId?: string;
  category?: string;
  subgenre?: string | null;
  artist?: string;
  album?: string;
  trackIds?: string[];
  force?: boolean;
}

/** Outcome of `POST /api/covers/review`, `/api/playlists/:id/review-covers` and `/api/library/review-covers` (#85, #124). */
export interface CoverReviewResult {
  checked: number;
  updated: number;
  downloaded?: number;
  unchanged: number;
  failed: number;
}

export interface PlaylistTrackResult extends SearchResult {
  position: number;
  addedAt: number;
}

export interface PlaylistDetail extends PlaylistSummary {
  tracks: PlaylistTrackResult[];
}

export interface PlaylistImportResult {
  playlist: PlaylistSummary;
  created: boolean;
  imported: number;
  alreadyCached: number;
  queued: number;
  downloading: number;
  skipped: number;
  downloadPriority?: PlaylistDownloadPriority;
  truncated?: boolean;
  totalRemote?: number;
  tracks: PlaylistTrackResult[];
}

export interface PlaylistEnqueueResponse {
  playlistId: string;
  playlistName: string;
  total: number;
  enqueued: number;
  duplicates: number;
  skippedExplicit?: number;
}

export interface CatalogAlbum {
  name: string;
  artist: string;
  genre: string | null;
  year: number | null;
  trackCount: number;
  totalDurationSec: number;
  cover: string | null;
}

export interface CatalogArtist {
  name: string;
  albumCount: number;
  trackCount: number;
  cover: string | null;
}

export interface CatalogArtistDetail extends CatalogArtist {
  albums: CatalogAlbum[];
  tracks: SearchResult[];
}

export const REACTION_EMOJIS = ['🔥', '👏', '❤️', '🎤', '🎉'] as const;
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

export type QueueStatus = 'queued' | 'playing' | 'played' | 'removed' | 'cleared' | 'skipped_unavailable';

export interface QueueItem {
  id: number;
  trackId: string;
  requesterId: string;
  requesterName: string;
  addedAt: number;
  finishedAt?: number | null;
  status?: QueueStatus;
  votes: number;
  voters: string[];
  pinnedByHost: boolean;
  hostOrder?: number | null;
  boostChance: number;
}

export interface QueueEntry extends QueueItem {
  track: Track;
}

export interface NowPlaying {
  item: QueueEntry;
  startedAt: number;
  positionSec: number;
  paused: boolean;
}

export interface JukeboxState {
  nowPlaying: NowPlaying | null;
  queue: QueueEntry[];
}

export interface SpotifyDevice {
  id: string;
  name: string;
  type: string;
  isActive: boolean;
  isRestricted: boolean;
  volumePercent: number | null;
  supportsVolume: boolean;
}

export interface SpotifyFollowNowPlaying {
  track: Track;
  positionSec: number;
  paused: boolean;
  updatedAt: number;
}

export interface SpotifyFollowState {
  active: boolean;
  deviceName: string | null;
  nowPlaying: SpotifyFollowNowPlaying | null;
  upNext: Track[];
}

export type PlaybackOutput =
  | { type: 'local' }
  | { type: 'spotify'; deviceId: string; deviceName: string }
  | { type: 'spotify_follow'; deviceName: string | null };

export interface SpotifyStatus {
  configured: boolean;
  connected: boolean;
  playbackAuthorized: boolean;
  playbackReadAuthorized?: boolean;
  playlistId: string | null;
  playlistUrl: string | null;
  redirectUri: string | null;
  rateLimitedUntil?: number | null;
  rateLimitRemainingSec?: number;
}

export type MdnsMode = 'os-helper' | 'embedded' | 'disabled';

export interface MdnsStatus {
  hostname: string;
  fqdn: string;
  url: string;
  enabled: boolean;
  active: boolean;
  mode: MdnsMode;
  useForQr: boolean;
  dockerBridgeHint: boolean;
  lastError: string | null;
}

export interface NetworkInfo {
  publicUrl: string | null;
  lanIps: string[];
  lanUrl: string | null;
  publicUrlWarning: string | null;
}

export const SMART_SHUFFLE_REQUESTER_ID = 'smart-shuffle';

export interface SmartShuffleState {
  enabled: boolean;
}

export interface SmartShuffleUpdateResponse extends SmartShuffleState {
  removed: number;
}

export interface AutoDjConfig {
  enabled: boolean;
  mode: AutoDjMode;
  category: string | null;
  subgenre: string | null;
  playlistId: string | null;
}

export type DefaultStageView = 'cover' | 'video' | 'video-lyrics' | 'lyrics';
export type QrAddressMode = 'mdns' | 'ip';
export type GestureResolutionId = '240p' | '480p' | '720p';
export type GestureHudMode = 'skeleton' | 'video' | 'compact';

export interface KioskGestureSettings {
  enabled: boolean;
  resolution: GestureResolutionId;
  hudMode: GestureHudMode;
  dwellMs: number;
  minHandScale: number;
  longRange?: boolean;
}

export interface GuestLimitsConfig {
  maxDurationSec: number | null;
  maxActivePerGuest: number | null;
  repeatCooldownMin: number | null;
}

export interface GuestLimitsPatch {
  maxDurationSec?: number | null;
  maxActivePerGuest?: number | null;
  repeatCooldownMin?: number | null;
}

export interface KioskSettings {
  defaultStageView: DefaultStageView;
  videoLyricsOverlay: boolean;
  reactionsEnabled: boolean;
  qrAddressMode: QrAddressMode | null;
  autoStandbyMinutes?: number;
  localRadioMode?: boolean;
  localRadioDelaySec?: number;
  gesture: KioskGestureSettings;
}

export interface KioskSettingsPatch {
  defaultStageView?: DefaultStageView;
  videoLyricsOverlay?: boolean;
  reactionsEnabled?: boolean;
  qrAddressMode?: QrAddressMode | null;
  autoStandbyMinutes?: number;
  localRadioMode?: boolean;
  localRadioDelaySec?: number;
  gesture?: Partial<KioskGestureSettings>;
}

export interface AppConfig {
  publicUrl: string | null;
  lanIps?: string[];
  lanUrl?: string | null;
  publicUrlWarning?: string | null;
  hostPinRequired: boolean;
  audioFormat: string;
  videoMode: VideoMode;
  autoDjEnabled: boolean;
  autoDjMode?: AutoDjMode;
  autoDjCategory?: string | null;
  autoDjSubgenre?: string | null;
  autoDjPlaylistId?: string | null;
  autoDjNext?: Track | null;
  smartShuffle?: SmartShuffleState;
  smartShuffleEnabled?: boolean;
  playbackOutput: PlaybackOutput;
  spotifyFollow?: SpotifyFollowState;
  kioskSettings?: KioskSettings;
  guestLimits?: GuestLimitsConfig;
  explicitFilter?: ExplicitFilterConfig;
  standby?: boolean;
  debugMode?: boolean;
  debugModeSource?: 'env' | 'settings';
  spotify: SpotifyStatus;
  mdns?: MdnsStatus | null;
}

export type LyricsSource = 'lrclib' | 'local' | 'none';

export interface LyricsPrefetchSummary {
  total: number;
  alreadyCached: number;
  found: number;
  empty: number;
  transient: number;
}

export interface TrackLyrics {
  trackId: string;
  syncedLrc: string | null;
  plainLyrics: string | null;
  instrumental: boolean;
  source: LyricsSource;
  offsetMs: number;
  fetchedAt: number;
}

export type DiscoveryMode = 'playlist' | 'category' | 'vibe';
export type DiscoveryTarget = 'library' | 'playlist' | 'queue';
export type DiscoverySource = 'deezer' | 'spotify' | 'youtube';

export interface DiscoverySeedSummary {
  title: string;
  artist: string;
  genre: string | null;
  subgenre: string | null;
}

export interface DiscoverySuggestResponse {
  mode: DiscoveryMode;
  seeds: DiscoverySeedSummary[];
  sourcesUsed: DiscoverySource[];
  suggestions: SearchResult[];
}

export interface DiscoveryPopulateResponse {
  target: DiscoveryTarget;
  playlistId?: string;
  total: number;
  added: number;
  duplicates: number;
  queuedDownloads: number;
  tracks: Track[];
}

export const KIOSK_COMMANDS = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'SELECT', 'PLAY', 'BACK', 'MENU', 'SKIP'] as const;
export type KioskCommand = (typeof KIOSK_COMMANDS)[number];
export type KioskInputPhase = 'press' | 'down' | 'up';

export interface KioskInputEvent {
  command: KioskCommand;
  phase: KioskInputPhase;
  source?: string;
}

export interface YoutubeLoginStateEvent {
  active: boolean;
  connected: boolean;
  account: string | null;
}

export type ServerMessage =
  | {
      type: 'state';
      state: JukeboxState;
      playbackOutput?: PlaybackOutput;
      spotifyFollow?: SpotifyFollowState;
      autoDj?: AutoDjConfig;
      autoDjNext?: Track | null;
      smartShuffle?: SmartShuffleState;
      kioskSettings?: KioskSettings;
      guestLimits?: GuestLimitsConfig;
      explicitFilter?: ExplicitFilterConfig;
      standby?: boolean;
    }
  | { type: 'standby'; standby: boolean }
  | { type: 'spotify_follow'; spotifyFollow: SpotifyFollowState }
  | { type: 'spotify_follow_progress'; positionSec: number; paused: boolean }
  | { type: 'smart_shuffle'; smartShuffle: SmartShuffleState }
  | { type: 'kiosk_settings'; kioskSettings: KioskSettings }
  | { type: 'guest_limits'; guestLimits: GuestLimitsConfig }
  | { type: 'explicit_filter'; explicitFilter: ExplicitFilterConfig }
  | { type: 'progress'; positionSec: number; paused: boolean }
  | { type: 'download'; trackId: string; status: TrackStatus; progress: number; error: string | null }
  | { type: 'download_queue'; activeCount: number }
  | { type: 'lyrics_offset'; trackId: string; offsetMs: number }
  | { type: 'reaction'; emoji: ReactionEmoji; senderName?: string }
  | { type: 'notice'; message: string; error?: boolean; targetClientId?: string }
  | { type: 'input'; command: KioskCommand; phase?: KioskInputPhase; source?: string }
  | { type: 'mdns'; mdns: MdnsStatus }
  | { type: 'network'; network: NetworkInfo }
  | { type: 'kiosk_control'; control: KioskControl }
  | { type: 'youtube_login'; youtubeLogin: YoutubeLoginStateEvent }
  | { type: 'library_updated'; deletedTrackIds: string[] }
  | { type: 'debug_mode'; debugMode: boolean };

export type HostPinSource = 'env' | 'auto' | 'none';

export interface HostPinStatus {
  pin: string;
  source: HostPinSource;
  enabled: boolean;
  editable: boolean;
}

export type KioskStageView = 'cover' | 'lyrics' | 'video' | 'cinema';

export type DisplayBackend = 'dpms' | 'dpms+backlight' | 'cec' | 'none';
export type PanelPowerState = 'on' | 'off';

export interface KioskPowerStatus {
  standby: boolean;
  backend: DisplayBackend;
  panel: PanelPowerState;
  drm: string;
  lastError: string | null;
}

export type KioskControl =
  | { action: 'play' }
  | { action: 'pause' }
  | { action: 'toggle' }
  | { action: 'standby' }
  | { action: 'wake' }
  | { action: 'volume'; value: number }
  | { action: 'stage'; value: KioskStageView }
  | { action: 'reactions'; value: boolean }
  | { action: 'videoLyricsOverlay'; value: boolean };

export type SystemUpdateMode = 'kiosk-os' | 'docker' | 'dev';

export type YoutubeHealth = 'ok' | 'bot_check' | 'outdated' | 'missing' | 'unavailable' | 'network' | 'unknown';

export interface PoTokenStatus {
  active: boolean;
  version: string | null;
}

export interface KioskLoginStatus {
  connected: boolean;
  account: string | null;
  updatedAt: number | null;
  loginOpen: boolean;
  supported: boolean;
  remoteInteractive?: boolean;
}

/** `GET /api/system/media` — yt-dlp/YouTube diagnostics for the Host (#92, #105). */
export interface MediaStatus {
  ytdlpVersion: string | null;
  poToken?: PoTokenStatus;
  kioskLogin?: KioskLoginStatus;
  cookies: { present: boolean; updatedAt: number | null; sizeBytes: number | null };
  youtube: { status: YoutubeHealth; message: string | null; checkedAt: number } | null;
}

export interface SystemUpdateStatus {
  supported: boolean;
  mode: SystemUpdateMode;
  repo: string;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  publishedAt: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  updating: boolean;
  checkedAt: number | null;
  checkError: string | null;
  dockerCommand: string | null;
}

export interface SystemUpdateApplyResult {
  started: boolean;
  alreadyRunning?: boolean;
  supported: boolean;
  mode: SystemUpdateMode;
  updating: boolean;
  message: string;
  command?: string;
}

export type DebugEventCategory =
  | 'feature'
  | 'http_error'
  | 'ytdlp_error'
  | 'spotify'
  | 'client_error'
  | 'health'
  | 'system';

export interface DebugEvent {
  ts: string;
  category: DebugEventCategory;
  event: string;
  level: 'info' | 'warn' | 'error';
  data?: Record<string, unknown>;
}

export interface DebugSummary {
  enabled: boolean;
  source: 'env' | 'settings';
  totalEvents: number;
  totalSizeBytes: number;
  fileCount: number;
  topFeatures: Array<{ feature: string; count: number }>;
  errorCounts: Record<string, number>;
  recentErrors: DebugEvent[];
  lastHealth: DebugEvent | null;
  liveHealth?: Record<string, unknown>;
}

export interface ClientDebugEvent {
  kind?: 'error' | 'feature';
  event: string;
  page?: 'remote' | 'kiosk';
  level?: 'info' | 'warn' | 'error';
  data?: Record<string, unknown>;
}
