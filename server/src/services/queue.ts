import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Db } from '../db.js';
import { orderQueue, pickNextPlayableWithBoost, voteBoostPercent } from '../lib/fairQueue.js';
import { SMART_SHUFFLE_REQUESTER_ID } from '../lib/smartShuffle.js';
import type { JukeboxState, NowPlaying, QueueEntryView, QueueItem, QueueStatus, Track } from '../types.js';
import type { TrackRepository } from './tracks.js';

interface QueueRow {
  id: number;
  track_id: string;
  requester_id: string;
  requester_name: string;
  added_at: number;
  status: QueueStatus;
  started_at: number | null;
  finished_at: number | null;
  pinned_by_host: number;
  host_order: number | null;
}

export class QueueError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface QueueEvents {
  change: [];
  cleared: [];
  progress: [positionSec: number, paused: boolean];
  started: [entry: QueueEntryView];
  ended: [entry: QueueEntryView];
  drained: [];
}

export interface EnqueueOptions {
  playNext?: boolean;
}

export interface EnqueueResult {
  item: QueueEntryView;
  /** The track was already in the queue; the request counted as a vote (or moved to play-next for Host). */
  duplicate: boolean;
}

function sanitizeRequesterName(name: string): string {
  return name.trim().slice(0, 40) || 'Convidado';
}

export interface ClearQueueResult {
  removed: number;
  undoToken: string | null;
}

export interface RestoreQueueResult {
  restored: number;
}

/** Collaborative queue + playback state machine. The kiosk browser does the actual audio playback. */
export class QueueService extends EventEmitter<QueueEvents> {
  private positionSec = 0;
  private paused = false;
  private lastAddedAt = 0;
  private lastClearedQueue: { token: string; ids: number[]; maxClearedId: number; expiresAt: number } | null = null;
  private playablePredicate: (track: Track) => boolean = (track) => track.status === 'ready';

  constructor(
    private readonly db: Db,
    private readonly tracks: TrackRepository,
  ) {
    super();
  }

  /** Allows playback backends (e.g. Spotify Connect) to start tracks that don't require local download. */
  setPlayablePredicate(predicate: (track: Track) => boolean): void {
    this.playablePredicate = predicate;
  }

  /** True when at least one queued item satisfies the current playback backend's playable predicate. */
  hasPlayableQueued(): boolean {
    return this.ordered().some((entry) => this.playablePredicate(entry.track));
  }

  /** True when nothing is playing and no queued item can start immediately. */
  isIdleWithoutPlayable(): boolean {
    return !this.currentRow() && !this.hasPlayableQueued();
  }

  enqueue(trackId: string, requesterId: string, requesterName: string, options: EnqueueOptions = {}): EnqueueResult {
    if (!this.tracks.get(trackId)) throw new QueueError('Faixa não encontrada', 404);
    const playNext = options.playNext === true;
    const existing = this.db
      .prepare("SELECT * FROM queue WHERE track_id = ? AND status IN ('queued', 'playing') LIMIT 1")
      .get(trackId) as QueueRow | undefined;
    if (existing) {
      if (existing.status === 'queued') {
        if (playNext) {
          const topOrder = this.nextTopHostOrder(existing.id);
          this.db
            .prepare('UPDATE queue SET pinned_by_host = 1, host_order = ? WHERE id = ?')
            .run(topOrder, existing.id);
          this.advanceIfIdle();
          this.emit('change');
          return { item: this.view(this.getRow(existing.id)!), duplicate: true };
        }
        if (existing.requester_id !== requesterId) {
          this.addVote(existing.id, requesterId);
          this.emit('change');
        }
      }
      return { item: this.view(this.getRow(existing.id)!), duplicate: true };
    }
    const cleanName = sanitizeRequesterName(requesterName);
    const now = Math.max(Date.now(), this.lastAddedAt + 1);
    this.lastAddedAt = now;
    const result = playNext
      ? this.db
          .prepare(
            'INSERT INTO queue (track_id, requester_id, requester_name, added_at, pinned_by_host, host_order) VALUES (?, ?, ?, ?, 1, ?)',
          )
          .run(trackId, requesterId, cleanName, now, this.nextTopHostOrder())
      : this.db
          .prepare('INSERT INTO queue (track_id, requester_id, requester_name, added_at) VALUES (?, ?, ?, ?)')
          .run(trackId, requesterId, cleanName, now);
    const insertedId = Number(result.lastInsertRowid);
    this.advanceIfIdle();
    this.emit('change');
    return { item: this.view(this.getRow(insertedId)!), duplicate: false };
  }

