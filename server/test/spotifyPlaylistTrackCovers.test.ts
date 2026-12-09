import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import type { FetchFn } from '../src/services/spotify.js';
import { setup } from './helpers.js';

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const htmlResponse = (html: string) =>
  new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });

const PLAYLIST_ID = '37i9dQZF1E8ABWfNWImBVL';
const PLAYLIST_COVER = 'https://i.scdn.co/image/radio-cover';
const TRACK_A = '2U8tH2LXMh5EQvI6oBhSHJ';
const TRACK_B = '3X4sErWRnQCmhhZMGv6r51';

const embedHtml = () => {
  const nextData = {
    props: {
      pageProps: {
        state: {
          data: {
            entity: {
              name: 'Are You Okay? Radio',
              subtitle: 'Spotify',
              coverArt: { sources: [{ url: PLAYLIST_COVER, width: 640 }] },
              trackList: [
                { uri: `spotify:track:${TRACK_A}`, title: 'Are You Okay?', subtitle: 'Thomas Reid', duration: 220396 },
                { uri: `spotify:track:${TRACK_B}`, title: 'when we were 16', subtitle: 'Rxseboy', duration: 195745 },
              ],
            },
          },
        },
      },
    },
  };
  return `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></body></html>`;
};

const fullTrack = (id: string, album: string, cover: string, durationMs: number) => ({
  id,
  uri: `spotify:track:${id}`,
  name: id,
  duration_ms: durationMs,
  artists: [{ name: 'X' }],
  album: { name: album, images: [{ url: cover, width: 640 }] },
});

function makeFetch(tracksEndpoint: 'ok' | 'fail', calls: string[] = []): FetchFn {
  return async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('accounts.spotify.com/api/token')) return jsonResponse({ access_token: 'app-tok', expires_in: 3600 });
    if (url.includes(`/v1/playlists/${PLAYLIST_ID}`)) return jsonResponse({ error: { status: 404 } }, 404);
    if (url.includes(`open.spotify.com/embed/playlist/${PLAYLIST_ID}`)) return htmlResponse(embedHtml());
    if (url.includes('/v1/tracks?ids=')) {
      if (tracksEndpoint === 'fail') return jsonResponse({ error: { status: 403, message: 'Forbidden' } }, 403);
      return jsonResponse({
        tracks: [
          fullTrack(TRACK_A, 'Album A', 'https://i.scdn.co/image/cover-a', 221000),
          fullTrack(TRACK_B, 'Album B', 'https://i.scdn.co/image/cover-b', 196000),
        ],
      });
    }
    if (url.includes('open.spotify.com/oembed')) {
      if (url.includes(TRACK_A)) return jsonResponse({ thumbnail_url: 'https://i.scdn.co/image/oembed-a' });
      return jsonResponse({}, 404);
    }
    return jsonResponse({}, 404);
  };
}

const importRadio = (app: ReturnType<typeof createApp>) =>
  request(app)
    .post('/api/playlists/import')
    .send({ url: `https://open.spotify.com/playlist/${PLAYLIST_ID}`, enqueue: false })
    .expect((res) => {
      if (res.status !== 200 && res.status !== 201) throw new Error(`unexpected ${res.status}`);
    });

