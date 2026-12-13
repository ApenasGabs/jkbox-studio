/**
 * Pure timeline & delay-buffer helpers for Kiosk "Rádio local (Alexa)" mode (#163).
 *
 * The Kiosk `<audio>` element stays muted and continues acting as the authoritative
 * playback clock (`progress` / `ended`) so `RadioService` keeps streaming.
 * Video, lyrics and displayed track metadata follow the clock delayed by `delaySec`
 * (the Echo/tunnel latency), so track switches, skips, pauses and resumes happen on
 * the TV at the exact moment they are heard on the Echo.
 */

export const LOCAL_RADIO_MIN_DELAY_SEC = 0;
export const LOCAL_RADIO_MAX_DELAY_SEC = 15;
export const LOCAL_RADIO_DELAY_STEP_SEC = 0.5;
export const LOCAL_RADIO_DEFAULT_DELAY_SEC = 5;
export const LOCAL_RADIO_HISTORY_WINDOW_MS = (LOCAL_RADIO_MAX_DELAY_SEC + 5) * 1000;

export interface PlaybackClockSample<T = unknown> {
  /** Monotonic wall-clock timestamp in ms (`performance.now()`). */
  atMs: number;
  /** Live queue item ID (`null` when queue is empty/idle). */
  queueId: number | null;
  /** Live track/queue payload associated with `queueId`. */
  item: T | null;
  /** Live audio clock position in seconds. */
  positionSec: number;
  /** Whether the live audio clock was paused at `atMs`. */
  paused: boolean;
  /** Known duration of the track in seconds (used to clamp end-of-track interpolation). */
  durationSec?: number | null;
}

export interface DelayedPlaybackState<T = unknown> {
  queueId: number | null;
  item: T | null;
  /** Delayed visual position in seconds (`>= 0`). */
  positionSec: number;
  /** Whether visual video/lyrics should be paused. */
  paused: boolean;
  /** True while holding at 0:00 waiting for the initial delay to reach the Echo. */
  holdingStart: boolean;
}

/** Clamps a delay in seconds to `[0, 15]` and snaps to `0.5 s` steps. */
export function clampLocalRadioDelaySec(value: number): number {
  if (!Number.isFinite(value)) return LOCAL_RADIO_DEFAULT_DELAY_SEC;
  const clamped = Math.min(LOCAL_RADIO_MAX_DELAY_SEC, Math.max(LOCAL_RADIO_MIN_DELAY_SEC, value));
  return Math.round(clamped * 2) / 2;
}

/** Adjusts the current delay by `deltaSec` (e.g. `+0.5` or `-0.5`), clamped to `[0, 15]`. */
export function stepLocalRadioDelaySec(currentSec: number, deltaSec: number): number {
  const base = Number.isFinite(currentSec) ? currentSec : LOCAL_RADIO_DEFAULT_DELAY_SEC;
  return clampLocalRadioDelaySec(base + deltaSec);
}

/** Formats delay in seconds for pt-BR UI (`5,0 s`, `0,5 s`). */
export function formatLocalRadioDelaySec(delaySec: number): string {
  return `${clampLocalRadioDelaySec(delaySec).toFixed(1).replace('.', ',')} s`;
}

/**
 * Appends a live audio clock sample into a bounded ring-buffer history,
 * keeping at least one anchor sample older than `now - maxWindowMs`.
 */
export function appendPlaybackClockSample<T>(
  history: PlaybackClockSample<T>[],
  sample: PlaybackClockSample<T>,
  maxWindowMs = LOCAL_RADIO_HISTORY_WINDOW_MS,
): PlaybackClockSample<T>[] {
  const normalized: PlaybackClockSample<T> = {
    ...sample,
    atMs: history.length > 0 && sample.atMs < history[history.length - 1].atMs
      ? history[history.length - 1].atMs
      : sample.atMs,
    positionSec: Number.isFinite(sample.positionSec) && sample.positionSec > 0 ? sample.positionSec : 0,
  };

  if (history.length > 0 && normalized.atMs === history[history.length - 1].atMs) {
    history[history.length - 1] = normalized;
  } else {
    history.push(normalized);
  }

  const cutoff = normalized.atMs - maxWindowMs;
  let anchorIndex = -1;
  for (let i = 0; i < history.length - 1; i++) {
    if (history[i].atMs <= cutoff) {
      anchorIndex = i;
    } else {
      break;
    }
  }
  if (anchorIndex > 0) {
    history.splice(0, anchorIndex);
  }
  return history;
}

