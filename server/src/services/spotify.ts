import { randomBytes } from 'node:crypto';
import type { Config } from '../config.js';
import type { Settings } from '../db.js';
import type { DebugLogger } from './debugLogger.js';
import { artistsMatch, normalizeArtistForMatch } from '../lib/artistMatch.js';
import { SPOTIFY_ID_RE } from '../lib/validate.js';
import type { SearchResult, SpotifyDevice, SpotifyPlaybackState, SpotifyQueueState } from '../types.js';
import type { ExtractedPlaylist } from './ytdlp.js';

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const PLAYBACK_READ_SCOPE = 'user-read-playback-state';
const PLAYBACK_SCOPES = [PLAYBACK_READ_SCOPE, 'user-modify-playback-state'] as const;
const SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
  ...PLAYBACK_SCOPES,
];

interface UserTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope?: string;
}

interface SpotifyTrack {
  id: string;
  uri: string;
  name: string;
  duration_ms?: number | null;
  explicit?: boolean;
  artists: { id?: string; name: string }[];
  album?: { name: string; release_date?: string; images?: { url: string; width?: number }[] };
  type?: string;
}

interface SpotifyArtist {
  id: string;
  name: string;
  genres?: string[];
}

interface SpotifyApiDevice {
  id: string | null;
  is_active: boolean;
  is_private_session?: boolean;
  is_restricted: boolean;
  name: string;
  type: string;
  volume_percent: number | null;
  supports_volume?: boolean;
}

interface SpotifyApiPlaybackState {
  device?: SpotifyApiDevice | null;
  is_playing?: boolean;
  progress_ms?: number | null;
  item?: SpotifyTrack | null;
}

interface PlaylistEntry {
  item?: SpotifyTrack | null;
  track?: SpotifyTrack | null;
}

interface SpotifyPlaylistPage {
  items?: PlaylistEntry[];
  next?: string | null;
  total?: number;
}

interface SpotifyPlaylistMeta {
  id?: string;
  name?: string;
  description?: string | null;
  images?: { url: string; width?: number }[];
  tracks?: SpotifyPlaylistPage;
  items?: SpotifyPlaylistPage;
}

function mapPlaylistEntries(entries: PlaylistEntry[]): SearchResult[] {
  const results: SearchResult[] = [];
  for (const entry of entries) {
    const track = entry.item ?? entry.track;
    if (track && track.id && (track.type ?? 'track') === 'track') {
      results.push(spotifyTrackToResult(track));
    }
  }
  return results;
}

export type SpotifyErrorCode =
  | 'PREMIUM_REQUIRED'
  | 'NO_ACTIVE_DEVICE'
  | 'INSUFFICIENT_SCOPE'
  | 'RATE_LIMITED'
  | (string & {});

const MIN_RATE_LIMIT_SEC = 30;
/** Respect real Spotify Retry-After windows up to 24h so we never hammer an active ban (#191). */
const MAX_RATE_LIMIT_SEC = 86_400;
const DEFAULT_RATE_LIMIT_SEC = 30;
const DEFAULT_MAX_REQUESTS_PER_MINUTE = 20;
const DEFAULT_BUCKET_CAPACITY = 10;
const DEFAULT_BACKGROUND_MIN_TOKENS = 5;

function parseRetryAfterSec(rawHeader: string | null): number {
  if (!rawHeader) return DEFAULT_RATE_LIMIT_SEC;
  const trimmed = rawHeader.trim();
  if (!trimmed) return DEFAULT_RATE_LIMIT_SEC;
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds)) {
    if (asSeconds <= 0) return DEFAULT_RATE_LIMIT_SEC;
    return Math.min(MAX_RATE_LIMIT_SEC, Math.max(MIN_RATE_LIMIT_SEC, Math.ceil(asSeconds)));
  }
  const asDateMs = Date.parse(trimmed);
  if (Number.isFinite(asDateMs)) {
    const deltaSec = Math.ceil((asDateMs - Date.now()) / 1000);
    if (deltaSec <= 0) return DEFAULT_RATE_LIMIT_SEC;
    return Math.min(MAX_RATE_LIMIT_SEC, Math.max(MIN_RATE_LIMIT_SEC, deltaSec));
  }
  return DEFAULT_RATE_LIMIT_SEC;
}

export class SpotifyError extends Error {
  constructor(
    message: string,
    readonly status = 502,
    readonly code?: SpotifyErrorCode,
  ) {
    super(message);
  }
}

export type FetchFn = typeof fetch;

interface SpotifyApiOptions {
  expectJson?: boolean;
  background?: boolean;
}

const isPlaybackCommandRequest = (path: string, method?: string): boolean => {
  const normalizedMethod = (method ?? 'GET').toUpperCase();
  return /^\/me\/player(?:[/?]|$)/.test(path) && (normalizedMethod === 'PUT' || normalizedMethod === 'POST');
};

function mapDevice(device: SpotifyApiDevice): SpotifyDevice {
  return {
    id: device.id ?? '',
    name: device.name,
    type: device.type,
    isActive: Boolean(device.is_active),
    isRestricted: Boolean(device.is_restricted),
    volumePercent: typeof device.volume_percent === 'number' ? device.volume_percent : null,
    supportsVolume: device.supports_volume ?? true,
  };
}

function hasPlaybackScopes(tokens: UserTokens | null): boolean {
  if (!tokens?.scope) return false;
  const granted = new Set(tokens.scope.split(/\s+/).filter(Boolean));
  return PLAYBACK_SCOPES.every((scope) => granted.has(scope));
}

function hasPlaybackReadScope(tokens: UserTokens | null): boolean {
  if (!tokens?.scope) return false;
  const granted = new Set(tokens.scope.split(/\s+/).filter(Boolean));
  return granted.has(PLAYBACK_READ_SCOPE);
}

export function spotifyTrackToResult(track: SpotifyTrack): SearchResult {
  const images = track.album?.images ?? [];
  const durationSec =
    typeof track.duration_ms === 'number' && Number.isFinite(track.duration_ms) && track.duration_ms >= 0
      ? Math.round(track.duration_ms / 1000)
      : null;
  return {
    source: 'spotify',
    sourceId: track.id,
    title: track.name,
    artist: (track.artists ?? []).map((a) => a.name).join(', '),
    album: track.album?.name ?? null,
    durationSec,
    thumbnail: [...images].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null,
    spotifyUri: track.uri,
    ...(typeof track.explicit === 'boolean' ? { explicit: track.explicit } : {}),
  };
}

