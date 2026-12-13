/** Drift threshold (seconds) above which Spotify-synced video applies a smooth seek. */
export const SPOTIFY_VIDEO_DRIFT_THRESHOLD_SEC = 2.75;

/** Tighter drift threshold (seconds) when syncing muted `<video>` against local `<audio>` in the same browser. */
export const LOCAL_AUDIO_VIDEO_DRIFT_THRESHOLD_SEC = 0.6;

/** Minimum interval (ms) between consecutive drift seeks to avoid stutter. */
export const SPOTIFY_VIDEO_SEEK_COOLDOWN_MS = 1500;

/** Minimum interval (ms) between consecutive drift seeks for local `<audio>` -> `<video>` sync. */
export const LOCAL_AUDIO_VIDEO_SEEK_COOLDOWN_MS = 1200;

export interface SpotifyVideoSyncInput {
  readyState: number;
  seeking?: boolean;
  ended?: boolean;
  currentTime: number;
  duration?: number | null;
  mediaPaused: boolean;
  targetTimeSec: number;
  targetPaused: boolean;
  driftThresholdSec?: number;
  nowMs?: number;
  lastSeekAtMs?: number;
  seekCooldownMs?: number;
}

export interface SpotifyVideoSyncPlan {
  play: boolean;
  pause: boolean;
  seekSec: number | null;
  deferSeekSec: number | null;
}

export type MutedVideoSyncInput = SpotifyVideoSyncInput;
export type MutedVideoSyncPlan = SpotifyVideoSyncPlan;

export interface KioskMediaTargetInput {
  isSpotifyOutput: boolean;
  hasConfig: boolean;
  queueId: number | null;
  trackId: string | null;
  trackReady: boolean;
  videoAvailableInCache: boolean;
  effectiveStageMode: 'cover' | 'lyrics' | 'video';
  /** Optional delayed visual queue/track overrides when Local Radio mode is active (#163). */
  visualQueueId?: number | null;
  visualTrackId?: string | null;
}

export interface KioskMediaTargets {
  /** Queue item ID whose `/stream` audio is loaded as the sole sound/timeline master (`null` = clear `<audio>`). */
  audioQueueId: number | null;
  audioTrackId: string | null;
  /** Queue item ID whose `/video` MP4 is loaded into muted `<video>` (`null` = clear `<video>`). */
  videoQueueId: number | null;
  videoTrackId: string | null;
  /** Cached `.video.mp4` files are video-only DASH streams (`bestvideo`), so `<video>` is always muted. */
  videoMuted: true;
}

/**
 * Resolves independent `<audio>` (sound master) and `<video muted>` (visual slave) targets:
 * - In `local` output, `<audio>` stays active across `cover` / `lyrics` / `video` and is never
 *   interrupted when `.video.mp4` finishes downloading in the background or fails to load.
 * - `<video>` is always `muted` and only mounted/loaded while `effectiveStageMode === 'video'`
 *   and `videoAvailableInCache` is true (for both `local` and `spotify` outputs).
 */
export function resolveKioskMediaTargets(input: KioskMediaTargetInput): KioskMediaTargets {
  const hasIndependentVisual = input.visualQueueId !== undefined || input.visualTrackId !== undefined;
  // Without Local Radio (#163) this must behave exactly as before: no current item → nothing loads (#175).
  if (!input.hasConfig || (!hasIndependentVisual && (input.queueId === null || !input.trackId))) {
    return {
      audioQueueId: null,
      audioTrackId: null,
      videoQueueId: null,
      videoTrackId: null,
      videoMuted: true,
    };
  }

  const videoQueueIdCandidate = input.visualQueueId !== undefined ? input.visualQueueId : input.queueId;
  const videoTrackIdCandidate = input.visualTrackId !== undefined ? input.visualTrackId : input.trackId;
  const driveVideo =
    videoQueueIdCandidate !== null &&
    !!videoTrackIdCandidate &&
    input.videoAvailableInCache &&
    input.effectiveStageMode === 'video' &&
    (hasIndependentVisual || input.isSpotifyOutput || input.trackReady);

  if (input.isSpotifyOutput) {
    return {
      audioQueueId: null,
      audioTrackId: null,
      videoQueueId: driveVideo ? videoQueueIdCandidate : null,
      videoTrackId: driveVideo ? videoTrackIdCandidate : null,
      videoMuted: true,
    };
  }

  const driveAudio = input.queueId !== null && !!input.trackId && input.trackReady;

  return {
    audioQueueId: driveAudio ? input.queueId : null,
    audioTrackId: driveAudio ? input.trackId : null,
    videoQueueId: driveVideo ? videoQueueIdCandidate : null,
    videoTrackId: driveVideo ? videoTrackIdCandidate : null,
    videoMuted: true,
  };
}

