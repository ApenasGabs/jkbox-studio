import type { TrackMetadataPatch } from '../types.js';
import { fold } from './artistMatch.js';
import { detectExplicitTitleMarker } from './explicit.js';

/** Curated YouTube channels/labels/curators whose name is never the performing artist. */
const NON_ARTIST_CHANNELS = new Set([
  'vevo',
  'lyrical lemonade',
  'kondzilla',
  'canal kondzilla',
  'portal kondzilla',
  'gr6',
  'gr6 explode',
  'gr6 filmes',
  'canal gr6',
  'sua musica',
  'agroplay',
  'som livre',
  'universal music',
  'universal music brasil',
  'sony music',
  'sony music brasil',
  'warner music',
  'warner music brasil',
  'headliner',
  'funk explode',
  'love funk',
  'genius',
  'colors',
  'cifra club',
  'vagalume',
  'trap nation',
  'trap city',
  'proximity',
  'mrsuicidesheep',
  'chill nation',
  '7clouds',
  'the vibe guide',
  'pineapple storm',
  'pineapplestormtv',
  'start music',
  'medellin records',
  'dvd tv',
  'fitdance',
  'worldstarhiphop',
  '88rising',
  'monstercat',
  'spinnin records',
  'cloudkid',
  '30praum',
  'mainstreet',
]);
const LABEL_CHANNEL_SUFFIX_RE =
  /(?:^|\s)(?:records|recordings|entertainment|filmes|produ[cç][oõ]es|produtora|label|music\s+group|gravadora|tv)$/i;

const YT_NOISE_BODY =
  '(?:official(?:\\s+(?:music\\s+)?(?:video|audio|lyric\\s+video|lyrics?|visualizer|hd|4k|uhd))?|oficial(?:\\s+(?:clipe|[aá]udio|v[ií]deo|visualizer|lyric\\s+video))?|(?:clipe|v[ií]deo|video|[aá]udio|lyric)\\s+oficial|(?:official\\s+|oficial\\s+)?visualizer|music\\s+video|lyric\\s+video|lyrics?|letra|com\\s+letra|legendado|tradu[cç][aã]o[^)\\]]*|audio|[aá]udio|videoclipe(?:\\s+oficial)?|clipe\\s+oficial|hd|hq|4k|uhd|1080p|720p|explicit|clean|prod\\.?\\s[^)\\]]*|produced\\s+by\\s[^)\\]]*|dir\\.?\\s[^)\\]]*|directed\\s+by\\s[^)\\]]*|kondzilla|gr6(?:\\s+explode)?|sua\\s+m[uú]sica|ao\\s+vivo\\b[^)\\]]*|live\\b[^)\\]]*|dvd\\b[^)\\]]*)';
const YT_BRACKET_NOISE_RE = new RegExp(`\\s*(?:\\(${YT_NOISE_BODY}\\)|\\[${YT_NOISE_BODY}\\])`, 'gi');
const YT_TRAILING_DASH_NOISE_RE =
  /\s+[-–—]\s+(?:official(?:\s+(?:music\s+)?(?:video|audio|lyric\s+video|lyrics?|visualizer))?|oficial|clipe\s+oficial|v[ií]deo\s+oficial|lyric\s+video|lyrics?|letra|visualizer|ao\s+vivo(?:\s+.*)?|dvd\s+.*|prod\.?\s+.*)\s*$/i;
const YT_DASH_SPLIT_RE = /^(.+?)\s+[-–—]\s+(.+)$/;
const YT_UNSAFE_RIGHT_RE =
  /^(?:part\.?\s*\d+|pt\.?\s*\d+|ao\s+vivo.*|live|remix|ac[uú]stico|acoustic|instrumental|karaok[eê]|playback|vers[aã]o\b.*|remaster(?:ed)?(?:\s+\d{4})?|intro|outro|slowed.*|sped\s+up.*)$/i;

function compact(value: string): string {
  return fold(value).replace(/[^a-z0-9$]/g, '');
}

function sameName(a: string, b: string): boolean {
  const ca = compact(a);
  const cb = compact(b);
  if (ca.length < 2 || cb.length < 2) return false;
  if (ca === cb) return true;
  const shorter = Math.min(ca.length, cb.length);
  return shorter >= 4 && (ca.includes(cb) || cb.includes(ca));
}

