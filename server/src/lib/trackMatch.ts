import { artistsMatch, buildTokenRegex, fold, normalizeArtistForMatch } from './artistMatch.js';
import { stripTitleBrackets } from './youtubeMatch.js';
import { extractArtistCandidates } from '../services/classifier.js';
import type { PlaybackOutput, SearchResult, TrackSource } from '../types.js';

export interface SpotifyTrackMatcherInput {
  title: string;
  artist?: string | null;
  durationSec?: number | null;
}

export interface SpotifySearchProvider {
  search(query: string, limit?: number): Promise<SearchResult[]>;
}

export interface CleanedSpotifySearchMetadata {
  title: string;
  artist: string;
  artistCandidates: string[];
  extractedArtistFromTitle: boolean;
}

const BRACKETED_FEAT_RE = /(?:\(|\[|\{)\s*(?:feat\.?|ft\.?|featuring)\s+([^)\]}]+)(?:\)|\]|\})/gi;
const BRACKETED_PROD_RE = /(?:\(|\[|\{)\s*(?:prod\.?|produced)\s*(?:by\s+)?([^)\]}]+)(?:\)|\]|\})/gi;
const TRAILING_PROD_RE = /\s+(?:prod\.?|produced)\s*(?:by\s+)?.+$/i;
const TRAILING_FEAT_RE = /\s+(?:feat\.?|ft\.?|featuring)\s+(.+)$/i;
const PIPE_NOISE_RE =
  /\s*\|\s*(?:official|oficial|music\s+video|lyric\s+video|lyrics?|audio|áudio|visualizer|hd|4k|uhd|hq|full\s+album).*$/i;
const TRAILING_DASH_NOISE_RE =
  /\s+[-–—]\s+(?:official(?:\s+(?:music\s+)?(?:video|audio|lyric\s+video|lyrics?|visualizer|hd|4k|uhd|hq))?|oficial(?:\s+(?:clipe|áudio|audio|v[ií]deo|visualizer|lyric\s+video))?|(?:clipe|v[ií]deo|video|áudio|audio|lyric)\\s+oficial|music\s+video|lyric\s+video|lyrics?|audio|áudio|videoclipe(?:\s+oficial)?|clipe\s+oficial|visualizer|hd|4k|uhd|hq|1080p|720p)\s*$/i;
const TRAILING_INLINE_NOISE_RE =
  /\s+(?:official\s+(?:music\s+)?(?:video|audio|lyric\s+video|lyrics?|visualizer)|(?:clipe|v[ií]deo|video|áudio|audio)\s+oficial|videoclipe(?:\s+oficial)?|music\s+video|lyric\s+video|hd|4k|uhd|hq|1080p|720p|explicit|clean|remastered(?:\s+\d{4})?)\s*$/i;
const LEADING_NUMERIC_PREFIX_RE = /^\d{1,3}(?:_\s*|\.\s+)/;
const UNSAFE_SPLIT_RIGHT_RE =
  /^(?:part\.?\s*\d+|pt\.?\s*\d+|ao\s+vivo|live|remix|ac[uú]stico|acoustic|instrumental|karaoke|karaok[eê]|playback|vers[aã]o\b.*|remaster(?:ed)?(?:\s+\d{4})?|intro|outro|official\b.*|oficial\b.*|clipe\b.*|video\b.*|v[ií]deo\b.*|audio\b.*|[áa]udio\b.*|lyrics?\b.*|visualizer\b.*|hd|4k|uhd|hq)$/i;

const GENERIC_CHANNEL_STOPWORDS = new Set([
  'music',
  'records',
  'record',
  'recordings',
  'entertainment',
  'channel',
  'canal',
  'tv',
  'gravadora',
  'produções',
  'producoes',
  'studios',
  'studio',
  'label',
  'media',
  'network',
  'oficial',
  'official',
  'vevo',
  'videos',
  'vídeos',
  'clips',
  'clipes',
  'hits',
  'brasil',
  'brazil',
]);

const SPECIAL_VERSION_MARKERS = [
  'type beat',
  'instrumental',
  'karaoke',
  'nightcore',
  'slowed',
  '8d audio',
  'cover',
  'reaction',
  'tutorial',
] as const;

function normalizeSpaces(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function normCompact(value: string): string {
  return fold(value).replace(/[^a-z0-9]/g, '');
}

function extractBracketedFeats(value: string): string[] {
  if (!value) return [];
  return [...value.matchAll(BRACKETED_FEAT_RE)].map((m) => m[1]?.trim() ?? '').filter(Boolean);
}

function cleanChannelOrArtist(raw: string): string {
  return normalizeSpaces(
    stripTitleBrackets(raw.replace(BRACKETED_FEAT_RE, ' ').replace(BRACKETED_PROD_RE, ' '))
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/\s*VEVO$/i, '')
      .replace(/\s*[-–—]\s*(?:Official|Oficial)(?:\s+(?:Channel|Music|Artist))?$/i, '')
      .replace(/\s+(?:Official|Oficial)(?:\s+(?:Channel|Music|Artist))?$/i, '')
      .replace(/\s+Canal\s+Oficial$/i, ''),
  );
}

