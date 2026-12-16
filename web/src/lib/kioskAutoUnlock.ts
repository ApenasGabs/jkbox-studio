/**
 * Returns true when an `HTMLMediaElement.play()` rejection was caused specifically
 * by the browser's autoplay policy (`NotAllowedError`).
 */
export const isAutoplayBlockedError = (err: unknown): boolean => {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: unknown }).name === 'NotAllowedError';
};

export interface GestureTargetLike {
  addEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => void;
  removeEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) => void;
}

const PASSIVE_UNLOCK_EVENTS = ['click', 'keydown'] as const;

/**
 * Registers a one-shot passive user-gesture listener (`click` / `keydown` in bubble phase)
 * so local audio resumes silently on the next interaction whenever a non-kiosk
 * browser blocks autoplay (`NotAllowedError`), without showing any blocking overlay
 * and without racing ahead of Play/Space toggle handlers.
 */
export const registerPassiveAudioUnlock = (
  onGesture: () => void,
  target: GestureTargetLike | undefined = typeof window !== 'undefined' ? window : undefined,
): (() => void) => {
  if (!target) return () => undefined;

  let active = true;

  const cleanup = () => {
    if (!active) return;
    active = false;
    for (const evt of PASSIVE_UNLOCK_EVENTS) {
      target.removeEventListener(evt, handleGesture, false);
    }
  };

  const handleGesture: EventListener = () => {
    if (!active) return;
    cleanup();
    onGesture();
  };

  for (const evt of PASSIVE_UNLOCK_EVENTS) {
    target.addEventListener(evt, handleGesture, { capture: false, passive: true });
  }

  return cleanup;
};
