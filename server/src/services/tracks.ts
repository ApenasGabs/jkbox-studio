import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { Db } from '../db.js';
import { normalizeYoutubeMetadata } from '../lib/metadata.js';
import { CANONICAL_CATEGORIES } from './classifier.js';
import type {
  DownloadPriority,
  CatalogAlbum,
  CatalogArtist,
  CatalogArtistDetail,
  CatalogCategory,
  CatalogSubcategory,
  ExplicitLibraryStats,
  ExplicitSource,
  SearchResult,
  Track,
  TrackMetadataPatch,
  TrackSource,
  TrackStatus,
} from '../types.js';

/** Metadata extracted for a file dropped into the local library. */
export interface LocalTrackMeta {
  title: string;
  artist: string;
  album?: string | null;
  genre?: string | null;
  subgenre?: string | null;
  genreManual?: boolean;
  explicit?: boolean;
  explicitManual?: boolean;
  explicitSource?: ExplicitSource | null;
  year?: number | null;
  trackNumber?: number | null;
  durationSec?: number | null;
}

export interface AlbumFilter {
  q?: string;
  category?: string;
  artist?: string;
}

/** Escapes a user string for a `LIKE ... ESCAPE '\\'` pattern. */
function likePattern(query: string): string {
  return `%${query.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Catalog views only expose playable tracks. */
const READY = "status = 'ready'";
/** Album tracks: numbered tracks first (in order), then the rest alphabetically. */
const TRACK_ORDER = 'track_number IS NULL, track_number ASC, title COLLATE NOCASE ASC';

interface TrackRow {
  id: string;
  source: TrackSource;
  source_id: string;
  title: string;
  artist: string;
  album: string | null;
  genre: string | null;
  subgenre: string | null;
  genre_manual: number;
  explicit: number;
  explicit_manual: number;
  explicit_source: ExplicitSource | null;
  year: number | null;
  track_number: number | null;
  duration_sec: number | null;
  thumbnail: string | null;
  thumbnail_source?: string | null;
  youtube_id: string | null;
  spotify_uri: string | null;
  file_path: string | null;
  video_path: string | null;
  status: TrackStatus;
  progress: number;
  error: string | null;
  created_at: number;
}

function toTrack(row: TrackRow): Track {
  return {
    id: row.id,
    source: row.source,
    sourceId: row.source_id,
    title: row.title,
    artist: row.artist,
    album: row.album,
    genre: row.genre ?? null,
    subgenre: row.subgenre ?? null,
    genreManual: row.genre_manual === 1,
    explicit: row.explicit === 1,
    explicitManual: row.explicit_manual === 1,
    explicitSource: row.explicit_source ?? null,
    year: row.year ?? null,
    trackNumber: row.track_number ?? null,
    durationSec: row.duration_sec,
    thumbnail: row.thumbnail,
    thumbnailSource: row.thumbnail_source ?? null,
    youtubeId: row.youtube_id,
    spotifyUri: row.spotify_uri,
    filePath: row.file_path,
    videoPath: row.video_path,
    status: row.status,
    progress: row.progress,
    error: row.error,
    createdAt: row.created_at,
  };
}

export class TrackRepository {
  constructor(private readonly db: Db) {}

  get(id: string): Track | null {
    const row = this.db.prepare('SELECT * FROM tracks WHERE id = ?').get(id) as TrackRow | undefined;
    return row ? toTrack(row) : null;
  }

  getMany(ids: string[]): Track[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT * FROM tracks WHERE id IN (${placeholders})`)
      .all(...ids) as unknown as TrackRow[];
    return rows.map(toTrack);
  }

  delete(id: string): boolean {
    const result = this.db.prepare('DELETE FROM tracks WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  deleteMany(ids: string[]): number {
    if (ids.length === 0) return 0;
    const placeholders = ids.map(() => '?').join(', ');
    const result = this.db.prepare(`DELETE FROM tracks WHERE id IN (${placeholders})`).run(...ids);
    return Number(result.changes);
  }

  /** Returns true when at least one track row still references the given file/cover path. */
  isPathReferenced(column: 'file_path' | 'video_path' | 'thumbnail', value: string): boolean {
    const row = this.db.prepare(`SELECT 1 FROM tracks WHERE ${column} = ? LIMIT 1`).get(value);
    return row !== undefined;
  }

  findBySource(source: TrackSource, sourceId: string): Track | null {
    const row = this.db
      .prepare('SELECT * FROM tracks WHERE source = ? AND source_id = ?')
      .get(source, sourceId) as TrackRow | undefined;
    return row ? toTrack(row) : null;
  }

  /** Finds a ready track that already has the audio (and ideally video) for this YouTube video on disk. */
  findReadyByYoutubeId(youtubeId: string): Track | null {
    const rows = this.db
      .prepare("SELECT * FROM tracks WHERE youtube_id = ? AND status = 'ready' ORDER BY (video_path IS NOT NULL) DESC")
      .all(youtubeId) as unknown as TrackRow[];
    if (rows.length === 0) return null;
    const candidates = rows.map(toTrack);
    return (
      candidates.find((track) => this.isVideoCached(track)) ??
      candidates.find((track) => this.isCached(track)) ??
      candidates[0]
    );
  }

  findByFilePath(filePath: string): Track | null {
    const row = this.db.prepare('SELECT * FROM tracks WHERE file_path = ?').get(filePath) as
      | TrackRow
      | undefined;
    return row ? toTrack(row) : null;
  }

  /** Returns true when at least one other track references the same cached video file on disk. */
  isVideoPathShared(videoPath: string, excludeTrackId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM tracks WHERE video_path = ? AND id != ? LIMIT 1')
      .get(videoPath, excludeTrackId);
    return Boolean(row);
  }

  /** Returns the existing track for a search result or creates a new pending one. */
  upsertFromResult(result: SearchResult): Track {
    const existing = this.findBySource(result.source, result.sourceId);
    if (existing) return existing;
    const normalized =
      result.source === 'youtube'
        ? normalizeYoutubeMetadata({ title: result.title, artist: result.artist })
        : { title: result.title, artist: result.artist ?? '', explicit: undefined };
    const id = randomUUID();
    const initialThumb = result.thumbnail ?? null;
    const initialSource = initialThumb && /^https?:\/\//i.test(initialThumb) ? initialThumb : null;
    const resolvedExplicit = result.explicit ?? normalized.explicit;
    const explicitVal = resolvedExplicit ? 1 : 0;
    const explicitSource: ExplicitSource | null =
      resolvedExplicit === undefined
        ? null
        : result.source === 'spotify' || result.source === 'deezer' || result.source === 'youtube'
          ? result.source
          : null;
    this.db
      .prepare(
        `INSERT INTO tracks (id, source, source_id, title, artist, album, duration_sec, thumbnail, thumbnail_source,
          youtube_id, spotify_uri, explicit, explicit_manual, explicit_source, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'pending', ?)`,
      )
      .run(
        id,
        result.source,
        result.sourceId,
        normalized.title || result.title,
        normalized.artist,
        result.album ?? null,
        result.durationSec ?? null,
        initialThumb,
        initialSource,
        result.source === 'youtube' ? result.sourceId : null,
        result.spotifyUri ?? null,
        explicitVal,
        explicitSource,
        Date.now(),
      );
    return this.get(id)!;
  }

  /** Normalizes dirty YouTube title/artist on existing tracks without touching `genre_manual = 1`. */
  sanitizeYoutubeTracks(): number {
    const rows = this.db
      .prepare("SELECT * FROM tracks WHERE source = 'youtube' AND genre_manual = 0")
      .all() as unknown as TrackRow[];
    let updated = 0;
    for (const row of rows) {
      const normalized = normalizeYoutubeMetadata({ title: row.title, artist: row.artist });
      const nextTitle = normalized.title || row.title;
      const nextArtist = normalized.artist;
      if (nextTitle !== row.title || nextArtist !== row.artist) {
        this.update(row.id, { title: nextTitle, artist: nextArtist });
        updated += 1;
      }
    }
    return updated;
  }

  insertLocal(filePath: string, meta: LocalTrackMeta): Track {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO tracks (id, source, source_id, title, artist, album, genre, subgenre, genre_manual,
          explicit, explicit_manual, explicit_source, year, track_number, duration_sec,
          file_path, status, progress, created_at)
         VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', 1, ?)`,
      )
      .run(
        id,
        filePath,
        meta.title,
        meta.artist,
        meta.album ?? null,
        meta.genre ?? null,
        meta.subgenre ?? null,
        meta.genreManual ? 1 : 0,
        meta.explicit ? 1 : 0,
        meta.explicitManual ? 1 : 0,
        meta.explicitSource ?? null,
        meta.year ?? null,
        meta.trackNumber ?? null,
        meta.durationSec ?? null,
        filePath,
        Date.now(),
      );
    return this.get(id)!;
  }

  update(
    id: string,
    patch: Partial<
      Pick<
        Track,
        | 'status'
        | 'progress'
        | 'error'
        | 'filePath'
        | 'videoPath'
        | 'youtubeId'
        | 'spotifyUri'
        | 'durationSec'
        | 'thumbnail'
        | 'thumbnailSource'
        | 'genreManual'
        | 'explicitManual'
        | 'explicitSource'
      >
    > &
      TrackMetadataPatch,
  ): void {
    const columns: Record<string, string> = {
      status: 'status',
      progress: 'progress',
      error: 'error',
      filePath: 'file_path',
      videoPath: 'video_path',
      youtubeId: 'youtube_id',
      spotifyUri: 'spotify_uri',
      durationSec: 'duration_sec',
      thumbnail: 'thumbnail',
      thumbnailSource: 'thumbnail_source',
      title: 'title',
      artist: 'artist',
      album: 'album',
      genre: 'genre',
      subgenre: 'subgenre',
      genreManual: 'genre_manual',
      explicit: 'explicit',
      explicitManual: 'explicit_manual',
      explicitSource: 'explicit_source',
      year: 'year',
      trackNumber: 'track_number',
    };
    const entries = Object.entries(patch).filter(([key, value]) => key in columns && value !== undefined);
    if (entries.length === 0) return;
    const sql = `UPDATE tracks SET ${entries.map(([key]) => `${columns[key]} = ?`).join(', ')} WHERE id = ?`;
    this.db.prepare(sql).run(
      ...entries.map(([key, value]) => {
        if (key === 'genreManual' || key === 'explicit' || key === 'explicitManual') return value ? 1 : 0;
        return (value ?? null) as string | number | null;
      }),
      id,
    );
  }

  /** Tracks whose cover comes from a remote source (Spotify/YouTube), for cover review (#85, #124). */
  listRemoteTracks(): Track[] {
    return (
      this.db
        .prepare("SELECT * FROM tracks WHERE source IN ('spotify', 'youtube') ORDER BY created_at ASC")
        .all() as unknown as TrackRow[]
    ).map(toTrack);
  }

  /** Remote tracks matching a category (and optional subgenre), regardless of download status (#124). */
  listRemoteTracksByCategory(category: string, subgenre?: string | null): Track[] {
    const params: string[] = [category];
    let subFilter = '';
    const trimmedSub = subgenre?.trim();
    if (trimmedSub) {
      subFilter = 'AND LOWER(TRIM(subgenre)) = LOWER(TRIM(?))';
      params.push(trimmedSub);
    }
    return (
      this.db
        .prepare(
          `SELECT * FROM tracks
            WHERE source IN ('spotify', 'youtube')
              AND LOWER(TRIM(genre)) = LOWER(TRIM(?)) ${subFilter}
            ORDER BY created_at ASC`,
        )
        .all(...params) as unknown as TrackRow[]
    ).map(toTrack);
  }

  /** Remote tracks matching an artist name, regardless of download status (#124). */
  listRemoteTracksByArtist(artist: string): Track[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM tracks
            WHERE source IN ('spotify', 'youtube')
              AND LOWER(TRIM(artist)) = LOWER(TRIM(?))
            ORDER BY created_at ASC`,
        )
        .all(artist) as unknown as TrackRow[]
    ).map(toTrack);
  }

  /** Remote tracks matching an album (and optional artist), regardless of download status (#124). */
  listRemoteTracksByAlbum(album: string, artist?: string | null): Track[] {
    const params: string[] = [album];
    let artistFilter = '';
    const trimmedArtist = artist?.trim();
    if (trimmedArtist) {
      artistFilter = 'AND LOWER(TRIM(artist)) = LOWER(TRIM(?))';
      params.push(trimmedArtist);
    }
    return (
      this.db
        .prepare(
          `SELECT * FROM tracks
            WHERE source IN ('spotify', 'youtube')
              AND LOWER(TRIM(album)) = LOWER(TRIM(?)) ${artistFilter}
            ORDER BY created_at ASC`,
        )
        .all(...params) as unknown as TrackRow[]
    ).map(toTrack);
  }

  /** Fetches tracks by explicit ID list, deduplicated and preserving request order (#124). */
  listByIds(ids: readonly string[]): Track[] {
    const out: Track[] = [];
    const seen = new Set<string>();
    for (const rawId of ids) {
      const id = rawId.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const track = this.get(id);
      if (track) out.push(track);
    }
    return out;
  }

  /** True when the track's audio file is available on disk. */
  isCached(track: Track): boolean {
    return track.status === 'ready' && !!track.filePath && fs.existsSync(track.filePath);
  }

  /** True when the track's MP4 video file is available on disk. */
  isVideoCached(track: Track): boolean {
    return track.status === 'ready' && !!track.videoPath && fs.existsSync(track.videoPath);
  }

  /** Searches downloaded/local tracks (the "Acervo Local"). */
  searchLibrary(query: string, limit = 50): Track[] {
    const q = `%${query.trim().replace(/[%_]/g, (c) => `\\${c}`)}%`;
    const rows = this.db
      .prepare(
        `SELECT * FROM tracks WHERE status = 'ready'
           AND (title LIKE ? ESCAPE '\\' OR artist LIKE ? ESCAPE '\\' OR album LIKE ? ESCAPE '\\')
         ORDER BY title COLLATE NOCASE LIMIT ?`,
      )
      .all(q, q, q, limit) as unknown as TrackRow[];
    return rows.map(toTrack);
  }

  /** Persists the scheduler level of a track's download so it survives restarts (#101). */
  setDownloadPriority(id: string, priority: DownloadPriority): void {
    this.db.prepare('UPDATE tracks SET download_priority = ? WHERE id = ?').run(priority, id);
  }

  getDownloadPriority(id: string): DownloadPriority | null {
    const row = this.db.prepare('SELECT download_priority FROM tracks WHERE id = ?').get(id) as
      | { download_priority: string | null }
      | undefined;
    const value = row?.download_priority;
    return value === 'urgent' || value === 'high' || value === 'normal' || value === 'low' ? value : null;
  }

  /** Tracks whose last download attempt failed (most recent first). */
  listFailedDownloads(limit = 100): Track[] {
    const rows = this.db
      .prepare("SELECT * FROM tracks WHERE status = 'error' ORDER BY created_at DESC LIMIT ?")
      .all(limit) as unknown as TrackRow[];
    return rows.map(toTrack);
  }

  listActiveDownloads(): Track[] {
    const rows = this.db
      .prepare("SELECT * FROM tracks WHERE status IN ('pending', 'downloading') ORDER BY created_at")
      .all() as unknown as TrackRow[];
    return rows.map(toTrack);
  }

  /**
   * Ready tracks with a `youtubeId` whose cached MP4 video is missing on disk (#104).
   * Active queue tracks (`playing` / `queued`) are returned separately so startup backfill
   * prioritizes what is currently playing or about to play before general library tracks.
   */
  listTracksMissingVideo(limit = 200): { queued: { track: Track; playing: boolean }[]; library: Track[] } {
    const queuedRows = this.db
      .prepare(
        `SELECT t.*, (q.status = 'playing') AS is_playing
           FROM queue q
           JOIN tracks t ON t.id = q.track_id
          WHERE q.status IN ('playing', 'queued')
            AND t.status = 'ready'
            AND t.youtube_id IS NOT NULL
            AND TRIM(t.youtube_id) <> ''
          ORDER BY is_playing DESC, q.pinned_by_host DESC, q.host_order ASC, q.added_at ASC`,
      )
      .all() as unknown as (TrackRow & { is_playing: number })[];

    const queued: { track: Track; playing: boolean }[] = [];
    const seen = new Set<string>();
    for (const row of queuedRows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      const track = toTrack(row);
      if (!this.isVideoCached(track)) {
        queued.push({ track, playing: row.is_playing === 1 });
      }
    }

    const safeLimit = Math.max(0, Math.trunc(limit));
    const library: Track[] = [];
    if (safeLimit > 0) {
      const libraryRows = this.db
        .prepare(
          `SELECT * FROM tracks
            WHERE status = 'ready'
              AND youtube_id IS NOT NULL
              AND TRIM(youtube_id) <> ''
            ORDER BY (video_path IS NULL) DESC, created_at DESC`,
        )
        .all() as unknown as TrackRow[];
      for (const row of libraryRows) {
        if (seen.has(row.id)) continue;
        const track = toTrack(row);
        if (!this.isVideoCached(track)) {
          library.push(track);
          if (library.length >= safeLimit) break;
        }
      }
    }

    return { queued, library };
  }

  allFilePaths(): Set<string> {
    const rows = this.db
      .prepare('SELECT file_path FROM tracks WHERE file_path IS NOT NULL')
      .all() as unknown as { file_path: string }[];
    return new Set(rows.map((r) => r.file_path));
  }

  /** Returns all non-error tracks' identifying fields for normalized deduplication. */
  listDedupeEntries(): {
    id: string;
    source: TrackSource;
    sourceId: string;
    title: string;
    artist: string;
    spotifyUri: string | null;
  }[] {
    const rows = this.db
      .prepare("SELECT id, source, source_id, title, artist, spotify_uri FROM tracks WHERE status != 'error'")
      .all() as unknown as {
      id: string;
      source: TrackSource;
      source_id: string;
      title: string;
      artist: string;
      spotify_uri: string | null;
    }[];
    return rows.map((r) => ({
      id: r.id,
      source: r.source,
      sourceId: r.source_id,
      title: r.title,
      artist: r.artist,
      spotifyUri: r.spotify_uri,
    }));
  }

  /** Returns all ready tracks whose audio file currently exists on disk. */
  listCached(): Track[] {
    const rows = this.db
      .prepare("SELECT * FROM tracks WHERE status = 'ready' AND file_path IS NOT NULL ORDER BY created_at DESC")
      .all() as unknown as TrackRow[];
    return rows.map(toTrack).filter((track) => this.isCached(track));
  }

  /** Returns all YouTube tracks that currently have a saved `spotify_uri` for boot validation/backfill (#93). */
  listYoutubeWithSpotifyUri(): Track[] {
    const rows = this.db
      .prepare("SELECT * FROM tracks WHERE source = 'youtube' AND spotify_uri IS NOT NULL AND TRIM(spotify_uri) <> '' ORDER BY created_at DESC")
      .all() as unknown as TrackRow[];
    return rows.map(toTrack);
  }

  // --- Catalog (#10, #27) --------------------------------------------------

  /** Genres/categories of playable tracks with counts, subcategories and a representative cover. */
  listCategories(): CatalogCategory[] {
    const rows = this.db
      .prepare(
        `SELECT MIN(TRIM(genre)) AS name, COUNT(*) AS trackCount,
                COUNT(DISTINCT LOWER(NULLIF(TRIM(album), ''))) AS albumCount,
                COUNT(DISTINCT LOWER(NULLIF(TRIM(artist), ''))) AS artistCount,
                MAX(thumbnail) AS cover
           FROM tracks
          WHERE ${READY} AND genre IS NOT NULL AND TRIM(genre) <> ''
          GROUP BY LOWER(TRIM(genre))
          ORDER BY name COLLATE NOCASE`,
      )
      .all() as unknown as Omit<CatalogCategory, 'subcategories'>[];

    const subRows = this.db
      .prepare(
        `SELECT LOWER(TRIM(genre)) AS genreKey, MIN(TRIM(subgenre)) AS name, COUNT(*) AS trackCount,
                MAX(thumbnail) AS cover
           FROM tracks
          WHERE ${READY}
            AND genre IS NOT NULL AND TRIM(genre) <> ''
            AND subgenre IS NOT NULL AND TRIM(subgenre) <> ''
          GROUP BY LOWER(TRIM(genre)), LOWER(TRIM(subgenre))
          ORDER BY trackCount DESC, name COLLATE NOCASE`,
      )
      .all() as unknown as { genreKey: string; name: string; trackCount: number; cover: string | null }[];

    const subsByGenre = new Map<string, CatalogSubcategory[]>();
    for (const sub of subRows) {
      const list = subsByGenre.get(sub.genreKey) ?? [];
      list.push({ name: sub.name, trackCount: sub.trackCount, cover: sub.cover ?? null });
      subsByGenre.set(sub.genreKey, list);
    }

    return rows.map((r) => ({
      ...r,
      cover: r.cover ?? null,
      subcategories: subsByGenre.get(r.name.trim().toLowerCase()) ?? [],
    }));
  }

  subcategoriesForCategory(name: string): CatalogSubcategory[] {
    const rows = this.db
      .prepare(
        `SELECT MIN(TRIM(subgenre)) AS name, COUNT(*) AS trackCount, MAX(thumbnail) AS cover
           FROM tracks
          WHERE ${READY}
            AND LOWER(TRIM(genre)) = LOWER(TRIM(?))
            AND subgenre IS NOT NULL AND TRIM(subgenre) <> ''
          GROUP BY LOWER(TRIM(subgenre))
          ORDER BY trackCount DESC, name COLLATE NOCASE`,
      )
      .all(name) as unknown as CatalogSubcategory[];
    return rows.map((r) => ({ ...r, cover: r.cover ?? null }));
  }

  tracksByCategory(name: string, subgenre?: string): Track[] {
    const params: string[] = [name];
    let subFilter = '';
    const trimmedSub = subgenre?.trim();
    if (trimmedSub) {
      subFilter = 'AND LOWER(TRIM(subgenre)) = LOWER(TRIM(?))';
      params.push(trimmedSub);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM tracks WHERE ${READY} AND LOWER(TRIM(genre)) = LOWER(TRIM(?)) ${subFilter}
          ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE, ${TRACK_ORDER}`,
      )
      .all(...params) as unknown as TrackRow[];
    return rows.map(toTrack);
  }

  /** Returns tracks eligible for auto-categorization (ready or Spotify tracks, never overwrites `genre_manual = 1`). */
  listTracksForAutocategorize(options: { force?: boolean } = {}): { candidates: Track[]; skippedManual: number } {
    const scope = `(${READY} OR source = 'spotify')`;
    const rows = options.force
      ? (this.db
          .prepare(
            `SELECT * FROM tracks
              WHERE ${scope}
                AND genre_manual = 0
              ORDER BY created_at DESC`,
          )
          .all() as unknown as TrackRow[])
      : (() => {
          const canonicalPlaceholders = CANONICAL_CATEGORIES.map(() => '?').join(', ');
          return this.db
            .prepare(
              `SELECT * FROM tracks
                WHERE ${scope}
                  AND genre_manual = 0
                  AND (
                    genre IS NULL
                    OR TRIM(genre) = ''
                    OR TRIM(genre) NOT IN (${canonicalPlaceholders})
                    OR subgenre IS NULL
                    OR TRIM(subgenre) = ''
                  )
                ORDER BY created_at DESC`,
            )
            .all(...CANONICAL_CATEGORIES) as unknown as TrackRow[];
        })();
    const skippedRow = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM tracks
          WHERE ${scope} AND genre_manual = 1`,
      )
      .get() as { count: number };
    return { candidates: rows.map(toTrack), skippedManual: skippedRow.count };
  }

  /** Returns tracks eligible for automatic explicit-content detection (never overwrites `explicit_manual = 1`). */
  listTracksForExplicitDetection(options: { force?: boolean } = {}): { candidates: Track[]; skippedManual: number } {
    const scope = `(${READY} OR source = 'spotify')`;
    const rows = options.force
      ? (this.db
          .prepare(
            `SELECT * FROM tracks
              WHERE ${scope}
                AND explicit_manual = 0
              ORDER BY created_at DESC`,
          )
          .all() as unknown as TrackRow[])
      : (this.db
          .prepare(
            `SELECT * FROM tracks
              WHERE ${scope}
                AND explicit_manual = 0
                AND explicit_source IS NULL
              ORDER BY created_at DESC`,
          )
          .all() as unknown as TrackRow[]);
    const skippedRow = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM tracks
          WHERE ${scope} AND explicit_manual = 1`,
      )
      .get() as { count: number };
    return { candidates: rows.map(toTrack), skippedManual: skippedRow.count };
  }

  /** Summary counts of explicit-content classification across playable/Spotify tracks. */
  getExplicitStats(): ExplicitLibraryStats {
    const row = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN explicit = 1 THEN 1 ELSE 0 END) AS explicit,
           SUM(CASE WHEN explicit = 0 AND explicit_source IS NOT NULL AND explicit_source != 'unknown' THEN 1 ELSE 0 END) AS clean,
           SUM(CASE WHEN explicit_source = 'unknown' THEN 1 ELSE 0 END) AS unknown,
           SUM(CASE WHEN explicit_source IS NULL THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN explicit_manual = 1 THEN 1 ELSE 0 END) AS manual
         FROM tracks
         WHERE ${READY} OR source = 'spotify'`,
      )
      .get() as {
      total: number;
      explicit: number | null;
      clean: number | null;
      unknown: number | null;
      pending: number | null;
      manual: number | null;
    };
    return {
      total: row.total ?? 0,
      explicit: row.explicit ?? 0,
      clean: row.clean ?? 0,
      unknown: row.unknown ?? 0,
      pending: row.pending ?? 0,
      manual: row.manual ?? 0,
    };
  }

  /** Albums grouped by (album, artist), optionally filtered by text, category or artist. */
  listAlbums(filter: AlbumFilter = {}): CatalogAlbum[] {
    const where = [READY, "album IS NOT NULL AND TRIM(album) <> ''"];
    const params: string[] = [];
    if (filter.q?.trim()) {
      where.push("(album LIKE ? ESCAPE '\\' OR artist LIKE ? ESCAPE '\\')");
      const q = likePattern(filter.q);
      params.push(q, q);
    }
    if (filter.category?.trim()) {
      where.push('LOWER(TRIM(genre)) = LOWER(TRIM(?))');
      params.push(filter.category);
    }
    if (filter.artist?.trim()) {
      where.push('LOWER(TRIM(artist)) = LOWER(TRIM(?))');
      params.push(filter.artist);
    }
    const rows = this.db
      .prepare(
        `SELECT MIN(TRIM(album)) AS name, MIN(TRIM(artist)) AS artist, MIN(NULLIF(TRIM(genre), '')) AS genre,
                MAX(year) AS year, COUNT(*) AS trackCount, COALESCE(SUM(duration_sec), 0) AS totalDurationSec,
                MAX(thumbnail) AS cover
           FROM tracks
          WHERE ${where.join(' AND ')}
          GROUP BY LOWER(TRIM(album)), LOWER(TRIM(artist))
          ORDER BY name COLLATE NOCASE, artist COLLATE NOCASE`,
      )
      .all(...params) as unknown as CatalogAlbum[];
    return rows.map((r) => ({ ...r, genre: r.genre ?? null, year: r.year ?? null, cover: r.cover ?? null }));
  }

  albumTracks(name: string, artist?: string): Track[] {
    const params = [name];
    let artistFilter = '';
    if (artist?.trim()) {
      artistFilter = 'AND LOWER(TRIM(artist)) = LOWER(TRIM(?))';
      params.push(artist);
    }
    const rows = this.db
      .prepare(`SELECT * FROM tracks WHERE ${READY} AND LOWER(TRIM(album)) = LOWER(TRIM(?)) ${artistFilter} ORDER BY ${TRACK_ORDER}`)
      .all(...params) as unknown as TrackRow[];
    return rows.map(toTrack);
  }

  listArtists(): CatalogArtist[] {
    const rows = this.db
      .prepare(
        `SELECT MIN(TRIM(artist)) AS name, COUNT(DISTINCT LOWER(NULLIF(TRIM(album), ''))) AS albumCount,
                COUNT(*) AS trackCount, MAX(thumbnail) AS cover
           FROM tracks
          WHERE ${READY} AND TRIM(artist) <> ''
          GROUP BY LOWER(TRIM(artist))
          ORDER BY name COLLATE NOCASE`,
      )
      .all() as unknown as CatalogArtist[];
    return rows.map((r) => ({ ...r, cover: r.cover ?? null }));
  }

  /** Artist summary plus their albums and tracks; null when the artist has no playable track. */
  getArtist(name: string): CatalogArtistDetail | null {
    const rows = this.db
      .prepare(
        `SELECT * FROM tracks WHERE ${READY} AND TRIM(artist) <> '' AND LOWER(TRIM(artist)) = LOWER(TRIM(?))
          ORDER BY album COLLATE NOCASE, ${TRACK_ORDER}`,
      )
      .all(name) as unknown as TrackRow[];
    if (rows.length === 0) return null;
    const tracks = rows.map(toTrack);
    const albums = this.listAlbums({ artist: name });
    return {
      name: tracks[0].artist.trim(),
      albumCount: albums.length,
      trackCount: tracks.length,
      cover: tracks.map((t) => t.thumbnail).filter((t): t is string => !!t).sort().at(-1) ?? null,
      albums,
      tracks,
    };
  }
}
