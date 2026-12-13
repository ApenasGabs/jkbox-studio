import fs from 'node:fs';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { FetchFn } from '../src/services/spotify.js';
import { setup, ytResult } from './helpers.js';

function makeApp(env: Record<string, string> = {}, fetchFn?: FetchFn) {
  const ctx = setup(env, fetchFn);
  return { ...ctx, app: createApp({ config: ctx.config, jukebox: ctx.jukebox }) };
}

function makeSpotifyTrackFetch(tracksById: Record<string, { id: string; name: string; artist: string; album: string; cover: string; durationMs: number }>): FetchFn {
  return async (input) => {
    const url = String(input);
    if (url.includes('accounts.spotify.com/api/token')) {
      return new Response(JSON.stringify({ access_token: 'app-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const match = url.match(/\/v1\/tracks\/([A-Za-z0-9]+)/);
    if (match) {
      const item = tracksById[match[1]];
      if (!item) return new Response(JSON.stringify({ error: { status: 404, message: 'Not found' } }), { status: 404 });
      return new Response(
        JSON.stringify({
          id: item.id,
          uri: `spotify:track:${item.id}`,
          name: item.name,
          duration_ms: item.durationMs,
          artists: [{ id: 'art1', name: item.artist }],
          album: { name: item.album, release_date: '2020-01-01', images: [{ url: item.cover, width: 640, height: 640 }] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ error: { status: 404, message: 'Unhandled' } }), { status: 404 });
  };
}

describe('POST /api/tracks/download (#141)', () => {
  it('requires HOST_PIN when active', async () => {
    const { app, jukebox } = makeApp({ HOST_PIN: '4321' });
    await request(app).post('/api/tracks/download').send({ result: ytResult('dlPin000001') }).expect(403);
    await request(app)
      .post('/api/tracks/download')
      .set('x-host-pin', '0000')
      .send({ result: ytResult('dlPin000001') })
      .expect(403);

    const ok = await request(app)
      .post('/api/tracks/download')
      .set('x-host-pin', '4321')
      .send({ result: ytResult('dlPin000001') })
      .expect(201);
    expect(ok.body.track).toMatchObject({ sourceId: 'dlPin000001' });
    await jukebox.downloads.idle();
    jukebox.stop();
  });

  it('downloads from SearchResult directly to library without enqueueing', async () => {
    const { app, jukebox, media } = makeApp();
    const res = await request(app)
      .post('/api/tracks/download')
      .send({ result: ytResult('directDl001', 'Evidências', 'Chitãozinho & Xororó') })
      .expect(201);

    expect(res.body.cached).toBe(false);
    expect(res.body.track).toMatchObject({
      source: 'youtube',
      sourceId: 'directDl001',
      title: 'Evidências',
    });

    await jukebox.downloads.idle();
    expect(media.downloads).toEqual(['directDl001']);

    const state = jukebox.queue.state();
    expect(state.nowPlaying).toBeNull();
    expect(state.queue).toEqual([]);

    const stored = jukebox.tracks.get(res.body.track.id)!;
    expect(stored.status).toBe('ready');
    expect(fs.existsSync(stored.filePath!)).toBe(true);

    // Repeating returns 200 and cached: true without re-downloading.
    const second = await request(app)
      .post('/api/tracks/download')
      .send({ result: ytResult('directDl001', 'Evidências', 'Chitãozinho & Xororó') })
      .expect(200);
    expect(second.body.cached).toBe(true);
    expect(media.downloads).toEqual(['directDl001']);
    jukebox.stop();
  });

  it('downloads from a YouTube URL without enqueueing and validates bad inputs', async () => {
    const { app, jukebox, media } = makeApp();
    await request(app).post('/api/tracks/download').send({}).expect(400);
    await request(app).post('/api/tracks/download').send({ url: 'not a url' }).expect(400);
    await request(app).post('/api/tracks/download').send({ result: ytResult('badPrio0001'), priority: 'bogus' }).expect(400);

    const res = await request(app)
      .post('/api/tracks/download')
      .send({ url: 'https://youtu.be/dQw4w9WgXcQ' })
      .expect(201);

    expect(res.body.track).toMatchObject({ source: 'youtube', sourceId: 'dQw4w9WgXcQ' });
    await jukebox.downloads.idle();
    expect(media.downloads).toEqual(['dQw4w9WgXcQ']);
    expect(jukebox.queue.state().nowPlaying).toBeNull();
    expect(jukebox.queue.state().queue).toEqual([]);
    jukebox.stop();
  });
});

describe('PATCH /api/tracks/:id/links (#141)', () => {
  it('requires HOST_PIN when active', async () => {
    const { app, jukebox } = makeApp({ HOST_PIN: '9999' });
    const track = jukebox.tracks.upsertFromResult(ytResult('pinLink0001'));

    await request(app).patch(`/api/tracks/${track.id}/links`).send({ youtubeId: 'newClip0001' }).expect(403);
    const res = await request(app)
      .patch(`/api/tracks/${track.id}/links`)
      .set('x-host-pin', '9999')
      .send({ youtubeId: 'newClip0001' })
      .expect(200);

    expect(res.body.track.youtubeId).toBe('newClip0001');
    await jukebox.downloads.idle();
    jukebox.stop();
  });

  it('updates youtubeId, removes old unshared videoPath, and triggers re-download of new clip', async () => {
    const { app, jukebox, media } = makeApp();
    const dl = await request(app)
      .post('/api/tracks/download')
      .send({ result: ytResult('lyricVid001', 'Song A', 'Artist A') })
      .expect(201);
    const trackId = dl.body.track.id as string;
    await jukebox.downloads.idle();

    const before = jukebox.tracks.get(trackId)!;
    expect(before.youtubeId).toBe('lyricVid001');
    const oldVideoPath = before.videoPath!;
    expect(oldVideoPath).toBeTruthy();
    expect(fs.existsSync(oldVideoPath)).toBe(true);

    // Replace with official music video URL (write new video to a distinct file when FakeMedia runs? FakeMedia writes to `${trackId}.video.mp4`!)
    // Wait: FakeMedia writes `${musicDir}/${trackId}.video.mp4`, so removing oldVideoPath before re-download ensures the new download recreates it with the new video!
    const patched = await request(app)
      .patch(`/api/tracks/${trackId}/links`)
      .send({ youtubeId: 'https://www.youtube.com/watch?v=officialMv1' })
      .expect(200);

    expect(patched.body.track.youtubeId).toBe('officialMv1');
    await jukebox.downloads.idle();

    expect(media.videoDownloads).toEqual(['lyricVid001', 'officialMv1']);
    const after = jukebox.tracks.get(trackId)!;
    expect(after.youtubeId).toBe('officialMv1');
    expect(after.videoPath).toBeTruthy();
    expect(fs.existsSync(after.videoPath!)).toBe(true);
    jukebox.stop();
  });

  it('does not delete old videoPath from disk if another twin track still shares it', async () => {
    const { app, jukebox } = makeApp();
    const t1 = jukebox.tracks.upsertFromResult(ytResult('sharedYt001'));
    const t2 = jukebox.tracks.upsertFromResult({
      source: 'spotify',
      sourceId: 'spTwin0000000000000001',
      title: 'Twin',
      artist: 'Artist',
      spotifyUri: 'spotify:track:spTwin0000000000000001',
    });

    jukebox.downloads.ensure(t1.id, 'high');
    await jukebox.downloads.idle();
    const sharedVideo = jukebox.tracks.get(t1.id)!.videoPath!;
    expect(fs.existsSync(sharedVideo)).toBe(true);
    jukebox.tracks.update(t2.id, { status: 'ready', progress: 1, filePath: jukebox.tracks.get(t1.id)!.filePath, videoPath: sharedVideo, youtubeId: 'sharedYt001' });

    await request(app)
      .patch(`/api/tracks/${t2.id}/links`)
      .send({ youtubeId: null })
      .expect(200);

    expect(jukebox.tracks.get(t2.id)!.videoPath).toBeNull();
    expect(fs.existsSync(sharedVideo)).toBe(true);
    jukebox.stop();
  });

  it('updates spotifyUri permanently and optionally refreshes official Spotify metadata/cover', async () => {
    const spId = '4uLU6hMCjMI75M1A2tKUQC';
    const fetchFn = makeSpotifyTrackFetch({
      [spId]: {
        id: spId,
        name: 'Never Gonna Give You Up',
        artist: 'Rick Astley',
        album: 'Whenever You Need Somebody',
        cover: 'https://i.scdn.co/image/official-cover',
        durationMs: 213000,
      },
    });
    const { app, jukebox } = makeApp(
      { SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec' },
      fetchFn,
    );

    const track = jukebox.tracks.upsertFromResult(ytResult('dQw4w9WgXcQ', 'Rick Roll Clipe', 'Canal Aleatório'));

    // First link without metadata refresh
    const linkOnly = await request(app)
      .patch(`/api/tracks/${track.id}/links`)
      .send({ spotifyUri: `https://open.spotify.com/track/${spId}`, updateSpotifyMetadata: false })
      .expect(200);

    expect(linkOnly.body.track.spotifyUri).toBe(`spotify:track:${spId}`);
    expect(linkOnly.body.track.title).toBe('Rick Roll Clipe');

    // Now link with updateSpotifyMetadata: true
    const withMeta = await request(app)
      .patch(`/api/tracks/${track.id}/links`)
      .send({ spotifyUri: `spotify:track:${spId}`, updateSpotifyMetadata: true })
      .expect(200);

    expect(withMeta.body.track).toMatchObject({
      spotifyUri: `spotify:track:${spId}`,
      title: 'Never Gonna Give You Up',
      artist: 'Rick Astley',
      album: 'Whenever You Need Somebody',
      durationSec: 213,
      thumbnail: 'https://i.scdn.co/image/official-cover',
    });
    jukebox.stop();
  });

  it('validates 404 and 400 payloads on PATCH /api/tracks/:id/links', async () => {
    const { app, jukebox } = makeApp();
    const track = jukebox.tracks.upsertFromResult(ytResult('valLink0001'));

    await request(app).patch('/api/tracks/nonexistent/links').send({ youtubeId: 'dQw4w9WgXcQ' }).expect(404);
    await request(app).patch(`/api/tracks/${track.id}/links`).send({}).expect(400);
    await request(app).patch(`/api/tracks/${track.id}/links`).send({ youtubeId: 'bad' }).expect(400);
    await request(app).patch(`/api/tracks/${track.id}/links`).send({ spotifyUri: 'spotify:album:123' }).expect(400);
    jukebox.stop();
  });

  it('re-queues a failed track in playback queue when switching YouTube source, preserving position and requester (#165)', async () => {
    const { app, jukebox } = makeApp({ HOST_PIN: '1234' });
    const first = jukebox.tracks.upsertFromResult(ytResult('firstOk0001', 'First Ready'));
    jukebox.tracks.update(first.id, { status: 'ready', progress: 1, filePath: '/tmp/first.opus' });
    const failedTrack = jukebox.tracks.upsertFromResult(ytResult('badSource01', 'Failed Song', 'Old Channel'));
    jukebox.tracks.update(failedTrack.id, { status: 'error', error: 'Video unavailable' });
    const third = jukebox.tracks.upsertFromResult(ytResult('thirdOk0003', 'Third Ready'));
    jukebox.tracks.update(third.id, { status: 'ready', progress: 1, filePath: '/tmp/third.opus' });

    const q1 = jukebox.queue.enqueue(first.id, 'guest-1', 'Ana');
    const q2 = jukebox.queue.enqueue(failedTrack.id, 'guest-2', 'Bruno');
    const q3 = jukebox.queue.enqueue(third.id, 'guest-3', 'Carla');
    expect(jukebox.queue.state().nowPlaying?.item.id).toBe(q1.item.id);

    // Guest cannot switch source or delete track
    await request(app)
      .patch(`/api/tracks/${failedTrack.id}/links`)
      .send({ youtubeId: 'goodSrc0002' })
      .expect(403);
    await request(app).delete(`/api/tracks/${failedTrack.id}`).expect(403);

    // Host switches to another YouTube version (using a manual link)
    const res = await request(app)
      .patch(`/api/tracks/${failedTrack.id}/links`)
      .set('x-host-pin', '1234')
      .send({ youtubeId: 'https://www.youtube.com/watch?v=goodSrc0002' })
      .expect(200);

    expect(res.body.track).toMatchObject({
      id: failedTrack.id,
      youtubeId: 'goodSrc0002',
      error: null,
    });
    expect(['pending', 'downloading']).toContain(res.body.track.status);
    expect(jukebox.tracks.getDownloadPriority(failedTrack.id)).toBe('urgent');

    // Playback queue preserves exact order and requester
    const state = jukebox.queue.state();
    expect(state.queue.map((e) => ({ id: e.id, trackId: e.trackId, requesterId: e.requesterId }))).toEqual([
      { id: q2.item.id, trackId: failedTrack.id, requesterId: 'guest-2' },
      { id: q3.item.id, trackId: third.id, requesterId: 'guest-3' },
    ]);

    // Host can also permanently remove the failed track from library & queue
    const del = await request(app)
      .delete(`/api/tracks/${failedTrack.id}`)
      .set('x-host-pin', '1234')
      .expect(200);
    expect(del.body.deleted).toBe(true);
    expect(jukebox.tracks.get(failedTrack.id)).toBeNull();
    expect(jukebox.queue.state().queue.map((e) => e.id)).toEqual([q3.item.id]);

    jukebox.stop();
  });

  it('re-resolves and re-downloads a failed track when choosing another version via Spotify (#174)', async () => {
    const spId = '7ouMYWpwJ422jRcDASZB7P';
    const fetchFn = makeSpotifyTrackFetch({
      [spId]: {
        id: spId,
        name: 'Knights of Cydonia',
        artist: 'Muse',
        album: 'Black Holes and Revelations',
        cover: 'https://i.scdn.co/image/ab67616d0000b273cydonia000000000000000000',
        durationMs: 366000,
      },
    });
    const { app, jukebox, media } = makeApp(
      { HOST_PIN: '1234', SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec' },
      fetchFn,
    );

    const failedTrack = jukebox.tracks.upsertFromResult(ytResult('brokenYt001', 'Broken Upload', 'Bad Channel'));
    jukebox.tracks.update(failedTrack.id, { status: 'error', error: 'Video unavailable' });

    const res = await request(app)
      .patch(`/api/tracks/${failedTrack.id}/links`)
      .set('x-host-pin', '1234')
      .send({ spotifyUri: `spotify:track:${spId}`, updateSpotifyMetadata: true })
      .expect(200);

    expect(res.body.track).toMatchObject({
      id: failedTrack.id,
      spotifyUri: `spotify:track:${spId}`,
      title: 'Knights of Cydonia',
      artist: 'Muse',
      error: null,
    });
    expect(['pending', 'downloading', 'ready']).toContain(res.body.track.status);

    await jukebox.downloads.idle();

    const after = jukebox.tracks.get(failedTrack.id)!;
    expect(after.status).toBe('ready');
    expect(after.error).toBeNull();
    expect(after.youtubeId).toBeTruthy();
    expect(after.youtubeId).not.toBe('brokenYt001');
    expect(after.filePath).toBeTruthy();
    expect(fs.existsSync(after.filePath!)).toBe(true);
    expect(media.searches.length).toBeGreaterThan(0);
    expect(media.downloads).toContain(after.youtubeId);
    jukebox.stop();
  });

  it('prevents stale in-flight download from marking track ready when version is switched mid-download (#174)', async () => {
    const { app, jukebox, media } = makeApp({ HOST_PIN: '1234' });
    media.hold();

    const track = jukebox.tracks.upsertFromResult(ytResult('oldRace0001', 'Race Song', 'Artist'));
    const readyYoutubeIds: Array<string | null> = [];
    jukebox.downloads.on('ready', (t) => readyYoutubeIds.push(t.youtubeId));

    jukebox.downloads.ensure(track.id, 'high');
    // Wait until oldRace0001 actually entered media.download()
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (media.downloads.includes('oldRace0001')) {
          clearInterval(timer);
          resolve();
        }
      }, 5);
    });

    // Switch version while oldRace0001 is still downloading
    await request(app)
      .patch(`/api/tracks/${track.id}/links`)
      .set('x-host-pin', '1234')
      .send({ youtubeId: 'newRace0002' })
      .expect(200);

    // Release the gate so oldRace0001 finishes; newRace0002 should be re-enqueued and win
    media.release();
    await jukebox.downloads.idle();

    expect(media.downloads).toEqual(['oldRace0001', 'newRace0002']);
    expect(readyYoutubeIds).toEqual(['newRace0002']);
    const after = jukebox.tracks.get(track.id)!;
    expect(after.status).toBe('ready');
    expect(after.youtubeId).toBe('newRace0002');
    expect(after.filePath).toBeTruthy();
    expect(fs.existsSync(after.filePath!)).toBe(true);
    jukebox.stop();
  });

  it('preserves shared audio file on disk when deleting one of two twin tracks (#174)', async () => {
    const { app, jukebox } = makeApp({ HOST_PIN: '1234' });
    const ytTrack = jukebox.tracks.upsertFromResult(ytResult('twinAudio01', 'Twin Song', 'Twin Artist'));
    const spTrack = jukebox.tracks.upsertFromResult({
      source: 'spotify',
      sourceId: 'spTwinAudio00000000001',
      title: 'Twin Song',
      artist: 'Twin Artist',
      spotifyUri: 'spotify:track:spTwinAudio00000000001',
    });

    jukebox.downloads.ensure(ytTrack.id, 'high');
    await jukebox.downloads.idle();

    const readyYt = jukebox.tracks.get(ytTrack.id)!;
    const sharedAudioPath = readyYt.filePath!;
    expect(fs.existsSync(sharedAudioPath)).toBe(true);

    // Link spTrack to the same youtubeId so DownloadManager reuses the twin's audio filePath
    jukebox.tracks.update(spTrack.id, { youtubeId: 'twinAudio01' });
    expect(jukebox.downloads.ensure(spTrack.id, 'high')).toBe(true);
    expect(jukebox.tracks.get(spTrack.id)!.filePath).toBe(sharedAudioPath);

    // Delete spTrack -> shared audio must remain intact for ytTrack
    await request(app)
      .delete(`/api/tracks/${spTrack.id}`)
      .set('x-host-pin', '1234')
      .expect(200);
    expect(jukebox.tracks.get(spTrack.id)).toBeNull();
    expect(fs.existsSync(sharedAudioPath)).toBe(true);
    expect(jukebox.tracks.isCached(jukebox.tracks.get(ytTrack.id)!)).toBe(true);

    // Delete ytTrack -> now no track references sharedAudioPath, so it is removed from disk
    await request(app)
      .delete(`/api/tracks/${ytTrack.id}`)
      .set('x-host-pin', '1234')
      .expect(200);
    expect(fs.existsSync(sharedAudioPath)).toBe(false);
    jukebox.stop();
  });
});
