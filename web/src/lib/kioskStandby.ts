/**
 * Creates a cooldown-guarded wake trigger so physical input events (keydown, pointer, touch,
 * mousemove, gamepad, webcam gestures) wake the Kiosk via `POST /api/kiosk/standby` without
 * spamming the backend.
 */
export function createStandbyWakeTrigger(options: {
  isStandby: () => boolean;
  wakeApi: () => Promise<{ standby: boolean }>;
  onWakeResolved: (standby: boolean) => void;
  cooldownMs?: number;
  now?: () => number;
}): () => boolean {
  const cooldownMs = options.cooldownMs ?? 1500;
  const now = options.now ?? (() => Date.now());
  let lastWakeAt = 0;

  return () => {
    if (!options.isStandby()) return false;
    const ts = now();
    if (ts - lastWakeAt < cooldownMs) return false;
    lastWakeAt = ts;
    options
      .wakeApi()
      .then((res) => {
        options.onWakeResolved(res.standby);
      })
      .catch(() => {
        // Allow immediate retry on the next physical input if the API call failed.
        lastWakeAt = 0;
      });
    return true;
  };
}
