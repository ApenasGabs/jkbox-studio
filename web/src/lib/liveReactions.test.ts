import { describe, expect, it } from 'vitest';
import {
  appendIncomingReaction,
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
} from './liveReactions';

function makeReaction(id: number, overrides: Partial<LiveReaction> = {}): LiveReaction {
  return {
    id,
    emoji: '🔥',
    createdAt: 1_000_000 + id * 2_000,
    isBurst: false,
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

    const r1 = makeReaction(1);
    const r2 = makeReaction(2);
    const p1 = computeReactionParticle(r1);
    const p1Repeat = computeReactionParticle(r1);
    const p2 = computeReactionParticle(r2);

    expect(p1).toEqual(p1Repeat);
    expect('swayPx' in p1).toBe(false);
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

  it('activates burst/combo mode on arrival for 3+ rapid reactions within 1200ms or 5+ active reactions', () => {
    const spacedTwo = [
      makeReaction(1, { createdAt: 10_000 }),
      makeReaction(2, { createdAt: 10_500 }),
    ];
    expect(isBurstReaction(spacedTwo[1]!, spacedTwo)).toBe(false);

    let rapidStream: LiveReaction[] = [];
    rapidStream = appendIncomingReaction(rapidStream, { id: 1, emoji: '🔥', createdAt: 10_000 });
    rapidStream = appendIncomingReaction(rapidStream, { id: 2, emoji: '🔥', createdAt: 10_500 });
    rapidStream = appendIncomingReaction(rapidStream, {
      id: 3,
      emoji: '🔥',
      createdAt: 10_000 + BURST_WINDOW_MS,
    });

    expect(rapidStream.map((r) => r.isBurst)).toEqual([false, false, true]);
    const rapidParticles = buildReactionParticles(rapidStream);
    expect(rapidParticles[2]!.isBurst).toBe(true);
    expect(rapidParticles[2]!.scale).toBeGreaterThanOrEqual(MIN_BURST_SCALE);
    expect(rapidParticles[2]!.scale).toBeLessThanOrEqual(MAX_BURST_SCALE);

    // Crowd threshold: 5th active reaction triggers burst on arrival even when spaced > 1200ms apart.
    let crowdStream: LiveReaction[] = [];
    for (let idx = 0; idx < BURST_ACTIVE_THRESHOLD; idx++) {
      crowdStream = appendIncomingReaction(crowdStream, {
        id: idx + 10,
        emoji: '🎉',
        createdAt: 50_000 + idx * 800,
      });
    }
    expect(crowdStream.slice(0, 4).every((r) => !r.isBurst)).toBe(true);
    expect(crowdStream[4]!.isBurst).toBe(true);
    const fifthParticle = buildReactionParticles(crowdStream)[4]!;
    expect(fifthParticle.scale).toBeGreaterThanOrEqual(MIN_BURST_SCALE);
    expect(fifthParticle.scale).toBeLessThanOrEqual(MAX_BURST_SCALE);
  });

  it('freezes isBurst and scale at arrival so in-flight particles never jump when new reactions arrive or older ones expire', () => {
    // Case A: 4 spaced reactions are flying (isBurst=false); 5th arrives (activeCount=5 -> isBurst=true for 5th only).
    let state: LiveReaction[] = [];
    for (let i = 1; i <= 4; i++) {
      state = appendIncomingReaction(state, { id: i, emoji: '👏', createdAt: i * 800 });
    }
    const beforeFifthParticles = buildReactionParticles(state);
    expect(beforeFifthParticles.every((p) => !p.isBurst)).toBe(true);
    const initialScales = beforeFifthParticles.map((p) => p.scale);

    // 5th reaction arrives: r1..r4 must NOT jump in scale or toggle isBurst mid-flight.
    state = appendIncomingReaction(state, { id: 5, emoji: '🔥', createdAt: 4_000 });
    const withFifthParticles = buildReactionParticles(state);
    expect(withFifthParticles.slice(0, 4).map((p) => p.isBurst)).toEqual([false, false, false, false]);
    expect(withFifthParticles.slice(0, 4).map((p) => p.scale)).toEqual(initialScales);
    expect(withFifthParticles[4]!.isBurst).toBe(true);
    const fifthScaleOnArrival = withFifthParticles[4]!.scale;
    expect(fifthScaleOnArrival).toBeGreaterThanOrEqual(MIN_BURST_SCALE);

    // Oldest reaction expires (5 -> 4 active): 5th reaction must NOT shrink mid-flight.
    state = state.filter((item) => item.id !== 1);
    const afterExpireParticles = buildReactionParticles(state);
    const fifthAfterExpire = afterExpireParticles.find((p) => p.id === 5)!;
    expect(fifthAfterExpire.isBurst).toBe(true);
    expect(fifthAfterExpire.scale).toBe(fifthScaleOnArrival);
    expect(fifthAfterExpire.style['--rx-scale']).toBe(String(fifthScaleOnArrival));

    // Case B: 3 rapid reactions within 1200ms; 1st expires at 3900ms -> 3rd keeps burst scale until the end.
    let combo: LiveReaction[] = [];
    combo = appendIncomingReaction(combo, { id: 101, emoji: '❤️', createdAt: 1_000 });
    combo = appendIncomingReaction(combo, { id: 102, emoji: '❤️', createdAt: 1_400 });
    combo = appendIncomingReaction(combo, { id: 103, emoji: '❤️', createdAt: 1_900 });
    const thirdBeforeExpire = buildReactionParticles(combo).find((p) => p.id === 103)!;
    expect(thirdBeforeExpire.isBurst).toBe(true);

    combo = combo.filter((item) => item.id !== 101);
    const thirdAfterFirstExpires = buildReactionParticles(combo).find((p) => p.id === 103)!;
    expect(thirdAfterFirstExpires.isBurst).toBe(true);
    expect(thirdAfterFirstExpires.scale).toBe(thirdBeforeExpire.scale);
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
