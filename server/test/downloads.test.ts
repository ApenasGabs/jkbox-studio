import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db.js';
import { DownloadManager } from '../src/services/downloads.js';
import { QueueService } from '../src/services/queue.js';
import { TrackRepository } from '../src/services/tracks.js';
import type { MediaProvider } from '../src/services/ytdlp.js';
import type { SearchResult } from '../src/types.js';
import { ytResult } from './helpers.js';

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: Error) => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class ControllableMedia implements MediaProvider {
  audioCalls: string[] = [];
  videoCalls: string[] = [];
  callLog: string[] = [];
  audioGates = new Map<string, Deferred>();
  videoGates = new Map<string, Deferred>();
  failVideos = new Set<string>();

  async search(): Promise<SearchResult[]> {
    return [];
  }
  async getVideo(videoId: string): Promise<SearchResult> {
    return ytResult(videoId);
  }
  async getPlaylist(): Promise<SearchResult[]> {
    return [];
  }
  async version(): Promise<string> {
    return 'test';
  }

  async download(videoId: string, outputBase: string, onProgress: (f: number) => void) {
    this.audioCalls.push(videoId);
    this.callLog.push(`audio:${videoId}`);
    const gate = this.audioGates.get(videoId);
    if (gate) await gate.promise;
    onProgress(0.5);
    onProgress(1);
    const filePath = `${outputBase}.m4a`;
    fs.writeFileSync(filePath, Buffer.alloc(64, 1));
    return { filePath };
  }

  async downloadVideo(videoId: string, outputBase: string, _maxHeight: number, onProgress: (f: number) => void) {
    this.videoCalls.push(videoId);
    this.callLog.push(`video:${videoId}`);
    const gate = this.videoGates.get(videoId);
    if (gate) await gate.promise;
    if (this.failVideos.has(videoId)) throw new Error('video failed');
    onProgress(1);
    const filePath = `${outputBase}.mp4`;
    fs.writeFileSync(filePath, Buffer.alloc(128, 2));
    return { filePath };
  }
}

function createHarness(concurrency = 2) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-dl-test-'));
  const db = openDb(path.join(dir, 'test.db'));
  const tracks = new TrackRepository(db);
  const media = new ControllableMedia();
  const manager = new DownloadManager(tracks, media, path.join(dir, 'music'), concurrency, async () => null, {
    videoMode: 'cache',
    videoMaxHeight: 720,
    log: () => {},
  });
  return { tracks, media, manager };
}