  /** Promotes an already-queued item to #1 of the Host sovereign block. */
  playNext(queueId: number): QueueEntryView {
    const row = this.getRow(queueId);
    if (!row || row.status !== 'queued') throw new QueueError('Item não está na fila', 404);
    const topOrder = this.nextTopHostOrder(queueId);
    this.db.prepare('UPDATE queue SET pinned_by_host = 1, host_order = ? WHERE id = ?').run(topOrder, queueId);
    this.advanceIfIdle();
    this.emit('change');
    return this.view(this.getRow(queueId)!);
  }

  /** Reorders queued items atomically by explicit ID sequence, pinning the affected prefix so the Host order holds. */
  reorderByIds(orderedIds: readonly number[]): QueueEntryView[] {
    const current = this.ordered();
    if (current.length === 0 && orderedIds.length === 0) return [];
    if (orderedIds.length === 0) throw new QueueError('orderedIds não pode ser vazio', 400);

    const seen = new Set<number>();
    for (const id of orderedIds) {
      if (seen.has(id)) throw new QueueError('orderedIds contém IDs duplicados', 400);
      seen.add(id);
    }

    const byId = new Map(current.map((entry) => [entry.id, entry]));
    const desired: QueueEntryView[] = [];
    for (const id of orderedIds) {
      const entry = byId.get(id);
      if (!entry) throw new QueueError('Item não está na fila', 404);
      desired.push(entry);
    }
    for (const entry of current) {
      if (!seen.has(entry.id)) desired.push(entry);
    }

    return this.applyDesiredOrder(desired, current);
  }

  /** Moves a single queued item to `toIndex` (0-based) atomically, marking items up to `toIndex` as Host-pinned. */
  moveItem(queueId: number, toIndex: number): QueueEntryView[] {
    const current = this.ordered();
    const fromIndex = current.findIndex((entry) => entry.id === queueId);
    if (fromIndex === -1) throw new QueueError('Item não está na fila', 404);
    const clampedTo = Math.max(0, Math.min(current.length - 1, Math.trunc(toIndex)));
    const desired = [...current];
    const [moved] = desired.splice(fromIndex, 1);
    desired.splice(clampedTo, 0, moved);
    return this.applyDesiredOrder(desired, current, clampedTo);
  }

  /** Toggles the voter's vote on a queued item. Returns whether the vote is now active. */
  vote(queueId: number, voterId: string): boolean {
    const row = this.getRow(queueId);
    if (!row || row.status !== 'queued') throw new QueueError('Item não está na fila', 404);
    const had = this.db.prepare('SELECT 1 FROM votes WHERE queue_id = ? AND voter_id = ?').get(queueId, voterId);
    if (had) this.db.prepare('DELETE FROM votes WHERE queue_id = ? AND voter_id = ?').run(queueId, voterId);
    else this.addVote(queueId, voterId);
    this.emit('change');
    return !had;
  }

  remove(queueId: number, requesterId: string, isHost: boolean): void {
    const row = this.getRow(queueId);
    if (!row || (row.status !== 'queued' && row.status !== 'playing')) throw new QueueError('Item não está na fila', 404);
    if (!isHost && row.requester_id !== requesterId) {
      throw new QueueError('Apenas quem pediu a música ou o host pode removê-la', 403);
    }
    if (row.status === 'playing') {
      this.finishCurrent('removed');
      const advanced = this.advanceIfIdle();
      this.emit('change');
      if (!advanced && this.isIdleWithoutPlayable()) this.emit('drained');
    } else {
      this.setStatus(queueId, 'removed');
      this.emit('change');
      if (this.isIdleWithoutPlayable()) this.emit('drained');
    }
  }

