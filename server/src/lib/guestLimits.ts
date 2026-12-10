/** Server-persisted guest request limits configured by the Host (#144). */

export interface GuestLimitsConfig {
  /** Maximum track duration in seconds for guest requests (`null` = unlimited). */
  maxDurationSec: number | null;
  /** Maximum active (`queued` or `playing`) requests per guest (`null` = unlimited). */
  maxActivePerGuest: number | null;
  /** Cooldown in minutes before a recently played/playing track can be requested again (`null` = unlimited). */
  repeatCooldownMin: number | null;
}

export interface GuestLimitsPatch {
  maxDurationSec?: number | null;
  maxActivePerGuest?: number | null;
  repeatCooldownMin?: number | null;
}

export const DEFAULT_GUEST_LIMITS: GuestLimitsConfig = {
  maxDurationSec: 600,
  maxActivePerGuest: 3,
  repeatCooldownMin: 30,
};

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

function normalizeNullableInt(raw: unknown, fallback: number | null, min: number, max: number): number | null {
  if (raw === null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(clamp(raw, min, max));
  }
  return fallback;
}

export function normalizeGuestLimits(raw: unknown): GuestLimitsConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_GUEST_LIMITS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    maxDurationSec: normalizeNullableInt(obj.maxDurationSec, DEFAULT_GUEST_LIMITS.maxDurationSec, 60, 3600),
    maxActivePerGuest: normalizeNullableInt(obj.maxActivePerGuest, DEFAULT_GUEST_LIMITS.maxActivePerGuest, 1, 20),
    repeatCooldownMin: normalizeNullableInt(obj.repeatCooldownMin, DEFAULT_GUEST_LIMITS.repeatCooldownMin, 1, 240),
  };
}

export function mergeGuestLimits(current: GuestLimitsConfig, patch: GuestLimitsPatch): GuestLimitsConfig {
  return normalizeGuestLimits({
    maxDurationSec: patch.maxDurationSec !== undefined ? patch.maxDurationSec : current.maxDurationSec,
    maxActivePerGuest: patch.maxActivePerGuest !== undefined ? patch.maxActivePerGuest : current.maxActivePerGuest,
    repeatCooldownMin: patch.repeatCooldownMin !== undefined ? patch.repeatCooldownMin : current.repeatCooldownMin,
  });
}

export type ParseGuestLimitsResult =
  | { ok: true; patch: GuestLimitsPatch }
  | { ok: false; error: string };

export function parseGuestLimitsPatch(body: unknown): ParseGuestLimitsResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Corpo inválido' };
  }
  const raw = body as Record<string, unknown>;
  const patch: GuestLimitsPatch = {};

  if (raw.maxDurationSec !== undefined) {
    if (raw.maxDurationSec !== null && (typeof raw.maxDurationSec !== 'number' || !Number.isFinite(raw.maxDurationSec) || raw.maxDurationSec < 60 || raw.maxDurationSec > 3600)) {
      return { ok: false, error: 'maxDurationSec deve ser null ou um número entre 60 e 3600' };
    }
    patch.maxDurationSec = raw.maxDurationSec === null ? null : Math.round(raw.maxDurationSec);
  }

  if (raw.maxActivePerGuest !== undefined) {
    if (raw.maxActivePerGuest !== null && (typeof raw.maxActivePerGuest !== 'number' || !Number.isFinite(raw.maxActivePerGuest) || raw.maxActivePerGuest < 1 || raw.maxActivePerGuest > 20)) {
      return { ok: false, error: 'maxActivePerGuest deve ser null ou um número entre 1 e 20' };
    }
    patch.maxActivePerGuest = raw.maxActivePerGuest === null ? null : Math.round(raw.maxActivePerGuest);
  }

  if (raw.repeatCooldownMin !== undefined) {
    if (raw.repeatCooldownMin !== null && (typeof raw.repeatCooldownMin !== 'number' || !Number.isFinite(raw.repeatCooldownMin) || raw.repeatCooldownMin < 1 || raw.repeatCooldownMin > 240)) {
      return { ok: false, error: 'repeatCooldownMin deve ser null ou um número entre 1 e 240' };
    }
    patch.repeatCooldownMin = raw.repeatCooldownMin === null ? null : Math.round(raw.repeatCooldownMin);
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: 'Informe ao menos um limite de convidado para atualizar' };
  }

  return { ok: true, patch };
}