function stripTrailingTitleNoise(raw: string): string {
  let current = normalizeSpaces(raw);
  let prev = '';
  while (current && current !== prev) {
    prev = current;
    current = normalizeSpaces(
      current
        .replace(PIPE_NOISE_RE, '')
        .replace(TRAILING_DASH_NOISE_RE, '')
        .replace(TRAILING_PROD_RE, '')
        .replace(TRAILING_FEAT_RE, '')
        .replace(TRAILING_INLINE_NOISE_RE, ''),
    );
  }
  return current;
}

function isSafeArtistTitleSplit(left: string, right: string): boolean {
  if (left.length < 2 || right.length < 1) return false;
  if (/^\d+$/.test(left)) return false;
  if (UNSAFE_SPLIT_RIGHT_RE.test(fold(right))) return false;
  return true;
}

/**
 * Normalizes a track's title and artist for Spotify matching:
 * - extracts bracketed/inline `feat./ft.` before stripping brackets (`stripTitleBrackets`)
 * - removes `prod.`, `Official Video/Audio/Lyric`, `HQ/HD/4K`, and pipe/dash suffixes
 * - strips `"Artista - "` prefix or extracts the real artist from `"Artista - Música"` when the YouTube channel is a label/uploader (e.g. `NettwerkMusic`).
 */
export function cleanTrackForSpotifySearch(rawTitle: string, rawArtist?: string | null): CleanedSpotifySearchMetadata {
  const safeRawArtist = rawArtist ?? '';
  const bracketedFeats = [...extractBracketedFeats(safeRawArtist), ...extractBracketedFeats(rawTitle)];

  const preDashCleared = normalizeSpaces(
    stripTitleBrackets(rawTitle.replace(BRACKETED_FEAT_RE, ' ').replace(BRACKETED_PROD_RE, ' '))
      .replace(PIPE_NOISE_RE, '')
      .replace(TRAILING_DASH_NOISE_RE, ''),
  )
    .replace(LEADING_NUMERIC_PREFIX_RE, '')
    .trim();

  const initialArtist = cleanChannelOrArtist(safeRawArtist);
  let primaryArtist = initialArtist;
  let titlePart = preDashCleared;
  let extractedArtistFromTitle = false;
  const inlineFeats: string[] = [];

  const artistFeatMatch = initialArtist.match(TRAILING_FEAT_RE);
  if (artistFeatMatch?.[1]) {
    inlineFeats.push(artistFeatMatch[1].trim());
  }

  const dash = preDashCleared.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash) {
    const leftRaw = dash[1]!.trim();
    const rightRaw = dash[2]!.trim().replace(LEADING_NUMERIC_PREFIX_RE, '').trim();
    const leftFeatMatch = leftRaw.match(TRAILING_FEAT_RE);
    if (leftFeatMatch?.[1]) {
      inlineFeats.push(leftFeatMatch[1].trim());
    }
    const rightFeatMatch = rightRaw.match(TRAILING_FEAT_RE);
    if (rightFeatMatch?.[1]) {
      inlineFeats.push(rightFeatMatch[1].trim());
    }
    const leftArtist = cleanChannelOrArtist(leftRaw).replace(TRAILING_FEAT_RE, '').replace(TRAILING_PROD_RE, '').trim();
    const rightTitle = stripTrailingTitleNoise(rightRaw);

    if (isSafeArtistTitleSplit(leftArtist, rightTitle)) {
      const compactLeft = normCompact(leftArtist);
      const compactInitial = normCompact(initialArtist.replace(TRAILING_FEAT_RE, ''));
      const sameArtist =
        compactLeft.length >= 2 &&
        compactInitial.length >= 2 &&
        (compactLeft === compactInitial || compactLeft.includes(compactInitial) || compactInitial.includes(compactLeft));

      primaryArtist = leftArtist;
      titlePart = rightTitle;
      extractedArtistFromTitle = !sameArtist;
    }
  } else {
    const titleFeatMatch = titlePart.match(TRAILING_FEAT_RE);
    if (titleFeatMatch?.[1]) {
      inlineFeats.push(titleFeatMatch[1].trim());
    }
  }

  let cleanedTitle = stripTrailingTitleNoise(titlePart);
  if (!cleanedTitle) {
    cleanedTitle = stripTrailingTitleNoise(stripTitleBrackets(rawTitle)) || normalizeSpaces(rawTitle);
  }

  const candidates = extractArtistCandidates(primaryArtist, '', [...bracketedFeats, ...inlineFeats]);

  // If the title had an embedded artist and the channel differs (e.g. label or secondary artist),
  // keep the channel as a secondary fallback candidate only if it doesn't look like a generic label/channel.
  if (extractedArtistFromTitle && initialArtist) {
    const foldedChannel = fold(initialArtist);
    const channelWords = foldedChannel.split(/[^a-z0-9]+/).filter(Boolean);
    const looksLikeLabel =
      channelWords.some((w) => GENERIC_CHANNEL_STOPWORDS.has(w)) ||
      /(?:music|records|entertainment|vevo|official|oficial|channel|canal|tv|hits|clips|videos)$/i.test(
        normCompact(initialArtist),
      );
    if (!looksLikeLabel) {
      for (const extra of extractArtistCandidates(initialArtist)) {
        if (!candidates.some((c) => normalizeArtistForMatch(c) === normalizeArtistForMatch(extra))) {
          candidates.push(extra);
        }
      }
    }
  }

  return {
    title: cleanedTitle,
    artist: candidates[0] ?? primaryArtist,
    artistCandidates: candidates,
    extractedArtistFromTitle,
  };
}

