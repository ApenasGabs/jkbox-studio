import path from 'node:path';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { DownloadManager } from '../src/services/downloads.js';
import { TrackRepository } from '../src/services/tracks.js';
import type { ExtractedPlaylist } from '../src/services/ytdlp.js';
import type { DownloadQueueEntry } from '../src/types.js';
import { FakeMedia, setup, tempConfig, ytResult } from './helpers.js';

const PIN = '4321';

function playlist(title: string, ids: string[]): ExtractedPlaylist {
  return { title, description: null, thumbnail: null, totalCount: ids.length, tracks: ids.map((id) => ytResult(id, `${title} ${id}`)) };
}

function harness() {
  const ctx = setup({ HOST_PIN: PIN, DOWNLOAD_CONCURRENCY: '1', VIDEO_MODE: 'off' });
  const app = createApp({ config: ctx.config, jukebox: ctx.jukebox });
  return { ...ctx, app };
}

async function downloadQueue(app: ReturnType<typeof harness>['app']): Promise<DownloadQueueEntry[]> {
  const res = await request(app).get('/api/downloads').expect(200);
  return res.body.downloads as DownloadQueueEntry[];
}

describe('DownloadManager multi-level scheduler (#101)', () => {
  it('drains urgent → high → normal → low, promotes on ensure and demotes only via setPriority', async () => {
    const config = tempConfig({ VIDEO_MODE: 'off' });
    const db = openDb(path.join(config.dataDir, 'prio.db'));
    const tracks = new TrackRepository(db);
    const media = new FakeMedia();
    const manager = new DownloadManager(tracks, media, config.musicDir, 1, async () => null, { videoMode: 'off', log: () => {} });

    media.hold();
    const blocker = tracks.upsertFromResult(ytResult('blocker0001'));
    const low = tracks.upsertFromResult(ytResult('lowlowlow01'));
    const normal = tracks.upsertFromResult(ytResult('normal00001'));
    const high = tracks.upsertFromResult(ytResult('highhigh001'));
    const urgent = tracks.upsertFromResult(ytResult('urgent00001'));
    const later = tracks.upsertFromResult(ytResult('later000001'));

    manager.ensure(blocker.id, 'normal');
    manager.ensure(low.id, 'low');
    manager.ensure(normal.id, 'normal');
    manager.ensure(high.id, 'high');
    manager.ensure(urgent.id, 'urgent');
    manager.ensure(later.id, 'low');

    // ensure() never demotes: asking for `low` keeps `high`.
    manager.ensure(high.id, 'low');
    expect(manager.priorityOf(high.id)).toBe('high');
    // ensure() promotes a waiting track (e.g. it entered the active queue).
    manager.ensure(later.id, 'urgent');
    // setPriority() can demote explicitly.
    expect(manager.setPriority(normal.id, 'low')).toBe('moved');

    const snap = manager.snapshot();
    expect(snap[0]).toMatchObject({ trackId: blocker.id, active: true, queuePosition: 0 });
    expect(snap.slice(1).map((s) => [s.trackId, s.priority, s.queuePosition])).toEqual([
      [urgent.id, 'urgent', 1],
      [later.id, 'urgent', 2],
      [high.id, 'high', 3],
      [low.id, 'low', 4],
      [normal.id, 'low', 5],
    ]);
    // Persisted on the track for restarts.
    expect(tracks.getDownloadPriority(normal.id)).toBe('low');
    expect(tracks.getDownloadPriority(later.id)).toBe('urgent');

    media.release();
    await manager.idle();
    expect(media.downloads).toEqual(['blocker0001', 'urgent00001', 'later000001', 'highhigh001', 'lowlowlow01', 'normal00001']);
  });

  it('restores persisted priorities in resumeInterrupted after a restart', async () => {
    const config = tempConfig({ VIDEO_MODE: 'off' });
    const dbFile = path.join(config.dataDir, 'resume.db');
    const db = openDb(dbFile);
    const tracks = new TrackRepository(db);
    const a = tracks.upsertFromResult(ytResult('resumeLow01'));
    const b = tracks.upsertFromResult(ytResult('resumeUrg01'));
    const c = tracks.upsertFromResult(ytResult('resumeHig01'));
    // Simulate a crash mid-download: status pending with stored levels, no manager in memory.
    for (const [t, p] of [[a, 'low'], [b, 'urgent'], [c, 'high']] as const) {
      tracks.update(t.id, { status: 'pending' });
      tracks.setDownloadPriority(t.id, p);
    }

    const media = new FakeMedia();
    media.hold();
    const manager = new DownloadManager(tracks, media, config.musicDir, 1, async () => null, { videoMode: 'off', log: () => {} });
    manager.resumeInterrupted();
    expect(manager.snapshot().map((s) => s.priority)).toEqual(['urgent', 'high', 'low']);
    media.release();
    await manager.idle();
    expect(media.downloads).toEqual(['resumeUrg01', 'resumeHig01', 'resumeLow01']);
  });
});

