import fs from 'node:fs';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { SMART_SHUFFLE_REQUESTER_ID, SMART_SHUFFLE_REQUESTER_NAME } from '../src/lib/smartShuffle.js';
import { setup, ytResult } from './helpers.js';

function makeApp(env: Record<string, string> = {}, fetchFn?: Parameters<typeof setup>[1]) {
  const ctx = setup(env, fetchFn);
  return { ...ctx, app: createApp({ config: ctx.config, jukebox: ctx.jukebox }) };
}

describe('HTTP API', () => {
  it('reports health and config with Spotify disabled by default', async () => {
    const { app } = makeApp();
    await request(app).get('/api/health').expect(200, { ok: true, version: '0.1.0', downloadsActive: 0 });
    const res = await request(app).get('/api/config').expect(200);
    expect(res.body.spotify).toMatchObject({ configured: false, connected: false });
  });

  it('searches YouTube + local library, without Spotify when not configured', async () => {
    const { app, media } = makeApp();
    const res = await request(app).get('/api/search').query({ q: 'daft punk' }).expect(200);
    expect(res.body.results).toHaveLength(3);
    expect(res.body.results[0]).toMatchObject({ source: 'youtube', title: 'daft punk 0' });
    expect(res.body.errors).toEqual({});
    expect(media.searches).toEqual(['daft punk']);
    await request(app).get('/api/search').query({ q: 'x', source: 'spotify' }).expect(503);
  });

  it('keeps the local output unchanged: every result is playable and enqueue skips the Spotify check (#94)', async () => {
    const { app, jukebox } = makeApp({ HOST_PIN: '4321' });
    const res = await request(app).get('/api/search').query({ q: 'daft punk' }).expect(200);
    expect(res.body.results.every((r: { playable?: boolean }) => r.playable === true)).toBe(true);
    await request(app).post('/api/queue').send({ result: ytResult('localout001'), clientId: 'phone-1' }).expect(201);
    // force is a Host-only escape hatch even when it isn't needed.
    await request(app).post('/api/queue').send({ result: ytResult('localout002'), clientId: 'phone-1', force: true }).expect(403);
    await jukebox.downloads.idle();
    jukebox.stop();
  });

  it('resolves pasted YouTube links', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/search').query({ q: 'https://youtu.be/dQw4w9WgXcQ' }).expect(200);
    expect(res.body.results).toEqual([expect.objectContaining({ source: 'youtube', sourceId: 'dQw4w9WgXcQ' })]);
  });

  it('enqueues, downloads in background, plays, and streams with Range', async () => {
    const { app, jukebox, media } = makeApp();
    const res = await request(app)
      .post('/api/queue')
      .send({ result: ytResult('dQw4w9WgXcQ'), clientId: 'phone-1', name: 'Ana' })
      .expect(201);
    expect(res.body).toMatchObject({ duplicate: false, cached: false });
    await jukebox.downloads.idle();

    expect(media.downloads).toEqual(['dQw4w9WgXcQ']);
    const state = (await request(app).get('/api/state').expect(200)).body;
    expect(state.nowPlaying.item.requesterName).toBe('Ana');
    const track = state.nowPlaying.item.track;
    expect(track).toMatchObject({ status: 'ready', progress: 1 });
    expect(fs.existsSync(track.filePath)).toBe(true);

    const full = await request(app).get(`/api/tracks/${track.id}/stream`).expect(200);
    expect(full.headers['content-type']).toBe('audio/mp4');
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(Number(full.headers['content-length'])).toBe(1000);

    const partial = await request(app).get(`/api/tracks/${track.id}/stream`).set('Range', 'bytes=100-199').expect(206);
    expect(partial.headers['content-range']).toBe('bytes 100-199/1000');
    expect(Number(partial.headers['content-length'])).toBe(100);

    await request(app).get(`/api/tracks/${track.id}/stream`).set('Range', 'bytes=5000-').expect(416);
  });

  it('reuses the local cache instead of downloading again', async () => {
    const { app, jukebox, media } = makeApp();
    await request(app).post('/api/queue').send({ result: ytResult('dQw4w9WgXcQ'), clientId: 'a' }).expect(201);
    await jukebox.downloads.idle();
    const playing = jukebox.queue.state().nowPlaying!;
    await request(app).post('/api/player/ended').send({ queueId: playing.item.id }).expect(200);
    expect(jukebox.queue.state().nowPlaying).toBeNull();

    const again = await request(app).post('/api/queue').send({ result: ytResult('dQw4w9WgXcQ'), clientId: 'b' }).expect(201);
    expect(again.body.cached).toBe(true);
    expect(media.downloads).toEqual(['dQw4w9WgXcQ']);
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(playing.item.trackId);

    const lib = await request(app).get('/api/library').query({ q: 'Song' }).expect(200);
    expect(lib.body.results).toEqual([expect.objectContaining({ sourceId: 'dQw4w9WgXcQ', cached: true })]);
  });

  it('counts a duplicate request as a vote and supports vote toggling', async () => {
    const { app, jukebox, media } = makeApp();
    media.hold();
    await request(app).post('/api/queue').send({ result: ytResult('aaaaaaaaaaa'), clientId: 'a' }).expect(201);
    const second = await request(app).post('/api/queue').send({ result: ytResult('bbbbbbbbbbb'), clientId: 'a' }).expect(201);
    const queueId = second.body.item.id;

    const dup = await request(app).post('/api/queue').send({ result: ytResult('bbbbbbbbbbb'), clientId: 'b' }).expect(200);
    expect(dup.body.duplicate).toBe(true);
    let queue = jukebox.queue.state().queue;
    expect(queue[1].id).toBe(queueId);
    expect(queue[1].votes).toBe(1);
    expect(queue[1].boostChance).toBe(30);

    expect((await request(app).post(`/api/queue/${queueId}/vote`).send({ clientId: 'b' }).expect(200)).body).toEqual({
      voted: false,
    });
    expect((await request(app).post(`/api/queue/${queueId}/vote`).send({ clientId: 'c' }).expect(200)).body).toEqual({
      voted: true,
    });
    queue = jukebox.queue.state().queue;
    expect(queue.find((q) => q.id === queueId)?.voters).toEqual(['c']);
    media.release();
    await jukebox.downloads.idle();
  });

  it('only lets the requester or host remove songs when a host PIN is set', async () => {
    const { app, jukebox, media } = makeApp({ HOST_PIN: '1234' });
    media.hold();
    const res = await request(app).post('/api/queue').send({ result: ytResult('aaaaaaaaaaa'), clientId: 'a' }).expect(201);
    const id = res.body.item.id;
    await request(app).delete(`/api/queue/${id}`).send({ clientId: 'b' }).expect(403);
    await request(app).post('/api/player/skip').expect(403);
    await request(app).delete(`/api/queue/${id}`).send({ clientId: 'a' }).expect(204);

    const other = await request(app).post('/api/queue').send({ result: ytResult('bbbbbbbbbbb'), clientId: 'a' }).expect(201);
    await request(app).delete(`/api/queue/${other.body.item.id}`).set('x-host-pin', '1234').expect(204);
    expect(jukebox.queue.state().queue).toHaveLength(0);
    media.release();
    await jukebox.downloads.idle();
  });

  it('skips to the next ready track and marks failed downloads', async () => {
    const { app, jukebox, media } = makeApp();
    media.failIds.add('bbbbbbbbbbb');
    await request(app).post('/api/queue').send({ result: ytResult('aaaaaaaaaaa'), clientId: 'a' });
    await request(app).post('/api/queue').send({ result: ytResult('bbbbbbbbbbb'), clientId: 'b' });
    await request(app).post('/api/queue').send({ result: ytResult('ccccccccccc'), clientId: 'c' });
    await jukebox.downloads.idle();

    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('aaaaaaaaaaa');
    await request(app).post('/api/player/skip').expect(200);
    const state = jukebox.queue.state();
    expect(state.nowPlaying?.item.track.sourceId).toBe('ccccccccccc');
    expect(state.queue[0].track).toMatchObject({ sourceId: 'bbbbbbbbbbb', status: 'error', error: 'boom' });
  });

  it('returns 409 when streaming a track that is not ready', async () => {
    const { app, jukebox, media } = makeApp();
    media.hold();
    const res = await request(app).post('/api/queue').send({ result: ytResult('aaaaaaaaaaa'), clientId: 'a' });
    await request(app).get(`/api/tracks/${res.body.item.trackId}/stream`).expect(409);
    media.release();
    await jukebox.downloads.idle();
  });

  it('rejects invalid enqueue payloads', async () => {
    const { app } = makeApp();
    await request(app).post('/api/queue').send({ clientId: 'a' }).expect(400);
    await request(app).post('/api/queue').send({ result: ytResult('aaaaaaaaaaa') }).expect(400);
  });

  it('exposes videoMode in config and streams cached MP4 video with HTTP Range support', async () => {
    const { app, jukebox, media } = makeApp({ VIDEO_MAX_HEIGHT: '480' });
    const cfg = await request(app).get('/api/config').expect(200);
    expect(cfg.body.videoMode).toBe('cache');

    const queued = await request(app)
      .post('/api/queue')
      .send({ result: ytResult('dQw4w9WgXcQ'), clientId: 'phone-1', name: 'Ana' })
      .expect(201);
    const trackId = queued.body.item.trackId as string;

    await jukebox.downloads.idle();
    expect(media.videoDownloads).toEqual(['dQw4w9WgXcQ']);
    expect(media.lastMaxHeight).toBe(480);

    const track = jukebox.tracks.get(trackId)!;
    expect(track.videoPath).toBeTruthy();
    expect(fs.existsSync(track.videoPath!)).toBe(true);

    const head = await request(app).head(`/api/tracks/${trackId}/video`).expect(200);
    expect(head.headers['content-type']).toBe('video/mp4');
    expect(head.headers['accept-ranges']).toBe('bytes');
    expect(Number(head.headers['content-length'])).toBe(2000);

    const full = await request(app).get(`/api/tracks/${trackId}/video`).expect(200);
    expect(full.headers['content-type']).toBe('video/mp4');
    expect(Number(full.headers['content-length'])).toBe(2000);

    const partial = await request(app).get(`/api/tracks/${trackId}/video`).set('Range', 'bytes=200-399').expect(206);
    expect(partial.headers['content-range']).toBe('bytes 200-399/2000');
    expect(Number(partial.headers['content-length'])).toBe(200);

    await request(app).get(`/api/tracks/${trackId}/video`).set('Range', 'bytes=9000-').expect(416);
  });

  it('falls back safely to audio-only when video download fails or VIDEO_MODE=off', async () => {
    const offCtx = makeApp({ VIDEO_MODE: 'off' });
    const offCfg = await request(offCtx.app).get('/api/config').expect(200);
    expect(offCfg.body.videoMode).toBe('off');

    const offQueued = await request(offCtx.app)
      .post('/api/queue')
      .send({ result: ytResult('dQw4w9WgXcQ'), clientId: 'a' })
      .expect(201);
    await offCtx.jukebox.downloads.idle();
    expect(offCtx.media.downloads).toEqual(['dQw4w9WgXcQ']);
    expect(offCtx.media.videoDownloads).toEqual([]);
    const offTrack = offCtx.jukebox.tracks.get(offQueued.body.item.trackId)!;
    expect(offTrack.status).toBe('ready');
    expect(offTrack.videoPath).toBeNull();
    await request(offCtx.app).get(`/api/tracks/${offTrack.id}/video`).expect(404);
    await request(offCtx.app).get(`/api/tracks/${offTrack.id}/stream`).expect(200);

    const failCtx = makeApp({ VIDEO_MODE: 'cache' });
    failCtx.media.failVideoIds.add('eeeeeeeeeee');
    const failQueued = await request(failCtx.app)
      .post('/api/queue')
      .send({ result: ytResult('eeeeeeeeeee'), clientId: 'b' })
      .expect(201);
    await failCtx.jukebox.downloads.idle();
    const failTrack = failCtx.jukebox.tracks.get(failQueued.body.item.trackId)!;
    expect(failTrack.status).toBe('ready');
    expect(fs.existsSync(failTrack.filePath!)).toBe(true);
    expect(failTrack.videoPath).toBeNull();
    await request(failCtx.app).get(`/api/tracks/${failTrack.id}/video`).expect(404);
    await request(failCtx.app).get(`/api/tracks/${failTrack.id}/stream`).expect(200);
  });

  it('returns 409 for pending track video and 404 for local audio-only tracks', async () => {
    const { app, jukebox, media } = makeApp();
    media.hold();
    const pending = await request(app)
      .post('/api/queue')
      .send({ result: ytResult('aaaaaaaaaaa'), clientId: 'a' })
      .expect(201);
    await request(app).get(`/api/tracks/${pending.body.item.trackId}/video`).expect(409);
    media.release();
    await jukebox.downloads.idle();

    const localTrack = jukebox.tracks.insertLocal('/tmp/local.mp3', { title: 'Local Song', artist: 'Local Artist' });
    await request(app).get(`/api/tracks/${localTrack.id}/video`).expect(404);
  });

  it('persists autoDjEnabled via host settings and auto-enqueues cached tracks on queue end', async () => {
    const { app, jukebox } = makeApp({ HOST_PIN: '1234' });
    const initialCfg = await request(app).get('/api/config').expect(200);
    expect(initialCfg.body.autoDjEnabled).toBe(false);

    await request(app).patch('/api/host/settings').send({ autoDjEnabled: true }).expect(403);
    await request(app)
      .patch('/api/host/settings')
      .set('x-host-pin', '1234')
      .send({ autoDjEnabled: 'yes' })
      .expect(400);

    const updated = await request(app)
      .patch('/api/host/settings')
      .set('x-host-pin', '1234')
      .send({ autoDjEnabled: true })
      .expect(200);
    expect(updated.body).toEqual({ autoDjEnabled: true });

    const cfgAfter = await request(app).get('/api/config').expect(200);
    expect(cfgAfter.body.autoDjEnabled).toBe(true);

    await request(app).post('/api/queue').send({ result: ytResult('aaaaaaaaaaa'), clientId: 'a', name: 'Ana' }).expect(201);
    await request(app).post('/api/queue').send({ result: ytResult('bbbbbbbbbbb'), clientId: 'b', name: 'Bia' }).expect(201);
    await jukebox.downloads.idle();

    const first = jukebox.queue.state().nowPlaying!;
    expect(first.item.track.sourceId).toBe('aaaaaaaaaaa');

    // End first -> advances to user-queued second track
    const afterFirst = await request(app).post('/api/player/ended').send({ queueId: first.item.id }).expect(200);
    expect(afterFirst.body.nowPlaying.item.track.sourceId).toBe('bbbbbbbbbbb');

    // End second (queue is now empty) -> Auto-DJ picks cached track 'aaaaaaaaaaa' without immediately repeating 'bbbbbbbbbbb'
    const afterSecond = await request(app)
      .post('/api/player/ended')
      .send({ queueId: afterFirst.body.nowPlaying.item.id })
      .expect(200);
    expect(afterSecond.body.nowPlaying.item.requesterId).toBe('auto-dj');
    expect(afterSecond.body.nowPlaying.item.requesterName).toBe('Auto-DJ');
    expect(afterSecond.body.nowPlaying.item.track.sourceId).toBe('aaaaaaaaaaa');
  });

  it('returns played history ordered by finished_at DESC with clamped ?limit', async () => {
    const { app, jukebox } = makeApp();
    await request(app).post('/api/queue').send({ result: ytResult('aaaaaaaaaaa'), clientId: 'a', name: 'Ana' }).expect(201);
    await request(app).post('/api/queue').send({ result: ytResult('bbbbbbbbbbb'), clientId: 'b', name: 'Bia' }).expect(201);
    await request(app).post('/api/queue').send({ result: ytResult('ccccccccccc'), clientId: 'c', name: 'Caio' }).expect(201);
    await jukebox.downloads.idle();

    // Play & finish aaaaaaaaaaa, then bbbbbbbbbbb; remove ccccccccccc (must not appear in history)
    await request(app).post('/api/player/skip').expect(200);
    await request(app).post('/api/player/skip').expect(200);
    const remaining = jukebox.queue.state().nowPlaying!;
    expect(remaining.item.track.sourceId).toBe('ccccccccccc');
    await request(app).delete(`/api/queue/${remaining.item.id}`).send({ clientId: 'c' }).expect(204);

    const all = await request(app).get('/api/history').query({ limit: 30 }).expect(200);
    expect(all.body.history).toHaveLength(2);
    expect(all.body.history.map((item: { track: { sourceId: string } }) => item.track.sourceId)).toEqual([
      'bbbbbbbbbbb',
      'aaaaaaaaaaa',
    ]);
    expect(all.body.history[0].finishedAt).toEqual(expect.any(Number));

    const limited = await request(app).get('/api/history').query({ limit: 1 }).expect(200);
    expect(limited.body.history).toHaveLength(1);
    expect(limited.body.history[0].track.sourceId).toBe('bbbbbbbbbbb');

    const minClamped = await request(app).get('/api/history').query({ limit: 0 }).expect(200);
    expect(minClamped.body.history).toHaveLength(1);

    const maxClamped = await request(app).get('/api/history').query({ limit: 999 }).expect(200);
    expect(maxClamped.body.history).toHaveLength(2);
  });

  it('retries failed tracks individually and in batch (Host only) and advances idle playback', async () => {
    const { app, jukebox, media } = makeApp({ HOST_PIN: '1234' });
    media.failIds.add('bbbbbbbbbbb');
    media.failIds.add('ccccccccccc');

    const r1 = await request(app).post('/api/queue').send({ result: ytResult('bbbbbbbbbbb'), clientId: 'guest-1', name: 'Ana' }).expect(201);
    const r2 = await request(app).post('/api/queue').send({ result: ytResult('ccccccccccc'), clientId: 'guest-2', name: 'Bia' }).expect(201);
    await jukebox.downloads.idle();

    expect(jukebox.queue.state().nowPlaying).toBeNull();
    expect(jukebox.queue.state().queue.map((e) => e.track.status)).toEqual(['error', 'error']);

    // Batch actions require Host PIN
    await request(app).post('/api/queue/retry-failed').expect(403);
    await request(app).delete('/api/queue/failed').expect(403);

    // Individual retry is open (guests & host) and advances idle playback once download succeeds
    media.failIds.delete('bbbbbbbbbbb');
    const singleRetry = await request(app).post(`/api/tracks/${r1.body.item.trackId}/retry`).expect(200);
    expect(singleRetry.body).toEqual({ cached: false });
    await jukebox.downloads.idle();
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(r1.body.item.trackId);

    // Batch retry retries remaining failed track
    media.failIds.delete('ccccccccccc');
    const batchRetry = await request(app).post('/api/queue/retry-failed').set('x-host-pin', '1234').expect(200);
    expect(batchRetry.body).toEqual({ retried: 1, cached: 0 });
    await jukebox.downloads.idle();
    expect(jukebox.queue.state().queue.find((e) => e.trackId === r2.body.item.trackId)?.track.status).toBe('ready');
  });

  it('clears only failed queued tracks via DELETE /api/queue/failed (Host only)', async () => {
    const { app, jukebox, media } = makeApp({ HOST_PIN: '1234' });
    media.failIds.add('bbbbbbbbbbb');

    await request(app).post('/api/queue').send({ result: ytResult('aaaaaaaaaaa'), clientId: 'a' }).expect(201);
    await request(app).post('/api/queue').send({ result: ytResult('bbbbbbbbbbb'), clientId: 'b' }).expect(201);
    await request(app).post('/api/queue').send({ result: ytResult('ccccccccccc'), clientId: 'c' }).expect(201);
    await jukebox.downloads.idle();

    expect(jukebox.queue.state().queue.map((e) => [e.track.sourceId, e.track.status])).toEqual([
      ['bbbbbbbbbbb', 'error'],
      ['ccccccccccc', 'ready'],
    ]);

    const cleared = await request(app).delete('/api/queue/failed').set('x-host-pin', '1234').expect(200);
    expect(cleared.body).toEqual({ removed: 1 });
    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('aaaaaaaaaaa');
    expect(jukebox.queue.state().queue.map((e) => e.track.sourceId)).toEqual(['ccccccccccc']);
  });

  it('clears waiting queue via DELETE /api/queue (Host only), preserves nowPlaying & tracks, emits change, and restores order on undo', async () => {
    const { app, jukebox } = makeApp({ HOST_PIN: '1234' });

    await request(app).post('/api/queue').send({ result: ytResult('aaaaaaaaaaa'), clientId: 'a' }).expect(201);
    const qB = await request(app).post('/api/queue').send({ result: ytResult('bbbbbbbbbbb'), clientId: 'b' }).expect(201);
    const qC = await request(app).post('/api/queue').send({ result: ytResult('ccccccccccc'), clientId: 'c' }).expect(201);
    const qD = await request(app).post('/api/queue').send({ result: ytResult('ddddddddddd'), clientId: 'd' }).expect(201);
    await jukebox.downloads.idle();

    // Vote on qC and pin qD to top of waiting queue so order is non-trivial: [D, C, B]
    await request(app).post(`/api/queue/${qC.body.item.id}/vote`).send({ clientId: 'voter-1' }).expect(200);
    await request(app)
      .post(`/api/queue/${qD.body.item.id}/play-next`)
      .set('x-host-pin', '1234')
      .expect(200);

    const orderBefore = jukebox.queue.state().queue.map((e) => e.track.sourceId);
    expect(orderBefore).toEqual(['ddddddddddd', 'bbbbbbbbbbb', 'ccccccccccc']);

    // Guest cannot clear or restore queue
    await request(app).delete('/api/queue').expect(403);
    await request(app).post('/api/queue/restore').send({ undoToken: 'fake' }).expect(403);

    let changeEvents = 0;
    jukebox.queue.on('change', () => {
      changeEvents += 1;
    });

    const cleared = await request(app).delete('/api/queue').set('x-host-pin', '1234').expect(200);
    expect(cleared.body.removed).toBe(3);
    expect(typeof cleared.body.undoToken).toBe('string');
    expect(changeEvents).toBe(1);

    // Current track is preserved and waiting queue is empty
    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('aaaaaaaaaaa');
    expect(jukebox.queue.state().queue).toEqual([]);

    // Library tracks are NOT deleted
    expect(jukebox.tracks.get(qB.body.item.trackId)).toBeTruthy();
    expect(jukebox.tracks.get(qC.body.item.trackId)).toBeTruthy();
    expect(jukebox.tracks.get(qD.body.item.trackId)).toBeTruthy();

    // Undo restores exact previous order and votes, and emits change
    const restored = await request(app)
      .post('/api/queue/restore')
      .set('x-host-pin', '1234')
      .send({ undoToken: cleared.body.undoToken })
      .expect(200);
    expect(restored.body).toEqual({ restored: 3 });
    expect(changeEvents).toBe(2);

    const stateAfter = jukebox.queue.state();
    expect(stateAfter.nowPlaying?.item.track.sourceId).toBe('aaaaaaaaaaa');
    expect(stateAfter.queue.map((e) => e.track.sourceId)).toEqual(orderBefore);
    expect(stateAfter.queue.find((e) => e.track.sourceId === 'ccccccccccc')?.votes).toBe(1);
    expect(stateAfter.queue.find((e) => e.track.sourceId === 'ddddddddddd')?.pinnedByHost).toBe(true);

    // Token is one-shot
    await request(app)
      .post('/api/queue/restore')
      .set('x-host-pin', '1234')
      .send({ undoToken: cleared.body.undoToken })
      .expect(409);

    // Clearing an already-empty queue is a no-op with undoToken: null
    const emptyAgain = await request(app).delete('/api/queue').set('x-host-pin', '1234').expect(200);
    // Clear first so it's empty
    expect(emptyAgain.body.removed).toBe(3);
    const noopClear = await request(app).delete('/api/queue').set('x-host-pin', '1234').expect(200);
    expect(noopClear.body).toEqual({ removed: 0, undoToken: null });
    expect(qB.body.item.id).toBeTypeOf('number');
  });

  it('returns 410 when clear-queue undo token has expired (#172)', async () => {
    const { app, jukebox } = makeApp({ HOST_PIN: '1234' });
    await request(app).post('/api/queue').send({ result: ytResult('exp00000001'), clientId: 'a' }).expect(201);
    await request(app).post('/api/queue').send({ result: ytResult('exp00000002'), clientId: 'b' }).expect(201);
    await jukebox.downloads.idle();

    const nowSpy = vi.spyOn(Date, 'now');
    try {
      const baseTime = 1_700_000_000_000;
      nowSpy.mockReturnValue(baseTime);
      const cleared = await request(app).delete('/api/queue').set('x-host-pin', '1234').expect(200);
      expect(cleared.body.removed).toBe(1);
      expect(jukebox.queue.hasActiveClearUndo(baseTime)).toBe(true);

      // Advance past the 30s undo window
      nowSpy.mockReturnValue(baseTime + 31_000);
      expect(jukebox.queue.hasActiveClearUndo(baseTime + 31_000)).toBe(false);

      const expired = await request(app)
        .post('/api/queue/restore')
        .set('x-host-pin', '1234')
        .send({ undoToken: cleared.body.undoToken })
        .expect(410);
      expect(expired.body.error).toContain('expirou');
    } finally {
      nowSpy.mockRestore();
      jukebox.stop();
    }
  });

  it('skips duplicating a track re-added during the clear-queue undo window (#172)', async () => {
    const { app, jukebox } = makeApp({ HOST_PIN: '1234' });
    await request(app).post('/api/queue').send({ result: ytResult('dup00000001'), clientId: 'a' }).expect(201);
    await request(app).post('/api/queue').send({ result: ytResult('dup00000002'), clientId: 'b' }).expect(201);
    await request(app).post('/api/queue').send({ result: ytResult('dup00000003'), clientId: 'c' }).expect(201);
    await jukebox.downloads.idle();

    const cleared = await request(app).delete('/api/queue').set('x-host-pin', '1234').expect(200);
    expect(cleared.body.removed).toBe(2);

    // Track 2 is re-added manually while the undo window is open
    await request(app).post('/api/queue').send({ result: ytResult('dup00000002'), clientId: 'd' }).expect(201);
    await jukebox.downloads.idle();

    const restored = await request(app)
      .post('/api/queue/restore')
      .set('x-host-pin', '1234')
      .send({ undoToken: cleared.body.undoToken })
      .expect(200);
    // Only Track 3 is restored; Track 2 is not duplicated
    expect(restored.body).toEqual({ restored: 1 });
    const queuedSourceIds = jukebox.queue.state().queue.map((e) => e.track.sourceId);
    expect(queuedSourceIds).toHaveLength(2);
    expect(new Set(queuedSourceIds)).toEqual(new Set(['dup00000002', 'dup00000003']));
    jukebox.stop();
  });

  it('restores host-pinned items without colliding with new pins created during the undo window (#172)', async () => {
    const { app, jukebox } = makeApp({ HOST_PIN: '1234' });
    await request(app).post('/api/queue').send({ result: ytResult('pin00000001'), clientId: 'a' }).expect(201);
    const qOld1 = await request(app).post('/api/queue').send({ result: ytResult('pin00000002'), clientId: 'b' }).expect(201);
    const qOld2 = await request(app).post('/api/queue').send({ result: ytResult('pin00000003'), clientId: 'c' }).expect(201);
    await jukebox.downloads.idle();

    // Pin qOld1 then qOld2 via play-next so both are Host-pinned with order [qOld2, qOld1]
    await request(app).post(`/api/queue/${qOld1.body.item.id}/play-next`).set('x-host-pin', '1234').expect(200);
    await request(app).post(`/api/queue/${qOld2.body.item.id}/play-next`).set('x-host-pin', '1234').expect(200);

    const cleared = await request(app).delete('/api/queue').set('x-host-pin', '1234').expect(200);
    expect(cleared.body.removed).toBe(2);

    // During the undo window, Host creates two new pinned tracks
    const qNew1 = await request(app)
      .post('/api/queue')
      .set('x-host-pin', '1234')
      .send({ result: ytResult('pin00000004'), clientId: 'host', playNext: true })
      .expect(201);
    const qNew2 = await request(app)
      .post('/api/queue')
      .set('x-host-pin', '1234')
      .send({ result: ytResult('pin00000005'), clientId: 'host', playNext: true })
      .expect(201);
    await jukebox.downloads.idle();
    expect(qNew1.body.item.pinnedByHost).toBe(true);
    expect(qNew2.body.item.pinnedByHost).toBe(true);

    const restored = await request(app)
      .post('/api/queue/restore')
      .set('x-host-pin', '1234')
      .send({ undoToken: cleared.body.undoToken })
      .expect(200);
    expect(restored.body).toEqual({ restored: 2 });

    const queueAfter = jukebox.queue.state().queue;
    const pinned = queueAfter.filter((e) => e.pinnedByHost);
    expect(pinned).toHaveLength(4);
    // Every pinned item has a distinct hostOrder (zero collisions)
    const hostOrders = pinned.map((e) => e.hostOrder);
    expect(new Set(hostOrders).size).toBe(4);
    // New pins stay grouped together in order, followed by restored pins in their original relative order
    expect(pinned.map((e) => e.track.sourceId)).toEqual([
      'pin00000005',
      'pin00000004',
      'pin00000003',
      'pin00000002',
    ]);
    jukebox.stop();
  });

  it('starts playback automatically when restoring cleared items while nothing is playing (#172)', async () => {
    const { app, jukebox } = makeApp({ HOST_PIN: '1234' });
    await request(app).post('/api/queue').send({ result: ytResult('idl00000001'), clientId: 'a' }).expect(201);
    await request(app).post('/api/queue').send({ result: ytResult('idl00000002'), clientId: 'b' }).expect(201);
    await request(app).post('/api/queue').send({ result: ytResult('idl00000003'), clientId: 'c' }).expect(201);
    await jukebox.downloads.idle();

    const cleared = await request(app).delete('/api/queue').set('x-host-pin', '1234').expect(200);
    expect(cleared.body.removed).toBe(2);

    // Current track finishes while queue is empty -> playback becomes idle
    await request(app).post('/api/player/skip').set('x-host-pin', '1234').expect(200);
    expect(jukebox.queue.state().nowPlaying).toBeNull();

    const restored = await request(app)
      .post('/api/queue/restore')
      .set('x-host-pin', '1234')
      .send({ undoToken: cleared.body.undoToken })
      .expect(200);
    expect(restored.body).toEqual({ restored: 2 });

    const stateAfter = jukebox.queue.state();
    expect(stateAfter.nowPlaying?.item.track.sourceId).toBe('idl00000002');
    expect(stateAfter.queue.map((e) => e.track.sourceId)).toEqual(['idl00000003']);
    jukebox.stop();
  });

  it('coordinates Smart Shuffle with clearQueue: pauses refill during undo, skips rejected list, and purges post-clear AI picks on restore (#172)', async () => {
    const offlineFetch: Parameters<typeof setup>[1] = async () =>
      new Response(JSON.stringify({}), { status: 404, headers: { 'Content-Type': 'application/json' } });
    const { app, jukebox, config } = makeApp({ HOST_PIN: '1234' }, offlineFetch);

    // Seed local cached tracks so Smart Shuffle has a rich fallback pool
    const makeCached = (suffix: string) => {
      const filePath = `${config.musicDir}/smart_${suffix}.mp3`;
      fs.writeFileSync(filePath, Buffer.alloc(256, 7));
      return jukebox.tracks.insertLocal(filePath, {
        title: `Smart Track ${suffix}`,
        artist: `Artist ${suffix}`,
        genre: 'Pop',
      });
    };
    const t1 = makeCached('01');
    const t2 = makeCached('02');
    const t3 = makeCached('03');
    const t4 = makeCached('04');
    const t5 = makeCached('05');

    jukebox.queue.enqueue(t1.id, 'guest-1', 'Ana');
    jukebox.queue.enqueue(t2.id, 'guest-2', 'Beto');
    jukebox.setSmartShuffleEnabled(true);
    await jukebox.smartShuffleIdle();

    const smartBefore = jukebox.queue.state().queue.filter((e) => e.requesterId === SMART_SHUFFLE_REQUESTER_ID);
    expect(smartBefore.length).toBeGreaterThanOrEqual(1);
    const clearedSmartTrackIds = smartBefore.map((e) => e.trackId);

    // Clear queue while Smart Shuffle is enabled
    const cleared = await request(app).delete('/api/queue').set('x-host-pin', '1234').expect(200);
    expect(cleared.body.removed).toBeGreaterThanOrEqual(2);

    // Smart Shuffle MUST NOT replenish while the undo window is open
    await jukebox.maybeReplenishSmartShuffle();
    await jukebox.smartShuffleIdle();
    expect(jukebox.queue.state().queue).toEqual([]);

    // Batch-cleared Smart Shuffle tracks MUST NOT enter recentRemovedTrackIds
    const rejectedSmart = jukebox.queue.recentRemovedTrackIds(SMART_SHUFFLE_REQUESTER_ID, 20);
    for (const tid of clearedSmartTrackIds) {
      expect(rejectedSmart).not.toContain(tid);
    }

    // Even if a Smart Shuffle item somehow enters the queue after clearing, restore removes it
    const postClearSmart = [t3, t4, t5].find((t) => !clearedSmartTrackIds.includes(t.id)) ?? t5;
    jukebox.queue.enqueue(postClearSmart.id, SMART_SHUFFLE_REQUESTER_ID, SMART_SHUFFLE_REQUESTER_NAME);
    expect(jukebox.queue.state().queue.some((e) => e.trackId === postClearSmart.id)).toBe(true);

    const restored = await request(app)
      .post('/api/queue/restore')
      .set('x-host-pin', '1234')
      .send({ undoToken: cleared.body.undoToken })
      .expect(200);
    expect(restored.body.restored).toBe(cleared.body.removed);
    expect(jukebox.queue.state().queue.some((e) => e.trackId === postClearSmart.id)).toBe(false);
    expect(jukebox.queue.state().queue.some((e) => e.trackId === t2.id)).toBe(true);
    jukebox.stop();
  });
});
