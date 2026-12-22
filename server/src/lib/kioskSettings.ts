/** Server-persisted Kiosk (TV) preferences synced in real time with the Host phone (`/remote`). */

export const DEFAULT_STAGE_VIEWS = ['cover', 'video', 'video-lyrics', 'lyrics'] as const;
export type DefaultStageView = (typeof DEFAULT_STAGE_VIEWS)[number];

export const QR_ADDRESS_MODES = ['mdns', 'ip'] as const;
export type QrAddressMode = (typeof QR_ADDRESS_MODES)[number];

export const GESTURE_RESOLUTIONS = ['240p', '480p', '720p'] as const;
export type GestureResolutionId = (typeof GESTURE_RESOLUTIONS)[number];

export const GESTURE_HUD_MODES = ['skeleton', 'video', 'compact'] as const;
export type GestureHudMode = (typeof GESTURE_HUD_MODES)[number];

export interface KioskGestureSettings {
  enabled: boolean;
  resolution: GestureResolutionId;
  hudMode: GestureHudMode;
  dwellMs: number;
  minHandScale: number;
  longRange: boolean;
}

export const LOCAL_RADIO_MIN_DELAY_SEC = 0;
export const LOCAL_RADIO_MAX_DELAY_SEC = 15;
export const LOCAL_RADIO_DELAY_STEP_SEC = 0.5;
export const LOCAL_RADIO_DEFAULT_DELAY_SEC = 5;

export interface KioskSettings {
  defaultStageView: DefaultStageView;
  videoLyricsOverlay: boolean;
  reactionsEnabled: boolean;
  qrAddressMode: QrAddressMode | null;
  autoStandbyMinutes: number;
  localRadioMode: boolean;
  localRadioDelaySec: number;
  gesture: KioskGestureSettings;
}

export interface KioskSettingsPatch {
  defaultStageView?: DefaultStageView;
  videoLyricsOverlay?: boolean;
  reactionsEnabled?: boolean;
  qrAddressMode?: QrAddressMode | null;
  autoStandbyMinutes?: number;
  localRadioMode?: boolean;
  localRadioDelaySec?: number;
  gesture?: Partial<KioskGestureSettings>;
}

export const DEFAULT_KIOSK_GESTURE_SETTINGS: KioskGestureSettings = {
  enabled: false,
  resolution: '240p',
  hudMode: 'skeleton',
  dwellMs: 360,
  minHandScale: 0.18,
  longRange: false,
};

export const DEFAULT_KIOSK_SETTINGS: KioskSettings = {
  defaultStageView: 'cover',
  videoLyricsOverlay: false,
  reactionsEnabled: true,
  qrAddressMode: null,
  autoStandbyMinutes: 10,
  localRadioMode: false,
  localRadioDelaySec: LOCAL_RADIO_DEFAULT_DELAY_SEC,
  gesture: { ...DEFAULT_KIOSK_GESTURE_SETTINGS },
};