  /** Deletes pending (`queued`) entries for the given track IDs before track removal. */
  removeQueuedByTrackIds(trackIds: string[]): number {
    if (trackIds.length === 0) return 0;
    const placeholders = trackIds.map(() => '?').join(', ');
    const result = this.db
      .prepare(`DELETE FROM queue WHERE status = 'queued' AND track_id IN (${placeholders})`)
      .run(...trackIds);
    return Number(result.changes);
  }

  /** Marks specific queued IDs as `cleared` without opening an undo snapshot or emitting `change`. */
  clearQueuedByIds(ids: readonly number[]): number {
    if (ids.length === 0) return 0;
    const placeholders = ids.map(() => '?').join(', ');
    const result = this.db
      .prepare(`UPDATE queue SET status = 'cleared', finished_at = ? WHERE status = 'queued' AND id IN (${placeholders})`)
      .run(Date.now(), ...ids);
    return Number(result.changes);
  }

  /** Removes all queued items whose track download failed (`status = 'error'`). */
  clearFailed(): number {
    const result = this.db
      .prepare(
        `UPDATE queue SET status = 'removed', finished_at = ?
         WHERE status = 'queued'
           AND track_id IN (SELECT id FROM tracks WHERE status = 'error')`,
      )
      .run(Date.now());
    const removed = Number(result.changes);
    if (removed > 0) this.emit('change');
    return removed;
  }

  /** True while the undo window for the most recent `clearQueue` call is still active. */
  hasActiveClearUndo(now = Date.now()): boolean {
    return this.lastClearedQueue !== null && now <= this.lastClearedQueue.expiresAt;
  }

  /** Removes all waiting (`status = 'queued'`) items without interrupting `nowPlaying` or deleting tracks. */
  clearQueue(undoTtlMs = 30_000): ClearQueueResult {
    const rows = this.db.prepare("SELECT id FROM queue WHERE status = 'queued'").all() as Array<{ id: number }>;
    if (rows.length === 0) return { removed: 0, undoToken: null };

    const ids = rows.map((row) => row.id);
    const maxClearedId = Math.max(...ids);
    const token = randomUUID();
    const now = Date.now();

    // Use `cleared` (not `removed`) so batch-cleared items are excluded from Smart Shuffle's rejected history.
    this.db.prepare("UPDATE queue SET status = 'cleared', finished_at = ? WHERE status = 'queued'").run(now);
    this.lastClearedQueue = { token, ids, maxClearedId, expiresAt: now + undoTtlMs };

    this.emit('cleared');
    this.emit('change');
    if (this.isIdleWithoutPlayable()) this.emit('drained');
    return { removed: ids.length, undoToken: token };
  }

