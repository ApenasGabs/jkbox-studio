import { AUTO_DJ_REQUESTER_ID, isGospelGenre } from './autoDj.js';

export const SMART_SHUFFLE_REQUESTER_ID = 'smart-shuffle';
export const SMART_SHUFFLE_REQUESTER_NAME = '✨ Mistura IA';

/** Interleave ~1 AI recommendation for every 2 human/voted songs. */
export const SMART_SHUFFLE_INTERLEAVE_EVERY = 2;

/** Cap simultaneous unvoted Smart Shuffle items in the queue so downloads stay lean and vibe adapts fast. */
export const MAX_PENDING_UNVOTED_SMART_SHUFFLE = 2;

export interface SmartShuffleQueueCandidate {
  requesterId: string;
  votes: number;
}

export interface SmartShuffleQueueSnapshot {
  enabled: boolean;
  nowPlaying: { requesterId: string; votes?: number } | null;
  queue: readonly SmartShuffleQueueCandidate[];
}

export function isSmartShuffleItem(item: { requesterId: string }): boolean {
  return item.requesterId === SMART_SHUFFLE_REQUESTER_ID;
}

export function shouldPurgeOnDisable(item: SmartShuffleQueueCandidate): boolean {
  return isSmartShuffleItem(item) && item.votes === 0;
}

export function isAdoptedSmartShuffleItem(item: SmartShuffleQueueCandidate): boolean {
  return isSmartShuffleItem(item) && item.votes > 0;
}

/**
 * Returns true for entries representing an active human/adopted party choice
 * (non-automatic requesters, or Smart Shuffle tracks voted or Host-pinned).
 */
export function isHumanOrAdoptedQueueEntry(entry: {
  requesterId: string;
  votes: number;
  pinnedByHost?: boolean;
}): boolean {
  return (
    entry.requesterId !== AUTO_DJ_REQUESTER_ID &&
    (!isSmartShuffleItem(entry) || entry.votes > 0 || entry.pinnedByHost === true)
  );
}

/**
 * Computes how many unvoted Smart Shuffle tracks need to be injected into the queue:
 * - Returns `0` when disabled or when there is no active session (`nowPlaying === null` and no
 *   non-Smart-Shuffle / voted items in the queue).
 * - Targets ~1 unvoted suggestion per 2 organic/adopted songs in the queue, with a minimum of 1
 *   ready in the needle while a session is active and a hard ceiling of `MAX_PENDING_UNVOTED_SMART_SHUFFLE` (2).
 */
export function computeSmartShuffleNeeded(snapshot: SmartShuffleQueueSnapshot): number {
  if (!snapshot.enabled) return 0;

  let unvotedSmartCount = 0;
  let organicOrAdoptedCount = 0;
  for (const item of snapshot.queue) {
    if (shouldPurgeOnDisable(item)) {
      unvotedSmartCount += 1;
    } else {
      organicOrAdoptedCount += 1;
    }
  }

  const nowPlayingIsHumanOrAdopted =
    snapshot.nowPlaying !== null &&
    (!isSmartShuffleItem(snapshot.nowPlaying) || (snapshot.nowPlaying.votes ?? 0) > 0);
  const hasActiveSession = nowPlayingIsHumanOrAdopted || organicOrAdoptedCount > 0;
  if (!hasActiveSession) return 0;

  const proportionalTarget = Math.floor(organicOrAdoptedCount / SMART_SHUFFLE_INTERLEAVE_EVERY);
  const desiredUnvoted = Math.min(
    MAX_PENDING_UNVOTED_SMART_SHUFFLE,
    Math.max(1, proportionalTarget),
  );

  return Math.max(0, desiredUnvoted - unvotedSmartCount);
}

/**
 * Resolves whether the current session vibe is Gospel (`true`) or secular (`false`)
 * from ordered seed tracks (nowPlaying -> queue -> recent history).
 */
export function resolveSessionGospelScope(tracks: readonly { genre?: string | null }[]): boolean {
  const categorized = tracks.filter((t) => Boolean(t.genre?.trim()));
  if (categorized.length === 0) return false;

  const first = categorized[0];
  if (isGospelGenre(first.genre)) return true;

  let gospelCount = 0;
  let nonGospelCount = 0;
  for (const track of categorized) {
    if (isGospelGenre(track.genre)) gospelCount += 1;
    else nonGospelCount += 1;
  }
  return gospelCount > 0 && gospelCount > nonGospelCount;
}
