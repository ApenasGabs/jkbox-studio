import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { VideoMode } from '../config.js';
import { sanitizeYtdlpError, YtdlpError } from '../lib/ytdlpErrors.js';
import { DOWNLOAD_PRIORITIES, type DownloadPriority, type Track } from '../types.js';
import type { TrackRepository } from './tracks.js';
import type { MediaProvider } from './ytdlp.js';

export interface DownloadEvents {
  progress: [track: Track];
  ready: [track: Track];
  video: [track: Track];
  failed: [track: Track];
  /** Download queue order or priorities changed. */
  queue: [];
}

export type { DownloadPriority } from '../types.js';

/** Rank of each level: lower runs first. */
const PRIORITY_RANK: Record<DownloadPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
const DEFAULT_VIDEO_RETRY_COOLDOWN_MS = 5 * 60_000;
const STARTUP_QUEUED_VIDEO_URGENT_COUNT = 3;

export function isDownloadPriority(value: unknown): value is DownloadPriority {
  return typeof value === 'string' && (DOWNLOAD_PRIORITIES as readonly string[]).includes(value);
}

/** Snapshot of one audio download in execution order. */
export interface DownloadQueueSlot {
  trackId: string;
  priority: DownloadPriority;
  /** 0 = running now; 1..n = position among pending downloads. */
  queuePosition: number;
  active: boolean;
}

export interface DownloadManagerOptions {
  videoMode?: VideoMode;
  videoMaxHeight?: number;
  /** Minimum delay (ms) between consecutive YouTube download starts to avoid burst bot checks (#105). */
  minIntervalMs?: number;
  /** Cooldown (ms) before automatically retrying a failed video download (#104). */
  videoRetryCooldownMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string) => void;
}

/**
 * Background download queue with smart caching: tracks whose audio is already on disk
 * are marked ready immediately; everything else is fetched by yt-dlp into the music dir.
 * Pending audio is drained by a strict 4-level scheduler: `urgent` (now playing / active queue)
 * always runs before `high`, then `normal` (library-only playlist imports), then `low`
 * (Smart Shuffle / Discovery prefetches). The chosen level is persisted on the track so the
 * order survives a server restart.
 */
export class DownloadManager extends EventEmitter<DownloadEvents> {
  private readonly pending: Record<DownloadPriority, string[]> = { urgent: [], high: [], normal: [], low: [] };
  /** Priority of every pending or running audio download. */
  private readonly priorities = new Map<string, DownloadPriority>();
  private readonly pendingVideos: Record<DownloadPriority, string[]> = { urgent: [], high: [], normal: [], low: [] };
  private readonly videoPriorities = new Map<string, DownloadPriority>();
  private readonly active = new Set<string>();
  private readonly activeVideos = new Set<string>();
  private readonly videoPromises = new Map<string, Promise<string | null>>();
  private readonly videoRetryAfterMs = new Map<string, number>();
  private readonly youtubeIdResolvers = new Map<string, Promise<string | null>>();
  private readonly generations = new Map<string, number>();
  private readonly cancelled = new Set<string>();
  private readonly lastEmit = new Map<string, number>();
  private readonly videoMode: VideoMode;
  private readonly videoMaxHeight: number;
  private readonly minIntervalMs: number;
  private readonly videoRetryCooldownMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (msg: string) => void;
  private nextSlotAtMs = 0;

