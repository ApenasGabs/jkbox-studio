import { describe, expect, it } from 'vitest';
import {
  BURST_ACTIVE_THRESHOLD,
  BURST_WINDOW_MS,
  buildReactionParticles,
  computeReactionLeftPct,
  computeReactionParticle,
  isBurstReaction,
  type LiveReaction,
  MAX_BASE_SCALE,
  MAX_BOTTOM_PCT,
  MAX_BURST_SCALE,
  MAX_DURATION_MS,
  MAX_LEFT_PCT,
  MAX_TILT_DEG,
  MAX_TRAVEL_VH,
  MAX_VISIBLE_REACTIONS,
  MIN_BASE_SCALE,
  MIN_BOTTOM_PCT,
  MIN_BURST_SCALE,
  MIN_DURATION_MS,
  MIN_LEFT_PCT,
  MIN_TILT_DEG,
  MIN_TRAVEL_VH,
  REACTION_TTL_MS,
  selectVisibleReactions,
} from '../liveReactions';

function makeReaction(id: number, overrides: Partial<LiveReaction> = {}): LiveReaction {
  return {
    id,
    emoji: '🔥',
    createdAt: 1_000_000 + id * 2_000,
    ...overrides,
  };
}

describe('liveReactions spatial engine & party combo', () => {
  it('distributes leftPct across the full 6%..94% viewport width without clumping consecutive clicks', () => {
    const positions = Array.from({ length: 120 }, (_, i) => computeReactionLeftPct(i + 1));

    for (const leftPct of positions) {
      expect(leftPct).toBeGreaterThanOrEqual(MIN_LEFT_PCT);
      expect(leftPct).toBeLessThanOrEqual(MAX_LEFT_PCT);
    }

    // Even a short sequence of 6 consecutive clicks covers left, center, and right zones.
    const firstSix = positions.slice(0, 6);
    expect(firstSix.some((x) => x < 33)).toBe(true);
    expect(firstSix.some((x) => x >= 33 && x <= 67)).toBe(true);
    expect(firstSix.some((x) => x > 67)).toBe(true);

    // Consecutive clicks jump significantly horizontally rather than stacking in one spot.
    for (let i = 1; i < firstSix.length; i++) {
      expect(Math.abs(firstSix[i]! - firstSix[i - 1]!)).toBeGreaterThan(15);
    }

    // Defensive handling for non-standard IDs.
    expect(computeReactionLeftPct(0)).toBeGreaterThanOrEqual(MIN_LEFT_PCT);
    expect(computeReactionLeftPct(-7)).toBeLessThanOrEqual(MAX_LEFT_PCT);
    expect(computeReactionLeftPct(Number.NaN)).toBeGreaterThanOrEqual(MIN_LEFT_PCT);
  });

  it('computes deterministic S-curve trajectories, varied heights/durations, and safe TTL', () => {
    expect(REACTION_TTL_MS).toBeGreaterThan(MAX_DURATION_MS);

    const reactions = [makeReaction(1), makeReaction(2)];
    const p1 = computeReactionParticle(reactions[0]!, reactions);
    const p1Repeat = computeReactionParticle(reactions[0]!, reactions);
    const p2 = computeReactionParticle(reactions[1]!, reactions);

    expect(p1).toEqual(p1Repeat);
    expect(p1.bottomPct).toBeGreaterThanOrEqual(MIN_BOTTOM_PCT);
    expect(p1.bottomPct).toBeLessThanOrEqual(MAX_BOTTOM_PCT);
    expect(p1.travelVh).toBeGreaterThanOrEqual(MIN_TRAVEL_VH);
    expect(p1.travelVh).toBeLessThanOrEqual(MAX_TRAVEL_VH);
    expect(p1.tiltDeg).toBeGreaterThanOrEqual(MIN_TILT_DEG);
    expect(p1.tiltDeg).toBeLessThanOrEqual(MAX_TILT_DEG);
    expect(p1.durationMs).toBeGreaterThanOrEqual(MIN_DURATION_MS);
    expect(p1.durationMs).toBeLessThanOrEqual(MAX_DURATION_MS);
    expect(p1.scale).toBeGreaterThanOrEqual(MIN_BASE_SCALE);
    expect(p1.scale).toBeLessThanOrEqual(MAX_BASE_SCALE);
    expect(p1.isBurst).toBe(false);

    // S-curve: midpoint sway alternates sign on consecutive IDs and reverses at the end.
    expect(Math.sign(p1.swayMidPx)).toBe(-Math.sign(p2.swayMidPx));
    expect(Math.sign(p1.swayMidPx)).toBe(-Math.sign(p1.swayEndPx));

    expect(p1.style).toMatchObject({
      left: `${p1.leftPct}%`,
      bottom: `${p1.bottomPct}%`,
      '--rx-travel': `${p1.travelVh}vh`,
      '--rx-sway-mid': `${p1.swayMidPx}px`,
      '--rx-sway-end': `${p1.swayEndPx}px`,
      '--rx-scale': String(p1.scale),
      '--rx-rot': `${p1.tiltDeg}deg`,
      '--rx-duration': `${p1.durationMs}ms`,
    });
  });

  it('activates burst/combo mode on 3+ rapid reactions within 1200ms or when 5+ reactions are active', () => {
    const spacedTwo = [
      makeReaction(1, { createdAt: 10_000 }),
      makeReaction(2, { createdAt: 10_500 }),
    ];
    expect(isBurstReaction(spacedTwo[1]!, spacedTwo)).toBe(false);

    const rapidThree = [
      makeReaction(1, { createdAt: 10_000 }),
      makeReaction(2, { createdAt: 10_500 }),
      makeReaction(3, { createdAt: 10_000 + BURST_WINDOW_MS }),
    ];
    expect(isBurstReaction(rapidThree[2]!, rapidThree)).toBe(true);

    const rapidParticles = buildReactionParticles(rapidThree);
    const burstParticle = rapidParticles[2]!;
    expect(burstParticle.isBurst).toBe(true);
    expect(burstParticle.scale).toBeGreaterThanOrEqual(MIN_BURST_SCALE);
    expect(burstParticle.scale).toBeLessThanOrEqual(MAX_BURST_SCALE);

    // Crowd threshold: 5+ active reactions trigger burst even when spaced > 1200ms apart.
    const activeCrowd = Array.from({ length: BURST_ACTIVE_THRESHOLD }, (_, idx) =>
      makeReaction(idx + 10, { createdAt: 50_000 + idx * 2_000 }),
    );
    const crowdParticles = buildReactionParticles(activeCrowd);
    expect(crowdParticles.every((p) => p.isBurst)).toBe(true);
    for (const p of crowdParticles) {
      expect(p.scale).toBeGreaterThanOrEqual(MIN_BURST_SCALE);
      expect(p.scale).toBeLessThanOrEqual(MAX_BURST_SCALE);
    }
  });

  it('caps visible particles at MAX_VISIBLE_REACTIONS (36) keeping the most recent reactions and trims senderName', () => {
    expect(MAX_VISIBLE_REACTIONS).toBe(36);

    const flood = Array.from({ length: 60 }, (_, idx) =>
      makeReaction(idx + 1, {
        senderName: idx % 2 === 0 ? `  Convidado ${idx + 1}  ` : '   ',
      }),
    );

    const visible = selectVisibleReactions(flood);
    expect(visible).toHaveLength(MAX_VISIBLE_REACTIONS);
    expect(visible[0]?.id).toBe(25);
    expect(visible[visible.length - 1]?.id).toBe(60);

    const particles = buildReactionParticles(flood);
    expect(particles).toHaveLength(MAX_VISIBLE_REACTIONS);
    expect(particles[0]?.id).toBe(25);
    expect(particles[0]?.senderName).toBe('Convidado 25');
    expect(particles[1]?.senderName).toBeUndefined();
  });
});
