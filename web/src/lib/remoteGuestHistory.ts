import type { QueueEntry } from './types';

export const GUEST_HISTORY_LIMIT = 20;

/**
 * Deduplicates played entries by track identity (`source:sourceId`), keeping the most
 * recent occurrence, and caps the list to `limit` items for a clean guest history.
 */
export function buildGuestHistory(entries: QueueEntry[], limit = GUEST_HISTORY_LIMIT): QueueEntry[] {
  const seen = new Set<string>();
  const result: QueueEntry[] = [];
  for (const entry of entries) {
    const key = `${entry.track.source}:${entry.track.sourceId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
    if (result.length >= limit) break;
  }
  return result;
}
