import { computeQueueEtas, formatEta } from './eta';
import type { NowPlaying, QueueEntry, SpotifyFollowState, Track } from './types';
import type { DownloadInfo } from './useJukebox';

export type PredictedUpNextSource = 'spotify_follow' | 'auto_dj';

export interface PredictedUpNext {
  source: PredictedUpNextSource;
  label: string;
  tracks: Track[];
}

export interface ResolvePredictedUpNextOptions {
  isSpotifyFollow: boolean;
  spotifyFollow: SpotifyFollowState | null | undefined;
  autoDjEnabled: boolean;
  autoDjNext: Track | null | undefined;
}

/**
 * Resolves predicted upcoming tracks from Spotify Follow or Auto-DJ so "A seguir"
 * remains coherent even when the user request queue is empty.
 */
export function resolvePredictedUpNext({
  isSpotifyFollow,
  spotifyFollow,
  autoDjEnabled,
  autoDjNext,
}: ResolvePredictedUpNextOptions): PredictedUpNext | null {
  if (isSpotifyFollow) {
    const upNext = spotifyFollow?.upNext ?? [];
    if (upNext.length > 0) {
      return {
        source: 'spotify_follow',
        label: 'A seguir no Spotify',
        tracks: upNext,
      };
    }
    return null;
  }

  if (autoDjEnabled && autoDjNext) {
    return {
      source: 'auto_dj',
      label: 'A seguir · Auto-DJ',
      tracks: [autoDjNext],
    };
  }

  return null;
}

/**
 * Returns the queue tab label. Never displays "Fila (0)" when there is a predicted
 * next track from Auto-DJ or Spotify Follow.
 */
export function resolveQueueTabLabel(listedQueueLength: number, predictedUpNextCount: number): string {
  if (listedQueueLength > 0) return `Fila (${listedQueueLength})`;
  if (predictedUpNextCount > 0) return `A seguir (${predictedUpNextCount})`;
  return 'Fila (0)';
}

export type GuestOrderState = 'downloading' | 'queued' | 'playing' | 'played';

export interface GuestOrderItem {
  entry: QueueEntry;
  orderState: GuestOrderState;
  stateLabel: string;
  position: number | null;
  etaSec: number | null;
  etaLabel: string | null;
  progress: number | null;
  canCancel: boolean;
  hasDownloadError?: boolean;
}

export interface BuildGuestOrdersOptions {
  clientId: string;
  nowPlaying: NowPlaying | null | undefined;
  queue: readonly QueueEntry[];
  history: readonly QueueEntry[];
  downloads: Record<string, DownloadInfo>;
  currentRemainingSec: number | null;
  isSpotifyOutput: boolean;
}

/** Formats a compact wait estimate for a guest's queued request. */
export function formatGuestWaitMessage(position: number | null, etaLabel: string | null): string | null {
  if (position !== null && etaLabel) return `#${position} na fila · o seu toca em ${etaLabel}`;
  if (position !== null) return `#${position} na fila`;
  if (etaLabel) return `o seu toca em ${etaLabel}`;
  return null;
}

/**
 * Builds the guest's "Meus pedidos" list covering the full lifecycle:
 * `baixando → na fila → tocando → tocou`, with queue position, ETA, and cancelability.
 */
export function buildGuestOrders({
  clientId,
  nowPlaying,
  queue,
  history,
  downloads,
  currentRemainingSec,
  isSpotifyOutput,
}: BuildGuestOrdersOptions): GuestOrderItem[] {
  if (!clientId) return [];

  const orders: GuestOrderItem[] = [];
  const seenIds = new Set<number>();

  if (nowPlaying?.item && nowPlaying.item.requesterId === clientId) {
    seenIds.add(nowPlaying.item.id);
    orders.push({
      entry: nowPlaying.item,
      orderState: 'playing',
      stateLabel: 'Tocando agora',
      position: null,
      etaSec: 0,
      etaLabel: null,
      progress: null,
      canCancel: false,
    });
  }

  const etas = computeQueueEtas([...queue], currentRemainingSec);
  queue.forEach((entry, idx) => {
    if (entry.requesterId !== clientId || seenIds.has(entry.id)) return;
    seenIds.add(entry.id);
    const live = downloads[entry.trackId];
    const dlStatus = live?.status ?? entry.track.status;
    const rawProgress = live?.progress ?? entry.track.progress ?? 0;
    const hasDownloadError = !isSpotifyOutput && dlStatus === 'error';
    const isDownloading = !isSpotifyOutput && (dlStatus === 'downloading' || dlStatus === 'pending');
    const etaSec = etas[idx] ?? null;
    const etaLabel = formatEta(etaSec);
    orders.push({
      entry,
      orderState: isDownloading ? 'downloading' : 'queued',
      stateLabel: isDownloading ? 'Baixando' : 'Na fila',
      position: idx + 1,
      etaSec,
      etaLabel,
      progress: isDownloading ? Math.round(rawProgress * 100) : null,
      canCancel: true,
      hasDownloadError,
    });
  });

  for (const entry of history) {
    if (entry.requesterId !== clientId || seenIds.has(entry.id)) continue;
    if (entry.status !== 'played') continue;
    seenIds.add(entry.id);
    orders.push({
      entry,
      orderState: 'played',
      stateLabel: 'Tocou',
      position: null,
      etaSec: null,
      etaLabel: null,
      progress: null,
      canCancel: false,
    });
  }

  return orders;
}

/** Triggers `navigator.vibrate` safely when supported by the browser/device. */
export function triggerGuestVibrate(pattern: number | number[] = [200, 100, 200]): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false;
  try {
    return navigator.vibrate(pattern);
  } catch {
    return false;
  }
}