function normalizeTitleForComparison(value: string): string {
  const stripped = stripTrailingTitleNoise(
    stripTitleBrackets(value.replace(BRACKETED_FEAT_RE, ' ').replace(BRACKETED_PROD_RE, ' ')),
  );
  return fold(stripped || value)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTitleCompact(value: string): string {
  return normalizeTitleForComparison(value).replace(/\s+/g, '');
}

function titleTokens(normTitle: string): string[] {
  return normTitle
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 || /^\d+$/.test(t));
}

function hasSpecialVersionMismatch(rawTargetTitle: string, rawCandidateTitle: string): boolean {
  const targetFolded = fold(rawTargetTitle);
  const candidateFolded = fold(rawCandidateTitle);
  for (const marker of SPECIAL_VERSION_MARKERS) {
    const regex = buildTokenRegex(marker);
    if (regex.test(targetFolded) !== regex.test(candidateFolded)) {
      return true;
    }
  }
  return false;
}

/**
 * Computes title similarity in `[0, 1]` between the cleaned target title and a Spotify track title.
 * Handles acronyms with dots (`M.A.D.` vs `M.A.D` vs `MAD`) while rejecting unrelated short words.
 */
export function computeTitleSimilarity(targetTitle: string, candidateTitle: string): number {
  const normTarget = normalizeTitleForComparison(targetTitle);
  const normCand = normalizeTitleForComparison(candidateTitle);
  if (!normTarget || !normCand) return 0;

  if (normTarget === normCand) return 1;

  const compactTarget = normTarget.replace(/\s+/g, '');
  const compactCand = normCand.replace(/\s+/g, '');
  if (compactTarget.length >= 2 && compactTarget === compactCand) {
    return 1;
  }

  const targetToks = titleTokens(normTarget);
  const candToks = titleTokens(normCand);

  // Acronym fallback: e.g. "m a d" -> ["m","a","d"] where individual tokens are length 1
  if (targetToks.length === 0 || candToks.length === 0) {
    return compactTarget === compactCand ? 1 : 0;
  }

  // Whole-phrase boundary inclusion (e.g. "Evidências" vs "Evidências - Ao Vivo")
  if (compactTarget.length >= 4 && compactCand.length >= 4) {
    if (buildTokenRegex(normTarget).test(normCand) || buildTokenRegex(normCand).test(normTarget)) {
      const shorter = Math.min(targetToks.length, candToks.length);
      const longer = Math.max(targetToks.length, candToks.length);
      return Math.max(0.75, shorter / longer);
    }
  }

  const candSet = new Set(candToks);
  const targetSet = new Set(targetToks);
  let matchedTarget = 0;
  for (const tok of targetSet) {
    if (candSet.has(tok)) matchedTarget += 1;
  }

  if (matchedTarget === 0) return 0;

  const recall = matchedTarget / targetSet.size;
  const precision = matchedTarget / candSet.size;
  return (2 * recall * precision) / (recall + precision);
}

/**
 * Validates whether a Spotify track duration is compatible with the expected track duration:
 * - `±10s` for standard tracks (`<= 360s`), or `±15%` when `> 6 min` (`> 360s`).
 * - If either duration is missing/unknown (`null`/`undefined`/`<= 0`), duration does not reject the match.
 */
export function isSpotifyDurationCompatible(
  candidateSec: number | null | undefined,
  targetSec: number | null | undefined,
): boolean {
  if (typeof targetSec !== 'number' || !Number.isFinite(targetSec) || targetSec <= 0) {
    return true;
  }
  if (typeof candidateSec !== 'number' || !Number.isFinite(candidateSec) || candidateSec <= 0) {
    return true;
  }
  const toleranceSec = targetSec > 360 ? targetSec * 0.15 : 10;
  return Math.abs(candidateSec - targetSec) <= toleranceSec;
}

const MIN_TITLE_SIMILARITY = 0.65;

/**
 * Evaluates a single Spotify candidate against a target track.
 * Returns a positive score when valid (`artistsMatch` + title similarity >= threshold + compatible duration),
 * or `null` when rejected.
 */
export function scoreSpotifyCandidate(
  track: SpotifyTrackMatcherInput,
  candidate: SearchResult,
  cleaned = cleanTrackForSpotifySearch(track.title, track.artist),
): number | null {
  if (!candidate.spotifyUri || !candidate.title?.trim()) return null;

  if (hasSpecialVersionMismatch(track.title, candidate.title)) {
    return null;
  }

  if (!isSpotifyDurationCompatible(candidate.durationSec, track.durationSec)) {
    return null;
  }

  if (cleaned.artistCandidates.length === 0) {
    return null;
  }

  const candidateArtists = [
    candidate.artist,
    ...extractArtistCandidates(candidate.artist),
  ].filter(Boolean);

  const artistMatched = candidateArtists.some((candArtist) =>
    artistsMatch(cleaned.artistCandidates, candArtist),
  );
  if (!artistMatched) {
    return null;
  }

  // Also prevent matching when the candidate title IS the artist name and the real song title is missing
  // (e.g. track "Hadouken - M.A.D. HQ" vs Spotify track "Hadouken" by "Rick Prado").
  const titleSim = computeTitleSimilarity(cleaned.title, candidate.title);
  if (titleSim < MIN_TITLE_SIMILARITY) {
    return null;
  }

  const primaryArtistMatched =
    cleaned.artistCandidates.length > 0 &&
    candidateArtists.some((candArtist) => artistsMatch([cleaned.artistCandidates[0]!], candArtist));

  let score = titleSim * 100;
  if (primaryArtistMatched) score += 25;
  if (normalizeTitleCompact(cleaned.title) === normalizeTitleCompact(candidate.title)) {
    score += 15;
  }

  if (
    typeof track.durationSec === 'number' &&
    track.durationSec > 0 &&
    typeof candidate.durationSec === 'number' &&
    candidate.durationSec > 0
  ) {
    score -= Math.abs(candidate.durationSec - track.durationSec);
  }

  return score;
}