  /** Restores the items removed by the most recent `clearQueue` call, preserving their original order and votes. */
  restoreClearedQueue(undoToken: string): RestoreQueueResult {
    const snapshot = this.lastClearedQueue;
    if (!undoToken || !snapshot || snapshot.token !== undoToken) {
      throw new QueueError('Nada para desfazer ou solicitação expirada', 409);
    }
    if (Date.now() > snapshot.expiresAt) {
      this.lastClearedQueue = null;
      throw new QueueError('Tempo para desfazer expirou', 410);
    }

    this.lastClearedQueue = null;
    const now = Date.now();
    const restoreStmt = this.db.prepare(
      `UPDATE queue
       SET status = 'queued', finished_at = NULL
       WHERE id = ?
         AND status = 'cleared'
         AND EXISTS (SELECT 1 FROM tracks WHERE id = queue.track_id)
         AND NOT EXISTS (
           SELECT 1 FROM queue q2
           WHERE q2.track_id = queue.track_id
             AND q2.status IN ('queued', 'playing')
         )`,
    );

    let removedSmartAfterClear = 0;
    const restoredIds: number[] = [];
    this.db.exec('BEGIN');
    try {
      // Remove any Smart Shuffle suggestions added after the clear before restoring the snapshot.
      const smartCleanup = this.db
        .prepare(
          `UPDATE queue
           SET status = 'cleared', finished_at = ?
           WHERE status = 'queued'
             AND requester_id = ?
             AND id > ?`,
        )
        .run(now, SMART_SHUFFLE_REQUESTER_ID, snapshot.maxClearedId);
      removedSmartAfterClear = Number(smartCleanup.changes);

      // Snapshot Host-pinned items created during the undo window so restored pins never collide on `host_order`.
      const existingPinnedIds = (
        this.db
          .prepare(
            `SELECT id FROM queue
             WHERE status = 'queued' AND pinned_by_host = 1
             ORDER BY COALESCE(host_order, 2147483647) ASC, added_at ASC, id ASC`,
          )
          .all() as Array<{ id: number }>
      ).map((r) => r.id);

      for (const id of snapshot.ids) {
        if (Number(restoreStmt.run(id).changes) > 0) {
          restoredIds.push(id);
        }
      }

      if (existingPinnedIds.length > 0 && restoredIds.length > 0) {
        const placeholders = restoredIds.map(() => '?').join(', ');
        const restoredPinnedIds = (
          this.db
            .prepare(
              `SELECT id FROM queue
               WHERE id IN (${placeholders})
                 AND status = 'queued'
                 AND pinned_by_host = 1
               ORDER BY COALESCE(host_order, 2147483647) ASC, added_at ASC, id ASC`,
            )
            .all(...restoredIds) as Array<{ id: number }>
        ).map((r) => r.id);

        if (restoredPinnedIds.length > 0) {
          const mergedPinnedIds = [...existingPinnedIds, ...restoredPinnedIds];
          const updateHostOrder = this.db.prepare('UPDATE queue SET host_order = ? WHERE id = ?');
          for (let i = 0; i < mergedPinnedIds.length; i++) {
            updateHostOrder.run(i, mergedPinnedIds[i]);
          }
        }
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const restored = restoredIds.length;
    if (restored > 0) {
      const advanced = this.advanceIfIdle();
      if (!advanced) this.emit('change');
    } else if (removedSmartAfterClear > 0) {
      this.emit('change');
    }
    return { restored };
  }

  /**
   * Removes all queued items from `requesterId` that are neither Host-pinned nor voted (`votes` table).
   * Items pinned by Host or with >= 1 vote are preserved ("adopted" by the party).
   */
  purgeUnvotedByRequester(requesterId: string): number {
    const result = this.db
      .prepare(
        `UPDATE queue SET status = 'removed', finished_at = ?
         WHERE status = 'queued'
           AND requester_id = ?
           AND pinned_by_host = 0
           AND NOT EXISTS (SELECT 1 FROM votes WHERE votes.queue_id = queue.id)`,
      )
      .run(Date.now(), requesterId);
    const removed = Number(result.changes);
    if (removed > 0) this.emit('change');
    return removed;
  }

  skip(random?: () => number): void {
    if (!this.currentRow()) return;
    this.finishCurrent('played');
    const advanced = this.advanceIfIdle(random);
    this.emit('change');
    if (!advanced && this.isIdleWithoutPlayable()) this.emit('drained');
  }

  /**
   * Skips the current track because the active output can't play it (#94). The row is kept as
   * `skipped_unavailable` so it never shows up in "Já tocou". Returns the skipped entry.
   */
  skipUnavailable(random?: () => number): QueueEntryView | null {
    const current = this.currentRow();
    if (!current) return null;
    this.finishCurrent('skipped_unavailable');
    const skipped = this.view(this.getRow(current.id)!);
    const advanced = this.advanceIfIdle(random);
    this.emit('change');
    if (!advanced && this.isIdleWithoutPlayable()) this.emit('drained');
    return skipped;
  }

  /** Called by the kiosk or Spotify poller when a track reaches its natural end (idempotent per item). */
  ended(queueId: number, random?: () => number): void {
    const current = this.currentRow();
    if (!current || current.id !== queueId) return;
    const finished = this.view(current);
    this.skip(random);
    this.emit('ended', finished);
  }

  /**
   * Adopts an externally-started track (e.g. Spotify Auto-DJ) directly as `nowPlaying`
   * when the queue is completely idle, without emitting `started` to avoid restarting playback.
   */
  adoptPlaying(trackId: string, requesterId: string, requesterName: string, positionSec = 0): QueueEntryView | null {
    if (!this.tracks.get(trackId)) throw new QueueError('Faixa não encontrada', 404);
    if (this.currentRow() || this.ordered().length > 0) return null;
    const safePos = Number.isFinite(positionSec) && positionSec > 0 ? positionSec : 0;
    const now = Date.now();
    const startedAt = now - Math.round(safePos * 1000);
    const result = this.db
      .prepare("INSERT INTO queue (track_id, requester_id, requester_name, added_at, status, started_at) VALUES (?, ?, ?, ?, 'playing', ?)")
      .run(trackId, requesterId, sanitizeRequesterName(requesterName), now, startedAt);
    this.positionSec = safePos;
    this.paused = false;
    const entry = this.view(this.getRow(Number(result.lastInsertRowid))!);
    this.emit('change');
    return entry;
  }

  reportProgress(positionSec: number, paused: boolean): void {
    if (!this.currentRow()) return;
    this.positionSec = Math.max(0, positionSec);
    this.paused = paused;
    this.emit('progress', this.positionSec, this.paused);
  }

  /** Starts the next ready track when nothing is playing. Called when downloads finish. */
  advanceIfIdle(random: () => number = Math.random): boolean {
    if (this.currentRow()) return false;
    const playable = this.ordered().filter((entry) => this.playablePredicate(entry.track));
    const next = pickNextPlayableWithBoost(playable, random);
    if (!next) return false;
    this.db.prepare("UPDATE queue SET status = 'playing', started_at = ? WHERE id = ?").run(Date.now(), next.id);
    this.positionSec = 0;
    this.paused = false;
    const started = this.view(this.getRow(next.id)!);
    this.emit('change');
    this.emit('started', started);
    return true;
  }

  state(): JukeboxState {
    const current = this.currentRow();
    const nowPlaying: NowPlaying | null = current
      ? {
          item: this.view(current),
          startedAt: current.started_at ?? Date.now(),
          positionSec: this.positionSec,
          paused: this.paused,
        }
      : null;
    return { nowPlaying, queue: this.ordered() };
  }

  history(limit = 30, requesterId?: string): QueueEntryView[] {
    const safeLimit = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.trunc(limit))) : 30;
    const cleanRequesterId = requesterId?.trim();
    const rows = cleanRequesterId
      ? (this.db
          .prepare(
            "SELECT * FROM queue WHERE status = 'played' AND requester_id = ? ORDER BY finished_at DESC, id DESC LIMIT ?",
          )
          .all(cleanRequesterId, safeLimit) as unknown as QueueRow[])
      : (this.db
          .prepare("SELECT * FROM queue WHERE status = 'played' ORDER BY finished_at DESC, id DESC LIMIT ?")
          .all(safeLimit) as unknown as QueueRow[]);
    return rows.map((row) => this.view(row));
  }

