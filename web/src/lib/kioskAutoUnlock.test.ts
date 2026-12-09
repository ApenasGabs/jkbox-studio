import { describe, expect, it, vi } from 'vitest';
import {
  type AudioContextCtor,
  detectInitialKioskAutoUnlock,
  isAutoplayBlockedError,
  parseAutoUnlockQuery,
  shouldAutoUnlockForSpotifyOutput,
} from './kioskAutoUnlock';

const makeAudioContextCtor = (state: string, onClose?: () => void): AudioContextCtor => {
  return class MockAudioContext {
    state = state;
    close = () => {
      onClose?.();
      return Promise.resolve();
    };
  };
};

describe('kioskAutoUnlock', () => {
  describe('parseAutoUnlockQuery', () => {
    it('recognizes truthy kiosk/autostart query params', () => {
      expect(parseAutoUnlockQuery('?kiosk=1')).toBe(true);
      expect(parseAutoUnlockQuery('?kiosk=true')).toBe(true);
      expect(parseAutoUnlockQuery('?kiosk')).toBe(true);
      expect(parseAutoUnlockQuery('?autostart=1')).toBe(true);
      expect(parseAutoUnlockQuery('?foo=bar&autostart=yes')).toBe(true);
    });

    it('recognizes explicit opt-out query params', () => {
      expect(parseAutoUnlockQuery('?kiosk=0')).toBe(false);
      expect(parseAutoUnlockQuery('?autostart=false')).toBe(false);
      expect(parseAutoUnlockQuery('?kiosk=no')).toBe(false);
    });

    it('returns null when absent or unrecognized', () => {
      expect(parseAutoUnlockQuery('')).toBeNull();
      expect(parseAutoUnlockQuery('?pin=1234')).toBeNull();
      expect(parseAutoUnlockQuery('?kiosk=maybe')).toBeNull();
    });
  });

  describe('detectInitialKioskAutoUnlock', () => {
    it('unlocks immediately when ?kiosk=1 or ?autostart=1 is present even if AudioContext is suspended', () => {
      const closed = vi.fn();
      expect(
        detectInitialKioskAutoUnlock({
          search: '?kiosk=1',
          AudioContext: makeAudioContextCtor('suspended', closed),
        }),
      ).toBe(true);
      expect(closed).not.toHaveBeenCalled();
    });

    it('respects explicit ?kiosk=0 opt-out even when browser allows autoplay', () => {
      expect(
        detectInitialKioskAutoUnlock({
          search: '?kiosk=0',
          navigator: { getAutoplayPolicy: () => 'allowed' },
          AudioContext: makeAudioContextCtor('running'),
        }),
      ).toBe(false);
    });

    it('unlocks when navigator.getAutoplayPolicy("mediaelement") returns "allowed"', () => {
      expect(
        detectInitialKioskAutoUnlock({
          search: '',
          navigator: { getAutoplayPolicy: (type) => (type === 'mediaelement' ? 'allowed' : 'disallowed') },
          AudioContext: makeAudioContextCtor('suspended'),
        }),
      ).toBe(true);
    });

    it('unlocks when AudioContext starts in "running" state (Chromium --autoplay-policy=no-user-gesture-required) and closes the probe context', () => {
      const closed = vi.fn();
      expect(
        detectInitialKioskAutoUnlock({
          search: '',
          navigator: {},
          AudioContext: makeAudioContextCtor('running', closed),
        }),
      ).toBe(true);
      expect(closed).toHaveBeenCalledTimes(1);
    });

    it('stays locked when AudioContext starts "suspended" (normal desktop browser blocking autoplay) and closes the probe context', () => {
      const closed = vi.fn();
      expect(
        detectInitialKioskAutoUnlock({
          search: '',
          navigator: { getAutoplayPolicy: () => 'allowed-muted' },
          AudioContext: makeAudioContextCtor('suspended', closed),
        }),
      ).toBe(false);
      expect(closed).toHaveBeenCalledTimes(1);
    });

    it('falls back safely to false when AudioContext throws or is unavailable', () => {
      const ThrowingAudioContext: AudioContextCtor = class {
        state = 'suspended';
        constructor() {
          throw new Error('Audio hardware unavailable');
        }
      };

      expect(
        detectInitialKioskAutoUnlock({
          search: '',
          navigator: {},
          AudioContext: ThrowingAudioContext,
        }),
      ).toBe(false);

      expect(
        detectInitialKioskAutoUnlock({
          search: '',
          navigator: {},
          AudioContext: undefined,
        }),
      ).toBe(false);
    });

    it('handles throwing getAutoplayPolicy and rejecting/throwing AudioContext.close gracefully', () => {
      const RejectingCloseAudioContext: AudioContextCtor = class {
        state = 'running';
        close = () => Promise.reject(new Error('close failed'));
      };
      const ThrowingCloseAudioContext: AudioContextCtor = class {
        state = 'suspended';
        close = () => {
          throw new Error('sync close error');
        };
      };

      expect(
        detectInitialKioskAutoUnlock({
          search: '',
          navigator: {
            getAutoplayPolicy: () => {
              throw new Error('unsupported');
            },
          },
          AudioContext: RejectingCloseAudioContext,
        }),
      ).toBe(true);

      expect(
        detectInitialKioskAutoUnlock({
          search: '',
          navigator: {},
          AudioContext: ThrowingCloseAudioContext,
        }),
      ).toBe(false);
    });
  });

  describe('isAutoplayBlockedError', () => {
    it('returns true only for NotAllowedError rejections', () => {
      const notAllowed = new Error('play() failed because the user did not interact');
      notAllowed.name = 'NotAllowedError';
      expect(isAutoplayBlockedError(notAllowed)).toBe(true);
      expect(isAutoplayBlockedError({ name: 'NotAllowedError' })).toBe(true);

      const abortErr = new Error('The play() request was interrupted');
      abortErr.name = 'AbortError';
      expect(isAutoplayBlockedError(abortErr)).toBe(false);
      expect(isAutoplayBlockedError(null)).toBe(false);
      expect(isAutoplayBlockedError('NotAllowedError')).toBe(false);
    });
  });

  describe('shouldAutoUnlockForSpotifyOutput', () => {
    it('auto-unlocks when Spotify Connect output is active and screen is locked', () => {
      expect(shouldAutoUnlockForSpotifyOutput(true, false, '')).toBe(true);
      expect(shouldAutoUnlockForSpotifyOutput(true, true, '')).toBe(false);
      expect(shouldAutoUnlockForSpotifyOutput(false, false, '')).toBe(false);
      expect(shouldAutoUnlockForSpotifyOutput(true, false, '?kiosk=0')).toBe(false);
    });
  });
});