  constructor(
    private readonly tracks: TrackRepository,
    private readonly media: MediaProvider,
    private readonly musicDir: string,
    private readonly concurrency: number,
    /** Resolves the YouTube video for tracks that don't have one yet (e.g. Spotify tracks). */
    private readonly resolveYoutubeId: (track: Track) => Promise<string | null> = async () => null,
    options: DownloadManagerOptions = {},
  ) {
    super();
    this.videoMode = options.videoMode ?? 'cache';
    this.videoMaxHeight = options.videoMaxHeight ?? 720;
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? 0);
    this.videoRetryCooldownMs = Math.max(0, options.videoRetryCooldownMs ?? DEFAULT_VIDEO_RETRY_COOLDOWN_MS);
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.log = options.log ?? console.warn;
    fs.mkdirSync(musicDir, { recursive: true });
  }

  /** Serializes YouTube download starts so burst imports/queues don't trip YouTube's bot limiter (#105). */
  private async acquireDownloadSlot(): Promise<void> {
    if (this.minIntervalMs <= 0) return;
    const now = this.now();
    const scheduled = Math.max(now, this.nextSlotAtMs);
    this.nextSlotAtMs = scheduled + this.minIntervalMs;
    const waitMs = scheduled - now;
    if (waitMs > 0) {
      await this.sleep(waitMs);
    }
  }

  /**
   * Ensures the track's audio (and cached video when enabled) is available. Returns true when audio
   * was served from cache. A track already waiting at a lower level is promoted, never demoted:
   * use `setPriority` to lower it explicitly.
   */
  ensure(trackId: string, priority: DownloadPriority = 'urgent', options: { forceVideo?: boolean } = {}): boolean {
    const track = this.tracks.get(trackId);
    if (!track) throw new Error(`Faixa ${trackId} não encontrada`);
    const videoPriority = this.videoPriorityForAudio(priority);
    if (this.tracks.isCached(track)) {
      this.ensureVideoBackfill(track, true, videoPriority, { force: options.forceVideo });
      return true;
    }

    // Same YouTube video already downloaded for another track (e.g. Spotify -> YouTube match).
    if (track.youtubeId) {
      const twin = this.tracks.findReadyByYoutubeId(track.youtubeId);
      if (twin && twin.id !== track.id && this.tracks.isCached(twin)) {
        const videoPath = this.tracks.isVideoCached(twin) ? twin.videoPath : null;
        this.tracks.update(track.id, { status: 'ready', progress: 1, error: null, filePath: twin.filePath, videoPath });
        const ready = this.tracks.get(track.id)!;
        this.emit('ready', ready);
        if (!videoPath) this.ensureVideoBackfill(ready, true, videoPriority, { force: options.forceVideo });
        return true;
      }
    }

    if (options.forceVideo) this.videoRetryAfterMs.delete(trackId);

    if (this.active.has(trackId)) {
      this.raiseActivePriority(trackId, priority);
      return false;
    }
    if (this.pendingLevel(trackId)) {
      this.promote(trackId, priority);
      return false;
    }

    this.tracks.update(trackId, { status: 'pending', progress: 0, error: null });
    this.tracks.setDownloadPriority(trackId, priority);
    this.priorities.set(trackId, priority);
    this.pending[priority].push(trackId);
    this.emit('progress', this.tracks.get(trackId)!);
    this.emit('queue');
    this.pump();
    return false;
  }

  /**
   * Queues or promotes the cached `.video.mp4` backfill for a `ready` track that already has `youtubeId` (#104).
   * Respects error cooldown unless `force: true` is passed.
   */
  prioritizeVideo(
    trackId: string,
    priority: DownloadPriority = 'urgent',
    options: { front?: boolean; force?: boolean } = {},
  ): boolean {
    if (this.videoMode !== 'cache' || !this.media.downloadVideo) return false;
    const track = this.tracks.get(trackId);
    if (!track || track.status !== 'ready' || !track.youtubeId) return false;
    return this.ensureVideoBackfill(track, true, priority, options);
  }

  /** Clears any queued video backfill or cooldown for a track whose YouTube video was replaced. */
  invalidateVideo(trackId: string): void {
    this.removePendingVideo(trackId);
    this.videoRetryAfterMs.delete(trackId);
  }

  /** Invalidates any in-flight audio download or YouTube resolution so stale completions cannot commit. */
  invalidateAudio(trackId: string): void {
    this.generations.set(trackId, this.generationOf(trackId) + 1);
    this.youtubeIdResolvers.delete(trackId);
  }

  private generationOf(trackId: string): number {
    return this.generations.get(trackId) ?? 0;
  }

  /** Raises a pending download to `priority` when it is currently waiting at a lower level. No-op otherwise. */
  promote(trackId: string, priority: DownloadPriority): boolean {
    const level = this.pendingLevel(trackId);
    if (!level) {
      if (this.active.has(trackId)) this.raiseActivePriority(trackId, priority);
      return false;
    }
    if (PRIORITY_RANK[priority] >= PRIORITY_RANK[level]) return false;
    this.moveTo(trackId, level, priority);
    return true;
  }

  /**
   * Sets the download priority of a track in any direction. Pending downloads move to the new level
   * (end of that level); running ones keep running. With `retryFailed`, tracks in `error` are re-queued.
   * Returns the resulting state for the track.
   */
  setPriority(
    trackId: string,
    priority: DownloadPriority,
    options: { retryFailed?: boolean } = {},
  ): 'moved' | 'unchanged' | 'retried' | 'active' | 'ready' | 'skipped' {
    const track = this.tracks.get(trackId);
    if (!track) throw new Error(`Faixa ${trackId} não encontrada`);
    if (this.active.has(trackId)) {
      this.priorities.set(trackId, priority);
      this.tracks.setDownloadPriority(trackId, priority);
      return 'active';
    }
    const level = this.pendingLevel(trackId);
    if (level) {
      if (level === priority) return 'unchanged';
      this.moveTo(trackId, level, priority);
      return 'moved';
    }
    if (this.tracks.isCached(track)) {
      this.ensureVideoBackfill(
        track,
        true,
        priority === 'urgent' ? 'urgent' : this.videoPriorityForAudio(priority),
        { force: options.retryFailed },
      );
      return 'ready';
    }
    if (track.status === 'error') {
      if (!options.retryFailed) {
        this.tracks.setDownloadPriority(trackId, priority);
        return 'skipped';
      }
      return this.ensure(trackId, priority) ? 'ready' : 'retried';
    }
    // Pending in the DB but unknown to this manager (should not happen after resume): queue it.
    return this.ensure(trackId, priority) ? 'ready' : 'retried';
  }

  /** Cancels any pending or active audio/video download for `trackId` (e.g. before track deletion). */
  cancel(trackId: string): void {
    let changed = false;
    const audioLevel = this.pendingLevel(trackId);
    if (audioLevel) {
      const idx = this.pending[audioLevel].indexOf(trackId);
      if (idx !== -1) this.pending[audioLevel].splice(idx, 1);
      changed = true;
    }
    if (this.priorities.delete(trackId)) changed = true;
    const videoLenBefore = DOWNLOAD_PRIORITIES.reduce((sum, l) => sum + this.pendingVideos[l].length, 0);
    this.removePendingVideo(trackId);
    const videoLenAfter = DOWNLOAD_PRIORITIES.reduce((sum, l) => sum + this.pendingVideos[l].length, 0);
    if (videoLenAfter < videoLenBefore) changed = true;
    this.videoRetryAfterMs.delete(trackId);
    this.lastEmit.delete(trackId);
    this.youtubeIdResolvers.delete(trackId);
    this.generations.set(trackId, this.generationOf(trackId) + 1);
    if (this.active.has(trackId) || this.activeVideos.has(trackId) || this.videoPromises.has(trackId)) {
      this.cancelled.add(trackId);
      changed = true;
    }
    if (changed) this.emit('queue');
  }

  private isCancelled(trackId: string): boolean {
    return this.cancelled.has(trackId) || !this.tracks.get(trackId);
  }

  private unlinkSafeIfCancelled(filePath: string): void {
    try {
      const resolvedRoot = path.resolve(this.musicDir);
      const resolvedFile = path.resolve(filePath);
      if (
        resolvedFile.startsWith(resolvedRoot + path.sep) &&
        fs.existsSync(resolvedFile) &&
        !this.tracks.isPathReferenced('file_path', filePath) &&
        !this.tracks.isPathReferenced('video_path', filePath)
      ) {
        fs.unlinkSync(resolvedFile);
      }
    } catch {
      // Best-effort cleanup
    }
  }

  /** Current priority of a pending/running download, or null when it is not in the download queue. */
  priorityOf(trackId: string): DownloadPriority | null {
    return this.priorities.get(trackId) ?? null;
  }

  /** Running downloads followed by pending ones, in the exact order the scheduler will start them. */
  snapshot(): DownloadQueueSlot[] {
    const slots: DownloadQueueSlot[] = [];
    for (const trackId of this.active) {
      slots.push({ trackId, priority: this.priorities.get(trackId) ?? 'urgent', queuePosition: 0, active: true });
    }
    let position = 1;
    for (const level of DOWNLOAD_PRIORITIES) {
      for (const trackId of this.pending[level]) {
        slots.push({ trackId, priority: level, queuePosition: position++, active: false });
      }
    }
    return slots;
  }

  /** Re-queues downloads and missing cached video backfills interrupted by a restart (#101, #104). */
  resumeInterrupted(): void {
    const interrupted = this.tracks.listActiveDownloads().map((track) => {
      const stored = this.tracks.getDownloadPriority(track.id);
      return { track, priority: stored ?? 'normal' };
    });
    interrupted.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
    for (const { track, priority } of interrupted) this.ensure(track.id, priority);

    if (this.videoMode === 'cache' && this.media.downloadVideo) {
      const { queued, library } = this.tracks.listTracksMissingVideo();
      queued.forEach(({ track, playing }, index) => {
        const priority: DownloadPriority = playing || index < STARTUP_QUEUED_VIDEO_URGENT_COUNT ? 'urgent' : 'high';
        this.ensureVideoBackfill(track, false, priority, { front: playing });
      });
      for (const track of library) {
        this.ensureVideoBackfill(track, false, 'low');
      }
      this.pump();
    }
  }

  private pendingLevel(trackId: string): DownloadPriority | null {
    const level = this.priorities.get(trackId);
    if (level && this.pending[level].includes(trackId)) return level;
    return null;
  }

  private moveTo(trackId: string, from: DownloadPriority, to: DownloadPriority): void {
    const idx = this.pending[from].indexOf(trackId);
    if (idx !== -1) this.pending[from].splice(idx, 1);
    this.pending[to].push(trackId);
    this.priorities.set(trackId, to);
    this.tracks.setDownloadPriority(trackId, to);
    this.emit('queue');
    this.pump();
  }

  private raiseActivePriority(trackId: string, priority: DownloadPriority): void {
    const current = this.priorities.get(trackId);
    if (current && PRIORITY_RANK[priority] >= PRIORITY_RANK[current]) return;
    this.priorities.set(trackId, priority);
    this.tracks.setDownloadPriority(trackId, priority);
    this.emit('queue');
  }

  private get pendingCount(): number {
    return DOWNLOAD_PRIORITIES.reduce((sum, level) => sum + this.pending[level].length, 0);
  }

  private get pendingVideoCount(): number {
    return DOWNLOAD_PRIORITIES.reduce((sum, level) => sum + this.pendingVideos[level].length, 0);
  }

  private nextPending(levels: readonly DownloadPriority[] = DOWNLOAD_PRIORITIES): string | null {
    for (const level of levels) {
      const id = this.pending[level].shift();
      if (id !== undefined) return id;
    }
    return null;
  }

  private nextPendingVideo(levels: readonly DownloadPriority[] = DOWNLOAD_PRIORITIES): string | null {
    for (const level of levels) {
      const id = this.pendingVideos[level].shift();
      if (id !== undefined) {
        this.videoPriorities.delete(id);
        return id;
      }
    }
    return null;
  }

  private videoPriorityForAudio(priority: DownloadPriority): DownloadPriority {
    // Active-queue audio gets `urgent`, while background video backfill defaults to `normal`
    // unless `prioritizeVideo` explicitly promotes `nowPlaying` / top-of-queue entries (#104).
    return priority === 'urgent' ? 'normal' : priority;
  }

  private pendingVideoLevel(trackId: string): DownloadPriority | null {
    const level = this.videoPriorities.get(trackId);
    if (level && this.pendingVideos[level].includes(trackId)) return level;
    return null;
  }

  private removePendingVideo(trackId: string): void {
    const level = this.pendingVideoLevel(trackId);
    if (level) {
      const idx = this.pendingVideos[level].indexOf(trackId);
      if (idx !== -1) this.pendingVideos[level].splice(idx, 1);
    }
    this.videoPriorities.delete(trackId);
  }

  private enqueuePendingVideo(trackId: string, priority: DownloadPriority, front = false): boolean {
    if (this.videoPromises.has(trackId) || this.activeVideos.has(trackId)) return false;
    const current = this.pendingVideoLevel(trackId);
    if (current) {
      if (PRIORITY_RANK[priority] < PRIORITY_RANK[current]) {
        const idx = this.pendingVideos[current].indexOf(trackId);
        if (idx !== -1) this.pendingVideos[current].splice(idx, 1);
        if (front) this.pendingVideos[priority].unshift(trackId);
        else this.pendingVideos[priority].push(trackId);
        this.videoPriorities.set(trackId, priority);
        return true;
      }
      if (front && priority === current) {
        const idx = this.pendingVideos[current].indexOf(trackId);
        if (idx > 0) {
          this.pendingVideos[current].splice(idx, 1);
          this.pendingVideos[current].unshift(trackId);
          return true;
        }
      }
      return false;
    }
    if (front) this.pendingVideos[priority].unshift(trackId);
    else this.pendingVideos[priority].push(trackId);
    this.videoPriorities.set(trackId, priority);
    return true;
  }

  private isVideoInCooldown(trackId: string): boolean {
    const retryAt = this.videoRetryAfterMs.get(trackId);
    if (retryAt === undefined) return false;
    if (this.now() >= retryAt) {
      this.videoRetryAfterMs.delete(trackId);
      return false;
    }
    return true;
  }

  private markVideoCooldown(trackId: string): void {
    if (this.videoRetryCooldownMs <= 0) return;
    this.videoRetryAfterMs.set(trackId, this.now() + this.videoRetryCooldownMs);
  }

  private clearStaleVideoPath(track: Track): Track {
    if (track.videoPath && !fs.existsSync(track.videoPath)) {
      this.tracks.update(track.id, { videoPath: null });
      return { ...track, videoPath: null };
    }
    return track;
  }

  get activeCount(): number {
    return this.active.size + this.pendingCount;
  }

  /** Resolves once all queued downloads (including background video backfills) have settled. */
  async idle(): Promise<void> {
    while (
      this.activeCount > 0 ||
      this.pendingVideoCount > 0 ||
      this.activeVideos.size > 0 ||
      this.videoPromises.size > 0 ||
      this.youtubeIdResolvers.size > 0
    ) {
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  /**
   * Ensures `youtubeId` is resolved (when `VIDEO_MODE !== 'off'`) and a cached MP4 video
   * is fetched in background (when `VIDEO_MODE === 'cache'`), without downloading audio or
   * altering `track.status`. Used while Spotify Connect handles audio playback.
   */
  async ensureVideo(trackId: string, options: { force?: boolean } = {}): Promise<Track | null> {
    if (this.videoMode === 'off') return null;
    const track = this.tracks.get(trackId);
    if (!track) return null;

    let youtubeId = track.youtubeId;
    if (!youtubeId) {
      try {
        youtubeId = await this.resolveAndPersistYoutubeId(trackId);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.log(`[video] falha ao resolver YouTube ID (${track.title}): ${message}`);
        return this.tracks.get(trackId);
      }
      if (!youtubeId) return this.tracks.get(trackId);
      const withYt = this.tracks.get(trackId);
      if (withYt) this.emit('video', withYt);
    }

    const rawLatest = this.tracks.get(trackId);
    if (!rawLatest || this.videoMode !== 'cache' || this.hasVideoFile(rawLatest)) {
      return rawLatest;
    }
    const latest = this.clearStaleVideoPath(rawLatest);

    if (options.force) this.videoRetryAfterMs.delete(latest.id);
    else if (this.isVideoInCooldown(latest.id)) return latest;

    const twin = this.tracks.findReadyByYoutubeId(youtubeId);
    if (twin && twin.id !== latest.id && this.hasVideoFile(twin)) {
      this.tracks.update(latest.id, { videoPath: twin.videoPath });
      const updated = this.tracks.get(latest.id);
      if (updated) this.emit('video', updated);
      return updated;
    }

    await this.startVideoDownload(latest.id, youtubeId);
    return this.tracks.get(latest.id);
  }

  private startNextAudio(levels: readonly DownloadPriority[] = DOWNLOAD_PRIORITIES): boolean {
    const id = this.nextPending(levels);
    if (!id) return false;
    this.active.add(id);
    this.emit('queue');
    let requeuePriority: DownloadPriority | null = null;
    this.run(id)
      .then((nextPriority) => {
        requeuePriority = nextPriority;
      })
      .finally(() => {
        this.active.delete(id);
        this.priorities.delete(id);
        if (!this.activeVideos.has(id) && !this.videoPromises.has(id)) {
          this.cancelled.delete(id);
        }
        this.emit('queue');
        this.lastEmit.delete(id);
        if (requeuePriority && !this.isCancelled(id)) {
          const current = this.tracks.get(id);
          if (current && !this.tracks.isCached(current)) {
            this.ensure(id, requeuePriority);
          }
        }
        this.pump();
      });
    return true;
  }

  private drainOneVideo(levels: readonly DownloadPriority[]): boolean {
    while (true) {
      const trackId = this.nextPendingVideo(levels);
      if (!trackId) return false;
      const rawCurrent = this.tracks.get(trackId);
      if (!rawCurrent || this.videoMode !== 'cache' || !this.media.downloadVideo || !rawCurrent.youtubeId) {
        continue;
      }
      const youtubeId = rawCurrent.youtubeId;
      if (this.hasVideoFile(rawCurrent)) continue;
      this.clearStaleVideoPath(rawCurrent);
      if (this.isVideoInCooldown(trackId)) continue;
      if (this.videoPromises.has(trackId) || this.activeVideos.has(trackId)) continue;
      if (this.linkTwinVideo(trackId, youtubeId)) continue;
      this.activeVideos.add(trackId);
      void this.startVideoDownload(trackId, youtubeId).finally(() => {
        this.activeVideos.delete(trackId);
        if (!this.active.has(trackId)) {
          this.cancelled.delete(trackId);
        }
        this.pump();
      });
      return true;
    }
  }

  private pump(): void {
    const maxVideoSlots = this.concurrency > 1 ? this.concurrency - 1 : 1;

    // When concurrency > 1, let an urgent video (`nowPlaying` / top of queue) claim 1 slot
    // without waiting for an entire queued playlist's audio backlog to drain (#104).
    if (
      this.concurrency > 1 &&
      this.activeVideos.size === 0 &&
      this.active.size + this.activeVideos.size < this.concurrency &&
      this.pendingVideos.urgent.length > 0
    ) {
      this.drainOneVideo(['urgent']);
    }

    while (
      this.active.size + this.activeVideos.size < this.concurrency &&
      this.pending.urgent.length > 0
    ) {
      if (!this.startNextAudio(['urgent'])) break;
    }

    // Urgent videos run ahead of background library audio (`high` / `normal` / `low`).
    while (
      this.pending.urgent.length === 0 &&
      this.active.size + this.activeVideos.size < this.concurrency &&
      this.activeVideos.size < maxVideoSlots &&
      this.pendingVideos.urgent.length > 0
    ) {
      if (!this.drainOneVideo(['urgent'])) break;
    }

    while (
      this.active.size + this.activeVideos.size < this.concurrency &&
      this.pendingCount > 0
    ) {
      if (!this.startNextAudio(DOWNLOAD_PRIORITIES)) break;
    }

    // Background video backfills yield to pending audio and leave at least 1 audio slot free when concurrency > 1.
    while (
      this.pendingCount === 0 &&
      this.active.size + this.activeVideos.size < this.concurrency &&
      this.activeVideos.size < maxVideoSlots &&
      this.pendingVideoCount > 0
    ) {
      if (!this.drainOneVideo(DOWNLOAD_PRIORITIES)) break;
    }
  }

  private emitThrottledProgress(trackId: string, fraction: number): void {
    const now = Date.now();
    if (now - (this.lastEmit.get(trackId) ?? 0) < 500 && fraction < 1) return;
    this.lastEmit.set(trackId, now);
    this.tracks.update(trackId, { progress: fraction });
    this.emit('progress', this.tracks.get(trackId)!);
  }

  private hasVideoFile(track: Track): boolean {
    return Boolean(track.videoPath && fs.existsSync(track.videoPath));
  }

  private resolveAndPersistYoutubeId(trackId: string): Promise<string | null> {
    const current = this.tracks.get(trackId);
    if (!current) return Promise.resolve(null);
    if (current.youtubeId) return Promise.resolve(current.youtubeId);
    const existing = this.youtubeIdResolvers.get(trackId);
    if (existing) return existing;

    const startGen = this.generationOf(trackId);
    const task = this.resolveYoutubeId(current)
      .then((youtubeId) => {
        const latest = this.tracks.get(trackId);
        if (!latest || this.isCancelled(trackId) || this.generationOf(trackId) !== startGen) {
          return null;
        }
        if (latest.youtubeId) {
          return latest.youtubeId;
        }
        if (youtubeId) {
          this.tracks.update(trackId, { youtubeId });
        }
        return youtubeId;
      })
      .finally(() => {
        if (this.youtubeIdResolvers.get(trackId) === task) {
          this.youtubeIdResolvers.delete(trackId);
        }
      });
    this.youtubeIdResolvers.set(trackId, task);
    return task;
  }

  private linkTwinVideo(trackId: string, youtubeId: string): boolean {
    const twin = this.tracks.findReadyByYoutubeId(youtubeId);
    if (!twin || twin.id === trackId || !this.hasVideoFile(twin)) return false;
    this.tracks.update(trackId, { videoPath: twin.videoPath });
    const updated = this.tracks.get(trackId);
    if (updated) this.emit('video', updated);
    return true;
  }

  private startVideoDownload(
    trackId: string,
    youtubeId: string,
    options: { onProgress?: (fraction: number) => void; emitEvent?: boolean } = {},
  ): Promise<string | null> {
    if (this.videoMode !== 'cache' || !this.media.downloadVideo) return Promise.resolve(null);
    this.removePendingVideo(trackId);
    const existing = this.videoPromises.get(trackId);
    if (existing) return existing;

    const emitEvent = options.emitEvent ?? true;
    const promise = this.downloadVideoSafe(trackId, youtubeId, options.onProgress)
      .then((videoPath) => {
        if (videoPath) {
          const latest = this.tracks.get(trackId);
          if (!latest || latest.youtubeId !== youtubeId) {
            this.unlinkSafeIfCancelled(videoPath);
            return null;
          }
          this.videoRetryAfterMs.delete(trackId);
          this.tracks.update(trackId, { videoPath });
          if (emitEvent) {
            const updated = this.tracks.get(trackId);
            if (updated) this.emit('video', updated);
          }
        }
        return videoPath;
      })
      .finally(() => {
        this.videoPromises.delete(trackId);
      });
    this.videoPromises.set(trackId, promise);
    return promise;
  }

  private ensureVideoBackfill(
    track: Track,
    shouldPump = true,
    priority: DownloadPriority = 'normal',
    options: { front?: boolean; force?: boolean } = {},
  ): boolean {
    if (this.videoMode !== 'cache' || !this.media.downloadVideo || !track.youtubeId) return false;
    if (this.hasVideoFile(track)) return false;
    const clean = this.clearStaleVideoPath(track);
    if (options.force) this.videoRetryAfterMs.delete(clean.id);
    else if (this.isVideoInCooldown(clean.id)) return false;
    if (this.videoPromises.has(clean.id) || this.activeVideos.has(clean.id)) return false;
    if (this.linkTwinVideo(clean.id, track.youtubeId)) return false;
    const changed = this.enqueuePendingVideo(clean.id, priority, options.front === true);
    if (shouldPump && changed) this.pump();
    return changed;
  }

  private async downloadVideoSafe(
    trackId: string,
    youtubeId: string,
    onProgress: (fraction: number) => void = () => {},
  ): Promise<string | null> {
    if (this.videoMode !== 'cache' || !this.media.downloadVideo) return null;
    if (this.isCancelled(trackId)) return null;
    try {
      await this.acquireDownloadSlot();
      if (this.isCancelled(trackId)) return null;
      const { filePath } = await this.media.downloadVideo(
        youtubeId,
        path.join(this.musicDir, `${trackId}.video`),
        this.videoMaxHeight,
        onProgress,
      );
      if (this.isCancelled(trackId)) {
        this.unlinkSafeIfCancelled(filePath);
        return null;
      }
      if (!fs.existsSync(filePath)) {
        this.log(`[video] arquivo de vídeo não encontrado após download: ${filePath}`);
        this.markVideoCooldown(trackId);
        return null;
      }
      this.videoRetryAfterMs.delete(trackId);
      return filePath;
    } catch (err) {
      this.markVideoCooldown(trackId);
      const message = err instanceof Error ? err.message : String(err);
      this.log(`[video] falha ao baixar clipe (${youtubeId}), mantendo apenas áudio: ${message}`);
      return null;
    }
  }

  private async run(trackId: string): Promise<DownloadPriority | null> {
    if (this.isCancelled(trackId)) return null;
    const track = this.tracks.get(trackId);
    if (!track) return null;
    const startGen = this.generationOf(trackId);
    const videoPriority = this.videoPriorityForAudio(this.priorities.get(trackId) ?? 'normal');
    let youtubeId: string | null = track.youtubeId;
    const isSuperseded = (expectedYoutubeId: string | null): boolean => {
      const current = this.tracks.get(trackId);
      if (!current) return false;
      if (this.generationOf(trackId) !== startGen) return true;
      return expectedYoutubeId !== null && current.youtubeId !== expectedYoutubeId;
    };
    const nextRequeuePriority = (): DownloadPriority =>
      this.priorities.get(trackId) ?? this.tracks.getDownloadPriority(trackId) ?? 'high';
    try {
      this.tracks.update(trackId, { status: 'downloading', progress: 0 });
      const started = this.tracks.get(trackId);
      if (!started || this.isCancelled(trackId)) return null;
      this.emit('progress', started);

      if (!youtubeId) {
        youtubeId = await this.resolveAndPersistYoutubeId(trackId);
        if (this.isCancelled(trackId)) return null;
        if (isSuperseded(youtubeId)) return nextRequeuePriority();
        if (!youtubeId) throw new Error('Nenhum áudio correspondente encontrado no YouTube');
        const twin = this.tracks.findReadyByYoutubeId(youtubeId);
        if (twin && twin.id !== trackId && this.tracks.isCached(twin)) {
          if (isSuperseded(youtubeId)) return nextRequeuePriority();
          const videoPath = this.tracks.isVideoCached(twin) ? twin.videoPath : null;
          this.tracks.update(trackId, { status: 'ready', progress: 1, filePath: twin.filePath, videoPath, error: null });
          const ready = this.tracks.get(trackId);
          if (!ready || this.isCancelled(trackId)) return null;
          this.emit('ready', ready);
          if (!videoPath) this.ensureVideoBackfill(ready, false, videoPriority);
          return null;
        }
      }

      await this.acquireDownloadSlot();
      if (this.isCancelled(trackId)) return null;
      if (isSuperseded(youtubeId)) return nextRequeuePriority();
      const { filePath } = await this.media.download(youtubeId, path.join(this.musicDir, trackId), (fraction) => {
        if (!this.isCancelled(trackId) && !isSuperseded(youtubeId)) this.emitThrottledProgress(trackId, fraction);
      });
      if (this.isCancelled(trackId)) {
        this.unlinkSafeIfCancelled(filePath);
        return null;
      }
      if (!fs.existsSync(filePath)) throw new Error(`Arquivo baixado não encontrado: ${filePath}`);

      const fresh = this.tracks.get(trackId);
      if (!fresh || this.isCancelled(trackId)) {
        this.unlinkSafeIfCancelled(filePath);
        return null;
      }
      if (isSuperseded(youtubeId)) {
        this.unlinkSafeIfCancelled(filePath);
        return nextRequeuePriority();
      }
      let videoPath: string | null = fresh && this.hasVideoFile(fresh) ? fresh.videoPath : null;
      if (!videoPath) {
        const twin = this.tracks.findReadyByYoutubeId(youtubeId);
        if (twin && twin.id !== trackId && this.hasVideoFile(twin)) {
          videoPath = twin.videoPath;
        }
      }

      this.tracks.update(trackId, { status: 'ready', progress: 1, filePath, videoPath, error: null });
      const ready = this.tracks.get(trackId);
      if (!ready || this.isCancelled(trackId)) return null;
      this.emit('ready', ready);
      if (!videoPath) this.ensureVideoBackfill(ready, false, videoPriority);
      return null;
    } catch (err) {
      if (this.isCancelled(trackId)) return null;
      if (isSuperseded(youtubeId)) return nextRequeuePriority();
      const rawMessage = err instanceof Error ? err.message : String(err);
      const message = sanitizeYtdlpError(rawMessage) ?? rawMessage;
      if (err instanceof YtdlpError) this.log(`[download] falha (${err.kind}) em ${trackId}: ${err.detail}`);
      this.tracks.update(trackId, { status: 'error', error: message });
      const failed = this.tracks.get(trackId);
      if (failed) this.emit('failed', failed);
      return null;
    }
  }
}