/**
 * Resolves what the TV should display at `nowMs` when audio arrives at the Echo
 * `delaySec` seconds later (`nowMs - delaySec * 1000` on the live clock timeline).
 */
export function resolveDelayedPlaybackState<T>(
  history: readonly PlaybackClockSample<T>[],
  nowMs: number,
  delaySec: number,
): DelayedPlaybackState<T> {
  if (history.length === 0) {
    return {
      queueId: null,
      item: null,
      positionSec: 0,
      paused: true,
      holdingStart: false,
    };
  }

  const safeDelaySec = Math.max(0, Number.isFinite(delaySec) ? delaySec : 0);
  if (safeDelaySec === 0) {
    const latest = history[history.length - 1];
    return {
      queueId: latest.queueId,
      item: latest.item,
      positionSec: Math.max(0, latest.positionSec),
      paused: latest.paused,
      holdingStart: false,
    };
  }

  const targetAtMs = nowMs - safeDelaySec * 1000;
  const first = history[0];

  if (targetAtMs <= first.atMs) {
    if (first.queueId === null) {
      return {
        queueId: null,
        item: null,
        positionSec: 0,
        paused: true,
        holdingStart: false,
      };
    }

    const beforeSec = (first.atMs - targetAtMs) / 1000;
    if (first.paused) {
      const pos = Math.max(0, first.positionSec);
      return {
        queueId: first.queueId,
        item: first.item,
        positionSec: pos,
        paused: true,
        holdingStart: pos === 0,
      };
    }

    const rawPos = first.positionSec - beforeSec;
    if (rawPos <= 0) {
      return {
        queueId: first.queueId,
        item: first.item,
        positionSec: 0,
        paused: true,
        holdingStart: true,
      };
    }

    return {
      queueId: first.queueId,
      item: first.item,
      positionSec: rawPos,
      paused: false,
      holdingStart: false,
    };
  }

  const latest = history[history.length - 1];
  if (targetAtMs >= latest.atMs) {
    if (latest.queueId === null) {
      return {
        queueId: null,
        item: null,
        positionSec: 0,
        paused: true,
        holdingStart: false,
      };
    }
    const elapsedSec = (targetAtMs - latest.atMs) / 1000;
    let pos = latest.paused ? latest.positionSec : latest.positionSec + elapsedSec;
    if (latest.durationSec != null && Number.isFinite(latest.durationSec) && latest.durationSec > 0) {
      pos = Math.min(pos, latest.durationSec);
    }
    return {
      queueId: latest.queueId,
      item: latest.item,
      positionSec: Math.max(0, pos),
      paused: latest.paused,
      holdingStart: false,
    };
  }

  // Binary search for the sample pair bracketing `targetAtMs`: history[lo].atMs <= targetAtMs < history[lo + 1].atMs
  let lo = 0;
  let hi = history.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (history[mid].atMs <= targetAtMs) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const prev = history[lo];
  const next = history[lo + 1];

  if (prev.queueId === null) {
    return {
      queueId: null,
      item: null,
      positionSec: 0,
      paused: true,
      holdingStart: false,
    };
  }

  if (prev.paused) {
    return {
      queueId: prev.queueId,
      item: prev.item,
      positionSec: Math.max(0, prev.positionSec),
      paused: true,
      holdingStart: false,
    };
  }

  const elapsedSec = (targetAtMs - prev.atMs) / 1000;
  let pos = prev.positionSec + elapsedSec;
  if (next && next.queueId === prev.queueId && next.positionSec >= prev.positionSec) {
    pos = Math.min(pos, next.positionSec);
  }
  if (prev.durationSec != null && Number.isFinite(prev.durationSec) && prev.durationSec > 0) {
    pos = Math.min(pos, prev.durationSec);
  }

  return {
    queueId: prev.queueId,
    item: prev.item,
    positionSec: Math.max(0, pos),
    paused: false,
    holdingStart: false,
  };
}