/**
 * Finds a validated Spotify match for a track:
 * 1. Cleans title (`stripTitleBrackets`, `"Artista - "`, `prod.`, `ft./feat.`, `Official Video/Audio/Lyric`)
 *    and extracts artist from title when the YouTube channel is not the artist.
 * 2. Queries `track:"…" artist:"…"` (top 5) and then free search `"title artist"` (top 5).
 * 3. Accepts a candidate only when `artistsMatch`, title similarity >= threshold, and duration is within
 *    `±10s` (or `±15%` when `> 6 min`).
 * 4. Returns `null` when no candidate passes validation.
 */
export async function findSpotifyMatch(
  track: SpotifyTrackMatcherInput,
  spotify: SpotifySearchProvider,
): Promise<SearchResult | null> {
  const cleaned = cleanTrackForSpotifySearch(track.title, track.artist);
  if (!cleaned.title || cleaned.artistCandidates.length === 0) {
    return null;
  }

  const primaryArtist = cleaned.artistCandidates[0]!;
  const queries: string[] = [];
  const pushQuery = (q: string) => {
    const trimmed = q.trim();
    if (trimmed && !queries.includes(trimmed)) {
      queries.push(trimmed);
    }
  };

  pushQuery(`track:"${cleaned.title.replace(/"/g, '')}" artist:"${primaryArtist.replace(/"/g, '')}"`);
  pushQuery(`${cleaned.title} ${primaryArtist}`);

  let bestCandidate: SearchResult | null = null;
  let bestScore = -Infinity;
  const seenUris = new Set<string>();

  for (const query of queries) {
    const results = await spotify.search(query, 5);
    for (const candidate of results) {
      const key = candidate.spotifyUri || `${candidate.source}:${candidate.sourceId}`;
      if (seenUris.has(key)) continue;
      seenUris.add(key);

      const score = scoreSpotifyCandidate(track, candidate, cleaned);
      if (score !== null && score > bestScore) {
        bestCandidate = candidate;
        bestScore = score;
      }
    }
    // If the strict field-filtered query found a high-confidence exact title + primary artist match, return early
    if (bestCandidate !== null && bestScore >= 130) {
      return bestCandidate;
    }
  }

  return bestCandidate;
}

// ---------------------------------------------------------------------------
// Unified search: Spotify relevance filter, song grouping & ranking (#95)
// ---------------------------------------------------------------------------

const SEARCH_STOPWORDS = new Set([
  'de',
  'do',
  'da',
  'dos',
  'das',
  'em',
  'no',
  'na',
  'nos',
  'nas',
  'e',
  'a',
  'o',
  'as',
  'os',
  'um',
  'uma',
  'of',
  'in',
  'on',
  'at',
  'to',
  'by',
  'the',
  'and',
  'or',
  'for',
  'with',
]);

const CANONICAL_SOURCE_ORDER: readonly TrackSource[] = ['local', 'spotify', 'youtube', 'deezer'];

const GROUP_TRAILING_DASH_VERSION_RE =
  /\s+[-–—]\s+(?:ao\s+vivo(?:\s+(?:em|no|na)\s+.+)?|live(?:\s+(?:at|in|from|@)\s+.+)?|ac[uú]stico|acoustic|unplugged|remaster(?:ed)?(?:\s+\d{4})?|\d{4}\s+remaster(?:ed)?|radio\s+edit|single\s+version|album\s+version|deluxe(?:\s+edition)?|explicit|clean|bonus\s+track|clipe(?:\s+oficial)?|official(?:\s+(?:music\s+)?(?:video|audio))?|oficial|letra|lyrics?)\s*$/i;

const GROUP_TRAILING_BARE_VERSION_RE =
  /\s+(?:ao\s+vivo|live|ac[uú]stico|acoustic|unplugged|remaster(?:ed)?(?:\s+\d{4})?|letra|lyrics?|legendado|tradu[cç][aã]o|oficial|official|clipe|hd|4k|hq)\s*$/i;

const LONG_MIX_RE = /\b(?:\d+\s*(?:hora|horas|hour|hours|h)|1h|10h|non[\s-]*stop|loop)\b/i;
const COMPILATION_RE =
  /\b(?:compila[cç][aã]o|compilation|full\s+album|[aá]lbum\s+completo|as\s+melhores|melhores\s+(?:de|da|do|m[uú]sicas)|top\s+\d+|colet[aâ]nea|pot[\s-]*pourri|medley|sucessos|playlist)\b/i;
