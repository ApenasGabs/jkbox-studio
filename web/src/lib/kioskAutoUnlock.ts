export interface AutoplayPolicyNavigator {
  getAutoplayPolicy?: (type: 'mediaelement' | 'audiocontext') => 'allowed' | 'allowed-muted' | 'disallowed';
}

export interface AudioContextLike {
  state: string;
  close?: () => Promise<void> | void;
}

export type AudioContextCtor = new () => AudioContextLike;

export interface AutoUnlockEnvironment {
  search?: string;
  navigator?: AutoplayPolicyNavigator;
  AudioContext?: AudioContextCtor;
}

const parseBooleanQueryFlag = (raw: string | null): boolean | null => {
  if (raw === null) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === '' || normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  return null;
};

/**
 * Parses explicit unattended-startup query flags (`?autostart=1` / `?kiosk=1`).
 * Returns `true` to force auto-unlock, `false` to explicitly opt out (`?kiosk=0`),
 * or `null` when no explicit flag is present.
 */
export const parseAutoUnlockQuery = (search: string): boolean | null => {
  if (!search) return null;
  const params = new URLSearchParams(search);
  const autostart = parseBooleanQueryFlag(params.get('autostart'));
  if (autostart !== null) return autostart;
  const kiosk = parseBooleanQueryFlag(params.get('kiosk'));
  if (kiosk !== null) return kiosk;
  return null;
};

/**
 * Probes synchronously whether the current browser environment already allows
 * unmuted media autoplay without a prior user gesture (e.g. Chromium launched
 * with `--autoplay-policy=no-user-gesture-required`, or explicit `?kiosk=1`).
 */
export const detectInitialKioskAutoUnlock = (env?: AutoUnlockEnvironment): boolean => {
  const search = env?.search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const queryOverride = parseAutoUnlockQuery(search);
  if (queryOverride !== null) return queryOverride;

  const nav =
    env && 'navigator' in env
      ? env.navigator
      : typeof navigator !== 'undefined'
        ? (navigator as AutoplayPolicyNavigator)
        : undefined;
  if (typeof nav?.getAutoplayPolicy === 'function') {
    try {
      if (nav.getAutoplayPolicy('mediaelement') === 'allowed') {
        return true;
      }
    } catch {
      // Ignore browsers that throw on unsupported autoplay policy types.
    }
  }

  const audioCtxCtor =
    env && 'AudioContext' in env
      ? env.AudioContext
      : typeof window !== 'undefined'
        ? (window.AudioContext as AudioContextCtor | undefined) ??
          (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext
        : undefined;

  if (typeof audioCtxCtor === 'function') {
    let ctx: AudioContextLike | null = null;
    try {
      ctx = new audioCtxCtor();
      return ctx.state === 'running';
    } catch {
      // Audio hardware may still be initializing; fall back safely without crashing.
      return false;
    } finally {
      if (ctx && typeof ctx.close === 'function') {
        try {
          const closing = ctx.close();
          if (closing && typeof closing.catch === 'function') {
            closing.catch(() => undefined);
          }
        } catch {
          // Ignore close errors from stub or already-closed AudioContext instances.
        }
      }
    }
  }

  return false;
};

/**
 * Returns true when an `HTMLMediaElement.play()` rejection was caused specifically
 * by the browser's autoplay policy (`NotAllowedError`), meaning we should display
 * the "Toque para iniciar a Jukebox" overlay so the user can unlock local audio.
 */
export const isAutoplayBlockedError = (err: unknown): boolean => {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: unknown }).name === 'NotAllowedError';
};

/**
 * Returns true when switching to or booting with Spotify Connect output should
 * automatically unlock the Kiosk screen (no local `<audio>` gesture required).
 */
export const shouldAutoUnlockForSpotifyOutput = (
  isSpotifyOutput: boolean,
  unlocked: boolean,
  search?: string,
): boolean => {
  if (!isSpotifyOutput || unlocked) return false;
  const effectiveSearch = search ?? (typeof window !== 'undefined' ? window.location.search : '');
  return parseAutoUnlockQuery(effectiveSearch) !== false;
};