  /** Returns recently played/started-and-removed track IDs (most recent first) for Auto-DJ deduplication. */
  recentTrackIds(limit = 30): string[] {
    const rows = this.db
      .prepare(
        `SELECT track_id FROM queue
         WHERE status = 'played' OR (status = 'removed' AND started_at IS NOT NULL)
         ORDER BY finished_at DESC, id DESC
         LIMIT ?`,
      )
      .all(limit) as unknown as { track_id: string }[];
    return rows.map((r) => r.track_id);
  }

  /** Returns recently played/started-and-removed queue entries (most recent first). */
  recentEntries(limit = 30): QueueEntryView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM queue
         WHERE status = 'played' OR (status = 'removed' AND started_at IS NOT NULL)
         ORDER BY finished_at DESC, id DESC
         LIMIT ?`,
      )
      .all(limit) as unknown as QueueRow[];
    return rows.map((row) => this.view(row));
  }

  /** Returns recently played/started-and-removed Track objects (most recent first). */
  recentTracks(limit = 30): Track[] {
    return this.recentTrackIds(limit)
      .map((id) => this.tracks.get(id))
      .filter((t): t is Track => t !== null);
  }

  /** Returns recently removed track IDs for a given requester (most recent first). */
  recentRemovedTrackIds(requesterId: string, limit = 20): string[] {
    const rows = this.db
      .prepare(
        `SELECT track_id FROM queue
         WHERE status = 'removed' AND requester_id = ?
         ORDER BY finished_at DESC, id DESC
         LIMIT ?`,
      )
      .all(requesterId, limit) as unknown as { track_id: string }[];
    return rows.map((r) => r.track_id);
  }

  private currentNonSmartStreak(): number {
    const recentRows = this.db
      .prepare(
        `SELECT requester_id FROM queue
         WHERE status IN ('playing', 'played')
         ORDER BY COALESCE(started_at, finished_at, added_at) DESC, id DESC
         LIMIT 10`,
      )
      .all() as unknown as { requester_id: string }[];
    let nonSmartStreak = 0;
    for (const r of recentRows) {
      if (r.requester_id === SMART_SHUFFLE_REQUESTER_ID) break;
      nonSmartStreak += 1;
    }
    return nonSmartStreak;
  }

  private ordered(): QueueEntryView[] {
    const rows = this.db
      .prepare("SELECT * FROM queue WHERE status = 'queued'")
      .all() as unknown as QueueRow[];
    return orderQueue(
      rows.map((row) => this.view(row)),
      { nonSmartStreak: this.currentNonSmartStreak() },
    );
  }

  private currentRow(): QueueRow | undefined {
    return this.db.prepare("SELECT * FROM queue WHERE status = 'playing' LIMIT 1").get() as QueueRow | undefined;
  }

  private finishCurrent(status: 'played' | 'removed' | 'skipped_unavailable'): void {
    this.db
      .prepare("UPDATE queue SET status = ?, finished_at = ? WHERE status = 'playing'")
      .run(status, Date.now());
    this.positionSec = 0;
    this.paused = false;
  }

  private getRow(id: number): QueueRow | undefined {
    return this.db.prepare('SELECT * FROM queue WHERE id = ?').get(id) as QueueRow | undefined;
  }

  private setStatus(id: number, status: QueueStatus): void {
    this.db.prepare('UPDATE queue SET status = ?, finished_at = ? WHERE id = ?').run(status, Date.now(), id);
  }

  private addVote(queueId: number, voterId: string): void {
    this.db
      .prepare('INSERT OR IGNORE INTO votes (queue_id, voter_id, created_at) VALUES (?, ?, ?)')
      .run(queueId, voterId, Date.now());
  }

  private nextTopHostOrder(excludeId?: number): number {
    const row = (
      excludeId !== undefined
        ? this.db
            .prepare(
              "SELECT MIN(host_order) AS min_order FROM queue WHERE status = 'queued' AND pinned_by_host = 1 AND id != ?",
            )
            .get(excludeId)
        : this.db
            .prepare("SELECT MIN(host_order) AS min_order FROM queue WHERE status = 'queued' AND pinned_by_host = 1")
            .get()
    ) as { min_order: number | null } | undefined;
    return row?.min_order != null ? row.min_order - 1 : 0;
  }

  private applyDesiredOrder(
    desired: QueueEntryView[],
    current: QueueEntryView[],
    minPinnedIndex?: number,
  ): QueueEntryView[] {
    if (desired.length === 0) return [];
    const orderChanged = desired.some((item, idx) => item.id !== current[idx]?.id);
    let startK =
      minPinnedIndex !== undefined
        ? Math.min(desired.length - 1, Math.max(0, minPinnedIndex))
        : orderChanged
          ? 0
          : -1;
    for (let i = 0; i < desired.length; i++) {
      if (desired[i].pinnedByHost && i > startK) startK = i;
    }

    let pinUntil = desired.length - 1;
    const nonSmartStreak = this.currentNonSmartStreak();
    for (let k = startK; k < desired.length; k++) {
      const simulated = orderQueue(
        desired.map((item, idx) => ({
          ...item,
          pinnedByHost: idx <= k,
          hostOrder: idx <= k ? idx : null,
        })),
        { nonSmartStreak },
      );
      if (simulated.every((item, idx) => item.id === desired[idx].id)) {
        pinUntil = k;
        break;
      }
    }

    this.db.exec('BEGIN');
    try {
      const stmt = this.db.prepare('UPDATE queue SET pinned_by_host = ?, host_order = ? WHERE id = ?');
      for (let i = 0; i < desired.length; i++) {
        const pinned = i <= pinUntil ? 1 : 0;
        const hostOrder = i <= pinUntil ? i : null;
        stmt.run(pinned, hostOrder, desired[i].id);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    this.advanceIfIdle();
    this.emit('change');
    return this.ordered();
  }

  /** Counts active (`queued` or `playing`) requests owned by `requesterId`. */
  countActiveByRequester(requesterId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM queue WHERE requester_id = ? AND status IN ('queued', 'playing')")
      .get(requesterId) as { n: number } | undefined;
    return Number(row?.n ?? 0);
  }

  /** True when `trackId` is currently queued or playing (so a guest request is deduplicated / counted as a vote). */
  isTrackQueued(trackId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS found FROM queue WHERE track_id = ? AND status IN ('queued', 'playing') LIMIT 1")
      .get(trackId) as { found: number } | undefined;
    return Boolean(row);
  }

  /**
   * Checks whether `trackId` is currently playing or finished playing within the last `cooldownMin` minutes.
   */
  isTrackInRepeatCooldown(
    trackId: string,
    cooldownMin: number,
    now = Date.now(),
  ): { blocked: boolean; reason?: 'playing' | 'played'; remainingMin?: number } {
    const playing = this.db
      .prepare("SELECT 1 AS found FROM queue WHERE track_id = ? AND status = 'playing' LIMIT 1")
      .get(trackId) as { found: number } | undefined;
    if (playing) {
      return { blocked: true, reason: 'playing', remainingMin: cooldownMin };
    }
    const recent = this.db
      .prepare(
        "SELECT COALESCE(finished_at, started_at, added_at) AS played_at FROM queue WHERE track_id = ? AND status = 'played' ORDER BY COALESCE(finished_at, started_at, added_at) DESC LIMIT 1",
      )
      .get(trackId) as { played_at: number } | undefined;
    if (!recent) return { blocked: false };
    const elapsedMs = now - recent.played_at;
    const windowMs = cooldownMin * 60_000;
    if (elapsedMs < windowMs) {
      return {
        blocked: true,
        reason: 'played',
        remainingMin: Math.max(1, Math.ceil((windowMs - elapsedMs) / 60_000)),
      };
    }
    return { blocked: false };
  }

  private view(row: QueueRow): QueueEntryView {
    const voters = (
      this.db.prepare('SELECT voter_id FROM votes WHERE queue_id = ?').all(row.id) as unknown as { voter_id: string }[]
    ).map((v) => v.voter_id);
    const votes = voters.length;
    const item: QueueItem = {
      id: row.id,
      trackId: row.track_id,
      requesterId: row.requester_id,
      requesterName: row.requester_name,
      addedAt: row.added_at,
      ...(row.finished_at != null ? { finishedAt: row.finished_at } : {}),
      status: row.status,
      votes,
      voters,
      pinnedByHost: Boolean(row.pinned_by_host),
      hostOrder: row.host_order ?? null,
      boostChance: voteBoostPercent(votes),
    };
    return { ...item, track: this.tracks.get(row.track_id)! };
  }
}
