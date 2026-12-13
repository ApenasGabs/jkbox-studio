import { splitDisplayTrackTitle } from './format';
import type { DownloadQueueEntry, SearchResult, Track, TrackLinksPatch, TrackSource, TrackStatus } from './types';

export type TrackMatchTab = 'youtube' | 'spotify';

export interface TrackMatchTarget {
  id: string;
  title: string;
  artist: string;
  album?: string | null;
  durationSec?: number | null;
  thumbnail: string | null;
  youtubeId?: string | null;
  spotifyUri?: string | null;
  source?: TrackSource;
  sourceId?: string;
  status?: TrackStatus;
}

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const SPOTIFY_ID_RE = /^[A-Za-z0-9]{22}$/;
const SPOTIFY_URI_RE = /^spotify:track:([A-Za-z0-9]{22})$/;

/** Converts a local Track into a target for `TrackMatchModal`. */
export function matchTargetFromTrack(track: Track, statusOverride?: TrackStatus): TrackMatchTarget {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    durationSec: track.durationSec,
    thumbnail: track.thumbnail,
    youtubeId: track.youtubeId ?? (track.source === 'youtube' ? track.sourceId : null),
    spotifyUri:
      track.spotifyUri ??
      (track.source === 'spotify' && SPOTIFY_ID_RE.test(track.sourceId) ? `spotify:track:${track.sourceId}` : null),
    source: track.source,
    sourceId: track.sourceId,
    status: statusOverride ?? track.status,
  };
}

/** Converts a DownloadQueueEntry (e.g. a failed download in Host -> Acervo) into a target for `TrackMatchModal`. */
export function matchTargetFromDownloadEntry(
  entry: DownloadQueueEntry,
  statusOverride?: TrackStatus,
): TrackMatchTarget {
  return {
    id: entry.trackId,
    title: entry.title,
    artist: entry.artist,
    thumbnail: entry.thumbnail,
    youtubeId: entry.youtubeId ?? null,
    spotifyUri: entry.spotifyUri ?? null,
    status: statusOverride ?? entry.status,
  };
}

/** Converts a library SearchResult into a target for `TrackMatchModal` (requires a materialized `trackId`). */
export function matchTargetFromResult(result: SearchResult): TrackMatchTarget | null {
  if (!result.trackId) return null;
  return {
    id: result.trackId,
    title: result.title,
    artist: result.artist,
    album: result.album ?? null,
    durationSec: result.durationSec ?? null,
    thumbnail: result.thumbnail ?? null,
    youtubeId: result.source === 'youtube' ? result.sourceId : null,
    spotifyUri:
      result.spotifyUri ??
      (result.source === 'spotify' && SPOTIFY_ID_RE.test(result.sourceId) ? `spotify:track:${result.sourceId}` : null),
    source: result.source,
    sourceId: result.sourceId,
  };
}

/** Builds a clean default search query from a track's title and artist without duplicating artist names. */
export function buildMatchSearchQuery(track: Pick<TrackMatchTarget, 'title' | 'artist'>): string {
  const display = splitDisplayTrackTitle(track.title, track.artist);
  return [display.artist, display.title].filter(Boolean).join(' ').trim() || track.title.trim();
}

/** Extracts an 11-character YouTube video ID from a raw ID or YouTube URL, or returns null when invalid. */
export function extractYoutubeIdInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (YOUTUBE_ID_RE.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const candidate = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
      return YOUTUBE_ID_RE.test(candidate) ? candidate : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const v = parsed.searchParams.get('v') ?? '';
      if (YOUTUBE_ID_RE.test(v)) return v;
      const parts = parsed.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && YOUTUBE_ID_RE.test(parts[1] ?? '')) {
        return parts[1]!;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** Extracts a canonical `spotify:track:<id>` URI from a URI, URL, or 22-char ID, or returns null when invalid. */
export function extractSpotifyUriInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const uriMatch = SPOTIFY_URI_RE.exec(trimmed);
  if (uriMatch) return `spotify:track:${uriMatch[1]}`;
  if (SPOTIFY_ID_RE.test(trimmed)) return `spotify:track:${trimmed}`;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'open.spotify.com') {
      const parts = parsed.pathname.split('/').filter(Boolean);
      const trackIdx = parts[0]?.startsWith('intl-') ? 1 : 0;
      if (parts[trackIdx] === 'track' && SPOTIFY_ID_RE.test(parts[trackIdx + 1] ?? '')) {
        return `spotify:track:${parts[trackIdx + 1]}`;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** Validates the active tab's selection or direct URL input and builds the `PATCH /api/tracks/:id/links` payload. */
export function buildTrackLinksPatch(input: {
  tab: TrackMatchTab;
  selectedCandidate: SearchResult | null;
  directUrl: string;
  updateSpotifyMetadata: boolean;
}): { ok: true; patch: TrackLinksPatch } | { ok: false; error: string } {
  const direct = input.directUrl.trim();
  if (input.tab === 'youtube') {
    if (direct) {
      const youtubeId = extractYoutubeIdInput(direct);
      if (!youtubeId) {
        return { ok: false, error: 'URL ou ID do YouTube inválido. Cole um link do YouTube ou ID de 11 caracteres.' };
      }
      return { ok: true, patch: { youtubeId } };
    }
    if (input.selectedCandidate) {
      const youtubeId = extractYoutubeIdInput(input.selectedCandidate.sourceId);
      if (!youtubeId) {
        return { ok: false, error: 'Candidato do YouTube sem ID válido.' };
      }
      return { ok: true, patch: { youtubeId } };
    }
    return { ok: false, error: 'Selecione um vídeo nos resultados ou cole uma URL do YouTube.' };
  }

  if (direct) {
    const spotifyUri = extractSpotifyUriInput(direct);
    if (!spotifyUri) {
      return {
        ok: false,
        error: 'URL ou URI do Spotify inválido. Cole um link open.spotify.com/track/... ou spotify:track:...',
      };
    }
    return {
      ok: true,
      patch: { spotifyUri, updateSpotifyMetadata: input.updateSpotifyMetadata },
    };
  }
  if (input.selectedCandidate) {
    const rawCandidate = input.selectedCandidate.spotifyUri ?? input.selectedCandidate.sourceId;
    const spotifyUri = extractSpotifyUriInput(rawCandidate);
    if (!spotifyUri) {
      return { ok: false, error: 'Candidato do Spotify sem URI válida.' };
    }
    return {
      ok: true,
      patch: { spotifyUri, updateSpotifyMetadata: input.updateSpotifyMetadata },
    };
  }
  return { ok: false, error: 'Selecione uma faixa do Spotify ou cole uma URL/URI do Spotify.' };
}
