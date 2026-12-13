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

export type GuestOrderState = 'downloading' | 'queued' | 'playing' | 'error';

export const MY_ORDERS_PREVIEW_LIMIT = 3;
export const MY_ORDERS_COLLAPSED_KEY = 'jkbox.myOrdersCollapsed';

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
 * Builds the guest's active "Meus pedidos" list:
 * `tocando agora`, `baixando`, `na fila`, and `com erro`.
 * Already-played tracks remain exclusively in the Histórico tab.
 */
export function buildGuestOrders({
  clientId,
  nowPlaying,
  queue,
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

  const playableQueue: QueueEntry[] = [];
  const playableIndexById = new Map<number, number>();
  for (const entry of queue) {
    if (seenIds.has(entry.id)) continue;
    const live = downloads[entry.trackId];
    const dlStatus = live?.status ?? entry.track.status;
    const hasDownloadError = !isSpotifyOutput && dlStatus === 'error';
    if (!hasDownloadError) {
      playableIndexById.set(entry.id, playableQueue.length);
      playableQueue.push(entry);
    }
  }

  const etas = computeQueueEtas(playableQueue, currentRemainingSec);
  queue.forEach((entry) => {
    if (entry.requesterId !== clientId || seenIds.has(entry.id)) return;
    seenIds.add(entry.id);
    const live = downloads[entry.trackId];
    const dlStatus = live?.status ?? entry.track.status;
    const rawProgress = live?.progress ?? entry.track.progress ?? 0;
    const hasDownloadError = !isSpotifyOutput && dlStatus === 'error';
    const isDownloading = !isSpotifyOutput && (dlStatus === 'downloading' || dlStatus === 'pending');
    const orderState: GuestOrderState = hasDownloadError ? 'error' : isDownloading ? 'downloading' : 'queued';
    const stateLabel = hasDownloadError ? 'Com erro' : isDownloading ? 'Baixando' : 'Na fila';
    const playableIdx = playableIndexById.get(entry.id);
    const etaSec = hasDownloadError || playableIdx === undefined ? null : (etas[playableIdx] ?? null);
    const etaLabel = formatEta(etaSec);
    orders.push({
      entry,
      orderState,
      stateLabel,
      position: hasDownloadError || playableIdx === undefined ? null : playableIdx + 1,
      etaSec,
      etaLabel,
      progress: isDownloading ? Math.round(rawProgress * 100) : null,
      canCancel: true,
      hasDownloadError,
    });
  });

  return orders;
}

/** Formats a compact summary of active guest orders for the collapsed header. */
export function formatGuestOrdersSummary(orders: readonly GuestOrderItem[]): string {
  let playing = 0;
  let downloading = 0;
  let queued = 0;
  let error = 0;

  for (const order of orders) {
    if (order.orderState === 'playing') playing += 1;
    else if (order.orderState === 'downloading') downloading += 1;
    else if (order.orderState === 'queued') queued += 1;
    else if (order.orderState === 'error') error += 1;
  }

  const parts: string[] = [];
  if (playing > 0) parts.push(`${playing} tocando agora`);
  if (downloading > 0) parts.push(`${downloading} baixando`);
  if (queued > 0) parts.push(`${queued} na fila`);
  if (error > 0) parts.push(`${error} com erro`);
  return parts.join(' · ');
}

export interface GuestOrdersPreview {
  visibleOrders: GuestOrderItem[];
  hasMore: boolean;
  hiddenCount: number;
}

/** Caps the visible "Meus pedidos" list to keep the main queue visible without scrolling. */
export function sliceGuestOrdersPreview(
  orders: readonly GuestOrderItem[],
  showAll: boolean,
  limit = MY_ORDERS_PREVIEW_LIMIT,
): GuestOrdersPreview {
  if (showAll || orders.length <= limit) {
    return { visibleOrders: [...orders], hasMore: orders.length > limit, hiddenCount: 0 };
  }
  return {
    visibleOrders: orders.slice(0, limit),
    hasMore: true,
    hiddenCount: orders.length - limit,
  };
}

function resolveBrowserStorage(): Storage | null {
  if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') return null;
  return window.localStorage;
}

/** Reads the persisted collapsed state for "Meus pedidos". */
export function readMyOrdersCollapsed(storage?: Pick<Storage, 'getItem'> | null): boolean {
  const target = storage ?? resolveBrowserStorage();
  if (!target) return false;
  try {
    return target.getItem(MY_ORDERS_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

/** Persists the collapsed state for "Meus pedidos". */
export function writeMyOrdersCollapsed(collapsed: boolean, storage?: Pick<Storage, 'setItem'> | null): void {
  const target = storage ?? resolveBrowserStorage();
  if (!target) return;
  try {
    target.setItem(MY_ORDERS_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

/** Flips the collapsed state for "Meus pedidos" and persists the next value. */
export function toggleMyOrdersCollapsedState(
  current: boolean,
  storage?: Pick<Storage, 'setItem'> | null,
): boolean {
  const next = !current;
  writeMyOrdersCollapsed(next, storage);
  return next;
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