const KARAOKE_RE = /\b(?:karaok[eê]|playback)\b/i;
const INSTRUMENTAL_RE = /\b(?:instrumental|type\s+beat)\b/i;
const COVER_RE = /\b(?:cover|par[oó]dia|parody|tribute|tributo)\b/i;
const REMIX_RE = /\b(?:remix|bootleg|mashup)\b/i;
const ALTERED_RE = /\b(?:nightcore|slowed|reverb|sped\s*up|8d\s*audio|reaction|react|tutorial|cifra|aula)\b/i;
const LYRICS_TAG_RE = /\b(?:letra|lyrics?|lyric\s+video|legendado|tradu[cç][aã]o)\b/i;
const LIVE_TAG_RE = /\b(?:ao\s+vivo|live|ac[uú]stico|acoustic|unplugged)\b/i;
const OFFICIAL_CHANNEL_RE = /(?:-\s*topic|vevo|official|oficial)$/i;
const OFFICIAL_TITLE_RE =
  /\b(?:official\s+(?:music\s+)?(?:video|audio)|clipe\s+oficial|videoclipe(?:\s+oficial)?|v[ií]deo\s+oficial|[áa]udio\s+oficial)\b/i;

type VersionBucket = '' | 'karaoke' | 'instrumental' | 'cover' | 'remix' | 'compilation' | 'altered';

