import type { CSSProperties } from 'react';
import type { ReactionEmoji } from './types';

export interface LiveReaction {
  id: number;
  emoji: ReactionEmoji;
  senderName?: string;
  createdAt: number;
  isBurst: boolean;
}

export interface IncomingReactionInput {
  id: number;
  emoji: ReactionEmoji;
  senderName?: string;
  createdAt: number;
}

export interface ReactionParticleStyle extends CSSProperties {
  '--rx-travel': string;
  '--rx-sway-mid': string;
  '--rx-sway-end': string;
  '--rx-scale': string;
  '--rx-rot': string;
  '--rx-duration': string;
}

export interface ReactionParticle {
  id: number;
  emoji: ReactionEmoji;
  senderName?: string;
  leftPct: number;
  bottomPct: number;
  travelVh: number;
  swayMidPx: number;
  swayEndPx: number;
  tiltDeg: number;
  durationMs: number;
  scale: number;
  isBurst: boolean;
  style: ReactionParticleStyle;
}

export const MAX_VISIBLE_REACTIONS = 36;
export const REACTION_TTL_MS = 3900;

export const MIN_LEFT_PCT = 6;
export const MAX_LEFT_PCT = 94;
export const MIN_BOTTOM_PCT = 3;
export const MAX_BOTTOM_PCT = 24;
export const MIN_TRAVEL_VH = -88;
export const MAX_TRAVEL_VH = -65;
export const MIN_TILT_DEG = -14;
export const MAX_TILT_DEG = 14;
export const MIN_DURATION_MS = 2600;
export const MAX_DURATION_MS = 3700;
export const MIN_BASE_SCALE = 0.95;
export const MAX_BASE_SCALE = 1.35;
export const MIN_BURST_SCALE = 1.25;
export const MAX_BURST_SCALE = 1.6;

export const BURST_WINDOW_MS = 1200;
export const BURST_MIN_RECENT = 3;
export const BURST_ACTIVE_THRESHOLD = 5;

const GOLDEN_RATIO_CONJUGATE = 0.6180339887498949;

function positiveMod1(value: number): number {
  const mod = value % 1;
  return mod < 0 ? mod + 1 : mod;
}