const STAGE_VIEW_SET = new Set<string>(DEFAULT_STAGE_VIEWS);
const QR_MODE_SET = new Set<string>(QR_ADDRESS_MODES);
const GESTURE_RES_SET = new Set<string>(GESTURE_RESOLUTIONS);
const GESTURE_HUD_SET = new Set<string>(GESTURE_HUD_MODES);

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export function normalizeKioskSettings(raw: unknown): KioskSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_KIOSK_SETTINGS,
      gesture: { ...DEFAULT_KIOSK_GESTURE_SETTINGS },
    };
  }
  const obj = raw as Record<string, unknown>;
  const defaultStageView: DefaultStageView =
    typeof obj.defaultStageView === 'string' && STAGE_VIEW_SET.has(obj.defaultStageView)
      ? (obj.defaultStageView as DefaultStageView)
      : DEFAULT_KIOSK_SETTINGS.defaultStageView;
  const videoLyricsOverlay =
    typeof obj.videoLyricsOverlay === 'boolean'
      ? obj.videoLyricsOverlay
      : defaultStageView === 'video-lyrics';
  const reactionsEnabled =
    typeof obj.reactionsEnabled === 'boolean' ? obj.reactionsEnabled : DEFAULT_KIOSK_SETTINGS.reactionsEnabled;
  const qrAddressMode: QrAddressMode | null =
    typeof obj.qrAddressMode === 'string' && QR_MODE_SET.has(obj.qrAddressMode)
      ? (obj.qrAddressMode as QrAddressMode)
      : null;
  const autoStandbyMinutes =
    typeof obj.autoStandbyMinutes === 'number' && Number.isFinite(obj.autoStandbyMinutes) && obj.autoStandbyMinutes >= 0
      ? Math.round(obj.autoStandbyMinutes)
      : DEFAULT_KIOSK_SETTINGS.autoStandbyMinutes;
  const localRadioMode =
    typeof obj.localRadioMode === 'boolean' ? obj.localRadioMode : DEFAULT_KIOSK_SETTINGS.localRadioMode;
  const localRadioDelaySec =
    typeof obj.localRadioDelaySec === 'number' && Number.isFinite(obj.localRadioDelaySec)
      ? Math.round(clamp(obj.localRadioDelaySec, LOCAL_RADIO_MIN_DELAY_SEC, LOCAL_RADIO_MAX_DELAY_SEC) * 2) / 2
      : DEFAULT_KIOSK_SETTINGS.localRadioDelaySec;

  const rawGesture = obj.gesture && typeof obj.gesture === 'object' ? (obj.gesture as Record<string, unknown>) : {};
  const gesture: KioskGestureSettings = {
    enabled: typeof rawGesture.enabled === 'boolean' ? rawGesture.enabled : DEFAULT_KIOSK_GESTURE_SETTINGS.enabled,
    resolution:
      typeof rawGesture.resolution === 'string' && GESTURE_RES_SET.has(rawGesture.resolution)
        ? (rawGesture.resolution as GestureResolutionId)
        : DEFAULT_KIOSK_GESTURE_SETTINGS.resolution,
    hudMode:
      typeof rawGesture.hudMode === 'string' && GESTURE_HUD_SET.has(rawGesture.hudMode)
        ? (rawGesture.hudMode as GestureHudMode)
        : DEFAULT_KIOSK_GESTURE_SETTINGS.hudMode,
    dwellMs:
      typeof rawGesture.dwellMs === 'number' && Number.isFinite(rawGesture.dwellMs)
        ? Math.round(clamp(rawGesture.dwellMs, 180, 700))
        : DEFAULT_KIOSK_GESTURE_SETTINGS.dwellMs,
    minHandScale:
      typeof rawGesture.minHandScale === 'number' && Number.isFinite(rawGesture.minHandScale)
        ? Number(clamp(rawGesture.minHandScale, 0.05, 0.35).toFixed(2))
        : DEFAULT_KIOSK_GESTURE_SETTINGS.minHandScale,
    longRange:
      typeof rawGesture.longRange === 'boolean'
        ? rawGesture.longRange
        : DEFAULT_KIOSK_GESTURE_SETTINGS.longRange,
  };

  return {
    defaultStageView,
    videoLyricsOverlay,
    reactionsEnabled,
    qrAddressMode,
    autoStandbyMinutes,
    localRadioMode,
    localRadioDelaySec,
    gesture,
  };
}

export function mergeKioskSettings(current: KioskSettings, patch: KioskSettingsPatch): KioskSettings {
  const nextDefaultView = patch.defaultStageView ?? current.defaultStageView;
  const nextOverlay =
    patch.videoLyricsOverlay !== undefined
      ? patch.videoLyricsOverlay
      : patch.defaultStageView !== undefined
        ? patch.defaultStageView === 'video-lyrics'
        : current.videoLyricsOverlay;

  return normalizeKioskSettings({
    defaultStageView: nextDefaultView,
    videoLyricsOverlay: nextOverlay,
    reactionsEnabled: patch.reactionsEnabled !== undefined ? patch.reactionsEnabled : current.reactionsEnabled,
    qrAddressMode: patch.qrAddressMode !== undefined ? patch.qrAddressMode : current.qrAddressMode,
    autoStandbyMinutes:
      patch.autoStandbyMinutes !== undefined ? patch.autoStandbyMinutes : current.autoStandbyMinutes,
    localRadioMode: patch.localRadioMode !== undefined ? patch.localRadioMode : current.localRadioMode,
    localRadioDelaySec:
      patch.localRadioDelaySec !== undefined ? patch.localRadioDelaySec : current.localRadioDelaySec,
    gesture: {
      ...current.gesture,
      ...(patch.gesture ?? {}),
    },
  });
}

export type ParseKioskSettingsResult =
  | { ok: true; patch: KioskSettingsPatch }
  | { ok: false; error: string };