/**
 * Builds a cache-busting identity key for the Kiosk `<video>` element so changing
 * the `youtubeId` on the currently playing track forces an immediate video reload (#151).
 */
export function buildKioskVideoKey(
  queueId: number | null,
  trackId: string | null,
  youtubeId?: string | null,
): string | null {
  if (queueId === null || !trackId) return null;
  return `${queueId}:${trackId}:${youtubeId ?? ''}`;
}

/** Clamps a desired seek position to `[0, duration - 0.1]` when duration is known. */
export function clampVideoSeekSec(targetSec: number, durationSec?: number | null): number {
  const safeTarget = Number.isFinite(targetSec) && targetSec > 0 ? targetSec : 0;
  if (durationSec == null || !Number.isFinite(durationSec) || durationSec <= 0) {
    return safeTarget;
  }
  if (durationSec <= 0.1) return 0;
  return Math.min(safeTarget, Math.max(0, durationSec - 0.1));
}

/** Returns true only when playback drift exceeds the configured tolerance. */
export function shouldSeekForDrift(
  currentSec: number,
  targetSec: number,
  thresholdSec = SPOTIFY_VIDEO_DRIFT_THRESHOLD_SEC,
): boolean {
  if (!Number.isFinite(currentSec) || !Number.isFinite(targetSec)) return false;
  const safeCurrent = Math.max(0, currentSec);
  const safeTarget = Math.max(0, targetSec);
  return Math.abs(safeCurrent - safeTarget) > thresholdSec;
}

/**
 * Computes play/pause and drift-tolerant seek actions for muted Kiosk `<video>`
 * synchronized against an authoritative audio timeline (local `<audio>` or Spotify Connect).
 */
export function planSpotifyVideoSync(input: SpotifyVideoSyncInput): SpotifyVideoSyncPlan {
  const safeTarget = Number.isFinite(input.targetTimeSec) && input.targetTimeSec > 0 ? input.targetTimeSec : 0;

  // When a video clip is slightly shorter than the audio track and has already reached its final frame,
  // keep it parked at the end instead of calling `play()` (which would restart HTML5 `<video>` from 0:00).
  if (
    input.ended &&
    !input.targetPaused &&
    input.duration != null &&
    Number.isFinite(input.duration) &&
    input.duration > 0 &&
    safeTarget >= input.duration - 0.5
  ) {
    return { play: false, pause: false, seekSec: null, deferSeekSec: null };
  }

  const play = !input.targetPaused && input.mediaPaused;
  const pause = input.targetPaused && !input.mediaPaused;

  if (input.readyState < 1) {
    return {
      play,
      pause,
      seekSec: null,
      deferSeekSec: safeTarget > 0 ? safeTarget : null,
    };
  }

  if (input.seeking) {
    return { play, pause, seekSec: null, deferSeekSec: null };
  }

  const cooldownMs = input.seekCooldownMs ?? SPOTIFY_VIDEO_SEEK_COOLDOWN_MS;
  if (
    input.nowMs !== undefined &&
    input.lastSeekAtMs !== undefined &&
    input.lastSeekAtMs > 0 &&
    input.nowMs - input.lastSeekAtMs < cooldownMs
  ) {
    return { play, pause, seekSec: null, deferSeekSec: null };
  }

  const clampedTarget = clampVideoSeekSec(safeTarget, input.duration);
  const threshold = input.driftThresholdSec ?? SPOTIFY_VIDEO_DRIFT_THRESHOLD_SEC;
  const seekSec = shouldSeekForDrift(input.currentTime, clampedTarget, threshold) ? clampedTarget : null;

  return { play, pause, seekSec, deferSeekSec: null };
}

export const planMutedVideoSync = planSpotifyVideoSync;