describe('Library-only playlist imports & download priority API (#101)', () => {
  it('imports 2 playlists only to the library, never touching the active queue, and guest requests jump ahead as urgent', async () => {
    const { app, media, jukebox } = harness();
    const details = vi.spyOn(media, 'getPlaylistDetails');
    details.mockResolvedValueOnce(playlist('Churrasco', ['churras0001', 'churras0002', 'churras0003']));
    details.mockResolvedValueOnce(playlist('Festa Junina', ['junina00001', 'junina00002']));
    media.hold();

    const first = await request(app)
      .post('/api/playlists/import')
      .send({ url: 'https://www.youtube.com/playlist?list=PLchurrasco', enqueue: false, priority: 'low' })
      .expect(201);
    expect(first.body).toMatchObject({ queued: 0, downloadPriority: 'low', imported: 3 });

    const second = await request(app)
      .post('/api/playlists/import')
      .send({ url: 'https://www.youtube.com/playlist?list=PLjunina', enqueue: false, priority: 'high' })
      .expect(201);
    expect(second.body).toMatchObject({ queued: 0, downloadPriority: 'high' });

    const state = jukebox.queue.state();
    expect(state.queue).toHaveLength(0);
    expect(state.nowPlaying).toBeNull();

    // The guest asks for a song while the library batch is downloading.
    await request(app)
      .post('/api/queue')
      .send({ result: ytResult('guestReq001', 'Pedido'), clientId: 'guest-1', name: 'Ana' })
      .expect(201);

    const queue = await downloadQueue(app);
    const pending = queue.filter((e) => e.queuePosition !== null && e.queuePosition > 0);
    expect(pending.map((e) => [e.trackId ? e.title : '', e.priority])).toEqual([
      ['Pedido', 'urgent'],
      ['Festa Junina junina00001', 'high'],
      ['Festa Junina junina00002', 'high'],
      ['Churrasco churras0002', 'low'],
      ['Churrasco churras0003', 'low'],
    ]);
    const running = queue.find((e) => e.queuePosition === 0)!;
    expect(running).toMatchObject({ title: 'Churrasco churras0001', status: 'downloading', playlistNames: ['Churrasco'] });
    expect(pending[1].playlistIds).toEqual([second.body.playlist.id]);

    // Playlist summaries expose offline progress.
    const lists = await request(app).get('/api/playlists').expect(200);
    const churras = (lists.body.playlists ?? lists.body).find((p: { name: string }) => p.name === 'Churrasco');
    expect(churras).toMatchObject({ trackCount: 3, readyCount: 0, pendingCount: 3 });

    media.release();
    await jukebox.downloads.idle();
    expect(media.downloads.slice(0, 2)).toEqual(['churras0001', 'guestReq001']);
  });

  it('re-prioritizes a whole playlist and single tracks via Host-only routes, with validation', async () => {
    const { app, media, jukebox } = harness();
    const details = vi.spyOn(media, 'getPlaylistDetails');
    details.mockResolvedValueOnce(playlist('A', ['aaaaaaaa001', 'aaaaaaaa002', 'aaaaaaaa003']));
    details.mockResolvedValueOnce(playlist('B', ['bbbbbbbb001', 'bbbbbbbb002']));
    media.hold();

    const a = await request(app).post('/api/playlists/import').send({ url: 'https://www.youtube.com/playlist?list=PLa', enqueue: false }).expect(201);
    const b = await request(app).post('/api/playlists/import').send({ url: 'https://www.youtube.com/playlist?list=PLb', enqueue: false }).expect(201);
    expect(a.body.downloadPriority).toBe('normal');

    await request(app).post('/api/playlists/import').send({ url: 'https://www.youtube.com/playlist?list=PLx', priority: 'urgent' }).expect(400);
    await request(app).post(`/api/playlists/${b.body.playlist.id}/prioritize-downloads`).send({ priority: 'high' }).expect(403);
    await request(app)
      .post(`/api/playlists/${b.body.playlist.id}/prioritize-downloads`)
      .set('x-host-pin', PIN)
      .send({ priority: 'urgent' })
      .expect(400);
    await request(app).post('/api/playlists/nope/prioritize-downloads').set('x-host-pin', PIN).send({ priority: 'high' }).expect(404);

    const res = await request(app)
      .post(`/api/playlists/${b.body.playlist.id}/prioritize-downloads`)
      .set('x-host-pin', PIN)
      .send({ priority: 'high' })
      .expect(200);
    expect(res.body).toMatchObject({ priority: 'high', updated: 2, retried: 0 });

    const lastOfA = a.body.tracks[2].trackId as string;
    await request(app).patch(`/api/downloads/${lastOfA}/priority`).send({ priority: 'urgent' }).expect(403);
    await request(app).patch(`/api/downloads/${lastOfA}/priority`).set('x-host-pin', PIN).send({ priority: 'max' }).expect(400);
    await request(app).patch('/api/downloads/missing/priority').set('x-host-pin', PIN).send({ priority: 'low' }).expect(404);
    const patched = await request(app)
      .patch(`/api/downloads/${lastOfA}/priority`)
      .set('x-host-pin', PIN)
      .send({ priority: 'urgent' })
      .expect(200);
    expect(patched.body).toMatchObject({ priority: 'urgent', result: 'moved' });

    const order = (await downloadQueue(app)).filter((e) => (e.queuePosition ?? 0) > 0).map((e) => e.title);
    expect(order).toEqual(['A aaaaaaaa003', 'B bbbbbbbb001', 'B bbbbbbbb002', 'A aaaaaaaa002']);

    media.release();
    await jukebox.downloads.idle();
  });

  it('retries failed playlist tracks on request and keeps queued tracks urgent', async () => {
    const { app, media, jukebox } = harness();
    vi.spyOn(media, 'getPlaylistDetails').mockResolvedValueOnce(playlist('Falhas', ['failfail001', 'okokokok001']));
    media.failIds.add('failfail001');
    const imported = await request(app)
      .post('/api/playlists/import')
      .send({ url: 'https://www.youtube.com/playlist?list=PLfail', enqueue: false })
      .expect(201);
    await jukebox.downloads.idle();

    const failed = (await downloadQueue(app)).find((e) => e.status === 'error')!;
    expect(failed).toMatchObject({ queuePosition: null, playlistNames: ['Falhas'] });

    media.failIds.clear();
    const res = await request(app)
      .post(`/api/playlists/${imported.body.playlist.id}/prioritize-downloads`)
      .set('x-host-pin', PIN)
      .send({ priority: 'high', retryFailed: true })
      .expect(200);
    expect(res.body.retried).toBe(1);
    await jukebox.downloads.idle();
    const summary = await request(app).get(`/api/playlists/${imported.body.playlist.id}`).expect(200);
    expect(summary.body).toMatchObject({ readyCount: 2, pendingCount: 0, errorCount: 0 });
  });

  it('keeps the legacy import behaviour (enqueue by default) with queued tracks at urgent', async () => {
    const { app, media, jukebox } = harness();
    vi.spyOn(media, 'getPlaylistDetails').mockResolvedValueOnce(playlist('Legado', ['legacy00001', 'legacy00002']));
    media.hold();
    const res = await request(app).post('/api/playlists/import').send({ url: 'https://www.youtube.com/playlist?list=PLlegacy' }).expect(201);
    expect(res.body.queued).toBe(2);
    expect(jukebox.downloads.snapshot().map((s) => s.priority)).toEqual(['urgent', 'urgent']);
    media.release();
    await jukebox.downloads.idle();
  });
});