/** Removes `- Topic`, `VEVO` and `Oficial`/`Official` decorations from a YouTube channel name. */
export function cleanYoutubeChannel(raw: string): string {
  return raw
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .replace(/\s*[-–—]?\s*(?:Official|Oficial)(?:\s+(?:Channel|Music|Artist))?$/i, '')
    .replace(/\s+Canal\s+Oficial$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when the channel/uploader is a label, curator or clip channel instead of the performing artist. */
export function isNonArtistChannel(raw: string | null | undefined): boolean {
  const trimmed = raw?.trim();
  if (!trimmed) return false;
  if (/^vevo$/i.test(trimmed)) return true;
  const folded = fold(trimmed).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const cleaned = fold(cleanYoutubeChannel(trimmed)).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (NON_ARTIST_CHANNELS.has(folded) || NON_ARTIST_CHANNELS.has(cleaned)) return true;
  return LABEL_CHANNEL_SUFFIX_RE.test(folded);
}

function cleanYoutubeTitle(raw: string): string {
  return raw
    .replace(/\s+\|\s+.*$/, '')
    .replace(YT_BRACKET_NOISE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(YT_TRAILING_DASH_NOISE_RE, '')
    .trim();
}

/** Collapses `Artist - Artist - Title` to `Title` once the artist is known. */
function stripRepeatedArtist(title: string, artist: string): string {
  let current = title;
  for (let i = 0; i < 3; i += 1) {
    const dash = current.match(YT_DASH_SPLIT_RE);
    if (!dash || !sameName(dash[1], artist)) break;
    current = dash[2].trim();
  }
  return current;
}

export interface YoutubeMetadataInput {
  title: string;
  channel?: string | null;
  /** Music metadata from yt-dlp (`artist`/`track`), trusted when present. */
  artist?: string | null;
  track?: string | null;
}

export interface NormalizedYoutubeMetadata {
  title: string;
  artist: string;
  explicit?: boolean;
}

/**
 * Normalizes YouTube `title` + channel into the real performing artist and a clean song title:
 * splits `"Artista - Título"` (or `"Título - Artista"` when the channel names the artist), strips
 * clip suffixes (`Official Video`, `prod.`, `[HD]`, `(letra)`, `| ...`, `Ao Vivo`, `DVD`), collapses
 * duplicated artist prefixes and never uses a label/curator channel (KondZilla, GR6, Lyrical Lemonade) as artist.
 */
export function normalizeYoutubeMetadata(input: YoutubeMetadataInput): NormalizedYoutubeMetadata {
  const rawTitle = (input.track?.trim() || input.title || '').trim();
  const explicit = detectExplicitTitleMarker(rawTitle);
  const explicitField = explicit !== undefined ? { explicit } : {};
  const channelRaw = input.channel?.trim() ?? '';
  const channelIsLabel = isNonArtistChannel(channelRaw);
  const channel = channelIsLabel ? '' : cleanYoutubeChannel(channelRaw);
  const metaArtist = input.artist?.trim() && !isNonArtistChannel(input.artist) ? cleanYoutubeChannel(input.artist) : '';

  let title = cleanYoutubeTitle(rawTitle) || rawTitle;
  if (metaArtist) {
    const dash = title.match(YT_DASH_SPLIT_RE);
    if (dash) {
      const left = cleanYoutubeChannel(dash[1].trim());
      if (sameName(left, metaArtist) && left.length > metaArtist.length) {
        return { artist: left, title: stripRepeatedArtist(dash[2].trim(), left) || dash[2].trim(), ...explicitField };
      }
    }
    const stripped = stripRepeatedArtist(title, metaArtist) || title;
    return { artist: metaArtist, title: stripped, ...explicitField };
  }

  let artist = channel;
  const dash = title.match(YT_DASH_SPLIT_RE);
  if (dash) {
    const left = cleanYoutubeChannel(dash[1].trim());
    const right = dash[2].trim();
    const safe = left.length >= 2 && right.length >= 2 && !/^\d+$/.test(left) && !YT_UNSAFE_RIGHT_RE.test(fold(right));
    if (safe) {
      if (channel && !sameName(left, channel) && sameName(right, channel)) {
        // "Título - Artista" posted by the artist's own channel.
        artist = right;
        title = left;
      } else {
        artist = left;
        title = stripRepeatedArtist(right, left);
      }
    }
  }

  return { artist, title: title || rawTitle, ...explicitField };
}

const TEXT_LIMITS = { title: 200, artist: 200, album: 200, genre: 100, subgenre: 100 } as const;
const ALLOWED = new Set(['title', 'artist', 'album', 'genre', 'subgenre', 'year', 'trackNumber', 'explicit']);

export type MetadataPatchResult = { ok: true; patch: TrackMetadataPatch } | { ok: false; error: string };

/** Validates the Host payload of PATCH /api/tracks/:id/metadata. */
export function parseMetadataPatch(input: unknown): MetadataPatchResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Payload inválido' };
  const raw = input as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((key) => !ALLOWED.has(key));
  if (unknown.length > 0) return { ok: false, error: `Campos não permitidos: ${unknown.join(', ')}` };

  const patch: TrackMetadataPatch = {};
  for (const key of ['title', 'artist', 'album', 'genre', 'subgenre'] as const) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (value === null && (key === 'album' || key === 'genre' || key === 'subgenre')) {
      patch[key] = null;
      continue;
    }
    if (typeof value !== 'string') return { ok: false, error: `${key} deve ser texto` };
    const text = value.trim();
    if (text.length > TEXT_LIMITS[key]) return { ok: false, error: `${key} excede ${TEXT_LIMITS[key]} caracteres` };
    if (key === 'title') {
      if (!text) return { ok: false, error: 'title não pode ser vazio' };
      patch.title = text;
    } else if (key === 'artist') {
      patch.artist = text;
    } else {
      patch[key] = text || null;
    }
  }

  const ints = { year: [1000, 2100], trackNumber: [1, 999] } as const;
  for (const key of ['year', 'trackNumber'] as const) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (value === null) {
      patch[key] = null;
      continue;
    }
    const [min, max] = ints[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      return { ok: false, error: `${key} deve ser um inteiro entre ${min} e ${max}` };
    }
    patch[key] = value;
  }

  if ('explicit' in raw) {
    if (typeof raw.explicit !== 'boolean') {
      return { ok: false, error: 'explicit deve ser booleano' };
    }
    patch.explicit = raw.explicit;
  }

  if (Object.keys(patch).length === 0) return { ok: false, error: 'Nenhum campo para atualizar' };
  return { ok: true, patch };
}
