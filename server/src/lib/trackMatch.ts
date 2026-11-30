import { artistsMatch, buildTokenRegex, fold, normalizeArtistForMatch } from './artistMatch.js';
import { stripTitleBrackets } from './youtubeMatch.js';
import { extractArtistCandidates } from '../services/classifier.js';
import type { SearchResult } from '../types.js';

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