function lerp(min: number, max: number, t: number): number {
  return min + (max - min) * t;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeReactionId(id: number): number {
  if (!Number.isFinite(id)) return 1;
  return Math.max(1, Math.abs(Math.trunc(id)) || 1);
}

/** Deterministic 32-bit mixing hash mapped to `[0, 1)`. */
function unitHash(id: number, salt: number): number {
  let h = Math.imul(id ^ salt, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Computes a quasi-random horizontal position (`6%`..`94%` of viewport width)
 * using a golden-ratio low-discrepancy sequence plus subtle prime jitter so
 * consecutive clicks spread across left, center, and right without clumping.
 */
export function computeReactionLeftPct(id: number): number {
  const safeId = normalizeReactionId(id);
  const primeJitter = (((safeId * 17) % 11) - 5) * 0.0075;
  const u = positiveMod1(safeId * GOLDEN_RATIO_CONJUGATE + primeJitter);
  return round2(lerp(MIN_LEFT_PCT, MAX_LEFT_PCT, u));
}

/**
 * Detects party burst/combo state at arrival time when 3+ reactions arrive
 * within `1200ms` up to `target.createdAt` or when `activeCount >= 5` reactions are active.
 */
export function isBurstReaction(
  target: Pick<LiveReaction, 'id' | 'createdAt'>,
  activeReactions: readonly Pick<LiveReaction, 'id' | 'createdAt'>[],
): boolean {
  if (activeReactions.length >= BURST_ACTIVE_THRESHOLD) {
    return true;
  }
  const targetTime = Number.isFinite(target.createdAt) ? target.createdAt : 0;
  let recentCount = 0;
  for (const item of activeReactions) {
    const itemTime = Number.isFinite(item.createdAt) ? item.createdAt : 0;
    const delta = targetTime - itemTime;
    if (delta >= 0 && delta <= BURST_WINDOW_MS) {
      recentCount += 1;
      if (recentCount >= BURST_MIN_RECENT) return true;
    }
  }
  return false;
}

/**
 * Appends a newly received reaction while freezing `isBurst` once on arrival so
 * in-flight reactions never jump in scale or toggle aura mid-animation.
 */
export function appendIncomingReaction(
  prev: readonly LiveReaction[],
  incoming: IncomingReactionInput,
  maxVisible: number = MAX_VISIBLE_REACTIONS,
): LiveReaction[] {
  const limit = Math.max(0, Math.trunc(maxVisible));
  if (limit === 0) return [];
  const retained = limit > 1 ? prev.slice(-(limit - 1)) : [];
  const candidateWindow = [...retained, { id: incoming.id, createdAt: incoming.createdAt }];
  const isBurst = isBurstReaction({ id: incoming.id, createdAt: incoming.createdAt }, candidateWindow);

  return [
    ...retained,
    {
      id: incoming.id,
      emoji: incoming.emoji,
      senderName: incoming.senderName,
      createdAt: incoming.createdAt,
      isBurst,
    },
  ];
}

/** Caps simultaneously rendered reactions to the most recent `maxVisible` items. */
export function selectVisibleReactions(
  reactions: readonly LiveReaction[],
  maxVisible: number = MAX_VISIBLE_REACTIONS,
): LiveReaction[] {
  const limit = Math.max(0, Math.trunc(maxVisible));
  if (limit === 0) return [];
  return reactions.length > limit ? reactions.slice(-limit) : [...reactions];
}

/**
 * Computes deterministic GPU-friendly trajectory and styling for a single reaction.
 * Respects the reaction's immutable `isBurst` flag captured upon arrival.
 */
export function computeReactionParticle(reaction: LiveReaction): ReactionParticle {
  const safeId = normalizeReactionId(reaction.id);
  const isBurst = Boolean(reaction.isBurst);

  const leftPct = computeReactionLeftPct(safeId);
  const bottomPct = round2(lerp(MIN_BOTTOM_PCT, MAX_BOTTOM_PCT, unitHash(safeId, 0x1f123bb5)));
  const travelVh = -Math.round(lerp(Math.abs(MAX_TRAVEL_VH), Math.abs(MIN_TRAVEL_VH), unitHash(safeId, 0x5f356495)));

  const swaySign = safeId % 2 === 0 ? 1 : -1;
  const swayMidPx = swaySign * Math.round(lerp(18, 48, unitHash(safeId, 0x3c6ef372)));
  const swayEndPx = -swaySign * Math.round(lerp(12, 36, unitHash(safeId, 0xa54ff53a)));

  const tiltDeg = round1(lerp(MIN_TILT_DEG, MAX_TILT_DEG, unitHash(safeId, 0x510e527f)));
  const durationMs = Math.round(lerp(MIN_DURATION_MS, MAX_DURATION_MS, unitHash(safeId, 0x9b05688c)));
  const scale = isBurst
    ? round2(lerp(MIN_BURST_SCALE, MAX_BURST_SCALE, unitHash(safeId, 0x1f83d9ab)))
    : round2(lerp(MIN_BASE_SCALE, MAX_BASE_SCALE, unitHash(safeId, 0x1f83d9ab)));

  const trimmedSender = reaction.senderName?.trim();
  const senderName = trimmedSender ? trimmedSender : undefined;

  const style: ReactionParticleStyle = {
    left: `${leftPct}%`,
    bottom: `${bottomPct}%`,
    '--rx-travel': `${travelVh}vh`,
    '--rx-sway-mid': `${swayMidPx}px`,
    '--rx-sway-end': `${swayEndPx}px`,
    '--rx-scale': String(scale),
    '--rx-rot': `${tiltDeg}deg`,
    '--rx-duration': `${durationMs}ms`,
  };

  return {
    id: reaction.id,
    emoji: reaction.emoji,
    senderName,
    leftPct,
    bottomPct,
    travelVh,
    swayMidPx,
    swayEndPx,
    tiltDeg,
    durationMs,
    scale,
    isBurst,
    style,
  };
}

/** Builds capped, ready-to-render full-screen reaction particles. */
export function buildReactionParticles(
  reactions: readonly LiveReaction[],
  maxVisible: number = MAX_VISIBLE_REACTIONS,
): ReactionParticle[] {
  const visible = selectVisibleReactions(reactions, maxVisible);
  return visible.map((reaction) => computeReactionParticle(reaction));
}
