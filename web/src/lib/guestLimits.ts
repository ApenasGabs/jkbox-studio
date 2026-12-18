import type { SearchSource } from './api';
import { formatTime } from './format';
import type {
  ExplicitFilterConfig,
  GuestLimitsConfig,
  NowPlaying,
  QueueEntry,
  SearchResult,
  Track,
} from './types';

export const DEFAULT_GUEST_LIMITS: GuestLimitsConfig = {
  maxDurationSec: 600,
  maxActivePerGuest: 3,
  repeatCooldownMin: 30,
};

export interface GuestLimitBlock {
  reason: 'duration' | 'active' | 'repeat' | 'explicit_blocked';
  buttonLabel: string;
  title: string;
}

export interface EvaluateGuestLimitInput {
  isHost: boolean;
  guestLimits?: GuestLimitsConfig | null;
  explicitFilter?: ExplicitFilterConfig | null;
  clientId: string;
  nowPlaying: NowPlaying | null;
  queue: readonly QueueEntry[];
  history?: readonly QueueEntry[];
  now?: number;
}

function sameTrack(result: SearchResult, track: Track): boolean {
  if (result.trackId && result.trackId === track.id) return true;
  return result.source === track.source && result.sourceId === track.sourceId;
}

/**
 * Evaluates whether a guest should be blocked from requesting `result` on `/remote` (#144).
 * Host requests (`isHost === true`) and votes on already-queued tracks are never blocked.
 */
export function evaluateGuestLimit(result: SearchResult, input: EvaluateGuestLimitInput): GuestLimitBlock | null {
  if (input.isHost) return null;

  if (input.explicitFilter?.blockExplicit && result.explicit) {
    return {
      reason: 'explicit_blocked',
      buttonLabel: 'Bloqueada',
      title: 'Bloqueada pelo Host (conteúdo explícito).',
    };
  }

  const limits = input.guestLimits ?? DEFAULT_GUEST_LIMITS;
  const alreadyQueued = input.queue.some((entry) => sameTrack(result, entry.track));
  if (alreadyQueued) return null;

  if (limits.maxDurationSec != null && result.durationSec != null && result.durationSec > limits.maxDurationSec) {
    const maxMin = Math.round(limits.maxDurationSec / 60);
    return {
      reason: 'duration',
      buttonLabel: `Máx. ${maxMin} min`,
      title: `Faixa muito longa (${formatTime(result.durationSec)}). Limite para convidados: ${maxMin} min.`,
    };
  }

  if (limits.repeatCooldownMin != null) {
    if (input.nowPlaying && sameTrack(result, input.nowPlaying.item.track)) {
      return {
        reason: 'repeat',
        buttonLabel: 'Tocando agora',
        title: `Esta música está tocando agora. Aguarde ${limits.repeatCooldownMin} min para pedir novamente.`,
      };
    }
    const now = input.now ?? Date.now();
    const windowMs = limits.repeatCooldownMin * 60_000;
    const recent = (input.history ?? []).find((entry) => {
      if (!sameTrack(result, entry.track)) return false;
      const playedAt = entry.finishedAt ?? entry.addedAt;
      return now - playedAt < windowMs;
    });
    if (recent) {
      const playedAt = recent.finishedAt ?? recent.addedAt;
      const remainingMin = Math.max(1, Math.ceil((windowMs - (now - playedAt)) / 60_000));
      return {
        reason: 'repeat',
        buttonLabel: 'Tocada há pouco',
        title: `Esta música tocou há pouco tempo. Aguarde ${remainingMin} min para pedir novamente.`,
      };
    }
  }

  if (limits.maxActivePerGuest != null && input.clientId) {
    const activeCount =
      (input.nowPlaying?.item.requesterId === input.clientId ? 1 : 0) +
      input.queue.filter((entry) => entry.requesterId === input.clientId).length;
    if (activeCount >= limits.maxActivePerGuest) {
      return {
        reason: 'active',
        buttonLabel: `Limite (${activeCount}/${limits.maxActivePerGuest})`,
        title: `Você atingiu o limite de ${limits.maxActivePerGuest} pedidos ativos na fila.`,
      };
    }
  }

  return null;
}

const ALL_SEARCH_TABS: { id: SearchSource; label: string }[] = [
  { id: 'all', label: 'Tudo' },
  { id: 'youtube', label: 'YouTube' },
  { id: 'spotify', label: 'Spotify' },
  { id: 'local', label: 'Acervo' },
];

/**
 * Returns visible search source tabs:
 * - Host sees Tudo, YouTube, Spotify (if configured), and Acervo.
 * - Guests see unified Tudo and direct Acervo access, hiding technical YouTube/Spotify filters (#144).
 */
export function getVisibleSearchTabs(isHost: boolean, spotifyConfigured: boolean): { id: SearchSource; label: string }[] {
  if (!isHost) {
    return ALL_SEARCH_TABS.filter((t) => t.id === 'all' || t.id === 'local');
  }
  return ALL_SEARCH_TABS.filter((t) => t.id !== 'spotify' || spotifyConfigured);
}
