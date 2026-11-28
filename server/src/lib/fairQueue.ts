import { SMART_SHUFFLE_INTERLEAVE_EVERY, isSmartShuffleItem } from './smartShuffle.js';

export interface Orderable {
  id: number;
  requesterId: string;
  addedAt: number;
  votes: number;
  pinnedByHost?: boolean;
  hostOrder?: number | null;
}

export interface BoostCandidate {
  votes: number;
  pinnedByHost?: boolean;
}

export interface OrderQueueContext {
  /**
   * Number of consecutive non-Smart-Shuffle tracks that have already started/played
   * since the most recent Smart Shuffle track. Defaults to 0.
   */
  nonSmartStreak?: number;
}

/**
 * Returns the probability (0..0.90) that a collaborative track with `votes`
 * jumps ahead of the base #1 track when picking the next track to play:
 *   0 -> 0, 1 -> 0.30, 2 -> 0.55, 3 -> 0.75, >=4 -> 0.90.
 */
export function voteBoostChance(votes: number): number {
  if (!Number.isFinite(votes) || votes <= 0) return 0;
  const count = Math.trunc(votes);
  if (count <= 0) return 0;
  if (count === 1) return 0.3;
  if (count === 2) return 0.55;
  if (count === 3) return 0.75;
  return 0.9;
}

/** Integer percentage representation (0 | 30 | 55 | 75 | 90) of `voteBoostChance`. */
export function voteBoostPercent(votes: number): number {
  return Math.round(voteBoostChance(votes) * 100);
}

function orderRegularItems<T extends Orderable>(items: readonly T[]): T[] {
  const byTime = [...items].sort((a, b) => a.addedAt - b.addedAt || a.id - b.id);
  const seen = new Map<string, number>();
  const rounds = new Map<number, number>();
  for (const item of byTime) {
    const round = seen.get(item.requesterId) ?? 0;
    rounds.set(item.id, round);
    seen.set(item.requesterId, round + 1);
  }
  return byTime.sort((a, b) => {
    const aPinned = Boolean(a.pinnedByHost);
    const bPinned = Boolean(b.pinnedByHost);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    if (aPinned && bPinned) {
      const aOrder = a.hostOrder ?? Number.MAX_SAFE_INTEGER;
      const bOrder = b.hostOrder ?? Number.MAX_SAFE_INTEGER;
      return aOrder - bOrder || a.addedAt - b.addedAt || a.id - b.id;
    }
    return (
      rounds.get(a.id)! - rounds.get(b.id)! ||
      a.addedAt - b.addedAt ||
      b.votes - a.votes ||
      a.id - b.id
    );
  });
}

/**
 * Selects the next playable track to start:
 *  - Sovereign host items (`pinnedByHost === true`) ALWAYS win 100% deterministically.
 *  - Otherwise, if collaborative tracks behind `#1` have `votes > 0`, applies a
 *    vote-boost draw (`voteBoostChance(maxVotes)`) and picks proportionally to votes.
 */
export function pickNextPlayableWithBoost<T extends BoostCandidate>(
  orderedPlayable: readonly T[],
  random: () => number = Math.random,
): T | null {
  if (orderedPlayable.length === 0) return null;
  const base = orderedPlayable[0];
  if (base.pinnedByHost) return base;
  const sovereign = orderedPlayable.find((item) => item.pinnedByHost);
  if (sovereign) return sovereign;
  if (orderedPlayable.length === 1) return base;

  const challengers = orderedPlayable.slice(1).filter((item) => item.votes > 0);
  if (challengers.length === 0) return base;

  const maxChallengerVotes = challengers.reduce((max, item) => Math.max(max, item.votes), 0);
  const boostProb = voteBoostChance(maxChallengerVotes);
  if (boostProb <= 0) return base;

  const rawRoll = random();
  const roll = Number.isFinite(rawRoll) ? Math.min(0.999999999999, Math.max(0, rawRoll)) : 0.999999999999;
  if (roll >= boostProb) return base;

  const pool = base.votes > 0 ? [base, ...challengers] : challengers;
  const totalVotes = pool.reduce((sum, item) => sum + item.votes, 0);
  if (totalVotes <= 0) return base;

  const target = (roll / boostProb) * totalVotes;
  let cumulative = 0;
  for (const candidate of pool) {
    cumulative += candidate.votes;
    if (target < cumulative) return candidate;
  }
  return pool[pool.length - 1];
}

/**
 * Orders queued items into two tiers plus Smart Shuffle interleaving:
 *  1. Host sovereign block (`pinnedByHost === true`): always at the top,
 *     ordered by `hostOrder ASC`, then `addedAt ASC`, `id ASC`.
 *  2. Collaborative guest block (`!pinnedByHost`): fair round-robin per
 *     `requesterId`, then `addedAt ASC`, breaking simultaneous ties by `votes DESC`.
 *  3. Unvoted, non-pinned `smart-shuffle` suggestions never jump ahead of sovereign
 *     Host tracks, voted tracks, or a guest's initial song, interleaving every ~2 regular songs.
 */
export function orderQueue<T extends Orderable>(
  items: readonly T[],
  context: OrderQueueContext = {},
): T[] {
  const unvotedSmart: T[] = [];
  const regular: T[] = [];
  for (const item of items) {
    if (!item.pinnedByHost && isSmartShuffleItem(item) && item.votes === 0) {
      unvotedSmart.push(item);
    } else {
      regular.push(item);
    }
  }

  if (unvotedSmart.length === 0) {
    return orderRegularItems(regular);
  }

  unvotedSmart.sort((a, b) => a.addedAt - b.addedAt || a.id - b.id);
  const regularOrdered = orderRegularItems(regular);
  if (regularOrdered.length === 0) {
    return unvotedSmart;
  }

  const merged: T[] = [];
  let smartIdx = 0;
  let regularSinceLastSmart = Math.max(0, Math.trunc(context.nonSmartStreak ?? 0));

  if (
    smartIdx < unvotedSmart.length &&
    regularSinceLastSmart >= SMART_SHUFFLE_INTERLEAVE_EVERY &&
    !regularOrdered[0].pinnedByHost &&
    regularOrdered[0].votes === 0
  ) {
    merged.push(unvotedSmart[smartIdx++]);
    regularSinceLastSmart = 0;
  }

  for (let i = 0; i < regularOrdered.length; i++) {
    merged.push(regularOrdered[i]);
    regularSinceLastSmart += 1;
    const nextRegular = regularOrdered[i + 1];
    const nextIsProtected = Boolean(nextRegular && (nextRegular.pinnedByHost || nextRegular.votes > 0));
    if (
      smartIdx < unvotedSmart.length &&
      regularSinceLastSmart >= SMART_SHUFFLE_INTERLEAVE_EVERY &&
      !nextIsProtected
    ) {
      merged.push(unvotedSmart[smartIdx++]);
      regularSinceLastSmart = 0;
    }
  }

  while (smartIdx < unvotedSmart.length) {
    merged.push(unvotedSmart[smartIdx++]);
  }

  return merged;
}
