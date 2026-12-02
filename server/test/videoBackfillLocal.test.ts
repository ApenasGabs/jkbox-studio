import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createJukebox } from '../src/container.js';
import { loadConfig } from '../src/config.js';
import { FakeMedia, setup, ytResult } from './helpers.js';

describe('Local mode resilient video cache backfill (#104)', () => {
  it('triggers background video download when a ready track without videoPath starts playing in local mode', async () => {
    const { config, media, jukebox } = setup({ VIDEO_MODE: 'cache', DOWNLOAD_CONCURRENCY: '2' });

    const track = jukebox.tracks.upsertFromResult(ytResult('locReady001', 'Clip Ready'));
    const audioPath = path.join(config.musicDir, `${track.id}.m4a`);
    fs.writeFileSync(audioPath, Buffer.alloc(64, 1));
    jukebox.tracks.update(track.id, { status: 'ready', progress: 1, filePath: audioPath, videoPath: null });

    jukebox.queue.enqueue(track.id, 'guest-1', 'Ana');
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(track.id);

    await jukebox.downloads.idle();

    expect(media.videoDownloads).toEqual(['locReady001']);
    const updated = jukebox.tracks.get(track.id)!;
    expect(updated.videoPath).toBeTruthy();
    expect(fs.existsSync(updated.videoPath!)).toBe(true);
    jukebox.stop();
  });

  it('recovers when a queued ready track has a stale videoPath whose file is missing on disk', async () => {
    const { config, media, jukebox } = setup({ VIDEO_MODE: 'cache', DOWNLOAD_CONCURRENCY: '2' });

    const track = jukebox.tracks.upsertFromResult(ytResult('staleVid001', 'Stale Video'));
    const audioPath = path.join(config.musicDir, `${track.id}.m4a`);
    fs.writeFileSync(audioPath, Buffer.alloc(64, 1));
    jukebox.tracks.update(track.id, {
      status: 'ready',
      progress: 1,
      filePath: audioPath,
      videoPath: path.join(config.musicDir, 'deleted.video.mp4'),
    });

    jukebox.queue.enqueue(track.id, 'guest-1', 'Beto');
    await jukebox.downloads.idle();

    expect(media.videoDownloads).toEqual(['staleVid001']);
    const updated = jukebox.tracks.get(track.id)!;
    expect(updated.videoPath).toBeTruthy();
    expect(fs.existsSync(updated.videoPath!)).toBe(true);
    jukebox.stop();
  });

  it('does not loop video downloads on queue changes when video fails in local mode, and allows explicit Host retry', async () => {
    const { config, media, jukebox } = setup({ VIDEO_MODE: 'cache', DOWNLOAD_CONCURRENCY: '2' });
    media.failVideoIds.add('failLoop001');

    const failing = jukebox.tracks.upsertFromResult(ytResult('failLoop001', 'Failing Clip'));
    const audioPath = path.join(config.musicDir, `${failing.id}.m4a`);
    fs.writeFileSync(audioPath, Buffer.alloc(64, 1));
    jukebox.tracks.update(failing.id, { status: 'ready', progress: 1, filePath: audioPath, videoPath: null });

    const next = jukebox.tracks.upsertFromResult(ytResult('nextOk00002', 'Next Song'));
    const nextAudio = path.join(config.musicDir, `${next.id}.m4a`);
    fs.writeFileSync(nextAudio, Buffer.alloc(64, 1));
    jukebox.tracks.update(next.id, { status: 'ready', progress: 1, filePath: nextAudio, videoPath: null });

    jukebox.queue.enqueue(failing.id, 'guest-1', 'Ana');
    await jukebox.downloads.idle();
    expect(media.videoDownloads.filter((id) => id === 'failLoop001')).toHaveLength(1);

    // Enqueue + vote on another song to fire multiple queue.change -> promoteActiveQueueDownloads() cycles.
    const queued = jukebox.queue.enqueue(next.id, 'guest-2', 'Carlos');
    jukebox.queue.vote(queued.item.id, 'guest-3');
    jukebox.queue.vote(queued.item.id, 'guest-4');
    await new Promise((r) => setTimeout(r, 25));
    await jukebox.downloads.idle();

    // Still attempted only once despite repeated queue changes!
    expect(media.videoDownloads.filter((id) => id === 'failLoop001')).toHaveLength(1);
    expect(jukebox.tracks.get(failing.id)!.videoPath).toBeNull();

    // Explicit Host retry clears cooldown and downloads the clip.
    media.failVideoIds.delete('failLoop001');
    jukebox.retryTrack(failing.id);
    await jukebox.downloads.idle();
    expect(media.videoDownloads.filter((id) => id === 'failLoop001')).toHaveLength(2);
    expect(jukebox.tracks.get(failing.id)!.videoPath).toBeTruthy();
    jukebox.stop();
  });

  it('starts nowPlaying video without waiting for a library-only low-priority playlist audio backlog', async () => {
    const { config, media, jukebox } = setup({ VIDEO_MODE: 'cache', DOWNLOAD_CONCURRENCY: '2' });

    const libDetails = Array.from({ length: 4 }, (_, i) => ytResult(`libLow0000${i}`, `Library ${i}`));
    vi.spyOn(media, 'getPlaylistDetails').mockResolvedValueOnce({
      title: 'Biblioteca Fundo',
      description: null,
      thumbnail: null,
      totalCount: libDetails.length,
      tracks: libDetails,
    });

    media.hold();
    await jukebox.importPlaylist({
      url: 'https://www.youtube.com/playlist?list=PLlibrary',
      enqueue: false,
      priority: 'low',
    });

    // Queue a ready track without video while the 4 low-priority audio downloads are backed up.
    const nowTrack = jukebox.tracks.upsertFromResult(ytResult('nowClip0001', 'Now Playing Clip'));
    const nowAudio = path.join(config.musicDir, `${nowTrack.id}.m4a`);
    fs.writeFileSync(nowAudio, Buffer.alloc(64, 1));
    jukebox.tracks.update(nowTrack.id, { status: 'ready', progress: 1, filePath: nowAudio, videoPath: null });
    jukebox.queue.enqueue(nowTrack.id, 'guest-1', 'Ana');

    // Release audio gate once; first low audio finishes, freeing a slot -> nowPlaying video runs immediately!
    media.release();
    await vi.waitFor(() => expect(jukebox.tracks.get(nowTrack.id)?.videoPath).toBeTruthy());
    await jukebox.downloads.idle();

    const firstNowVideoIdx = media.videoDownloads.indexOf('nowClip0001');
    expect(firstNowVideoIdx).toBeGreaterThanOrEqual(0);
    // nowClip0001 video completed ahead of the trailing low-priority library video backfills.
    expect(firstNowVideoIdx).toBeLessThan(media.videoDownloads.length - 1);
    jukebox.stop();
  });

  it('resumes missing video backfills for active queue tracks after a server restart', async () => {
    const { config, jukebox } = setup({ VIDEO_MODE: 'cache', DOWNLOAD_CONCURRENCY: '2' });

    const t1 = jukebox.tracks.upsertFromResult(ytResult('otaPlay0001', 'Before OTA 1'));
    const t2 = jukebox.tracks.upsertFromResult(ytResult('otaQue00002', 'Before OTA 2'));
    for (const t of [t1, t2]) {
      const audioPath = path.join(config.musicDir, `${t.id}.m4a`);
      fs.writeFileSync(audioPath, Buffer.alloc(64, 1));
      jukebox.tracks.update(t.id, { status: 'ready', progress: 1, filePath: audioPath, videoPath: null });
    }
    jukebox.queue.enqueue(t1.id, 'u1', 'Ana');
    jukebox.queue.enqueue(t2.id, 'u2', 'Beto');
    jukebox.stop();

    // Simulate process restart against the same SQLite DB & musicDir.
    const restartMedia = new FakeMedia();
    const restarted = createJukebox(
      loadConfig({
        DATA_DIR: config.dataDir,
        WEB_DIR: config.webDir,
        HOST_PIN_AUTO: 'false',
        LYRICS_PREFETCH: 'false',
        DOWNLOAD_MIN_INTERVAL_MS: '0',
        VIDEO_MODE: 'cache',
        DOWNLOAD_CONCURRENCY: '2',
      }),
      { media: restartMedia, log: () => {}, externalClassifierLookup: false },
    );

    restarted.downloads.resumeInterrupted();
    restarted.queue.advanceIfIdle();
    restarted.syncStartupPlayback();
    await restarted.downloads.idle();

    expect(restartMedia.videoDownloads).toContain('otaPlay0001');
    expect(restartMedia.videoDownloads).toContain('otaQue00002');
    expect(restarted.tracks.get(t1.id)!.videoPath).toBeTruthy();
    expect(restarted.tracks.get(t2.id)!.videoPath).toBeTruthy();
    restarted.stop();
  });
});
