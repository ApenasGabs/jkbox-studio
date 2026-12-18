export type TrackSource = 'youtube' | 'spotify' | 'local' | 'deezer';
export type TrackStatus = 'pending' | 'downloading' | 'ready' | 'error';
export type ExplicitSource = 'manual' | 'spotify' | 'deezer' | 'itunes' | 'youtube' | 'lyrics' | 'unknown';

export interface ExplicitFilterConfig {
  /** When true, disables explicit tracks for guests, playlists, and Auto-DJ. */
  blockExplicit: boolean;
  /** When true (with blockExplicit active), hides explicit tracks instead of showing them blocked with E badge. */
  hideExplicitWhenBlocked: boolean;
  /** When true, activating blockExplicit removes pending explicit tracks from the queue. */
  autoRemoveQueuedOnBlock: boolean;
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

/** Download scheduler levels, most urgent first (#101). */
export const DOWNLOAD_PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;
export type DownloadPriority = (typeof DOWNLOAD_PRIORITIES)[number];
/** Levels a user can pick for a whole playlist (`urgent` is reserved for the active queue). */
export type PlaylistDownloadPriority = Exclude<DownloadPriority, 'urgent'>;

/** One audio download as exposed by `GET /api/downloads`, in real execution order. */
export interface DownloadQueueEntry {
  trackId: string;
  title: string;
  artist: string;
  thumbnail: string | null;
  status: TrackStatus;
  progress: number;
  error: string | null;
  priority: DownloadPriority;
  /** 0 = downloading now; 1..n = order among pending downloads; null = failed (not queued). */
  queuePosition: number | null;
  youtubeId?: string | null;
  spotifyUri?: string | null;
  playlistIds: string[];
  playlistNames: string[];
}

export interface Track {
  id: string;
  source: TrackSource;
  sourceId: string;
  title: string;
  artist: string;
  album: string | null;
  /** Genre / Host-managed category. */
  genre: string | null;
  /** Subcategory / specific style (e.g. Funk Mandelão, Pagode 90). */
  subgenre: string | null;
  /** True when the Host manually edited genre/subgenre (protected from auto-categorization). */
  genreManual: boolean;
  explicit: boolean;
  explicitManual: boolean;
  explicitSource: ExplicitSource | null;
  year: number | null;
  trackNumber: number | null;
  durationSec: number | null;
  thumbnail: string | null;
  /** Original remote cover URL when `thumbnail` is cached locally on disk (`/api/covers/...`) (#124). */
  thumbnailSource?: string | null;
  /** YouTube video id used to fetch the audio (equal to sourceId for YouTube tracks). */
  youtubeId: string | null;
  spotifyUri: string | null;
  filePath: string | null;
  videoPath: string | null;
  status: TrackStatus;
  progress: number;
  error: string | null;
  createdAt: number;
}

/** A search result that can be enqueued. Not necessarily stored yet. */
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
  /** Id of an already-stored track (local library / cached). */
  trackId?: string;
  cached?: boolean;
  /**
   * Whether the active playback output can play this result (#94): always true for the local output;
   * with Spotify Connect, true only when a validated Spotify match exists. Absent = not checked yet.
   */
  playable?: boolean;
  /** All available sources for this song when grouped in unified search (#95). */
  availableSources?: TrackSource[];
  explicit?: boolean;
}

/** Editable catalog metadata of a track (PATCH /api/tracks/:id/metadata). */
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

/** Payload for updating a track's YouTube video or Spotify track link (PATCH /api/tracks/:id/links). */
export interface TrackLinksPatch {
  youtubeId?: string | null;
  spotifyUri?: string | null;
  updateSpotifyMetadata?: boolean;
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

export interface AutoDjConfig {
  enabled: boolean;
  mode: AutoDjMode;
  category: string | null;
  subgenre: string | null;
  playlistId: string | null;
}

export interface SmartShuffleState {
  enabled: boolean;
}

export interface SmartShuffleUpdateResponse extends SmartShuffleState {
  removed: number;
}

export type PlaylistSource = 'youtube' | 'spotify';

export interface PlaylistSummary {
  id: string;
  name: string;
  description: string | null;
  source?: PlaylistSource | null;
  sourceId?: string | null;
  thumbnail?: string | null;
  trackCount: number;
  /** Tracks with audio available offline. */
  readyCount?: number;
  /** Tracks waiting for or currently downloading. */
  pendingCount?: number;
  /** Tracks whose download failed. */
  errorCount?: number;
  /** Most common level among the playlist's pending/failed downloads (`urgent` excluded). */
  downloadPriority?: PlaylistDownloadPriority | null;
  cover: string | null;
  createdAt: number;
  updatedAt: number;
  containsTrack?: boolean;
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
  /** Download level used for the tracks not added to the active queue. */
  downloadPriority?: PlaylistDownloadPriority;
  truncated?: boolean;
  totalRemote?: number;
  tracks: PlaylistTrackResult[];
}

/** Scope accepted by `POST /api/covers/review` (#124). */
export type CoverReviewScope = 'library' | 'playlist' | 'category' | 'artist' | 'album' | 'tracks';

export interface CoverReviewRequest {
  scope: CoverReviewScope;
  playlistId?: string;
  category?: string;
  subgenre?: string | null;
  artist?: string;
  album?: string;
  trackIds?: string[];
  /** When true, revalidates and downloads fresh official covers for every track in scope. */
  force?: boolean;
}

/** Outcome of a cover review over a playlist, category, artist, album, selection or the whole library (#85, #124). */
export interface CoverReviewResult {
  checked: number;
  updated: number;
  downloaded: number;
  unchanged: number;
  failed: number;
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
  tracks: Track[];
}

/** `skipped_unavailable`: reached its turn but the active output (Spotify Connect) had no match (#94). */
export type QueueStatus = 'queued' | 'playing' | 'played' | 'removed' | 'cleared' | 'skipped_unavailable';

export const REACTION_EMOJIS = ['🔥', '👏', '❤️', '🎤', '🎉'] as const;
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

export interface QueueItem {
  id: number;
  trackId: string;
  requesterId: string;
  requesterName: string;
  addedAt: number;
  finishedAt?: number | null;
  status: QueueStatus;
  votes: number;
  voters: string[];
  pinnedByHost: boolean;
  hostOrder?: number | null;
  boostChance: number;
}

export interface QueueEntryView extends QueueItem {
  track: Track;
}

export interface NowPlaying {
  item: QueueEntryView;
  startedAt: number;
  positionSec: number;
  paused: boolean;
}

export interface JukeboxState {
  nowPlaying: NowPlaying | null;
  queue: QueueEntryView[];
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

export interface SpotifyPlaybackState {
  isPlaying: boolean;
  progressMs: number;
  device: SpotifyDevice | null;
  trackUri: string | null;
  trackId: string | null;
  durationMs: number | null;
  track: SearchResult | null;
}

export interface SpotifyQueueState {
  currentlyPlaying: SearchResult | null;
  queue: SearchResult[];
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

export type LyricsSource = 'lrclib' | 'local' | 'none';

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