export function parseKioskSettingsPatch(body: unknown): ParseKioskSettingsResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Corpo inválido' };
  }
  const raw = body as Record<string, unknown>;
  const patch: KioskSettingsPatch = {};

  if (raw.defaultStageView !== undefined) {
    if (typeof raw.defaultStageView !== 'string' || !STAGE_VIEW_SET.has(raw.defaultStageView)) {
      return { ok: false, error: `defaultStageView deve ser ${DEFAULT_STAGE_VIEWS.join(', ')}` };
    }
    patch.defaultStageView = raw.defaultStageView as DefaultStageView;
  }

  if (raw.videoLyricsOverlay !== undefined) {
    if (typeof raw.videoLyricsOverlay !== 'boolean') {
      return { ok: false, error: 'videoLyricsOverlay deve ser booleano' };
    }
    patch.videoLyricsOverlay = raw.videoLyricsOverlay;
  }

  if (raw.reactionsEnabled !== undefined) {
    if (typeof raw.reactionsEnabled !== 'boolean') {
      return { ok: false, error: 'reactionsEnabled deve ser booleano' };
    }
    patch.reactionsEnabled = raw.reactionsEnabled;
  }

  if (raw.qrAddressMode !== undefined) {
    if (raw.qrAddressMode !== null && (typeof raw.qrAddressMode !== 'string' || !QR_MODE_SET.has(raw.qrAddressMode))) {
      return { ok: false, error: 'qrAddressMode deve ser mdns, ip ou null' };
    }
    patch.qrAddressMode = raw.qrAddressMode as QrAddressMode | null;
  }

  if (raw.autoStandbyMinutes !== undefined) {
    if (
      typeof raw.autoStandbyMinutes !== 'number' ||
      !Number.isFinite(raw.autoStandbyMinutes) ||
      raw.autoStandbyMinutes < 0
    ) {
      return { ok: false, error: 'autoStandbyMinutes deve ser um número >= 0' };
    }
    patch.autoStandbyMinutes = Math.round(raw.autoStandbyMinutes);
  }

  if (raw.localRadioMode !== undefined) {
    if (typeof raw.localRadioMode !== 'boolean') {
      return { ok: false, error: 'localRadioMode deve ser booleano' };
    }
    patch.localRadioMode = raw.localRadioMode;
  }

  if (raw.localRadioDelaySec !== undefined) {
    if (
      typeof raw.localRadioDelaySec !== 'number' ||
      !Number.isFinite(raw.localRadioDelaySec) ||
      raw.localRadioDelaySec < LOCAL_RADIO_MIN_DELAY_SEC ||
      raw.localRadioDelaySec > LOCAL_RADIO_MAX_DELAY_SEC
    ) {
      return {
        ok: false,
        error: `localRadioDelaySec deve ser um número entre ${LOCAL_RADIO_MIN_DELAY_SEC} e ${LOCAL_RADIO_MAX_DELAY_SEC}`,
      };
    }
    patch.localRadioDelaySec = Math.round(raw.localRadioDelaySec * 2) / 2;
  }

  if (raw.gesture !== undefined) {
    if (!raw.gesture || typeof raw.gesture !== 'object' || Array.isArray(raw.gesture)) {
      return { ok: false, error: 'gesture deve ser um objeto' };
    }
    const g = raw.gesture as Record<string, unknown>;
    const gesturePatch: Partial<KioskGestureSettings> = {};
    if (g.enabled !== undefined) {
      if (typeof g.enabled !== 'boolean') return { ok: false, error: 'gesture.enabled deve ser booleano' };
      gesturePatch.enabled = g.enabled;
    }
    if (g.resolution !== undefined) {
      if (typeof g.resolution !== 'string' || !GESTURE_RES_SET.has(g.resolution)) {
        return { ok: false, error: `gesture.resolution deve ser ${GESTURE_RESOLUTIONS.join(', ')}` };
      }
      gesturePatch.resolution = g.resolution as GestureResolutionId;
    }
    if (g.hudMode !== undefined) {
      if (typeof g.hudMode !== 'string' || !GESTURE_HUD_SET.has(g.hudMode)) {
        return { ok: false, error: `gesture.hudMode deve ser ${GESTURE_HUD_MODES.join(', ')}` };
      }
      gesturePatch.hudMode = g.hudMode as GestureHudMode;
    }
    if (g.dwellMs !== undefined) {
      if (typeof g.dwellMs !== 'number' || !Number.isFinite(g.dwellMs) || g.dwellMs < 180 || g.dwellMs > 700) {
        return { ok: false, error: 'gesture.dwellMs deve ser um número entre 180 e 700' };
      }
      gesturePatch.dwellMs = Math.round(g.dwellMs);
    }
    if (g.minHandScale !== undefined) {
      if (
        typeof g.minHandScale !== 'number' ||
        !Number.isFinite(g.minHandScale) ||
        g.minHandScale < 0.05 ||
        g.minHandScale > 0.35
      ) {
        return { ok: false, error: 'gesture.minHandScale deve ser um número entre 0.05 e 0.35' };
      }
      gesturePatch.minHandScale = Number(g.minHandScale.toFixed(2));
    }
    if (g.longRange !== undefined) {
      if (typeof g.longRange !== 'boolean') return { ok: false, error: 'gesture.longRange deve ser booleano' };
      gesturePatch.longRange = g.longRange;
    }
    if (Object.keys(gesturePatch).length > 0) {
      patch.gesture = gesturePatch;
    }
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: 'Informe ao menos uma configuração do Kiosk para atualizar' };
  }

  return { ok: true, patch };
}