describe('Spotify embed playlist import keeps per-track album covers (#63)', () => {
  it('hydrates each track with its own cover via /v1/tracks?ids= and keeps the playlist cover on the playlist', async () => {
    const calls: string[] = [];
    const { config, jukebox } = setup({ SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec' }, makeFetch('ok', calls));
    const app = createApp({ config, jukebox });
    try {
      const res = await importRadio(app);
      expect(res.body.playlist.thumbnail).toBe(PLAYLIST_COVER);
      const byId = Object.fromEntries(res.body.tracks.map((t: { sourceId: string }) => [t.sourceId, t]));
      expect(byId[TRACK_A]).toMatchObject({ thumbnail: 'https://i.scdn.co/image/cover-a', album: 'Album A', durationSec: 221 });
      expect(byId[TRACK_B]).toMatchObject({ thumbnail: 'https://i.scdn.co/image/cover-b', album: 'Album B', durationSec: 196 });
      expect(calls.some((u) => u.includes(`/v1/tracks?ids=${TRACK_A},${TRACK_B}`))).toBe(true);
      expect(calls.some((u) => u.includes('oembed'))).toBe(false);
    } finally {
      jukebox.stop();
    }
  });

  it('degrades gracefully when /v1/tracks fails: oEmbed covers, never the playlist cover', async () => {
    const { config, jukebox } = setup({ SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec' }, makeFetch('fail'));
    const app = createApp({ config, jukebox });
    try {
      const res = await importRadio(app);
      expect(res.body.playlist.thumbnail).toBe(PLAYLIST_COVER);
      const byId = Object.fromEntries(res.body.tracks.map((t: { sourceId: string }) => [t.sourceId, t]));
      expect(byId[TRACK_A].thumbnail).toBe('https://i.scdn.co/image/oembed-a');
      expect(byId[TRACK_B].thumbnail).toBeNull();
      expect(byId[TRACK_A].durationSec).toBe(220);
      for (const t of res.body.tracks) expect(t.thumbnail).not.toBe(PLAYLIST_COVER);
    } finally {
      jukebox.stop();
    }
  });

  it('re-import fixes tracks whose thumbnail was contaminated with the playlist cover', async () => {
    const { config, jukebox } = setup({ SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec' }, makeFetch('ok'));
    const app = createApp({ config, jukebox });
    try {
      // Simulate a track persisted by the old buggy import.
      const old = jukebox.tracks.upsertFromResult({
        source: 'spotify',
        sourceId: TRACK_A,
        title: 'Are You Okay?',
        artist: 'Thomas Reid',
        album: null,
        durationSec: 220,
        thumbnail: PLAYLIST_COVER,
        spotifyUri: `spotify:track:${TRACK_A}`,
      });
      expect(old.thumbnail).toBe(PLAYLIST_COVER);

      await importRadio(app);
      const healed = jukebox.tracks.get(old.id)!;
      expect(healed.thumbnail).toBe('https://i.scdn.co/image/cover-a');
      expect(healed.album).toBe('Album A');
    } finally {
      jukebox.stop();
    }
  });
});

describe('Review covers of downloaded playlists and the library (#85)', () => {
  const TRACK_C = '4uLU6hMCjMI75M1A2tKUQC';
  const YT_ID = 'dQw4w9WgXcQ';
  // Same playlist image served by another CDN host/resolution: exact string equality would miss it.
  const PLAYLIST_IMAGE = 'https://i.scdn.co/image/ab67706c0000da84radiocover';
  const PLAYLIST_IMAGE_OTHER_CDN = 'https://image-cdn-ak.spotifycdn.com/image/ab67706c0000da84radiocover';
  const MOSAIC = 'https://mosaic.scdn.co/640/ab67616d0000b273aaaaab67616d0000b273bbbb';

  const seedContaminatedPlaylist = (jukebox: ReturnType<typeof setup>['jukebox']) => {
    const spotifyTrack = (sourceId: string, artist: string, thumbnail: string | null) =>
      jukebox.tracks.upsertFromResult({
        source: 'spotify',
        sourceId,
        title: sourceId,
        artist,
        album: null,
        thumbnail,
        spotifyUri: `spotify:track:${sourceId}`,
      });
    const a = spotifyTrack(TRACK_A, 'Thomas Reid', PLAYLIST_IMAGE_OTHER_CDN);
    const b = spotifyTrack(TRACK_B, 'Rxseboy', MOSAIC);
    const yt = jukebox.tracks.upsertFromResult({ source: 'youtube', sourceId: YT_ID, title: 'Video', artist: 'Canal', thumbnail: null });
    const { playlist } = jukebox.playlists!.upsertImported({
      source: 'spotify',
      sourceId: PLAYLIST_ID,
      name: 'Are You Okay? Radio',
      thumbnail: PLAYLIST_IMAGE,
      trackIds: [a.id, b.id, yt.id],
    });
    return { playlist, a, b, yt };
  };

  it('repairs a downloaded playlist via public oEmbed without Spotify credentials and requires the Host PIN', async () => {
    const calls: string[] = [];
    const { config, jukebox } = setup({ HOST_PIN: '4321' }, makeFetch('ok', calls));
    const app = createApp({ config, jukebox });
    try {
      const { playlist, a, b, yt } = seedContaminatedPlaylist(jukebox);
      const changes = vi.fn();
      jukebox.queue.on('change', changes);

      await request(app).post(`/api/playlists/${playlist.id}/review-covers`).expect(403);
      expect(calls).toHaveLength(0);

      const res = await request(app)
        .post(`/api/playlists/${playlist.id}/review-covers`)
        .set('x-host-pin', '4321')
        .expect(200);
      expect(res.body).toMatchObject({ checked: 3, updated: 2, unchanged: 0, failed: 1 });
      expect(res.body.playlist.id).toBe(playlist.id);

      expect(jukebox.tracks.get(a.id)!.thumbnail).toBe('https://i.scdn.co/image/oembed-a');
      // No official cover found: the contaminated one is kept rather than blanked, and reported as failed.
      expect(jukebox.tracks.get(b.id)!.thumbnail).toBe(MOSAIC);
      expect(jukebox.tracks.get(yt.id)!.thumbnail).toBe(`https://i.ytimg.com/vi/${YT_ID}/hqdefault.jpg`);
      expect(calls.some((u) => u.includes('accounts.spotify.com'))).toBe(false);
      expect(changes).toHaveBeenCalled();

      await request(app).post('/api/playlists/missing/review-covers').set('x-host-pin', '4321').expect(404);
    } finally {
      jukebox.stop();
    }
  });

  it('revalidates every Spotify track of the playlist in one /v1/tracks batch when configured', async () => {
    const calls: string[] = [];
    const { config, jukebox } = setup(
      { SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec', HOST_PIN: '4321' },
      makeFetch('ok', calls),
    );
    const app = createApp({ config, jukebox });
    try {
      const { playlist, a, b } = seedContaminatedPlaylist(jukebox);
      // A plausible but stale album cover is also refreshed in playlist review mode.
      jukebox.tracks.update(b.id, { thumbnail: 'https://i.scdn.co/image/ab67616d0000b273stale' });

      const res = await request(app)
        .post(`/api/playlists/${playlist.id}/review-covers`)
        .set('x-host-pin', '4321')
        .expect(200);
      expect(res.body).toMatchObject({ checked: 3, updated: 3, failed: 0 });
      expect(jukebox.tracks.get(a.id)).toMatchObject({ thumbnail: 'https://i.scdn.co/image/cover-a', album: 'Album A' });
      expect(jukebox.tracks.get(b.id)).toMatchObject({ thumbnail: 'https://i.scdn.co/image/cover-b', album: 'Album B' });
      expect(calls.filter((u) => u.includes('/v1/tracks?ids='))).toHaveLength(1);
      expect(calls.some((u) => u.includes('oembed'))).toBe(false);
      // The playlist keeps its own remote cover.
      expect(res.body.playlist.thumbnail).toBe(PLAYLIST_IMAGE);

      // Second pass is idempotent.
      const again = await request(app)
        .post(`/api/playlists/${playlist.id}/review-covers`)
        .set('x-host-pin', '4321')
        .expect(200);
      expect(again.body).toMatchObject({ checked: 3, updated: 0, unchanged: 3, failed: 0 });
    } finally {
      jukebox.stop();
    }
  });

  it('library review only touches suspicious covers, including tracks outside playlists', async () => {
    const calls: string[] = [];
    const { config, jukebox } = setup({ HOST_PIN: '4321' }, makeFetch('ok', calls));
    const app = createApp({ config, jukebox });
    try {
      // Loose tracks sharing one cover across different artists (old import contamination).
      const loose = (sourceId: string, artist: string) =>
        jukebox.tracks.upsertFromResult({
          source: 'spotify',
          sourceId,
          title: sourceId,
          artist,
          album: null,
          thumbnail: 'https://i.scdn.co/image/ab67616d0000b273shared',
        });
      const a = loose(TRACK_A, 'Thomas Reid');
      const b = loose(TRACK_B, 'Rxseboy');
      const healthy = jukebox.tracks.upsertFromResult({
        source: 'spotify',
        sourceId: TRACK_C,
        title: 'Healthy',
        artist: 'Someone',
        album: 'Own Album',
        thumbnail: 'https://i.scdn.co/image/ab67616d0000b273own',
      });

      await request(app).post('/api/library/review-covers').expect(403);
      const res = await request(app).post('/api/library/review-covers').set('x-host-pin', '4321').expect(200);
      expect(res.body).toEqual({ checked: 3, updated: 1, downloaded: 0, unchanged: 1, failed: 1 });
      expect(jukebox.tracks.get(a.id)!.thumbnail).toBe('https://i.scdn.co/image/oembed-a');
      expect(jukebox.tracks.get(b.id)!.thumbnail).toBe('https://i.scdn.co/image/ab67616d0000b273shared');
      expect(jukebox.tracks.get(healthy.id)!.thumbnail).toBe('https://i.scdn.co/image/ab67616d0000b273own');
      expect(calls.some((u) => u.includes(TRACK_C))).toBe(false);
    } finally {
      jukebox.stop();
    }
  });
});

describe('Album cover repair, local disk cache and scoped review (#124)', () => {
  const TINY_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
  const ALBUM_COVER_A = 'https://i.scdn.co/image/ab67616d0000b273111111111111111111111111';
  const ALBUM_COVER_B = 'https://i.scdn.co/image/ab67616d0000b273222222222222222222222222';
  const EDITORIAL_PLAYLIST_300 = 'https://i.scdn.co/image/ab67706f00000002ae9e9a623f64b07a8e706e68';
  const THIS_IS_COVER = 'https://thisis-images.spotifycdn.com/37i9dQZF1DZ06evO123456-default.jpg';

  const imageResponse = (buf = TINY_JPG, contentType = 'image/jpeg') =>
    new Response(buf, { status: 200, headers: { 'content-type': contentType } });

  it('detects editorial (ab67706f) and artist-playlist covers, caches downloaded covers on disk, and serves GET /api/covers/:file', async () => {
    const fetchMock: FetchFn = async (input) => {
      const url = String(input);
      if (url.includes('accounts.spotify.com/api/token')) return jsonResponse({ access_token: 'tok', expires_in: 3600 });
      if (url.includes('/v1/tracks?ids=')) {
        return jsonResponse({
          tracks: [
            fullTrack(TRACK_A, 'Real Album A', ALBUM_COVER_A, 210000),
            fullTrack(TRACK_B, 'Real Album B', ALBUM_COVER_B, 195000),
          ],
        });
      }
      if (url === ALBUM_COVER_A || url === ALBUM_COVER_B) return imageResponse();
      return jsonResponse({}, 404);
    };

    const { config, jukebox } = setup({ SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec', HOST_PIN: '4321' }, fetchMock);
    const app = createApp({ config, jukebox });
    try {
      const a = jukebox.tracks.upsertFromResult({
        source: 'spotify',
        sourceId: TRACK_A,
        title: 'Song A',
        artist: 'Same Artist',
        thumbnail: EDITORIAL_PLAYLIST_300,
        spotifyUri: `spotify:track:${TRACK_A}`,
      });
      const b = jukebox.tracks.upsertFromResult({
        source: 'spotify',
        sourceId: TRACK_B,
        title: 'Song B',
        artist: 'Same Artist',
        thumbnail: THIS_IS_COVER,
        spotifyUri: `spotify:track:${TRACK_B}`,
      });

      const res = await request(app).post('/api/library/review-covers').set('x-host-pin', '4321').expect(200);
      expect(res.body).toEqual({ checked: 2, updated: 2, downloaded: 2, unchanged: 0, failed: 0 });

      const updatedA = jukebox.tracks.get(a.id)!;
      const updatedB = jukebox.tracks.get(b.id)!;
      expect(updatedA.thumbnail).toMatch(/^\/api\/covers\/[a-f0-9]{32}\.jpg$/);
      expect(updatedA.thumbnailSource).toBe(ALBUM_COVER_A);
      expect(updatedA.album).toBe('Real Album A');
      expect(updatedB.thumbnail).toMatch(/^\/api\/covers\/[a-f0-9]{32}\.jpg$/);
      expect(updatedB.thumbnailSource).toBe(ALBUM_COVER_B);

      const served = await request(app).get(updatedA.thumbnail!).expect(200);
      expect(served.headers['content-type']).toContain('image/jpeg');
      expect(served.headers['cache-control']).toContain('immutable');
      expect(Buffer.from(served.body)).toEqual(TINY_JPG);

      await request(app).get('/api/covers/..%2Fjkbox.db').expect(404);
      await request(app).get('/api/covers/nonexistent.jpg').expect(404);
    } finally {
      jukebox.stop();
    }
  });

  it('upgrades YouTube tracks (including playlist tracks) to official Spotify album covers and caches them locally', async () => {
    const YT_A = 'dQw4w9WgXcQ';
    const YT_B = 'oHg5SJYRHA0';
    const fetchMock: FetchFn = async (input) => {
      const url = String(input);
      if (url.includes('accounts.spotify.com/api/token')) return jsonResponse({ access_token: 'tok', expires_in: 3600 });
      if (url.includes('/v1/tracks?ids=')) {
        return jsonResponse({ tracks: [fullTrack(TRACK_A, 'Never Gonna Album', ALBUM_COVER_A, 213000)] });
      }
      if (url.includes('/v1/search?')) {
        return jsonResponse({
          tracks: {
            items: [
              {
                id: TRACK_B,
                uri: `spotify:track:${TRACK_B}`,
                name: 'Blue Sky',
                duration_ms: 200000,
                artists: [{ name: 'Artist B' }],
                album: { name: 'Blue Album', images: [{ url: ALBUM_COVER_B, width: 640 }] },
              },
            ],
          },
        });
      }
      if (url === ALBUM_COVER_A || url === ALBUM_COVER_B) return imageResponse();
      return jsonResponse({}, 404);
    };

    const { config, jukebox } = setup({ SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec', HOST_PIN: '4321' }, fetchMock);
    const app = createApp({ config, jukebox });
    try {
      const ytWithUri = jukebox.tracks.upsertFromResult({
        source: 'youtube',
        sourceId: YT_A,
        title: 'Never Gonna Give You Up',
        artist: 'Rick Astley',
        thumbnail: `https://i.ytimg.com/vi/${YT_A}/hqdefault.jpg`,
        spotifyUri: `spotify:track:${TRACK_A}`,
      });
      const ytWithoutUri = jukebox.tracks.upsertFromResult({
        source: 'youtube',
        sourceId: YT_B,
        title: 'Blue Sky',
        artist: 'Artist B',
        durationSec: 200,
        thumbnail: `https://i.ytimg.com/vi/${YT_B}/hqdefault.jpg`,
      });
      const { playlist } = jukebox.playlists!.upsertImported({
        source: 'youtube',
        sourceId: 'PL_YT_1',
        name: 'YouTube Hits',
        thumbnail: `https://i.ytimg.com/vi/${YT_A}/hqdefault.jpg`,
        trackIds: [ytWithUri.id, ytWithoutUri.id],
      });

      const res = await request(app)
        .post('/api/covers/review')
        .set('x-host-pin', '4321')
        .send({ scope: 'playlist', playlistId: playlist.id, force: true })
        .expect(200);
      expect(res.body).toEqual({ checked: 2, updated: 2, downloaded: 2, unchanged: 0, failed: 0 });

      expect(jukebox.tracks.get(ytWithUri.id)!.thumbnail).toMatch(/^\/api\/covers\/[a-f0-9]{32}\.jpg$/);
      expect(jukebox.tracks.get(ytWithUri.id)!.thumbnailSource).toBe(ALBUM_COVER_A);
      expect(jukebox.tracks.get(ytWithoutUri.id)!.thumbnailSource).toBe(ALBUM_COVER_B);
      expect(jukebox.tracks.get(ytWithoutUri.id)!.spotifyUri).toBe(`spotify:track:${TRACK_B}`);
      expect(jukebox.tracks.get(ytWithoutUri.id)!.album).toBe('Blue Album');
    } finally {
      jukebox.stop();
    }
  });

  it('supports scoped cover review by category, artist, album and explicit track selection', async () => {
    const fetchMock: FetchFn = async (input) => {
      const url = String(input);
      if (url.includes('accounts.spotify.com/api/token')) return jsonResponse({ access_token: 'tok', expires_in: 3600 });
      if (url.includes('/v1/tracks?ids=')) {
        return jsonResponse({
          tracks: [
            fullTrack(TRACK_A, 'Rock Classic', ALBUM_COVER_A, 200000),
            fullTrack(TRACK_B, 'Pop Hit', ALBUM_COVER_B, 180000),
          ],
        });
      }
      if (url === ALBUM_COVER_A || url === ALBUM_COVER_B) return imageResponse();
      return jsonResponse({}, 404);
    };

    const { config, jukebox } = setup({ SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec', HOST_PIN: '4321' }, fetchMock);
    const app = createApp({ config, jukebox });
    try {
      const rock = jukebox.tracks.upsertFromResult({
        source: 'spotify',
        sourceId: TRACK_A,
        title: 'Rock Song',
        artist: 'Band X',
        album: 'Rock Classic',
        thumbnail: EDITORIAL_PLAYLIST_300,
      });
      jukebox.tracks.update(rock.id, { genre: 'Rock', subgenre: 'Clássico' });

      const pop = jukebox.tracks.upsertFromResult({
        source: 'spotify',
        sourceId: TRACK_B,
        title: 'Pop Song',
        artist: 'Singer Y',
        album: 'Pop Hit',
        thumbnail: THIS_IS_COVER,
      });
      jukebox.tracks.update(pop.id, { genre: 'Pop' });

      // Invalid scope rejected with 400
      await request(app).post('/api/covers/review').set('x-host-pin', '4321').send({ scope: 'invalid' }).expect(400);

      // Review only category Rock
      const catRes = await request(app)
        .post('/api/covers/review')
        .set('x-host-pin', '4321')
        .send({ scope: 'category', category: 'Rock', subgenre: 'Clássico', force: true })
        .expect(200);
      expect(catRes.body).toEqual({ checked: 1, updated: 1, downloaded: 1, unchanged: 0, failed: 0 });
      expect(jukebox.tracks.get(rock.id)!.thumbnailSource).toBe(ALBUM_COVER_A);
      expect(jukebox.tracks.get(pop.id)!.thumbnail).toBe(THIS_IS_COVER);

      // Review explicit track selection for Pop
      const selRes = await request(app)
        .post('/api/covers/review')
        .set('x-host-pin', '4321')
        .send({ scope: 'tracks', trackIds: [pop.id], force: true })
        .expect(200);
      expect(selRes.body).toEqual({ checked: 1, updated: 1, downloaded: 1, unchanged: 0, failed: 0 });
      expect(jukebox.tracks.get(pop.id)!.thumbnailSource).toBe(ALBUM_COVER_B);

      // Review by artist & album works idempotently
      const artRes = await request(app)
        .post('/api/covers/review')
        .set('x-host-pin', '4321')
        .send({ scope: 'artist', artist: 'Singer Y', force: false })
        .expect(200);
      expect(artRes.body.checked).toBe(1);

      const albRes = await request(app)
        .post('/api/covers/review')
        .set('x-host-pin', '4321')
        .send({ scope: 'album', album: 'Rock Classic', artist: 'Band X', force: false })
        .expect(200);
      expect(albRes.body.checked).toBe(1);
    } finally {
      jukebox.stop();
    }
  });

  it('retries oEmbed on 429 and falls back to /embed/track/<id> when bulk /v1/tracks?ids= fails', async () => {
    let oembedCallsA = 0;
    const embedTrackHtml = (cover: string) =>
      `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: { pageProps: { state: { data: { entity: { coverArt: { sources: [{ url: cover, width: 640 }] } } } } } },
      })}</script></body></html>`;

    const fetchMock: FetchFn = async (input) => {
      const url = String(input);
      if (url.includes('accounts.spotify.com/api/token')) return jsonResponse({ access_token: 'tok', expires_in: 3600 });
      if (url.includes('/v1/tracks?ids=')) return jsonResponse({ error: { status: 403 } }, 403);
      if (url.includes('/v1/tracks/')) return jsonResponse({ error: { status: 403 } }, 403);
      if (url.includes('open.spotify.com/oembed') && url.includes(TRACK_A)) {
        oembedCallsA += 1;
        if (oembedCallsA === 1) return new Response('rate limited', { status: 429 });
        return jsonResponse({ thumbnail_url: ALBUM_COVER_A });
      }
      if (url.includes('open.spotify.com/oembed') && url.includes(TRACK_B)) {
        return new Response('unavailable', { status: 404 });
      }
      if (url.includes(`open.spotify.com/embed/track/${TRACK_B}`)) {
        return htmlResponse(embedTrackHtml(ALBUM_COVER_B));
      }
      return jsonResponse({}, 404);
    };

    const { jukebox } = setup({ SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csec' }, fetchMock);
    jukebox.spotify.oembedRetryBaseMs = 0;
    try {
      const map = await jukebox.spotify.resolveTrackCovers([TRACK_A, TRACK_B]);
      expect(oembedCallsA).toBe(2);
      expect(map.get(TRACK_A)?.thumbnail).toBe(ALBUM_COVER_A);
      expect(map.get(TRACK_B)?.thumbnail).toBe(ALBUM_COVER_B);
    } finally {
      jukebox.stop();
    }
  });
});
