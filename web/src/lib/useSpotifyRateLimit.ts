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
 * Formats a cooldown duration in seconds into a compact human-readable label (e.g. `4h 07min`,
 * `2min 05s`, `45s`) so multi-hour Spotify Retry-After windows are easy to read (#191).
 */
export function formatRateLimitDuration(totalSec: number): string {
  const sec = Math.max(0, Math.ceil(totalSec));
  if (sec < 60) return `${sec}s`;
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const remSec = sec % 60;
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${String(minutes).padStart(2, '0')}min` : `${hours}h`;
  }
  return remSec > 0 ? `${minutes}min ${String(remSec).padStart(2, '0')}s` : `${minutes}min`;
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