function extractSearchTokens(value: string): string[] {
  const words = fold(value)
    .replace(/['’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const significant = words.filter((t) => t.length >= 2 || /^\d+$/.test(t));
  return significant.length > 0 ? significant : words;
}

function boundedEditDistanceOne(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (a === b) return true;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else {
      edits += 1;
      if (edits > 1) return false;
      if (la > lb) i += 1;
      else if (lb > la) j += 1;
      else {
        i += 1;
        j += 1;
      }
    }
  }
  if (i < la || j < lb) edits += 1;
  return edits <= 1;
}

function searchTokenMatches(qt: string, ct: string): boolean {
  if (qt === ct) return true;
  if (qt.length >= 4 && ct.startsWith(qt)) return true;
  if (ct.length >= 4 && qt.startsWith(ct)) return true;
  if (qt.length >= 5 && ct.length >= 5 && boundedEditDistanceOne(qt, ct)) return true;
  return false;
}

function countMatchedTokens(queryTokens: readonly string[], candidateTokens: readonly string[]): number {
  let matched = 0;
  for (const qt of queryTokens) {
    if (candidateTokens.some((ct) => searchTokenMatches(qt, ct))) {
      matched += 1;
    }
  }
  return matched;
}

/**
 * Returns false for Spotify results that have no meaningful lexical overlap with the user query
 * (e.g. gibberish queries like `asdkjhqwe` or unrelated fallback tracks returned by Spotify).
 */
export function isSpotifyResultRelevant(result: SearchResult, query: string): boolean {
  const queryTokens = extractSearchTokens(query);
  if (queryTokens.length === 0) return true;

  const titleTokens = extractSearchTokens(result.title);
  const artistTokens = extractSearchTokens(result.artist);
  const candidateTokens = [...titleTokens, ...artistTokens];
  if (candidateTokens.length === 0) return false;

  const compactQuery = normCompact(query);
  const compactTitle = normCompact(result.title);
  const compactArtist = normCompact(result.artist);
  if (compactQuery.length >= 3 && (compactTitle.includes(compactQuery) || compactArtist.includes(compactQuery))) {
    return true;
  }

  if (queryTokens.length === 1) {
    return countMatchedTokens(queryTokens, candidateTokens) === 1;
  }

  const nonStop = queryTokens.filter((t) => !SEARCH_STOPWORDS.has(t));
  const effectiveTokens = nonStop.length > 0 ? nonStop : queryTokens;
  const matchedEffective = countMatchedTokens(effectiveTokens, candidateTokens);
  return matchedEffective >= Math.ceil(effectiveTokens.length * 0.5);
}

function detectVersionBucket(rawTitle: string, rawArtist: string): VersionBucket {
  const foldedTitle = fold(rawTitle);
  const foldedCombined = fold(`${rawTitle} ${rawArtist}`);
  if (KARAOKE_RE.test(foldedCombined)) return 'karaoke';
  if (INSTRUMENTAL_RE.test(foldedTitle)) return 'instrumental';
  if (COVER_RE.test(foldedTitle)) return 'cover';
  if (REMIX_RE.test(foldedTitle)) return 'remix';
  if (LONG_MIX_RE.test(foldedTitle) || COMPILATION_RE.test(foldedTitle)) return 'compilation';
  if (ALTERED_RE.test(foldedTitle)) return 'altered';
  return '';
}

function normalizeSongTitleKey(rawTitle: string): string {
  let current = normalizeSpaces(
    stripTitleBrackets(rawTitle.replace(BRACKETED_FEAT_RE, ' ').replace(BRACKETED_PROD_RE, ' '))
      .replace(PIPE_NOISE_RE, ''),
  );
  let prev = '';
  while (current && current !== prev) {
    prev = current;
    current = normalizeSpaces(
      stripTrailingTitleNoise(current)
        .replace(GROUP_TRAILING_DASH_VERSION_RE, '')
        .replace(GROUP_TRAILING_BARE_VERSION_RE, ''),
    );
  }
  return fold(current || rawTitle)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeSongArtistKey(rawArtist: string): string {
  const primary = extractArtistCandidates(rawArtist)[0] ?? rawArtist;
  return fold(primary)
    .replace(/\s+(?:&|e|and|y)\s+/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface SongGroupingInfo {
  primaryKey: string;
  swappedKey: string | null;
  thirdPartyDashSplit: boolean;
}

function extractSongGroupingInfo(result: SearchResult): SongGroupingInfo {
  const version = detectVersionBucket(result.title, result.artist);
  const cleaned = cleanTrackForSpotifySearch(result.title, result.artist);
  let titleStr = cleaned.title;
  let artistStr = cleaned.artist;
  let swappedKey: string | null = null;
  let thirdPartyDashSplit = false;

  if (result.source === 'youtube' && !result.cached) {
    const preDashCleared = normalizeSpaces(
      stripTitleBrackets(result.title.replace(BRACKETED_FEAT_RE, ' ').replace(BRACKETED_PROD_RE, ' '))
        .replace(PIPE_NOISE_RE, '')
        .replace(TRAILING_DASH_NOISE_RE, ''),
    )
      .replace(LEADING_NUMERIC_PREFIX_RE, '')
      .trim();
    const dash = preDashCleared.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (dash) {
      const leftArtist = cleanChannelOrArtist(dash[1]!)
        .replace(TRAILING_FEAT_RE, '')
        .replace(TRAILING_PROD_RE, '')
        .trim();
      const rightTitle = stripTrailingTitleNoise(dash[2]!.trim().replace(LEADING_NUMERIC_PREFIX_RE, '').trim());
      const initialArtist = cleanChannelOrArtist(result.artist ?? '');
      if (isSafeArtistTitleSplit(leftArtist, rightTitle)) {
        const rightMatchesChannel = initialArtist.length >= 2 && artistsMatch([initialArtist], rightTitle);
        const leftMatchesChannel = initialArtist.length >= 2 && artistsMatch([initialArtist], leftArtist);
        if (rightMatchesChannel && !leftMatchesChannel) {
          // Title was formatted as "Song - Artist" on the artist's own channel.
          artistStr = rightTitle;
          titleStr = leftArtist;
        } else if (!leftMatchesChannel) {
          thirdPartyDashSplit = true;
          const swappedArtistKey = normalizeSongArtistKey(rightTitle);
          const swappedTitleKey = normalizeSongTitleKey(leftArtist);
          if (swappedArtistKey && swappedTitleKey) {
            swappedKey = `${swappedArtistKey}::${swappedTitleKey}::${version}`;
          }
        }
      }
    }
  }

  const artistKey = normalizeSongArtistKey(artistStr);
  const titleKey = normalizeSongTitleKey(titleStr);
  const primaryKey = titleKey
    ? `${artistKey}::${titleKey}::${version}`
    : `${result.source}:${result.sourceId}`;

  return {
    primaryKey,
    swappedKey: swappedKey !== primaryKey ? swappedKey : null,
    thirdPartyDashSplit,
  };
}

/**
 * Normalized grouping key (`artist::title[::version]`) used to collapse duplicate results across sources.
 */
export function normalizeSearchGroupKey(result: SearchResult): string {
  return extractSongGroupingInfo(result).primaryKey;
}

function queryRequestsTerm(queryFolded: string, pattern: RegExp): boolean {
  return pattern.test(queryFolded);
}

function scoreCandidateInGroup(result: SearchResult, queryFolded: string): number {
  let score = 0;
  if (result.cached || result.source === 'local') score += 200;
  if (result.source === 'spotify') score += 120;

  const titleFolded = fold(result.title);
  const artistFolded = fold(result.artist);

  if (OFFICIAL_CHANNEL_RE.test(artistFolded)) score += 40;
  if (OFFICIAL_TITLE_RE.test(titleFolded)) score += 35;

  if (typeof result.durationSec === 'number' && result.durationSec >= 90 && result.durationSec <= 390) {
    score += 20;
  }

  if (LYRICS_TAG_RE.test(titleFolded) && !queryRequestsTerm(queryFolded, LYRICS_TAG_RE)) score -= 160;
  if (LIVE_TAG_RE.test(titleFolded) && !queryRequestsTerm(queryFolded, LIVE_TAG_RE)) {
    score -= 35;
    if (typeof result.durationSec === 'number' && result.durationSec > 390) score -= 45;
  }
  if (typeof result.durationSec === 'number' && result.durationSec > 900 && !queryRequestsTerm(queryFolded, LONG_MIX_RE)) {
    score -= 300;
  }
  if (
    (KARAOKE_RE.test(titleFolded) && !queryRequestsTerm(queryFolded, KARAOKE_RE)) ||
    (COVER_RE.test(titleFolded) && !queryRequestsTerm(queryFolded, COVER_RE)) ||
    (COMPILATION_RE.test(titleFolded) && !queryRequestsTerm(queryFolded, COMPILATION_RE))
  ) {
    score -= 250;
  }

  return score;
}

function pickBestMember(members: readonly SearchResult[], queryFolded: string): SearchResult | null {
  let best: SearchResult | null = null;
  let bestScore = -Infinity;
  for (const member of members) {
    const score = scoreCandidateInGroup(member, queryFolded);
    if (best === null || score > bestScore) {
      best = member;
      bestScore = score;
    }
  }
  return best;
}

function buildGroupedCard(
  members: readonly SearchResult[],
  queryFolded: string,
  activeOutput: PlaybackOutput['type'],
): SearchResult {
  const sourceSet = new Set<TrackSource>();
  for (const m of members) {
    sourceSet.add(m.source);
    if (m.cached || m.source === 'local') sourceSet.add('local');
    if (m.spotifyUri) sourceSet.add('spotify');
  }
  const availableSources = CANONICAL_SOURCE_ORDER.filter((s) => sourceSet.has(s));

  const bestCached = pickBestMember(
    members.filter((m) => m.cached || m.source === 'local'),
    queryFolded,
  );
  const bestSpotify = pickBestMember(
    members.filter((m) => m.source === 'spotify'),
    queryFolded,
  );
  const bestYoutube = pickBestMember(
    members.filter((m) => m.source === 'youtube'),
    queryFolded,
  );
  const bestAny = pickBestMember(members, queryFolded)!;

  let primary: SearchResult;
  if (activeOutput === 'spotify') {
    const cachedWithSpotify =
      bestCached && (bestCached.source === 'spotify' || Boolean(bestCached.spotifyUri)) ? bestCached : null;
    primary = cachedWithSpotify ?? bestSpotify ?? bestCached ?? bestYoutube ?? bestAny;
  } else {
    if (bestCached) {
      primary = bestCached;
    } else if (bestYoutube) {
      const youtubeDurationMismatch =
        bestSpotify &&
        typeof bestSpotify.durationSec === 'number' &&
        typeof bestYoutube.durationSec === 'number' &&
        bestYoutube.durationSec > 390 &&
        !isSpotifyDurationCompatible(bestYoutube.durationSec, bestSpotify.durationSec);
      primary = youtubeDurationMismatch ? bestSpotify : bestYoutube;
    } else {
      primary = bestSpotify ?? bestAny;
    }
  }

  const card: SearchResult = {
    ...primary,
    availableSources,
  };

  if (bestSpotify && primary !== bestCached) {
    card.title = bestSpotify.title;
    card.artist = bestSpotify.artist;
    card.album = bestSpotify.album ?? primary.album ?? null;
    card.thumbnail = bestSpotify.thumbnail ?? primary.thumbnail ?? null;
    if (card.durationSec == null && bestSpotify.durationSec != null) {
      card.durationSec = bestSpotify.durationSec;
    }
  } else if (bestCached && primary === bestCached && bestSpotify) {
    card.album = card.album ?? bestSpotify.album ?? null;
    card.thumbnail = card.thumbnail ?? bestSpotify.thumbnail ?? null;
  }

  if (bestCached && primary !== bestCached) {
    const durationCompatible = isSpotifyDurationCompatible(bestCached.durationSec, primary.durationSec);
    if (durationCompatible) {
      if (bestCached.trackId && !card.trackId) card.trackId = bestCached.trackId;
      if (bestCached.cached) card.cached = true;
      card.genre = card.genre ?? bestCached.genre ?? null;
      card.subgenre = card.subgenre ?? bestCached.subgenre ?? null;
      card.year = card.year ?? bestCached.year ?? null;
      card.trackNumber = card.trackNumber ?? bestCached.trackNumber ?? null;
    }
  }

  if (!card.spotifyUri && bestSpotify?.spotifyUri) {
    if (card.source === 'spotify' || isSpotifyDurationCompatible(card.durationSec, bestSpotify.durationSec)) {
      card.spotifyUri = bestSpotify.spotifyUri;
    }
  }

  return card;
}

function scoreSearchGroup(card: SearchResult, members: readonly SearchResult[], query: string): number {
  const queryFolded = fold(query);
  const queryTokens = extractSearchTokens(query);
  const normQuery = queryTokens.join(' ');
  const compactQuery = normCompact(query);

  const normTitle = normalizeSongTitleKey(card.title);
  const normArtist = normalizeSongArtistKey(card.artist);
  const titleTokens = extractSearchTokens(normTitle);
  const artistTokens = extractSearchTokens(normArtist);
  const combinedTokens = [...titleTokens, ...artistTokens];

  let score = 0;

  // 1. Exact & token relevance against title and artist
  if (normQuery) {
    if (normTitle === normQuery) {
      score += 400;
    } else if (
      `${normArtist} ${normTitle}`.trim() === normQuery ||
      `${normTitle} ${normArtist}`.trim() === normQuery
    ) {
      score += 420;
    } else if (normArtist === normQuery) {
      score += 260;
    } else if (normQuery.length >= 4 && buildTokenRegex(normQuery).test(normTitle)) {
      score += 200;
    }
  }

  const titleMatched = queryTokens.length > 0 ? countMatchedTokens(queryTokens, titleTokens) : 0;
  const combinedMatched = queryTokens.length > 0 ? countMatchedTokens(queryTokens, combinedTokens) : 0;
  const compactMatch =
    compactQuery.length >= 3 && (normCompact(card.title).includes(compactQuery) || normCompact(card.artist).includes(compactQuery));

  if (queryTokens.length > 0) {
    score += Math.round((titleMatched / queryTokens.length) * 160);
    score += Math.round((combinedMatched / queryTokens.length) * 120);
  }

  // 2. Acervo local priority when relevant to title/artist (prevents album-only hits from outranking exact songs)
  const hasAcervo = Boolean(card.cached || card.availableSources?.includes('local'));
  if (hasAcervo) {
    score += combinedMatched > 0 || compactMatch ? 300 : 20;
  }

  // 3. Multi-source & official/canonical quality signals
  const hasSpotify = Boolean(card.availableSources?.includes('spotify') || card.source === 'spotify');
  const hasYoutube = Boolean(card.availableSources?.includes('youtube') || card.source === 'youtube');
  if (hasSpotify && hasYoutube) score += 45;
  else if (hasSpotify) score += 25;

  const anyOfficial = members.some(
    (m) => OFFICIAL_CHANNEL_RE.test(fold(m.artist)) || OFFICIAL_TITLE_RE.test(fold(m.title)),
  );
  if (anyOfficial) score += 30;

  // 4. Demote low-priority derivatives unless explicitly requested in the query
  const cardTitleFolded = fold(card.title);
  const cardDuration = card.durationSec ?? 0;

  if ((LONG_MIX_RE.test(cardTitleFolded) || cardDuration > 900) && !queryRequestsTerm(queryFolded, LONG_MIX_RE)) {
    score -= 450;
  }
  if (COMPILATION_RE.test(cardTitleFolded) && !queryRequestsTerm(queryFolded, COMPILATION_RE)) {
    score -= 400;
  }
  if (KARAOKE_RE.test(fold(`${card.title} ${card.artist}`)) && !queryRequestsTerm(queryFolded, KARAOKE_RE)) {
    score -= 320;
  }
  if (
    (COVER_RE.test(cardTitleFolded) || INSTRUMENTAL_RE.test(cardTitleFolded)) &&
    !queryRequestsTerm(queryFolded, COVER_RE) &&
    !queryRequestsTerm(queryFolded, INSTRUMENTAL_RE)
  ) {
    score -= 300;
  }
  if (ALTERED_RE.test(cardTitleFolded) && !queryRequestsTerm(queryFolded, ALTERED_RE)) {
    score -= 280;
  }
  if (!hasSpotify && LYRICS_TAG_RE.test(cardTitleFolded) && !queryRequestsTerm(queryFolded, LYRICS_TAG_RE)) {
    score -= 220;
  }
  if (REMIX_RE.test(cardTitleFolded) && !queryRequestsTerm(queryFolded, REMIX_RE)) {
    score -= 100;
  }
  if (!hasSpotify && LIVE_TAG_RE.test(cardTitleFolded) && !queryRequestsTerm(queryFolded, LIVE_TAG_RE)) {
    score -= 40;
  }

  return score;
}

export interface GroupAndRankOptions {
  activeOutput?: PlaybackOutput['type'];
}

/**
 * Groups search results by normalized song (`artist + title`), picks the best source per card for
 * `activeOutput`, attaches `availableSources` badges, and ranks by:
 * Acervo > exact title/artist match > official > non-official, demoting lyrics/cover/karaoke/1h/compilations.
 */
export function groupAndRankSearchResults(
  results: readonly SearchResult[],
  query: string,
  options: GroupAndRankOptions = {},
): SearchResult[] {
  if (results.length === 0) return [];
  const activeOutput = options.activeOutput ?? 'local';
  const queryFolded = fold(query);

  interface GroupBucket {
    key: string;
    firstIndex: number;
    members: SearchResult[];
  }

  const groupsByKey = new Map<string, GroupBucket>();
  const orderedGroups: GroupBucket[] = [];

  const indexed = results.map((result, index) => ({
    result,
    index,
    info: extractSongGroupingInfo(result),
  }));

  const addItem = (item: (typeof indexed)[number]) => {
    const existing =
      groupsByKey.get(item.info.primaryKey) ??
      (item.info.swappedKey ? groupsByKey.get(item.info.swappedKey) : undefined);
    if (existing) {
      existing.members.push(item.result);
      return;
    }
    const bucket: GroupBucket = {
      key: item.info.primaryKey,
      firstIndex: item.index,
      members: [item.result],
    };
    groupsByKey.set(item.info.primaryKey, bucket);
    orderedGroups.push(bucket);
  };

  // Pass 1: authoritative metadata first (Acervo, Spotify, and channel-matched YouTube uploads)
  // so third-party "Title - Artist" YouTube uploads can merge into the canonical group in Pass 2.
  for (const item of indexed) {
    if (!item.info.thirdPartyDashSplit) addItem(item);
  }
  for (const item of indexed) {
    if (item.info.thirdPartyDashSplit) addItem(item);
  }

  const scored = orderedGroups.map((group) => {
    const card = buildGroupedCard(group.members, queryFolded, activeOutput);
    const score = scoreSearchGroup(card, group.members, query);
    return { card, score, firstIndex: group.firstIndex };
  });

  scored.sort((a, b) => b.score - a.score || a.firstIndex - b.firstIndex);
  return scored.map((entry) => entry.card);
}
