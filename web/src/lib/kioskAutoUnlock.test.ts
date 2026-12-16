import { describe, expect, it, vi } from 'vitest';
import {
  type GestureTargetLike,
  isAutoplayBlockedError,
  registerPassiveAudioUnlock,
} from './kioskAutoUnlock';

const createMockTarget = () => {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const addCalls: Array<{ type: string; options?: boolean | AddEventListenerOptions }> = [];
  const removeCalls: Array<{ type: string; options?: boolean | EventListenerOptions }> = [];

  const target: GestureTargetLike = {
    addEventListener: (type, listener, options) => {
      addCalls.push({ type, options });
      let bucket = listeners.get(type);
      if (!bucket) {
        bucket = new Set();
        listeners.set(type, bucket);
      }
      bucket.add(listener);
    },
    removeEventListener: (type, listener, options) => {
      removeCalls.push({ type, options });
      listeners.get(type)?.delete(listener);
    },
  };

  const dispatch = (type: string) => {
    const bucket = Array.from(listeners.get(type) ?? []);
    for (const listener of bucket) {
      if (typeof listener === 'function') listener({ type } as Event);
      else listener.handleEvent({ type } as Event);
    }
  };

  const count = (type: string) => listeners.get(type)?.size ?? 0;

  return { target, dispatch, count, addCalls, removeCalls };
};

describe('kioskAutoUnlock', () => {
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

  describe('registerPassiveAudioUnlock', () => {
    it('registers click and keydown in bubble phase (capture: false) so Play/Space handlers run first', () => {
      const { target, addCalls } = createMockTarget();
      const cleanup = registerPassiveAudioUnlock(vi.fn(), target);

      expect(addCalls).toEqual([
        { type: 'click', options: { capture: false, passive: true } },
        { type: 'keydown', options: { capture: false, passive: true } },
      ]);

      cleanup();
    });

    it('invokes callback once on first click and removes all listeners', () => {
      const { target, dispatch, count } = createMockTarget();
      const onGesture = vi.fn();

      registerPassiveAudioUnlock(onGesture, target);
      expect(count('click')).toBe(1);
      expect(count('keydown')).toBe(1);

      dispatch('click');
      dispatch('keydown');

      expect(onGesture).toHaveBeenCalledTimes(1);
      expect(count('click')).toBe(0);
      expect(count('keydown')).toBe(0);
    });

    it('invokes callback once on first keydown and removes all listeners', () => {
      const { target, dispatch, count } = createMockTarget();
      const onGesture = vi.fn();

      registerPassiveAudioUnlock(onGesture, target);
      dispatch('keydown');
      dispatch('click');

      expect(onGesture).toHaveBeenCalledTimes(1);
      expect(count('click')).toBe(0);
      expect(count('keydown')).toBe(0);
    });

    it('cleans up listeners without firing callback when disposed early', () => {
      const { target, dispatch, count, removeCalls } = createMockTarget();
      const onGesture = vi.fn();

      const cleanup = registerPassiveAudioUnlock(onGesture, target);
      cleanup();
      cleanup();

      dispatch('click');
      dispatch('keydown');

      expect(onGesture).not.toHaveBeenCalled();
      expect(count('click')).toBe(0);
      expect(count('keydown')).toBe(0);
      expect(removeCalls).toEqual([
        { type: 'click', options: false },
        { type: 'keydown', options: false },
      ]);
    });
  });
});
