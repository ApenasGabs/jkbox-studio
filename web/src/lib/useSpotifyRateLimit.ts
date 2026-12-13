import { useEffect, useState } from 'react';
import type { SpotifyStatus } from './types';

type RateLimitSnapshot = Pick<SpotifyStatus, 'rateLimitRemainingSec' | 'rateLimitedUntil'> | null | undefined;

/**
 * Computes the remaining Spotify 429 cooldown in whole seconds.
 * Prefers server-computed `rateLimitRemainingSec` to stay immune to client/server clock skew,
 * falling back to `rateLimitedUntil` when only the epoch timestamp is provided.
 */
export function resolveRateLimitRemainingSec(spotify: RateLimitSnapshot, nowMs = Date.now()): number {
  if (!spotify) return 0;
  if (typeof spotify.rateLimitRemainingSec === 'number' && Number.isFinite(spotify.rateLimitRemainingSec)) {
    return Math.max(0, Math.ceil(spotify.rateLimitRemainingSec));
  }
  if (typeof spotify.rateLimitedUntil === 'number' && Number.isFinite(spotify.rateLimitedUntil)) {
    return Math.max(0, Math.ceil((spotify.rateLimitedUntil - nowMs) / 1000));
  }
  return 0;
}

/**
 * Starts a 1-second interval that emits the remaining seconds until reaching 0, then clears itself.
 * Returns a cleanup function to cancel the interval early.
 */
export function startRateLimitCountdown(
  initialSec: number,
  onTick: (remainingSec: number) => void,
  nowFn: () => number = () => Date.now(),
): () => void {
  const start = Math.max(0, Math.ceil(initialSec));
  if (start <= 0) return () => {};
  const deadlineMs = nowFn() + start * 1000;
  const timer = globalThis.setInterval(() => {
    const left = Math.max(0, Math.ceil((deadlineMs - nowFn()) / 1000));
    onTick(left);
    if (left <= 0) {
      globalThis.clearInterval(timer);
    }
  }, 1000);
  return () => {
    globalThis.clearInterval(timer);
  };
}

/**
 * Live 1-second countdown for the Spotify 429 cooldown banner.
 * Automatically decrements down to 0 and clears the banner without requiring another WS snapshot.
 */
export function useSpotifyRateLimitCountdown(spotify: RateLimitSnapshot): number {
  const [remainingSec, setRemainingSec] = useState(() => resolveRateLimitRemainingSec(spotify));

  useEffect(() => {
    const initial = resolveRateLimitRemainingSec(spotify);
    setRemainingSec(initial);
    if (initial <= 0) return;
    return startRateLimitCountdown(initial, setRemainingSec);
  }, [spotify?.rateLimitRemainingSec, spotify?.rateLimitedUntil]);

  return remainingSec;
}