describe('DownloadManager audio-first & prioritized backfill', () => {
  it('marks track ready and emits ready immediately after audio finishes, before background video completes', async () => {
    const { tracks, media, manager } = createHarness(2);
    const videoGate = deferred();
    media.videoGates.set('vidReady001', videoGate);

    const track = tracks.upsertFromResult(ytResult('vidReady001', 'Audio First'));
    const readyEvents: string[] = [];
    const videoEvents: string[] = [];
    manager.on('ready', (t) => readyEvents.push(t.id));
    manager.on('video', (t) => videoEvents.push(t.id));

    manager.ensure(track.id);

    // Wait until audio is done and video download has started (still blocked by videoGate).
    await new Promise<void>((resolve) => {
      if (readyEvents.length > 0 && media.videoCalls.includes('vidReady001')) return resolve();
      const timer = setInterval(() => {
        if (readyEvents.length > 0 && media.videoCalls.includes('vidReady001')) {
          clearInterval(timer);
          resolve();
        }
      }, 5);
    });

    const afterAudio = tracks.get(track.id)!;
    expect(afterAudio.status).toBe('ready');
    expect(afterAudio.progress).toBe(1);
    expect(afterAudio.filePath).toBeTruthy();
    expect(afterAudio.videoPath).toBeNull();
    expect(readyEvents).toEqual([track.id]);
    expect(videoEvents).toEqual([]);

    // Now let the background video finish.
    videoGate.resolve();
    await manager.idle();

    const afterVideo = tracks.get(track.id)!;
    expect(afterVideo.status).toBe('ready');
    expect(afterVideo.videoPath).toBeTruthy();
    expect(fs.existsSync(afterVideo.videoPath!)).toBe(true);
    expect(videoEvents).toEqual([track.id]);
  });

  it('prioritizes pending audio downloads over queued background video backfills', async () => {
    const { tracks, media, manager } = createHarness(1);
    const audio1 = deferred();
    const audio2 = deferred();
    const audio3 = deferred();
    media.audioGates.set('trackOne001', audio1);
    media.audioGates.set('trackTwo002', audio2);
    media.audioGates.set('trackThr003', audio3);

    const t1 = tracks.upsertFromResult(ytResult('trackOne001', 'Track 1'));
    const t2 = tracks.upsertFromResult(ytResult('trackTwo002', 'Track 2'));
    const t3 = tracks.upsertFromResult(ytResult('trackThr003', 'Track 3'));

    manager.ensure(t1.id);
    manager.ensure(t2.id);
    manager.ensure(t3.id);

    // Track 1 finishes audio while Track 2 and Track 3 are still pending audio.
    audio1.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(tracks.get(t1.id)!.status).toBe('ready');
    // Video backfill for Track 1 must NOT start while audio downloads remain queued.
    expect(media.videoCalls).toEqual([]);

    audio2.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(media.videoCalls).toEqual([]);

    audio3.resolve();
    await manager.idle();

    expect(media.callLog).toEqual([
      'audio:trackOne001',
      'audio:trackTwo002',
      'audio:trackThr003',
      'video:trackOne001',
      'video:trackTwo002',
      'video:trackThr003',
    ]);
  });

  it('reserves an audio slot so background video backfills never occupy all DOWNLOAD_CONCURRENCY slots', async () => {
    const { tracks, media, manager } = createHarness(2);
    const v1Gate = deferred();
    const v2Gate = deferred();
    const a3Gate = deferred();
    media.videoGates.set('slotVid0001', v1Gate);
    media.videoGates.set('slotVid0002', v2Gate);
    media.audioGates.set('slotAud0003', a3Gate);

    const t1 = tracks.upsertFromResult(ytResult('slotVid0001', 'T1'));
    const t2 = tracks.upsertFromResult(ytResult('slotVid0002', 'T2'));
    manager.ensure(t1.id);
    manager.ensure(t2.id);

    // Wait until T1 & T2 audio finish and T1 background video starts.
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (media.videoCalls.includes('slotVid0001')) {
          clearInterval(timer);
          resolve();
        }
      }, 5);
    });
    await new Promise((r) => setTimeout(r, 20));

    // With concurrency=2, max 1 background video runs so the 2nd slot stays free for audio.
    expect(media.videoCalls).toEqual(['slotVid0001']);

    // Enqueue a new audio download while T1 video is still blocked -> it must start immediately!
    const t3 = tracks.upsertFromResult(ytResult('slotAud0003', 'T3'));
    manager.ensure(t3.id);
    await new Promise((r) => setTimeout(r, 20));
    expect(media.audioCalls).toContain('slotAud0003');

    a3Gate.resolve();
    v1Gate.resolve();
    v2Gate.resolve();
    await manager.idle();
    expect(tracks.get(t3.id)!.status).toBe('ready');
  });

  it('keeps track ready when background video backfill fails', async () => {
    const { tracks, media, manager } = createHarness(2);
    media.failVideos.add('vidFail0001');
    const t1 = tracks.upsertFromResult(ytResult('vidFail0001', 'Fail Video'));

    manager.ensure(t1.id);
    await manager.idle();

    const finalTrack = tracks.get(t1.id)!;
    expect(finalTrack.status).toBe('ready');
    expect(finalTrack.filePath).toBeTruthy();
    expect(finalTrack.videoPath).toBeNull();
  });

  it('spaces consecutive YouTube download starts according to minIntervalMs (#105)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-dl-pace-'));
    const db = openDb(path.join(dir, 'test.db'));
    const tracks = new TrackRepository(db);
    const media = new ControllableMedia();
    let currentNow = 10_000;
    const sleepCalls: number[] = [];
    const manager = new DownloadManager(tracks, media, path.join(dir, 'music'), 2, async () => null, {
      videoMode: 'off',
      minIntervalMs: 1500,
      now: () => currentNow,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        currentNow += ms;
      },
      log: () => {},
    });

    const t1 = tracks.upsertFromResult(ytResult('paceTrack01', 'Pace 1'));
    const t2 = tracks.upsertFromResult(ytResult('paceTrack02', 'Pace 2'));
    const t3 = tracks.upsertFromResult(ytResult('paceTrack03', 'Pace 3'));
    manager.ensure(t1.id);
    manager.ensure(t2.id);
    manager.ensure(t3.id);
    await manager.idle();

    expect(media.audioCalls).toEqual(['paceTrack01', 'paceTrack02', 'paceTrack03']);
    expect(sleepCalls).toEqual([1500, 1500]);
  });

  it('runs urgent videos ahead of low/normal/high background audio without starving urgent audio (#104)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-dl-vidprio-'));
    const db = openDb(path.join(dir, 'test.db'));
    const tracks = new TrackRepository(db);
    const media = new ControllableMedia();
    const musicDir = path.join(dir, 'music');
    const manager = new DownloadManager(tracks, media, musicDir, 1, async () => null, {
      videoMode: 'cache',
      videoMaxHeight: 720,
      log: () => {},
    });

    const urgentAudioGate = deferred();
    const lowAudioGate = deferred();
    media.audioGates.set('urgAud00001', urgentAudioGate);
    media.audioGates.set('lowAud00001', lowAudioGate);

    const tLow1 = tracks.upsertFromResult(ytResult('lowAud00001', 'Low 1'));
    const tLow2 = tracks.upsertFromResult(ytResult('lowAud00002', 'Low 2'));
    const tUrgent = tracks.upsertFromResult(ytResult('urgAud00001', 'Urgent Audio'));
    const tPlaying = tracks.upsertFromResult(ytResult('playVid0001', 'Playing Video'));
    const playingAudio = path.join(musicDir, `${tPlaying.id}.m4a`);
    fs.writeFileSync(playingAudio, Buffer.alloc(64, 1));
    tracks.update(tPlaying.id, { status: 'ready', progress: 1, filePath: playingAudio });

    // Start low audio first, then queue more low audio, urgent audio, and urgent video.
    manager.ensure(tLow1.id, 'low');
    manager.ensure(tLow2.id, 'low');
    manager.ensure(tUrgent.id, 'urgent');
    manager.prioritizeVideo(tPlaying.id, 'urgent', { front: true });

    lowAudioGate.resolve();
    await new Promise((r) => setTimeout(r, 20));
    // With concurrency=1, urgent audio runs first while urgent video waits.
    expect(media.audioCalls).toEqual(['lowAud00001', 'urgAud00001']);
    expect(media.videoCalls).toEqual([]);

    urgentAudioGate.resolve();
    await manager.idle();

    // Once urgent audio finishes, urgent video runs BEFORE low audio (`lowAud00002`),
    // and normal-priority video backfills run ahead of low-priority video backfills!
    expect(media.callLog).toEqual([
      'audio:lowAud00001',
      'audio:urgAud00001',
      'video:playVid0001',
      'audio:lowAud00002',
      'video:urgAud00001',
      'video:lowAud00001',
      'video:lowAud00002',
    ]);
  });

  it('starts urgent nowPlaying video in parallel with urgent playlist audio when concurrency > 1 (#104)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-dl-parallel-'));
    const db = openDb(path.join(dir, 'test.db'));
    const tracks = new TrackRepository(db);
    const media = new ControllableMedia();
    const musicDir = path.join(dir, 'music');
    const manager = new DownloadManager(tracks, media, musicDir, 2, async () => null, {
      videoMode: 'cache',
      videoMaxHeight: 720,
      log: () => {},
    });

    const a2Gate = deferred();
    const a3Gate = deferred();
    const v1Gate = deferred();
    media.audioGates.set('parAud00002', a2Gate);
    media.audioGates.set('parAud00003', a3Gate);
    media.videoGates.set('parVid00001', v1Gate);

    const tPlaying = tracks.upsertFromResult(ytResult('parVid00001', 'Playing'));
    const playingAudio = path.join(musicDir, `${tPlaying.id}.m4a`);
    fs.writeFileSync(playingAudio, Buffer.alloc(64, 1));
    tracks.update(tPlaying.id, { status: 'ready', progress: 1, filePath: playingAudio });

    const t2 = tracks.upsertFromResult(ytResult('parAud00002', 'Queue 2'));
    const t3 = tracks.upsertFromResult(ytResult('parAud00003', 'Queue 3'));

    // Slot 1 runs t2 urgent audio; tPlaying urgent video claims slot 2 while t3 waits in urgent audio queue.
    manager.ensure(t2.id, 'urgent');
    manager.prioritizeVideo(tPlaying.id, 'urgent', { front: true });
    manager.ensure(t3.id, 'urgent');

    await vi.waitFor(() => expect(media.videoCalls).toContain('parVid00001'));
    expect(media.audioCalls).toEqual(['parAud00002']);

    v1Gate.resolve();
    await vi.waitFor(() => expect(tracks.get(tPlaying.id)!.videoPath).toBeTruthy());
    // Once video finishes, slot 2 immediately picks up t3 urgent audio even while t2 is still running.
    await vi.waitFor(() => expect(media.audioCalls).toEqual(['parAud00002', 'parAud00003']));

    a2Gate.resolve();
    a3Gate.resolve();
    await manager.idle();
  });

  it('enforces cooldown after failed video download and allows explicit force retry (#104)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-dl-cooldown-'));
    const db = openDb(path.join(dir, 'test.db'));
    const tracks = new TrackRepository(db);
    const media = new ControllableMedia();
    const musicDir = path.join(dir, 'music');
    let currentNow = 1_000;
    const manager = new DownloadManager(tracks, media, musicDir, 2, async () => null, {
      videoMode: 'cache',
      videoRetryCooldownMs: 60_000,
      now: () => currentNow,
      log: () => {},
    });

    const track = tracks.upsertFromResult(ytResult('coolVid0001', 'Failing Clip'));
    const audioPath = path.join(musicDir, `${track.id}.m4a`);
    fs.writeFileSync(audioPath, Buffer.alloc(64, 1));
    tracks.update(track.id, { status: 'ready', progress: 1, filePath: audioPath });
    media.failVideos.add('coolVid0001');

    expect(manager.prioritizeVideo(track.id, 'urgent', { front: true })).toBe(true);
    await manager.idle();
    expect(media.videoCalls).toEqual(['coolVid0001']);

    // Repeated automatic calls within cooldown must be ignored (no YouTube spam).
    expect(manager.prioritizeVideo(track.id, 'urgent', { front: true })).toBe(false);
    expect(manager.ensure(track.id, 'urgent')).toBe(true);
    await manager.idle();
    expect(media.videoCalls).toEqual(['coolVid0001']);

    // Explicit force retry bypasses cooldown.
    media.failVideos.delete('coolVid0001');
    expect(manager.ensure(track.id, 'urgent', { forceVideo: true })).toBe(true);
    await manager.idle();
    expect(media.videoCalls).toEqual(['coolVid0001', 'coolVid0001']);
    expect(tracks.get(track.id)!.videoPath).toBeTruthy();

    // Verify expiry path as well on another failure.
    fs.unlinkSync(tracks.get(track.id)!.videoPath!);
    media.failVideos.add('coolVid0001');
    manager.prioritizeVideo(track.id, 'urgent');
    await manager.idle();
    expect(manager.prioritizeVideo(track.id, 'urgent')).toBe(false);
    currentNow += 60_000;
    media.failVideos.delete('coolVid0001');
    expect(manager.prioritizeVideo(track.id, 'urgent')).toBe(true);
    await manager.idle();
    expect(media.videoCalls).toHaveLength(4);
  });

  it('resumes missing videos for active queue ahead of library tracks in resumeInterrupted (#104)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-dl-resume-vid-'));
    const db = openDb(path.join(dir, 'test.db'));
    const tracks = new TrackRepository(db);
    const queue = new QueueService(db, tracks);
    const musicDir = path.join(dir, 'music');
    fs.mkdirSync(musicDir, { recursive: true });

    const mkReady = (ytId: string, title: string) => {
      const t = tracks.upsertFromResult(ytResult(ytId, title));
      const audioPath = path.join(musicDir, `${t.id}.m4a`);
      fs.writeFileSync(audioPath, Buffer.alloc(64, 1));
      tracks.update(t.id, { status: 'ready', progress: 1, filePath: audioPath });
      return tracks.get(t.id)!;
    };

    const tPlaying = mkReady('resPlay0001', 'Playing Missing Video');
    const tQueued = mkReady('resQue00002', 'Queued Missing Video');
    const tLibrary = mkReady('resLib00003', 'Library Missing Video');
    const tLocal = tracks.insertLocal(path.join(musicDir, 'local.mp3'), { title: 'Local MP3', artist: 'Local' });
    fs.writeFileSync(tLocal.filePath!, Buffer.alloc(64, 1));

    // Enqueue playing + queued tracks; tPlaying starts automatically as 'playing'.
    queue.enqueue(tPlaying.id, 'u1', 'Ana');
    queue.enqueue(tQueued.id, 'u2', 'Beto');

    const media = new ControllableMedia();
    const manager = new DownloadManager(tracks, media, musicDir, 1, async () => null, {
      videoMode: 'cache',
      log: () => {},
    });

    manager.resumeInterrupted();
    await manager.idle();

    expect(media.videoCalls).toEqual(['resPlay0001', 'resQue00002', 'resLib00003']);
    expect(tracks.get(tPlaying.id)!.videoPath).toBeTruthy();
    expect(tracks.get(tQueued.id)!.videoPath).toBeTruthy();
    expect(tracks.get(tLibrary.id)!.videoPath).toBeTruthy();
    expect(tracks.get(tLocal.id)!.videoPath).toBeNull();
  });

  it('discards stale download result and re-enqueues when youtubeId changes mid-download (#174)', async () => {
    const { tracks, media, manager } = createHarness(1);
    const oldGate = deferred();
    const newGate = deferred();
    media.audioGates.set('oldRace0001', oldGate);
    media.audioGates.set('newRace0002', newGate);

    const track = tracks.upsertFromResult(ytResult('oldRace0001', 'Version Switch'));
    const readyEvents: Array<string | null> = [];
    const failedEvents: string[] = [];
    manager.on('ready', (t) => readyEvents.push(t.youtubeId));
    manager.on('failed', (t) => failedEvents.push(t.id));

    manager.ensure(track.id, 'high');
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (media.audioCalls.includes('oldRace0001')) {
          clearInterval(timer);
          resolve();
        }
      }, 5);
    });

    // Switch youtubeId while oldRace0001 is still in-flight
    manager.invalidateAudio(track.id);
    tracks.update(track.id, { youtubeId: 'newRace0002' });
    manager.ensure(track.id, 'urgent');

    // Finish the stale download — must NOT mark ready, must re-enqueue newRace0002
    oldGate.resolve();
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (media.audioCalls.includes('newRace0002')) {
          clearInterval(timer);
          resolve();
        }
      }, 5);
    });

    expect(readyEvents).toEqual([]);
    expect(failedEvents).toEqual([]);
    expect(tracks.get(track.id)!.status).not.toBe('ready');

    // Now finish the new download
    newGate.resolve();
    await manager.idle();

    expect(media.audioCalls).toEqual(['oldRace0001', 'newRace0002']);
    expect(readyEvents).toEqual(['newRace0002']);
    expect(failedEvents).toEqual([]);
    expect(tracks.get(track.id)!.status).toBe('ready');
    expect(tracks.get(track.id)!.youtubeId).toBe('newRace0002');
  });

  it('re-enqueues new version instead of failing when superseded in-flight download throws (#174)', async () => {
    const { tracks, media, manager } = createHarness(1);
    const oldGate = deferred();
    media.audioGates.set('oldFail0001', oldGate);

    const track = tracks.upsertFromResult(ytResult('oldFail0001', 'Version Switch On Fail'));
    const readyEvents: Array<string | null> = [];
    const failedEvents: string[] = [];
    manager.on('ready', (t) => readyEvents.push(t.youtubeId));
    manager.on('failed', (t) => failedEvents.push(t.id));

    manager.ensure(track.id, 'high');
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (media.audioCalls.includes('oldFail0001')) {
          clearInterval(timer);
          resolve();
        }
      }, 5);
    });

    // Switch youtubeId before oldFail0001 rejects
    manager.invalidateAudio(track.id);
    tracks.update(track.id, { youtubeId: 'newGood0002' });
    manager.ensure(track.id, 'urgent');

    oldGate.reject(new Error('old video unavailable'));
    await manager.idle();

    expect(media.audioCalls).toEqual(['oldFail0001', 'newGood0002']);
    expect(failedEvents).toEqual([]);
    expect(readyEvents).toEqual(['newGood0002']);
    expect(tracks.get(track.id)!.status).toBe('ready');
    expect(tracks.get(track.id)!.error).toBeNull();
  });
});