/**
 * Spotify Web API integration. Everything degrades gracefully: when credentials are missing,
 * `configured` is false and callers simply hide Spotify features.
 */
export class SpotifyService {
  private appToken: { token: string; expiresAt: number } | null = null;
  private appTokenInFlight: Promise<string> | null = null;
  private userTokenRefreshInFlight: Promise<string> | null = null;
  private userSessionGen = 0;
  private readonly pendingStates = new Map<string, number>();
  private rateLimitedUntil = 0;
  private devicesCache: { devices: SpotifyDevice[]; expiresAt: number } | null = null;
  private devicesInFlight: Promise<SpotifyDevice[]> | null = null;
  private devicesCacheGen = 0;
  private playbackStateInFlight: Promise<SpotifyPlaybackState | null> | null = null;
  private readonly searchCache = new Map<string, { results: SearchResult[]; expiresAt: number }>();
  private readonly searchInFlight = new Map<string, Promise<SearchResult[]>>();
  /** Short TTL cache for `GET /v1/me/player/devices` to avoid redundant calls (#185). */
  public devicesCacheTtlMs = 15_000;
  /** Short TTL cache for identical `GET /v1/search` track queries (#185). */
  public searchCacheTtlMs = 30_000;
  /** Proactive client-side token bucket to keep API usage safely below Spotify dev-mode limits (#191). */
  public maxRequestsPerMinute = DEFAULT_MAX_REQUESTS_PER_MINUTE;
  public bucketCapacity = DEFAULT_BUCKET_CAPACITY;
  public debugLogger?: DebugLogger;
  public backgroundMinTokens = DEFAULT_BACKGROUND_MIN_TOKENS;
  private bucketTokens = DEFAULT_BUCKET_CAPACITY;
  private bucketLastRefillMs = Date.now();
  private bucketQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly config: Config['spotify'],
    private readonly settings: Settings,
    private readonly fetchFn: FetchFn = fetch,
    private readonly logger: (msg: string) => void = console.warn,
  ) {
    const persistedUntil = this.settings.get<number>('spotify_rate_limited_until');
    if (typeof persistedUntil === 'number' && Number.isFinite(persistedUntil) && persistedUntil > Date.now()) {
      this.rateLimitedUntil = persistedUntil;
    }
  }

  private refillBucket(nowMs = Date.now()): void {
    if (this.maxRequestsPerMinute <= 0) return;
    const elapsedMs = Math.max(0, nowMs - this.bucketLastRefillMs);
    const ratePerMs = this.maxRequestsPerMinute / 60_000;
    this.bucketTokens = Math.min(this.bucketCapacity, this.bucketTokens + elapsedMs * ratePerMs);
    this.bucketLastRefillMs = nowMs;
  }

  /**
   * True when background jobs (shared playlist import, cover backfill) can safely issue calls
   * without starving interactive user actions or risking a 429 (#191).
   */
  hasBackgroundBudget(): boolean {
    if (this.isRateLimited) return false;
    if (this.maxRequestsPerMinute <= 0) return true;
    this.refillBucket();
    return this.bucketTokens >= this.backgroundMinTokens;
  }

  private async acquireRequestToken(background = false): Promise<void> {
    if (this.maxRequestsPerMinute <= 0) return;
    const prev = this.bucketQueue;
    let release!: () => void;
    this.bucketQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      this.refillBucket();
      if (background && this.bucketTokens < this.backgroundMinTokens) {
        throw new SpotifyError(
          'Orçamento de segurança do Spotify reservado para ações do usuário; tarefa de fundo adiada.',
          429,
          'RATE_LIMITED',
        );
      }
      if (this.bucketTokens >= 1) {
        this.bucketTokens -= 1;
        return;
      }
      const ratePerMs = this.maxRequestsPerMinute / 60_000;
      const waitMs = Math.ceil((1 - this.bucketTokens) / ratePerMs);
      if (waitMs > 5_000) {
        throw new SpotifyError(
          `Limite interno de segurança do Spotify atingido; aguarde ${Math.ceil(waitMs / 1000)}s.`,
          429,
          'RATE_LIMITED',
        );
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      this.refillBucket();
      if (this.bucketTokens < 1) {
        throw new SpotifyError('Limite interno de segurança do Spotify atingido; tente novamente em instantes.', 429, 'RATE_LIMITED');
      }
      this.bucketTokens -= 1;
    } finally {
      release();
    }
  }

  get isRateLimited(): boolean {
    return Date.now() < this.rateLimitedUntil;
  }

  get rateLimitRemainingSec(): number {
    return Math.max(0, Math.ceil((this.rateLimitedUntil - Date.now()) / 1000));
  }

  get rateLimitedUntilMs(): number | null {
    return this.isRateLimited ? this.rateLimitedUntil : null;
  }

  get configured(): boolean {
    return !!(this.config.clientId && this.config.clientSecret);
  }

  get connected(): boolean {
    return this.configured && !!this.settings.get<UserTokens>('spotify_tokens');
  }

  get playbackAuthorized(): boolean {
    return this.configured && hasPlaybackScopes(this.settings.get<UserTokens>('spotify_tokens'));
  }

  get playbackReadAuthorized(): boolean {
    return this.configured && hasPlaybackReadScope(this.settings.get<UserTokens>('spotify_tokens'));
  }

  get playlistId(): string | null {
    return this.settings.get<string>('spotify_playlist_id');
  }

  status() {
    const playlistId = this.playlistId;
    return {
      configured: this.configured,
      connected: this.connected,
      playbackAuthorized: this.playbackAuthorized,
      playbackReadAuthorized: this.playbackReadAuthorized,
      playlistId,
      playlistUrl: playlistId ? `https://open.spotify.com/playlist/${playlistId}` : null,
      redirectUri: this.configured ? this.config.redirectUri : null,
      rateLimitedUntil: this.rateLimitedUntilMs,
      rateLimitRemainingSec: this.rateLimitRemainingSec,
    };
  }

  private requireConfigured(): void {
    if (!this.configured) {
      throw new SpotifyError('Spotify não configurado (defina SPOTIFY_CLIENT_ID e SPOTIFY_CLIENT_SECRET)', 503);
    }
  }

  getAuthUrl(): string {
    this.requireConfigured();
    const state = randomBytes(16).toString('hex');
    this.pendingStates.set(state, Date.now() + 10 * 60_000);
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.config.clientId,
      scope: SCOPES.join(' '),
      redirect_uri: this.config.redirectUri,
      state,
    });
    return `${ACCOUNTS}/authorize?${params}`;
  }

  async handleCallback(code: string, state: string): Promise<void> {
    this.requireConfigured();
    const expires = this.pendingStates.get(state);
    this.pendingStates.delete(state);
    if (!expires || expires < Date.now()) throw new SpotifyError('Estado OAuth inválido ou expirado', 400);
    const data = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.config.redirectUri,
    });
    this.userSessionGen += 1;
    this.devicesCacheGen += 1;
    this.saveUserTokens(data);
    this.userTokenRefreshInFlight = null;
    this.devicesCache = null;
    this.devicesInFlight = null;
    this.playbackStateInFlight = null;
  }

  disconnect(): void {
    this.userSessionGen += 1;
    this.devicesCacheGen += 1;
    this.settings.delete('spotify_tokens');
    this.settings.delete('spotify_playlist_snapshot_id');
    this.userTokenRefreshInFlight = null;
    this.devicesCache = null;
    this.devicesInFlight = null;
    this.playbackStateInFlight = null;
  }

  async search(query: string, limit = 10): Promise<SearchResult[]> {
    this.requireConfigured();
    // Development-mode apps are capped at 10 results per page.
    const cappedLimit = Math.min(limit, 10);
    const cacheKey = `${query.trim().toLowerCase()}::${cappedLimit}`;
    const now = Date.now();
    const cached = this.searchCache.get(cacheKey);
    if (cached) {
      if (cached.expiresAt > now) {
        return cached.results.map((r) => ({ ...r }));
      }
      this.searchCache.delete(cacheKey);
    }

    let inFlight = this.searchInFlight.get(cacheKey);
    if (!inFlight) {
      const params = new URLSearchParams({ q: query, type: 'track', limit: String(cappedLimit) });
      inFlight = this.api<{ tracks: { items: SpotifyTrack[] } }>(`/search?${params}`)
        .then((data) => {
          const results = data.tracks.items.filter(Boolean).map(spotifyTrackToResult);
          if (this.searchCacheTtlMs > 0) {
            if (this.searchCache.size >= 200) {
              const oldestKey = this.searchCache.keys().next().value;
              if (oldestKey !== undefined) this.searchCache.delete(oldestKey);
            }
            this.searchCache.set(cacheKey, {
              results,
              expiresAt: Date.now() + this.searchCacheTtlMs,
            });
          }
          return results;
        })
        .finally(() => {
          this.searchInFlight.delete(cacheKey);
        });
      this.searchInFlight.set(cacheKey, inFlight);
    }
    const results = await inFlight;
    return results.map((r) => ({ ...r }));
  }

  async getTrack(id: string): Promise<SearchResult> {
    this.requireConfigured();
    return spotifyTrackToResult(await this.api<SpotifyTrack>(`/tracks/${encodeURIComponent(id)}`));
  }

  /** Fetches up to `limit` Spotify tracks in batches of 50 (`GET /v1/tracks?ids=`). */
  async getTracks(ids: readonly string[]): Promise<Map<string, SearchResult>> {
    this.requireConfigured();
    const validIds = [...new Set(ids.filter((id) => SPOTIFY_ID_RE.test(id)))];
    const results = new Map<string, SearchResult>();
    for (let i = 0; i < validIds.length; i += 50) {
      const batch = validIds.slice(i, i + 50);
      const data = await this.api<{ tracks?: (SpotifyTrack | null)[] }>(`/tracks?ids=${batch.join(',')}`, {}, 'any');
      for (const item of data.tracks ?? []) {
        if (item?.id) {
          results.set(item.id, spotifyTrackToResult(item));
        }
      }
    }
    return results;
  }

  /** Fetches Spotify artist genres (and album release year) for a track ID using app or user auth. */
  async getTrackArtistGenres(
    id: string,
  ): Promise<{ genres: string[]; year: number | null; artistName?: string; explicit?: boolean }> {
    this.requireConfigured();
    const track = await this.api<SpotifyTrack>(`/tracks/${encodeURIComponent(id)}`);
    const yearMatch = track.album?.release_date?.match(/^(\d{4})\b/);
    const year = yearMatch ? Number(yearMatch[1]) : null;
    const explicitField = typeof track.explicit === 'boolean' ? { explicit: track.explicit } : {};
    const primaryArtist = track.artists?.[0];
    if (!primaryArtist?.id) return { genres: [], year, artistName: primaryArtist?.name, ...explicitField };
    const artist = await this.api<SpotifyArtist>(`/artists/${encodeURIComponent(primaryArtist.id)}`);
    return {
      genres: Array.isArray(artist.genres) ? artist.genres : [],
      year: year && year >= 1000 && year <= 2100 ? year : null,
      artistName: artist.name || primaryArtist.name,
      ...explicitField,
    };
  }

  /** Searches Spotify artists by name and returns genres for the closest strict match. */
  async searchArtistGenres(artistName: string): Promise<string[]> {
    this.requireConfigured();
    const query = artistName.trim();
    if (!query) return [];
    const params = new URLSearchParams({ q: query, type: 'artist', limit: '3' });
    const data = await this.api<{ artists?: { items?: SpotifyArtist[] } }>(`/search?${params}`);
    const items = (data.artists?.items ?? []).filter(Boolean);
    if (items.length === 0) return [];
    const normalizedTarget = normalizeArtistForMatch(query);
    const exact = items.find((a) => normalizeArtistForMatch(a.name) === normalizedTarget);
    const matched = exact ?? items.find((a) => artistsMatch([query], a.name));
    if (!matched) return [];
    return Array.isArray(matched.genres) ? matched.genres : [];
  }

  async getAlbumTracks(id: string, limit = 50): Promise<SearchResult[]> {
    const details = await this.getAlbumDetails(id, limit);
    return details.tracks.slice(0, limit);
  }

  /** Fetches album metadata and up to `limit` tracks (preserving real `totalCount`). */
  async getAlbumDetails(id: string, limit = 500): Promise<ExtractedPlaylist> {
    this.requireConfigured();
    if (!SPOTIFY_ID_RE.test(id)) throw new SpotifyError('ID de álbum do Spotify inválido', 400);
    const album = await this.api<{
      name: string;
      artists?: { name: string }[];
      images?: { url: string; width?: number }[];
      total_tracks?: number;
      tracks: { items: SpotifyTrack[]; next?: string | null; total?: number };
    }>(`/albums/${encodeURIComponent(id)}`, {}, 'any');

    const title = album.name?.trim() || `Álbum Spotify (${id})`;
    const artistNames = (album.artists ?? []).map((a) => a.name).filter(Boolean).join(', ');
    const description = artistNames ? `Álbum · ${artistNames}` : null;
    const thumbnail = [...(album.images ?? [])].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null;
    const totalCount =
      typeof album.total_tracks === 'number' && Number.isFinite(album.total_tracks)
        ? album.total_tracks
        : typeof album.tracks?.total === 'number' && Number.isFinite(album.tracks.total)
          ? album.tracks.total
          : null;

    const maxTracks = Math.max(1, limit);
    const items: SpotifyTrack[] = [...(album.tracks?.items ?? [])];
    let nextPath = album.tracks?.next ? album.tracks.next.replace(API, '') : null;
    while (nextPath && items.length < maxTracks) {
      const page = await this.api<{ items?: SpotifyTrack[]; next?: string | null }>(nextPath, {}, 'any');
      items.push(...(page.items ?? []));
      nextPath = page.next ? page.next.replace(API, '') : null;
    }

    const tracks = items
      .slice(0, maxTracks)
      .map((t) => spotifyTrackToResult({ ...t, album: { name: title, images: album.images } }));

    return {
      title,
      description,
      thumbnail: thumbnail ?? tracks[0]?.thumbnail ?? null,
      totalCount: totalCount ?? tracks.length,
      tracks,
    };
  }

  /** Requires user OAuth: Spotify only returns items for playlists the user owns or collaborates on. */
  async getPlaylistTracks(id: string, limit = 100): Promise<SearchResult[]> {
    this.requireConfigured();
    return this.fetchPlaylistItems(id, limit, 'user');
  }

  /**
   * Public embed fallback for Spotify editorial/algorithmic playlists (e.g. `37i9dQZF1...` Radios/Mixes)
   * that Spotify's Web API blocks with 404 for third-party apps.
   */
  private async fetchPlaylistFromPublicEmbed(id: string, limit: number): Promise<ExtractedPlaylist | null> {
    try {
      const res = await this.fetchFn(`https://open.spotify.com/embed/playlist/${encodeURIComponent(id)}`, {
        headers: { 'user-agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return null;
      const html = await res.text();
      const match = html.match(/<script\s+id="__NEXT_DATA__"\s+type="application\/json">([\s\S]*?)<\/script>/);
      if (!match?.[1]) return null;

      const parsed = JSON.parse(match[1]) as {
        props?: {
          pageProps?: {
            state?: {
              data?: {
                entity?: {
                  name?: string;
                  subtitle?: string;
                  coverArt?: { sources?: { url?: string; width?: number }[] };
                  trackList?: {
                    uri?: string;
                    title?: string;
                    subtitle?: string;
                    duration?: number;
                    entityType?: string;
                  }[];
                };
              };
            };
          };
        };
      };

      const entity = parsed?.props?.pageProps?.state?.data?.entity;
      const list = entity?.trackList;
      if (!entity || !Array.isArray(list) || list.length === 0) return null;

      const title = entity.name?.trim() || `Playlist Spotify (${id})`;
      const description = entity.subtitle?.trim() || null;
      const covers = (entity.coverArt?.sources ?? []).filter((s): s is { url: string; width?: number } => Boolean(s.url));
      const thumbnail = [...covers].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null;

      const fetchLimit = Math.max(1, limit) + 1;
      const tracks: SearchResult[] = [];
      for (const item of list) {
        if (tracks.length >= fetchLimit) break;
        const uriMatch = item.uri?.match(/^spotify:track:([A-Za-z0-9]+)$/);
        const trackTitle = item.title?.trim();
        if (!uriMatch || !trackTitle) continue;
        const artist = (item.subtitle ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
        const durationSec =
          typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0
            ? Math.round(item.duration / 1000)
            : null;
        tracks.push({
          source: 'spotify',
          sourceId: uriMatch[1]!,
          title: trackTitle,
          artist,
          album: null,
          durationSec,
          // Embed trackList items carry no per-track cover; never reuse the playlist cover here (#63).
          thumbnail: null,
          spotifyUri: item.uri!,
        });
      }

      if (tracks.length === 0) return null;
      await this.hydrateEmbedTracks(tracks);
      return {
        title,
        description,
        thumbnail,
        totalCount: list.length,
        tracks,
      };
    } catch {
      return null;
    }
  }

  /** Base delay (ms) used between oEmbed retries on 429/5xx (overrideable in tests). */
  public oembedRetryBaseMs = 400;

  /**
   * Fills real album cover, album name and duration for embed-extracted tracks via `GET /v1/tracks?ids=`
   * (batches of 50). If the batch endpoint fails (e.g. 403/400 in Dev Mode), tries individual `GET /v1/tracks/{id}`
   * before falling back to rate-limited public oEmbed and `/embed/track/{id}` (#63, #124).
   */
  private async hydrateEmbedTracks(tracks: SearchResult[]): Promise<void> {
    const pending = new Set<SearchResult>();
    let batchFailed = false;
    for (let i = 0; i < tracks.length; i += 50) {
      const batch = tracks.slice(i, i + 50);
      try {
        const ids = batch.map((t) => t.sourceId).join(',');
        const data = await this.api<{ tracks?: (SpotifyTrack | null)[] }>(`/tracks?ids=${ids}`, {}, 'any');
        const byId = new Map((data.tracks ?? []).filter((t): t is SpotifyTrack => !!t?.id).map((t) => [t.id, t]));
        for (const track of batch) {
          const full = byId.get(track.sourceId);
          if (!full) {
            pending.add(track);
            continue;
          }
          const real = spotifyTrackToResult(full);
          track.thumbnail = real.thumbnail;
          track.album = real.album ?? track.album;
          track.durationSec = real.durationSec ?? track.durationSec;
          if (!track.thumbnail) pending.add(track);
        }
      } catch {
        batchFailed = true;
        for (const track of batch) pending.add(track);
      }
    }

    if (batchFailed && this.configured && pending.size > 0) {
      await this.fillIndividualApiTracks(pending);
    }

    if (pending.size > 0) {
      await this.fillOEmbedThumbnails([...pending]);
    }
  }

  /** Fallback when bulk `/v1/tracks?ids=` is blocked in Dev Mode: tries `/v1/tracks/{id}` with bounded concurrency. */
  private async fillIndividualApiTracks(pending: Set<SearchResult>): Promise<void> {
    const queue = [...pending];
    let apiBlocked = false;
    const worker = async () => {
      for (let track = queue.shift(); track && !apiBlocked; track = queue.shift()) {
        try {
          const full = await this.api<SpotifyTrack>(`/tracks/${encodeURIComponent(track.sourceId)}`, {}, 'any');
          if (!full?.id) continue;
          const real = spotifyTrackToResult(full);
          track.thumbnail = real.thumbnail;
          track.album = real.album ?? track.album;
          track.durationSec = real.durationSec ?? track.durationSec;
          if (track.thumbnail) pending.delete(track);
        } catch (err) {
          if (err instanceof SpotifyError && (err.status === 401 || err.status === 403 || err.status === 429)) {
            apiBlocked = true;
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, queue.length) }, worker));
  }

  private async fillOEmbedThumbnails(tracks: SearchResult[]): Promise<void> {
    const queue = [...tracks];
    const worker = async () => {
      for (let track = queue.shift(); track; track = queue.shift()) {
        const thumb =
          (await this.fetchOEmbedThumbnail(track.sourceId)) ??
          (await this.fetchEmbedTrackThumbnail(track.sourceId));
        if (thumb) track.thumbnail = thumb;
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, queue.length) }, worker));
  }

  /**
   * Resolves the official per-track album cover (and album name) for Spotify track IDs (#85, #124):
   * `GET /v1/tracks?ids=` in batches when credentials exist, individual `/v1/tracks/{id}` fallback,
   * then public oEmbed (with 429/5xx retry) and `/embed/track/{id}` fallback.
   * Unresolvable IDs map to `{ thumbnail: null }`.
   */
  async resolveTrackCovers(ids: readonly string[]): Promise<Map<string, { thumbnail: string | null; album: string | null }>> {
    const stubs: SearchResult[] = [...new Set(ids.filter((id) => SPOTIFY_ID_RE.test(id)))].map((id) => ({
      source: 'spotify',
      sourceId: id,
      title: '',
      artist: '',
      album: null,
      thumbnail: null,
    }));
    if (this.configured) await this.hydrateEmbedTracks(stubs);
    else await this.fillOEmbedThumbnails(stubs);
    return new Map(stubs.map((t) => [t.sourceId, { thumbnail: t.thumbnail ?? null, album: t.album ?? null }]));
  }

  private async fetchOEmbedThumbnail(trackId: string): Promise<string | null> {
    const url = `https://open.spotify.com/oembed?url=${encodeURIComponent(`spotify:track:${trackId}`)}`;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const res = await this.fetchFn(url, { signal: AbortSignal.timeout(7_000) });
        if (res.ok) {
          const body = (await res.json()) as { thumbnail_url?: unknown };
          return typeof body.thumbnail_url === 'string' && body.thumbnail_url ? body.thumbnail_url : null;
        }
        if ((res.status === 429 || res.status >= 500) && attempt < 2) {
          const retryAfterSec = Number(res.headers.get('retry-after') ?? '');
          const delay =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.min(5_000, retryAfterSec * 1000)
              : this.oembedRetryBaseMs * (attempt + 1);
          if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
        return null;
      } catch {
        if (attempt < 2 && this.oembedRetryBaseMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.oembedRetryBaseMs * (attempt + 1)));
          continue;
        }
        return null;
      }
    }
    return null;
  }

  /** Last-resort public fallback: extracts official album art from `/embed/track/<id>` `__NEXT_DATA__`. */
  private async fetchEmbedTrackThumbnail(trackId: string): Promise<string | null> {
    try {
      const res = await this.fetchFn(`https://open.spotify.com/embed/track/${encodeURIComponent(trackId)}`, {
        headers: { 'user-agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(7_000),
      });
      if (!res.ok) return null;
      const html = await res.text();
      const match = html.match(/<script\s+id="__NEXT_DATA__"\s+type="application\/json">([\s\S]*?)<\/script>/);
      if (!match?.[1]) return null;
      const parsed = JSON.parse(match[1]) as {
        props?: {
          pageProps?: {
            state?: {
              data?: {
                entity?: {
                  visualIdentity?: { image?: { url?: string; maxWidth?: number }[] };
                  coverArt?: { sources?: { url?: string; width?: number }[] };
                };
              };
            };
          };
        };
      };
      const entity = parsed?.props?.pageProps?.state?.data?.entity;
      const sources = [
        ...(entity?.coverArt?.sources ?? []).map((s) => ({ url: s.url, width: s.width ?? 0 })),
        ...(entity?.visualIdentity?.image ?? []).map((s) => ({ url: s.url, width: s.maxWidth ?? 0 })),
      ].filter((s): s is { url: string; width: number } => typeof s.url === 'string' && Boolean(s.url));
      return [...sources].sort((a, b) => b.width - a.width)[0]?.url ?? null;
    } catch {
      return null;
    }
  }

  /** Fetches playlist metadata and up to `limit` tracks (preserving real `totalCount`). */
  async getPlaylistDetails(id: string, limit = 500): Promise<ExtractedPlaylist> {
    this.requireConfigured();
    if (!SPOTIFY_ID_RE.test(id)) throw new SpotifyError('ID de playlist do Spotify inválido', 400);

    let meta: SpotifyPlaylistMeta;
    try {
      meta = await this.api<SpotifyPlaylistMeta>(`/playlists/${encodeURIComponent(id)}`, {}, 'any');
    } catch (err) {
      if (err instanceof SpotifyError && (err.status === 404 || err.status === 403)) {
        const embedded = await this.fetchPlaylistFromPublicEmbed(id, limit);
        if (embedded) return embedded;
        if (id.startsWith('37i9dQZF1')) {
          throw new SpotifyError(
            'Rádio/Mix oficial do Spotify indisponível via API. Salve as faixas em uma playlist sua no Spotify e cole o link dela.',
            404,
            'SPOTIFY_EDITORIAL_BLOCKED',
          );
        }
      }
      throw err;
    }

    const title = meta.name?.trim() || `Playlist Spotify (${id})`;
    const description = meta.description?.trim() || null;
    const thumbnail = [...(meta.images ?? [])].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null;
    const inlinePage = meta.tracks ?? meta.items;
    const metaTotal = typeof inlinePage?.total === 'number' && Number.isFinite(inlinePage.total) ? inlinePage.total : null;

    const maxTracks = Math.max(1, limit);
    let tracks: SearchResult[];
    let pageTotal: number | null = metaTotal;

    if (Array.isArray(inlinePage?.items) && !inlinePage.next) {
      tracks = mapPlaylistEntries(inlinePage.items).slice(0, maxTracks);
    } else {
      const fetched = await this.fetchPlaylistItemsWithTotal(id, maxTracks, 'any');
      tracks = fetched.tracks;
      if (pageTotal === null && fetched.total !== null) pageTotal = fetched.total;
    }

    return {
      title,
      description,
      thumbnail: thumbnail ?? tracks[0]?.thumbnail ?? null,
      totalCount: pageTotal ?? tracks.length,
      tracks,
    };
  }

  private async fetchPlaylistItems(id: string, limit: number, kind: 'user' | 'any'): Promise<SearchResult[]> {
    return (await this.fetchPlaylistItemsWithTotal(id, limit, kind)).tracks;
  }

  private async fetchPlaylistItemsWithTotal(
    id: string,
    limit: number,
    kind: 'user' | 'any',
  ): Promise<{ tracks: SearchResult[]; total: number | null }> {
    const results: SearchResult[] = [];
    let total: number | null = null;
    let path: string | null = `/playlists/${encodeURIComponent(id)}/items?limit=50`;
    while (path && results.length < limit) {
      const page: SpotifyPlaylistPage = await this.api(path, {}, kind);
      if (total === null && typeof page.total === 'number' && Number.isFinite(page.total)) {
        total = page.total;
      }
      results.push(...mapPlaylistEntries(page.items ?? []));
      path = page.next ? page.next.replace(API, '') : null;
    }
    return { tracks: results.slice(0, limit), total };
  }

  async getDevices(options?: { forceRefresh?: boolean }): Promise<SpotifyDevice[]> {
    this.requireConfigured();
    const forceRefresh = options?.forceRefresh === true;
    if (!forceRefresh && this.devicesCache && this.devicesCache.expiresAt > Date.now()) {
      return this.devicesCache.devices.map((d) => ({ ...d }));
    }
    if (forceRefresh) {
      this.devicesCache = null;
    }
    if (!this.devicesInFlight) {
      const cacheGen = this.devicesCacheGen;
      const request = this.api<{ devices?: SpotifyApiDevice[] }>('/me/player/devices', {}, 'user')
        .then((data) => {
          const devices = (data?.devices ?? []).filter((d) => Boolean(d.id)).map(mapDevice);
          if (this.devicesCacheTtlMs > 0 && this.devicesCacheGen === cacheGen) {
            this.devicesCache = { devices, expiresAt: Date.now() + this.devicesCacheTtlMs };
          }
          return devices;
        })
        .finally(() => {
          if (this.devicesInFlight === request) {
            this.devicesInFlight = null;
          }
        });
      this.devicesInFlight = request;
    }
    const devices = await this.devicesInFlight;
    return devices.map((d) => ({ ...d }));
  }

  async getPlaybackState(): Promise<SpotifyPlaybackState | null> {
    this.requireConfigured();
    if (!this.playbackStateInFlight) {
      const request = this.fetchPlaybackState().finally(() => {
        if (this.playbackStateInFlight === request) {
          this.playbackStateInFlight = null;
        }
      });
      this.playbackStateInFlight = request;
    }
    return this.playbackStateInFlight;
  }

  private async fetchPlaybackState(): Promise<SpotifyPlaybackState | null> {
    const data = await this.api<SpotifyApiPlaybackState | undefined>('/me/player', {}, 'user');
    if (!data) return null;
    const item = data.item;
    const mappedTrack =
      item && item.id && item.name && (item.type ?? 'track') === 'track' ? spotifyTrackToResult(item) : null;
    return {
      isPlaying: Boolean(data.is_playing),
      progressMs: typeof data.progress_ms === 'number' ? Math.max(0, data.progress_ms) : 0,
      device: data.device?.id ? mapDevice(data.device) : null,
      trackUri: item?.uri ?? null,
      trackId: item?.id ?? null,
      durationMs:
        typeof item?.duration_ms === 'number' && Number.isFinite(item.duration_ms) && item.duration_ms >= 0
          ? item.duration_ms
          : null,
      track: mappedTrack,
    };
  }

  async getPlaybackQueue(): Promise<SpotifyQueueState | null> {
    this.requireConfigured();
    const data = await this.api<
      { currently_playing?: SpotifyTrack | null; queue?: (SpotifyTrack | null)[] } | undefined
    >('/me/player/queue', {}, 'user');
    if (!data) return null;
    const current = data.currently_playing;
    const currentlyPlaying =
      current && current.id && current.name && (current.type ?? 'track') === 'track'
        ? spotifyTrackToResult(current)
        : null;
    const queue: SearchResult[] = [];
    for (const entry of data.queue ?? []) {
      if (entry && entry.id && entry.name && (entry.type ?? 'track') === 'track') {
        queue.push(spotifyTrackToResult(entry));
      }
    }
    return { currentlyPlaying, queue };
  }

  async transferPlayback(deviceId: string, play = false): Promise<void> {
    this.requireConfigured();
    this.devicesCacheGen += 1;
    this.devicesCache = null;
    this.devicesInFlight = null;
    await this.api<void>(
      '/me/player',
      {
        method: 'PUT',
        body: JSON.stringify({ device_ids: [deviceId], play }),
      },
      'user',
      { expectJson: false },
    );
    this.devicesCacheGen += 1;
    this.devicesCache = null;
    this.devicesInFlight = null;
  }

  async playTrack(uri: string, deviceId?: string, positionMs?: number): Promise<void> {
    this.requireConfigured();
    const query = deviceId ? `?${new URLSearchParams({ device_id: deviceId })}` : '';
    const body: { uris: string[]; position_ms?: number } = { uris: [uri] };
    if (typeof positionMs === 'number' && Number.isFinite(positionMs) && positionMs > 0) {
      body.position_ms = Math.round(positionMs);
    }
    await this.api<void>(
      `/me/player/play${query}`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      },
      'user',
      { expectJson: false },
    );
  }

  async pausePlayback(deviceId?: string): Promise<void> {
    this.requireConfigured();
    const query = deviceId ? `?${new URLSearchParams({ device_id: deviceId })}` : '';
    await this.api<void>(`/me/player/pause${query}`, { method: 'PUT' }, 'user', { expectJson: false });
  }

  async resumePlayback(deviceId?: string): Promise<void> {
    this.requireConfigured();
    const query = deviceId ? `?${new URLSearchParams({ device_id: deviceId })}` : '';
    await this.api<void>(`/me/player/play${query}`, { method: 'PUT' }, 'user', { expectJson: false });
  }

  async setVolume(volumePercent: number, deviceId?: string): Promise<void> {
    this.requireConfigured();
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    const params = new URLSearchParams({ volume_percent: String(clamped) });
    if (deviceId) params.set('device_id', deviceId);
    await this.api<void>(`/me/player/volume?${params}`, { method: 'PUT' }, 'user', { expectJson: false });
  }

  /** Creates (or reuses) the shared collaborative playlist for the jukebox session. */
  async ensurePlaylist(): Promise<string> {
    this.requireConfigured();
    if (!this.connected) throw new SpotifyError('Conecte uma conta Spotify primeiro', 409);
    const existing = this.playlistId;
    if (existing) {
      try {
        await this.api(`/playlists/${encodeURIComponent(existing)}?fields=id`, {}, 'user');
        return existing;
      } catch (err) {
        if (!(err instanceof SpotifyError) || err.status !== 404) throw err;
        // Never silently replace a playlist the host linked explicitly.
        if (this.settings.get<boolean>('spotify_playlist_linked')) {
          throw new SpotifyError('A playlist vinculada não foi encontrada no Spotify. Vincule outra ou crie uma nova.', 404);
        }
      }
    }
    const created = await this.api<{ id: string }>(
      '/me/playlists',
      {
        method: 'POST',
        body: JSON.stringify({
          name: this.config.playlistName,
          public: false,
          collaborative: true,
          description: 'Playlist compartilhada da jukebox jkbox-studio 🎶',
        }),
      },
      'user',
    );
    this.settings.set('spotify_playlist_id', created.id);
    this.settings.set('spotify_playlist_linked', false);
    this.settings.set('spotify_seen_uris', []);
    this.settings.delete('spotify_playlist_snapshot_id');
    return created.id;
  }

  /**
   * Links an existing playlist (by id) instead of creating a new one. Songs already in it are
   * marked as seen, so only songs added from now on get imported into the queue.
   */
  async linkPlaylist(id: string): Promise<void> {
    this.requireConfigured();
    if (!SPOTIFY_ID_RE.test(id)) throw new SpotifyError('ID de playlist do Spotify inválido', 400);
    if (!this.connected) throw new SpotifyError('Conecte uma conta Spotify primeiro', 409);
    const meta = await this.api<{ id?: string; snapshot_id?: string }>(
      `/playlists/${encodeURIComponent(id)}?fields=id,snapshot_id`,
      {},
      'user',
    );
    const current = await this.getPlaylistTracks(id, 500);
    this.settings.set('spotify_playlist_id', id);
    this.settings.set('spotify_playlist_linked', true);
    this.settings.set('spotify_seen_uris', []);
    if (meta?.snapshot_id) {
      this.settings.set('spotify_playlist_snapshot_id', meta.snapshot_id);
    } else {
      this.settings.delete('spotify_playlist_snapshot_id');
    }
    this.markSeen(current.map((t) => t.spotifyUri).filter((u): u is string => !!u));
  }

  async addToPlaylist(uris: string[]): Promise<void> {
    if (uris.length === 0) return;
    const playlistId = await this.ensurePlaylist();
    for (let i = 0; i < uris.length; i += 100) {
      await this.api(
        `/playlists/${encodeURIComponent(playlistId)}/items`,
        { method: 'POST', body: JSON.stringify({ uris: uris.slice(i, i + 100) }) },
        'user',
      );
    }
    this.markSeen(uris);
  }

  /**
   * Returns playlist tracks that weren't added by the jukebox itself nor imported before.
   * Checks lightweight `snapshot_id` first so unchanged playlists never paginate `/items` (#191).
   */
  async fetchNewPlaylistTracks(): Promise<SearchResult[]> {
    const playlistId = this.playlistId;
    if (!this.connected || !playlistId) return [];
    const lastSnapshotId = this.settings.get<string>('spotify_playlist_snapshot_id');
    const meta = await this.api<{ snapshot_id?: string }>(
      `/playlists/${encodeURIComponent(playlistId)}?fields=snapshot_id`,
      {},
      'user',
      { background: true },
    );
    if (meta?.snapshot_id && lastSnapshotId && meta.snapshot_id === lastSnapshotId) {
      return [];
    }
    const seen = new Set(this.settings.get<string[]>('spotify_seen_uris') ?? []);
    const tracks = await this.getPlaylistTracks(playlistId, 500);
    const fresh = tracks.filter((t) => t.spotifyUri && !seen.has(t.spotifyUri));
    this.markSeen(fresh.map((t) => t.spotifyUri!));
    if (meta?.snapshot_id) {
      this.settings.set('spotify_playlist_snapshot_id', meta.snapshot_id);
    }
    return fresh;
  }

  private markSeen(uris: string[]): void {
    const seen = new Set(this.settings.get<string[]>('spotify_seen_uris') ?? []);
    uris.forEach((u) => seen.add(u));
    this.settings.set('spotify_seen_uris', [...seen].slice(-5000));
  }

  private saveUserTokens(data: { access_token: string; refresh_token?: string; expires_in: number; scope?: string }): void {
    const previous = this.settings.get<UserTokens>('spotify_tokens');
    const refreshToken = data.refresh_token ?? previous?.refreshToken;
    if (!refreshToken) throw new SpotifyError('Spotify não retornou refresh_token');
    const scope = data.scope ?? previous?.scope;
    this.settings.set('spotify_tokens', {
      accessToken: data.access_token,
      refreshToken,
      expiresAt: Date.now() + (data.expires_in - 60) * 1000,
      ...(scope ? { scope } : {}),
    } satisfies UserTokens);
  }

  private async tokenRequest(
    body: Record<string, string>,
  ): Promise<{ access_token: string; refresh_token?: string; expires_in: number; scope?: string }> {
    const basic = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString('base64');
    const res = await this.fetchFn(`${ACCOUNTS}/api/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
    });
    if (!res.ok) {
      if (res.status === 429) {
        const cooldownSec = this.recordRateLimit(res.headers.get('retry-after'), 'POST', '/api/token');
        throw new SpotifyError(
          `Spotify API 429: limite de requisições atingido. Aguardando ${cooldownSec}s antes de tentar novamente.`,
          429,
          'RATE_LIMITED',
        );
      }
      throw new SpotifyError(`Falha na autenticação Spotify (${res.status})`, res.status === 400 ? 401 : 502);
    }
    return (await res.json()) as { access_token: string; refresh_token?: string; expires_in: number; scope?: string };
  }

  private async accessToken(kind: 'app' | 'user' | 'any'): Promise<string> {
    const tokens = this.settings.get<UserTokens>('spotify_tokens');
    if (tokens && kind !== 'app') {
      if (tokens.expiresAt > Date.now()) return tokens.accessToken;
      if (!this.userTokenRefreshInFlight) {
        const refreshToken = tokens.refreshToken;
        const sessionGen = this.userSessionGen;
        const request = this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken })
          .then((data) => {
            if (this.userSessionGen !== sessionGen) {
              throw new SpotifyError('Conecte uma conta Spotify primeiro', 409);
            }
            this.saveUserTokens(data);
            return this.settings.get<UserTokens>('spotify_tokens')!.accessToken;
          })
          .finally(() => {
            if (this.userTokenRefreshInFlight === request) {
              this.userTokenRefreshInFlight = null;
            }
          });
        this.userTokenRefreshInFlight = request;
      }
      return this.userTokenRefreshInFlight;
    }
    if (kind === 'user') throw new SpotifyError('Conecte uma conta Spotify primeiro', 409);
    if (this.appToken && this.appToken.expiresAt > Date.now()) return this.appToken.token;
    if (!this.appTokenInFlight) {
      const request = this.tokenRequest({ grant_type: 'client_credentials' })
        .then((data) => {
          this.appToken = { token: data.access_token, expiresAt: Date.now() + (data.expires_in - 60) * 1000 };
          return this.appToken.token;
        })
        .finally(() => {
          if (this.appTokenInFlight === request) {
            this.appTokenInFlight = null;
          }
        });
      this.appTokenInFlight = request;
    }
    return this.appTokenInFlight;
  }

  private throwIfRateLimited(): void {
    if (Date.now() < this.rateLimitedUntil) {
      const remainingSec = this.rateLimitRemainingSec;
      throw new SpotifyError(
        `Spotify API em cooldown (429): aguardando ${remainingSec}s para retomar chamadas.`,
        429,
        'RATE_LIMITED',
      );
    }
  }

  private recordRateLimit(retryAfterHeader: string | null, method = 'GET', path = '/'): number {
    const cooldownSec = parseRetryAfterSec(retryAfterHeader);
    this.rateLimitedUntil = Math.max(this.rateLimitedUntil, Date.now() + cooldownSec * 1000);
    this.settings.set('spotify_rate_limited_until', this.rateLimitedUntil);
    const normalizedMethod = method.toUpperCase();
    const rawHeader = retryAfterHeader?.trim() || 'ausente';
    const targetPath = path || '/';
    this.logger(
      `[spotify] 429 em ${normalizedMethod} ${targetPath} (Retry-After: ${rawHeader} -> cooldown ${cooldownSec}s)`,
    );
    this.debugLogger?.recordError('spotify', 'spotify_429', {
      method: normalizedMethod,
      path: targetPath.split('?')[0],
      retryAfter: rawHeader,
      cooldownSec,
      bucketTokens: Math.round(this.bucketTokens * 100) / 100,
      bucketCapacity: this.bucketCapacity,
    });
    return cooldownSec;
  }

  private async api<T>(
    path: string,
    init: RequestInit = {},
    kind: 'app' | 'user' | 'any' = 'any',
    options: SpotifyApiOptions = {},
  ): Promise<T> {
    this.throwIfRateLimited();
    await this.acquireRequestToken(Boolean(options.background));
    const token = await this.accessToken(kind);
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const startedAt = Date.now();
    const res = await this.fetchFn(`${API}${path}`, {
      ...init,
      headers,
    });
    if (this.debugLogger?.isEnabled()) {
      this.debugLogger.record('spotify', 'spotify_api_call', res.ok ? 'info' : 'warn', {
        method: (init.method ?? 'GET').toUpperCase(),
        path: path.split('?')[0],
        status: res.status,
        durationMs: Date.now() - startedAt,
        bucketTokens: Math.round(this.bucketTokens * 100) / 100,
        bucketCapacity: this.bucketCapacity,
      });
    }
    if (!res.ok) {
      let detail = '';
      let reason = '';
      try {
        const body = (await res.json()) as { error?: { message?: string; reason?: string } };
        detail = body.error?.message ?? '';
        reason = body.error?.reason ?? '';
      } catch {
        /* ignore */
      }
      if (res.status === 429) {
        const cooldownSec = this.recordRateLimit(res.headers.get('retry-after'), init.method ?? 'GET', path);
        throw new SpotifyError(
          `Spotify API 429: limite de requisições atingido. Aguardando ${cooldownSec}s antes de tentar novamente.`,
          429,
          'RATE_LIMITED',
        );
      }
      if (reason === 'PREMIUM_REQUIRED' || (res.status === 403 && /premium/i.test(detail))) {
        throw new SpotifyError(
          'Conta Spotify Premium necessária para controlar dispositivos Spotify Connect',
          403,
          'PREMIUM_REQUIRED',
        );
      }
      if (reason === 'NO_ACTIVE_DEVICE' || (res.status === 404 && /no active device|device not found/i.test(detail))) {
        throw new SpotifyError(
          'Nenhum dispositivo Spotify Connect ativo encontrado. Abra o Spotify na caixa de som ou TV.',
          404,
          'NO_ACTIVE_DEVICE',
        );
      }
      if (res.status === 403 && /scope/i.test(detail)) {
        throw new SpotifyError(
          'Permissão de playback ausente no token. Clique em Reconectar Spotify.',
          403,
          'INSUFFICIENT_SCOPE',
        );
      }
      throw new SpotifyError(`Spotify API ${res.status}${detail ? `: ${detail}` : ''}`, res.status);
    }
    if (res.status === 204 || res.status === 205) return undefined as T;
    const text = await res.text();
    if (!text.trim()) return undefined as T;
    const expectJson = options.expectJson ?? !isPlaybackCommandRequest(path, init.method);
    if (!expectJson) {
      const contentType = res.headers.get('content-type') ?? '';
      if (/\bapplication\/json\b/i.test(contentType)) {
        try {
          return JSON.parse(text) as T;
        } catch {
          // Endpoints 2xx de controle do Spotify Connect podem responder snapshot ID em texto plano
          // sem interromper markSpotifyTrackPlaying(...), this.stopSpotifyPolling() ou this.queue.reportProgress(..., true).
          return undefined as T;
        }
      }
      return undefined as T;
    }
    return JSON.parse(text) as T;
  }
}
