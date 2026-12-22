import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { createJukebox } from '../src/container.js';
import { attachRealtime } from '../src/realtime.js';
import { pickYoutubeVideoCandidate } from '../src/lib/youtubeMatch.js';
import { SpotifyError, spotifyTrackToResult } from '../src/services/spotify.js';
import { FakeMedia, setup, ytResult } from './helpers.js';

const SPOTIFY_ENV = { SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'secret', PUBLIC_URL: 'http://192.168.0.10:3000' };

const track = (id: string, name: string, duration_ms = 200_000, artist = 'Daft Punk') => ({
  id,
  uri: `spotify:track:${id}`,
  name,
  duration_ms,
  artists: [{ name: artist }],
  album: { name: 'Discovery', images: [{ url: 'cover.jpg', width: 640 }] },
  type: 'track',
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const ALL_SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
  'user-read-playback-state',
  'user-modify-playback-state',
].join(' ');

interface FakeSpotifyOptions {
  tokenScope?: string;
  devices?: {
    id: string;
    name: string;
    type: string;
    is_active?: boolean;
    is_restricted?: boolean;
    volume_percent?: number | null;
    supports_volume?: boolean;
  }[];
  playbackState?: {
    is_playing: boolean;
    progress_ms: number;
    device?: { id: string; name: string; type: string; is_active: boolean; is_restricted: boolean; volume_percent: number | null };
    item?: ReturnType<typeof track> | null;
  } | null;
  playerError?: { status: number; reason?: string; message: string } | null;
  searchEmptyFor?: string[];
}

/** Minimal fake of the Spotify accounts + Web API endpoints we use. */
function fakeSpotify(options: FakeSpotifyOptions = {}) {
  const calls: { method: string; url: string; body?: string; auth?: string }[] = [];
  const playlistItems: { item: ReturnType<typeof track> }[] = [];
  const devices = options.devices ?? [
    { id: 'spk-sala', name: 'Caixa da Sala', type: 'Speaker', is_active: true, is_restricted: false, volume_percent: 65, supports_volume: true },
    { id: 'tv-quarto', name: 'TV Quarto', type: 'TV', is_active: false, is_restricted: false, volume_percent: 40, supports_volume: true },
  ];
  let playbackState = options.playbackState ?? null;
  let playerError = options.playerError ?? null;

  const fetchFn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    calls.push({ method, url, body: init.body as string | undefined, auth: headers.get('Authorization') ?? undefined });
    if (url.endsWith('/api/token')) {
      const params = new URLSearchParams(init.body as string);
      if (params.get('grant_type') === 'client_credentials') return json({ access_token: 'app-token', expires_in: 3600 });
      return json({
        access_token: 'user-token',
        refresh_token: 'refresh',
        expires_in: 3600,
        ...(options.tokenScope !== undefined ? { scope: options.tokenScope } : { scope: ALL_SCOPES }),
      });
    }
    if (url.includes('/v1/search')) {
      const parsed = new URL(url);
      const q = parsed.searchParams.get('q') ?? '';
      if (options.searchEmptyFor?.some((term) => q.toLowerCase().includes(term.toLowerCase()))) {
        return json({ tracks: { items: [] } });
      }
      return json({ tracks: { items: [track('t1', 'One More Time')] } });
    }
    if (url.includes('/v1/tracks/t2')) return json(track('t2', 'Digital Love'));
    if (url.includes('/v1/tracks/t3')) return json(track('t3', 'Harder Better Faster'));
    if (url.endsWith('/v1/me/playlists') && method === 'POST') return json({ id: 'pl1' }, 201);
    if (url.includes('/v1/playlists/pl1/items') && method === 'POST') {
      for (const uri of JSON.parse(init.body as string).uris as string[]) {
        playlistItems.push({ item: track(uri.split(':')[2], 'x') });
      }
      return json({ snapshot_id: 's' }, 201);
    }
    if (url.includes('/v1/playlists/pl1/items')) return json({ items: playlistItems, next: null });
    if (url.includes('/v1/playlists/pl1')) return json({ id: 'pl1' });
    if (url.endsWith('/v1/me/player/devices') && method === 'GET') {
      return json({ devices });
    }
    if (url.includes('/v1/me/player') && playerError) {
      return json({ error: { status: playerError.status, message: playerError.message, reason: playerError.reason } }, playerError.status);
    }
    if (url.endsWith('/v1/me/player') && method === 'GET') {
      if (!playbackState) return new Response(null, { status: 204 });
      return json(playbackState);
    }
    if (url.endsWith('/v1/me/player') && method === 'PUT') {
      return new Response(null, { status: 204 });
    }
    if (url.includes('/v1/me/player/play') && method === 'PUT') {
      return new Response(null, { status: 204 });
    }
    if (url.includes('/v1/me/player/pause') && method === 'PUT') {
      return new Response(null, { status: 204 });
    }
    if (url.includes('/v1/me/player/volume') && method === 'PUT') {
      return new Response(null, { status: 204 });
    }
    return json({ error: { message: 'not found' } }, 404);
  });
  return {
    fetchFn: fetchFn as unknown as typeof fetch,
    calls,
    playlistItems,
    setPlaybackState(next: FakeSpotifyOptions['playbackState']) {
      playbackState = next ?? null;
    },
    setPlayerError(next: FakeSpotifyOptions['playerError']) {
      playerError = next ?? null;
    },
  };
}

describe('Spotify integration', () => {
  it('degrades gracefully when not configured', async () => {
    const { config, jukebox } = setup();
    const app = createApp({ config, jukebox });
    await request(app).get('/api/spotify/auth').expect(503);
    await request(app).post('/api/spotify/import').expect(503);
    expect((await request(app).get('/api/spotify/status').expect(200)).body).toMatchObject({ configured: false });
  });

  it('searches the catalog with client credentials and resolves links', async () => {
    const fake = fakeSpotify();
    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    const app = createApp({ config, jukebox });

    const res = await request(app).get('/api/search').query({ q: 'one more time', source: 'spotify' }).expect(200);
    expect(res.body.results[0]).toMatchObject({
      source: 'spotify',
      sourceId: 't1',
      artist: 'Daft Punk',
      thumbnail: 'cover.jpg',
      spotifyUri: 'spotify:track:t1',
    });
    expect(fake.calls.find((c) => c.url.includes('/search'))?.auth).toBe('Bearer app-token');

    const link = await request(app).get('/api/search').query({ q: 'https://open.spotify.com/track/t2' }).expect(200);
    expect(link.body.results[0]).toMatchObject({ sourceId: 't2', title: 'Digital Love' });
  });

  it('runs OAuth, creates the shared playlist, syncs enqueued songs and downloads via YouTube match', async () => {
    const fake = fakeSpotify();
    const { config, jukebox, media } = setup(SPOTIFY_ENV, fake.fetchFn);
    const app = createApp({ config, jukebox });

    const auth = await request(app).get('/api/spotify/auth').expect(302);
    const location = new URL(auth.headers.location);
    expect(location.origin).toBe('https://accounts.spotify.com');
    expect(location.searchParams.get('redirect_uri')).toBe('http://192.168.0.10:3000/api/spotify/callback');
    const state = location.searchParams.get('state')!;

    await request(app).get('/api/spotify/callback').query({ code: 'c', state: 'wrong' }).expect(302).expect('Location', /spotify=error/);
    await request(app).get('/api/spotify/callback').query({ code: 'c', state }).expect(302).expect('Location', '/?spotify=connected');
    expect(jukebox.spotify.status()).toMatchObject({ connected: true, playlistId: 'pl1' });

    const spotifyResult = (await request(app).get('/api/search').query({ q: 'https://open.spotify.com/track/t2' })).body.results[0];
    await request(app).post('/api/queue').send({ result: spotifyResult, clientId: 'a', name: 'Bia' }).expect(201);
    await jukebox.downloads.idle();
    await vi.waitFor(() => expect(fake.playlistItems.map((p) => p.item.id)).toEqual(['t2']));

    // Spotify -> YouTube match spotDL-style, then downloaded.
    expect(media.searches).toContain('Daft Punk - Digital Love audio');
    expect(media.downloads).toEqual(['yt000000000']);
    expect(jukebox.queue.state().nowPlaying?.item.track).toMatchObject({ source: 'spotify', status: 'ready' });

    // YouTube songs are matched in the Spotify catalog before syncing.
    await request(app).post('/api/queue').send({ result: { ...ytResult('aaaaaaaaaaa', 'One More Time (Official Video)', 'Daft Punk'), durationSec: 200 }, clientId: 'b' }).expect(201);
    await vi.waitFor(() => expect(fake.playlistItems.map((p) => p.item.id)).toEqual(['t2', 't1']));
    await jukebox.downloads.idle();
    // Unmatched YouTube songs (e.g. type beat / wrong artist) are NOT added to the shared playlist (#93).
    await request(app).post('/api/queue').send({ result: ytResult('typebeat001', 'Drake Type Beat 2026', 'Prod Beats'), clientId: 'c' }).expect(201);
    await jukebox.downloads.idle();
    expect(fake.playlistItems.map((p) => p.item.id)).toEqual(['t2', 't1']);
  });

  it('imports songs added to the shared playlist from the Spotify app', async () => {
    const fake = fakeSpotify();
    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    fake.playlistItems.push({ item: { ...track('t9', 'Aerodynamic') } });
    expect((await request(app).post('/api/spotify/import').expect(200)).body).toEqual({ imported: 1 });
    expect((await request(app).post('/api/spotify/import').expect(200)).body).toEqual({ imported: 0 });
    const all = [jukebox.queue.state().nowPlaying?.item, ...jukebox.queue.state().queue].filter(Boolean);
    expect(all.map((e) => e!.track.title)).toContain('Aerodynamic');
    expect(all[0]!.requesterName).toBe('Spotify');
    await jukebox.downloads.idle();
    // Imported songs must not be mirrored back into the playlist they came from.
    expect(fake.calls.filter((c) => c.method === 'POST' && c.url.includes('/playlists/pl1/items'))).toHaveLength(0);
    expect(fake.playlistItems).toHaveLength(1);
  });

  it('links an existing playlist without re-importing its old songs and never recreates it silently', async () => {
    const fake = fakeSpotify();
    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });
    fake.playlistItems.push({ item: track('old1', 'Old Song') });

    await request(app).post('/api/spotify/playlist').send({ playlist: 'https://open.spotify.com/playlist/../me' }).expect(400);
    await request(app).post('/api/spotify/playlist').send({ playlist: 'missing' }).expect(404);
    expect(jukebox.spotify.playlistId).toBe('pl1');

    const linked = await request(app).post('/api/spotify/playlist').send({ playlist: 'https://open.spotify.com/playlist/pl1?si=x' }).expect(200);
    expect(linked.body).toMatchObject({ playlistId: 'pl1' });
    expect((await request(app).post('/api/spotify/import').expect(200)).body).toEqual({ imported: 0 });

    // A linked playlist that disappears is reported, not replaced by a brand-new one.
    fake.playlistItems.length = 0;
    const creates = () => fake.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/me/playlists')).length;
    const before = creates();
    jukebox.spotify['settings'].set('spotify_playlist_id', 'gone');
    await expect(jukebox.spotify.ensurePlaylist()).rejects.toMatchObject({ status: 404 });
    expect(creates()).toBe(before);
  });

  it('requests playback scopes and reports playbackAuthorized status accurately', async () => {
    const fakeLegacy = fakeSpotify({ tokenScope: 'playlist-read-private' });
    const ctx1 = setup(SPOTIFY_ENV, fakeLegacy.fetchFn);
    const app1 = createApp({ config: ctx1.config, jukebox: ctx1.jukebox });

    const authRes = await request(app1).get('/api/spotify/auth').expect(302);
    const scopes = new URL(authRes.headers.location).searchParams.get('scope')?.split(' ') ?? [];
    expect(scopes).toContain('user-read-playback-state');
    expect(scopes).toContain('user-modify-playback-state');

    const state1 = new URL(authRes.headers.location).searchParams.get('state');
    await request(app1).get('/api/spotify/callback').query({ code: 'c', state: state1 });
    expect((await request(app1).get('/api/spotify/status').expect(200)).body).toMatchObject({
      connected: true,
      playbackAuthorized: false,
    });

    const fakeFull = fakeSpotify({ tokenScope: ALL_SCOPES });
    const ctx2 = setup(SPOTIFY_ENV, fakeFull.fetchFn);
    const app2 = createApp({ config: ctx2.config, jukebox: ctx2.jukebox });
    const state2 = new URL((await request(app2).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app2).get('/api/spotify/callback').query({ code: 'c', state: state2 });
    expect((await request(app2).get('/api/spotify/status').expect(200)).body).toMatchObject({
      connected: true,
      playbackAuthorized: true,
    });
  });

  it('lists devices, enforces HOST_PIN, switches/persists playbackOutput, and controls volume/pause/resume', async () => {
    const fake = fakeSpotify();
    const { config, jukebox } = setup({ ...SPOTIFY_ENV, HOST_PIN: '4321' }, fake.fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth').query({ pin: '4321' })).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    await request(app).get('/api/spotify/devices').expect(403);
    await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(403);
    await request(app).post('/api/spotify/player/pause').expect(403);
    await request(app).post('/api/spotify/player/resume').expect(403);
    await request(app).post('/api/spotify/player/volume').send({ volume: 50 }).expect(403);

    const devicesRes = await request(app).get('/api/spotify/devices').set('x-host-pin', '4321').expect(200);
    expect(devicesRes.body.playbackOutput).toEqual({ type: 'local' });
    expect(devicesRes.body.devices).toHaveLength(2);
    expect(devicesRes.body.devices[0]).toMatchObject({ id: 'spk-sala', name: 'Caixa da Sala', type: 'Speaker', isActive: true });

    await request(app).post('/api/spotify/device').set('x-host-pin', '4321').send({ deviceId: '' }).expect(400);
    await request(app).post('/api/spotify/device').set('x-host-pin', '4321').send({ deviceId: 'unknown-dev' }).expect(404);

    // Select first Spotify Connect speaker
    const sel1 = await request(app).post('/api/spotify/device').set('x-host-pin', '4321').send({ deviceId: 'spk-sala' }).expect(200);
    expect(sel1.body.playbackOutput).toEqual({ type: 'spotify', deviceId: 'spk-sala', deviceName: 'Caixa da Sala' });

    // On reboot with Spotify connected + read scope, boot default always returns to spotify_follow
    const restarted = createJukebox(config, { media: new FakeMedia(), fetchFn: fake.fetchFn, log: () => {} });
    expect(restarted.playbackOutput).toEqual({ type: 'spotify_follow', deviceName: null });
    restarted.stop();

    // Transfer between two Spotify Connect devices while playing
    await request(app)
      .post('/api/queue')
      .send({ result: (await request(app).get('/api/search').query({ q: 'https://open.spotify.com/track/t2' })).body.results[0], clientId: 'a' })
      .expect(201);
    await vi.waitFor(() =>
      expect(fake.calls.some((c) => c.method === 'PUT' && c.url.includes('/v1/me/player/play?device_id=spk-sala'))).toBe(true),
    );
    const sel2 = await request(app).post('/api/spotify/device').set('x-host-pin', '4321').send({ deviceId: 'tv-quarto' }).expect(200);
    expect(sel2.body.playbackOutput).toEqual({ type: 'spotify', deviceId: 'tv-quarto', deviceName: 'TV Quarto' });
    const transferCall = fake.calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/v1/me/player')).at(-1);
    expect(JSON.parse(transferCall!.body!)).toEqual({ device_ids: ['tv-quarto'], play: true });

    // Pause, resume, volume validation + clamping
    await request(app).post('/api/spotify/player/pause').set('x-host-pin', '4321').expect(200, { ok: true, paused: true });
    await request(app).post('/api/spotify/player/resume').set('x-host-pin', '4321').expect(200, { ok: true, paused: false });
    await request(app).post('/api/spotify/player/volume').set('x-host-pin', '4321').send({ volume: 120 }).expect(400);
    await request(app).post('/api/spotify/player/volume').set('x-host-pin', '4321').send({ volume: 73.6 }).expect(200, { ok: true, volume: 74 });
    expect(fake.calls.some((c) => c.url.includes('/v1/me/player/volume?volume_percent=74&device_id=tv-quarto'))).toBe(true);

    // Return to Local Player
    const backLocal = await request(app).post('/api/spotify/device').set('x-host-pin', '4321').send({ deviceId: null }).expect(200);
    expect(backLocal.body.playbackOutput).toEqual({ type: 'local' });
    jukebox.stop();
  });

  it('surfaces 403 PREMIUM_REQUIRED and 404 NO_ACTIVE_DEVICE clearly', async () => {
    const fake = fakeSpotify();
    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    fake.setPlayerError({ status: 403, reason: 'PREMIUM_REQUIRED', message: 'Player command failed: Premium required' });
    const prem = await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(403);
    expect(prem.body.code).toBe('PREMIUM_REQUIRED');
    expect(jukebox.playbackOutput).toEqual({ type: 'local' });

    fake.setPlayerError({ status: 404, reason: 'NO_ACTIVE_DEVICE', message: 'Player command failed: No active device found' });
    const noDev = await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(404);
    expect(noDev.body.code).toBe('NO_ACTIVE_DEVICE');
    jukebox.stop();
  });

  it('matches YouTube tracks, skips unavailable tracks with notice, polls progress, and advances on track end', async () => {
    const fake = fakeSpotify({ searchEmptyFor: ['Unavailable Song'] });
    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    const notices: { message: string; error: boolean; targetClientId?: string }[] = [];
    jukebox.on('notice', (message, error, targetClientId) => notices.push({ message, error, targetClientId }));

    await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);

    // 1. Track unavailable on Spotify -> refused without confirmation (#94); forced, it's skipped on its turn
    const unavailable = ytResult('unavail0001', 'Unavailable Song', 'Nobody');
    const refused = await request(app).post('/api/queue').send({ result: unavailable, clientId: 'a' }).expect(409);
    expect(refused.body).toMatchObject({ code: 'unavailable_on_output', playable: false });
    expect(jukebox.queue.state().queue).toHaveLength(0);
    await request(app).post('/api/queue').send({ result: unavailable, clientId: 'a', force: true }).expect(201);
    await request(app).post('/api/queue').send({ result: { ...ytResult('match000002', 'One More Time', 'Daft Punk'), durationSec: 200 }, clientId: 'b' }).expect(201);
    await jukebox.downloads.idle();

    await vi.waitFor(() => {
      expect(jukebox.queue.state().nowPlaying?.item.track.title).toBe('One More Time');
    });
    expect(notices).toContainEqual({
      message: '"Unavailable Song" não está no Spotify e foi pulada.',
      error: true,
      targetClientId: 'a',
    });
    await vi.waitFor(() =>
      expect(fake.calls.some((c) => c.url.includes('/v1/me/player/play') && c.body?.includes('spotify:track:t1'))).toBe(true),
    );

    // 2. Enqueue a 3rd track (Spotify native), poll progress, then simulate track completion -> auto-advance
    const t3 = (await request(app).get('/api/search').query({ q: 'https://open.spotify.com/track/t3' })).body.results[0];
    await request(app).post('/api/queue').send({ result: t3, clientId: 'c' }).expect(201);

    const progressEvents: { positionSec: number; paused: boolean }[] = [];
    jukebox.queue.on('progress', (positionSec, paused) => progressEvents.push({ positionSec, paused }));

    fake.setPlaybackState({
      is_playing: true,
      progress_ms: 45_000,
      item: track('t1', 'One More Time'),
    });
    await jukebox.pollSpotifyPlayback();
    expect(progressEvents.at(-1)).toEqual({ positionSec: 45, paused: false });

    // Track finishes and rewinds to 0 paused -> auto-advance to t3!
    fake.setPlaybackState({
      is_playing: false,
      progress_ms: 0,
      item: track('t1', 'One More Time'),
    });
    await jukebox.pollSpotifyPlayback();
    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('t3');

    await vi.waitFor(() =>
      expect(fake.calls.some((c) => c.url.includes('/v1/me/player/play') && c.body?.includes('spotify:track:t3'))).toBe(true),
    );

    await jukebox.downloads.idle();
    jukebox.stop();
  });

  it('flags results without Spotify match, lets only the Host force them and keeps skipped tracks out of history (#94)', async () => {
    const fake = fakeSpotify({ searchEmptyFor: ['Unavailable Song'] });
    const { config, jukebox } = setup({ ...SPOTIFY_ENV, HOST_PIN: '4321' }, fake.fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth').query({ pin: '4321' })).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    // Local output: everything is playable and nothing is checked against Spotify.
    const localSearch = await request(app).get('/api/search').query({ q: 'one more time', source: 'youtube' }).expect(200);
    expect(localSearch.body.results.every((r: { playable?: boolean }) => r.playable === true)).toBe(true);

    await request(app).post('/api/spotify/device').set('x-host-pin', '4321').send({ deviceId: 'spk-sala' }).expect(200);

    const res = await request(app).get('/api/search').query({ q: 'one more time' }).expect(200);
    const spotifyHit = res.body.results.find((r: { source: string }) => r.source === 'spotify');
    const youtubeHit = res.body.results.find((r: { source: string }) => r.source === 'youtube');
    expect(spotifyHit).toMatchObject({ sourceId: 't1', playable: true });
    // FakeMedia results come from "Artist", which the validated matcher refuses to pair with Daft Punk.
    expect(youtubeHit).toMatchObject({ playable: false });

    const unavailable = ytResult('unavail0003', 'Unavailable Song', 'Nobody');
    await request(app).post('/api/queue').send({ result: unavailable, clientId: 'guest' }).expect(409);
    await request(app).post('/api/queue').send({ result: unavailable, clientId: 'guest', force: true }).expect(403);
    await request(app).post('/api/queue').send({ result: unavailable, clientId: 'guest', force: 'yes' }).expect(400);
    await request(app)
      .post('/api/queue')
      .set('x-host-pin', '4321')
      .send({ result: unavailable, clientId: 'guest', force: true })
      .expect(201);

    await vi.waitFor(() => expect(jukebox.queue.state().nowPlaying).toBeNull());
    const history = await request(app).get('/api/history').expect(200);
    expect(history.body.history).toEqual([]);
    expect(jukebox.queue.recentTrackIds()).toEqual([]);

    // A validated match passes the check and is reused for playback without another search.
    const match = { ...ytResult('match000004', 'One More Time', 'Daft Punk'), durationSec: 200 };
    await request(app).post('/api/queue').send({ result: match, clientId: 'guest' }).expect(201);
    await vi.waitFor(() =>
      expect(fake.calls.some((c) => c.url.includes('/v1/me/player/play') && c.body?.includes('spotify:track:t1'))).toBe(true),
    );
    expect(jukebox.queue.state().nowPlaying?.item.track.spotifyUri).toBe('spotify:track:t1');

    await jukebox.downloads.idle();
    jukebox.stop();
  });

  it('propagates 403/404 on Local -> Spotify switch while playing and keeps output local', async () => {
    const fake = fakeSpotify();
    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    const spotifyResult = (await request(app).get('/api/search').query({ q: 'https://open.spotify.com/track/t2' })).body.results[0];
    await request(app).post('/api/queue').send({ result: spotifyResult, clientId: 'a' }).expect(201);
    await jukebox.downloads.idle();
    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('t2');

    fake.setPlayerError({ status: 403, reason: 'PREMIUM_REQUIRED', message: 'Premium required' });
    const res = await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(403);
    expect(res.body.code).toBe('PREMIUM_REQUIRED');
    expect(jukebox.playbackOutput).toEqual({ type: 'local' });

    fake.setPlayerError({ status: 404, reason: 'NO_ACTIVE_DEVICE', message: 'No active device' });
    const res404 = await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(404);
    expect(res404.body.code).toBe('NO_ACTIVE_DEVICE');
    expect(jukebox.playbackOutput).toEqual({ type: 'local' });
    jukebox.stop();
  });

  it('does not falsely skip on Spotify -> Spotify transfer handoff and starts unstarted tracks', async () => {
    const fake = fakeSpotify();
    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);
    const t2 = (await request(app).get('/api/search').query({ q: 'https://open.spotify.com/track/t2' })).body.results[0];
    const t3 = (await request(app).get('/api/search').query({ q: 'https://open.spotify.com/track/t3' })).body.results[0];
    await request(app).post('/api/queue').send({ result: t2, clientId: 'a' }).expect(201);
    await request(app).post('/api/queue').send({ result: t3, clientId: 'b' }).expect(201);

    await vi.waitFor(() =>
      expect(fake.calls.some((c) => c.url.includes('/v1/me/player/play?device_id=spk-sala'))).toBe(true),
    );
    // Simulate track t2 was actively playing before transfer
    fake.setPlaybackState({ is_playing: true, progress_ms: 20_000, item: track('t2', 'Digital Love') });
    await jukebox.pollSpotifyPlayback();

    // During transfer to tv-quarto, Spotify briefly reports null (204): must NOT skip t2!
    fake.setPlaybackState(null);
    await request(app).post('/api/spotify/device').send({ deviceId: 'tv-quarto' }).expect(200);
    await jukebox.pollSpotifyPlayback();
    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('t2');
    expect(jukebox.playbackOutput).toEqual({ type: 'spotify', deviceId: 'tv-quarto', deviceName: 'TV Quarto' });

    // Serialized concurrent switches settle cleanly on the final requested output
    const [r1, r2] = await Promise.all([
      request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }),
      request(app).post('/api/spotify/device').send({ deviceId: null }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(jukebox.playbackOutput).toEqual({ type: 'local' });

    await jukebox.downloads.idle();
    jukebox.stop();
  });

  it('starts pending YouTube tracks immediately in Spotify mode and ensures download on disconnectSpotify', async () => {
    const fake = fakeSpotify();
    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    const ensureSpy = vi.spyOn(jukebox.downloads, 'ensure');
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);

    // Manually insert pending YouTube track (simulating slow yt-dlp download)
    const pendingTrack = jukebox.tracks.upsertFromResult({ ...ytResult('slowyt00001', 'One More Time', 'Daft Punk'), durationSec: 200 });
    expect(pendingTrack.status).toBe('pending');
    jukebox.queue.enqueue(pendingTrack.id, 'u1', 'Ana');

    // Starts immediately on Spotify without waiting for track.status === 'ready'
    expect(jukebox.queue.state().nowPlaying?.item.track.id).toBe(pendingTrack.id);
    await vi.waitFor(() =>
      expect(fake.calls.some((c) => c.url.includes('/v1/me/player/play') && c.body?.includes('spotify:track:t1'))).toBe(true),
    );

    ensureSpy.mockClear();
    jukebox.disconnectSpotify();
    expect(jukebox.playbackOutput).toEqual({ type: 'local' });
    expect(ensureSpy).toHaveBeenCalledWith(pendingTrack.id);
    await jukebox.downloads.idle();
    jukebox.stop();
  });

  it('never blocks or interrupts Spotify Connect audio playback when YouTube downloads fail (#105)', async () => {
    const fake = fakeSpotify();
    const { config, jukebox, media } = setup({ ...SPOTIFY_ENV, VIDEO_MODE: 'cache' }, fake.fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });
    await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);

    // Simulate total YouTube outage / bot check on both audio and video downloads
    media.failIds.add('ytblocked01');
    media.failVideoIds.add('ytblocked01');

    const res = await request(app)
      .post('/api/queue')
      .send({ result: { ...ytResult('ytblocked01', 'One More Time', 'Daft Punk'), durationSec: 200 }, clientId: 'u1', name: 'Gabs' })
      .expect(201);
    await jukebox.downloads.idle();

    // Even though YouTube audio+video failed, Spotify Connect plays the track normally without interruption!
    const current = jukebox.queue.state().nowPlaying;
    expect(current?.item.id).toBe(res.body.item.id);
    expect(current?.item.track.status).toBe('error');
    expect(current?.item.track.videoPath).toBeNull();
    await vi.waitFor(() =>
      expect(fake.calls.some((c) => c.url.includes('/v1/me/player/play') && c.body?.includes('spotify:track:t1'))).toBe(true),
    );
    jukebox.stop();
  });

  it('preserves Headers instances and tuple headers in SpotifyService api requests', async () => {
    const fake = fakeSpotify();
    const { jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    await jukebox.spotify['api']('/tracks/t2', { headers: new Headers({ 'X-Custom': 'yes' }) }, 'app');
    const lastFetchCall = vi.mocked(fake.fetchFn).mock.calls.at(-1)!;
    const passedHeaders = new Headers(lastFetchCall[1]?.headers);
    expect(passedHeaders.get('Authorization')).toBe('Bearer app-token');
    expect(passedHeaders.get('X-Custom')).toBe('yes');

    await jukebox.spotify['api']('/tracks/t2', { headers: [['X-Tuple', 'ok']] }, 'app');
    const tupleCall = vi.mocked(fake.fetchFn).mock.calls.at(-1)!;
    const tupleHeaders = new Headers(tupleCall[1]?.headers);
    expect(tupleHeaders.get('Authorization')).toBe('Bearer app-token');
    expect(tupleHeaders.get('X-Tuple')).toBe('ok');
    jukebox.stop();
  });

  it('maps data.item into SpotifyPlaybackState.track and ignores non-track items', async () => {
    const fake = fakeSpotify({
      playbackState: {
        is_playing: true,
        progress_ms: 12_345,
        item: track('auto1', 'Around the World', 200_000),
      },
    });
    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    const pb = await jukebox.spotify.getPlaybackState();
    expect(pb).toMatchObject({
      isPlaying: true,
      progressMs: 12_345,
      trackUri: 'spotify:track:auto1',
      trackId: 'auto1',
      durationMs: 200_000,
      track: {
        source: 'spotify',
        sourceId: 'auto1',
        title: 'Around the World',
        artist: 'Daft Punk',
        album: 'Discovery',
        durationSec: 200,
        thumbnail: 'cover.jpg',
        spotifyUri: 'spotify:track:auto1',
      },
    });

    fake.setPlaybackState({
      is_playing: true,
      progress_ms: 5_000,
      item: { ...track('ep1', 'Podcast Ep'), type: 'episode' },
    });
    const episodePb = await jukebox.spotify.getPlaybackState();
    expect(episodePb?.track).toBeNull();

    const missingDuration = spotifyTrackToResult({
      id: 'nodur',
      uri: 'spotify:track:nodur',
      name: 'No Duration',
      duration_ms: undefined,
      artists: [{ name: 'Daft Punk' }],
    });
    expect(missingDuration.durationSec).toBeNull();
    jukebox.stop();
  });

  it('adopts Spotify Autoplay tracks when queue drains or is idle without pause/restart, keeps history, and prioritizes Jukebox requests', async () => {
    const fake = fakeSpotify();
    const { config, jukebox, media } = setup(SPOTIFY_ENV, fake.fetchFn);
    const ensureSpy = vi.spyOn(jukebox.downloads, 'ensure');
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);

    // 1. Idle queue: Spotify starts playing a track directly on the connected speaker
    fake.setPlaybackState({
      is_playing: true,
      progress_ms: 14_000,
      item: track('auto1', 'Around the World'),
    });
    await jukebox.pollSpotifyPlayback();

    const adopted1 = jukebox.queue.state().nowPlaying;
    expect(adopted1).not.toBeNull();
    expect(adopted1?.item.requesterId).toBe('spotify-autoplay');
    expect(adopted1?.item.requesterName).toBe('Spotify Auto-DJ');
    expect(adopted1?.item.track.title).toBe('Around the World');
    expect(adopted1?.positionSec).toBe(14);
    expect(adopted1?.paused).toBe(false);
    // Must NOT call playTrack/pausePlayback or download immediately on adoption
    expect(fake.calls.filter((c) => c.url.includes('/v1/me/player/play'))).toHaveLength(0);
    expect(fake.calls.filter((c) => c.url.includes('/v1/me/player/pause'))).toHaveLength(0);
    expect(ensureSpy).not.toHaveBeenCalled();

    // 2. Successive Autoplay track change: auto1 finishes -> downloads auto1 in background, records in history, adopts auto2
    fake.setPlaybackState({
      is_playing: true,
      progress_ms: 3_000,
      item: track('auto2', 'Voyager'),
    });
    await jukebox.pollSpotifyPlayback();
    await jukebox.downloads.idle();

    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('auto2');
    expect(jukebox.queue.state().nowPlaying?.item.requesterName).toBe('Spotify Auto-DJ');
    expect(ensureSpy).toHaveBeenCalledTimes(1);
    expect(media.downloads).toHaveLength(1);
    expect(jukebox.queue.history().map((h) => h.track.sourceId)).toContain('auto1');

    // Still must NOT call playTrack or pausePlayback for Spotify Auto-DJ transitions
    expect(fake.calls.filter((c) => c.url.includes('/v1/me/player/play'))).toHaveLength(0);
    expect(fake.calls.filter((c) => c.url.includes('/v1/me/player/pause'))).toHaveLength(0);

    // 3. Replaying an already-cached track via Spotify Auto-DJ does NOT duplicate download on natural end
    const auto1TrackId = adopted1!.item.trackId;
    expect(jukebox.tracks.isCached(jukebox.tracks.get(auto1TrackId)!)).toBe(true);
    ensureSpy.mockClear();

    // 4. Guest enqueues a Jukebox request while auto2 is playing -> auto2 stays playing, request takes priority when auto2 ends
    const t2 = (await request(app).get('/api/search').query({ q: 'https://open.spotify.com/track/t2' })).body.results[0];
    await request(app).post('/api/queue').send({ result: t2, clientId: 'guest-1', name: 'Bia' }).expect(201);
    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('auto2');
    expect(jukebox.queue.state().queue).toHaveLength(1);
    await jukebox.downloads.idle();

    // Even if Spotify Autoplay started auto3 right as auto2 ended, Jukebox overrides with Bia's request (t2)
    fake.setPlaybackState({
      is_playing: true,
      progress_ms: 2_000,
      item: track('auto3', 'Superheroes'),
    });
    await jukebox.pollSpotifyPlayback();

    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('t2');
    expect(jukebox.queue.state().nowPlaying?.item.requesterName).toBe('Bia');
    await vi.waitFor(() =>
      expect(fake.calls.some((c) => c.url.includes('/v1/me/player/play') && c.body?.includes('spotify:track:t2'))).toBe(true),
    );

    // 5. When last Jukebox track (t2) finishes and Spotify starts Autoplay (auto1 cached), Jukebox adopts auto1 without pause/play
    const playCallsBefore = fake.calls.filter((c) => c.url.includes('/v1/me/player/play')).length;
    const pauseCallsBefore = fake.calls.filter((c) => c.url.includes('/v1/me/player/pause')).length;
    fake.setPlaybackState({ is_playing: true, progress_ms: 30_000, item: track('t2', 'Digital Love') });
    await jukebox.pollSpotifyPlayback();

    fake.setPlaybackState({ is_playing: true, progress_ms: 1_500, item: track('auto1', 'Around the World') });
    await jukebox.pollSpotifyPlayback();

    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('auto1');
    expect(jukebox.queue.state().nowPlaying?.item.requesterId).toBe('spotify-autoplay');
    expect(fake.calls.filter((c) => c.url.includes('/v1/me/player/play')).length).toBe(playCallsBefore);
    expect(fake.calls.filter((c) => c.url.includes('/v1/me/player/pause')).length).toBe(pauseCallsBefore);

    // Finish auto1 naturally again -> already cached, so media.downloads must NOT increase
    const downloadsBeforeReplay = media.downloads.length;
    fake.setPlaybackState({ is_playing: true, progress_ms: 45_000, item: track('auto1', 'Around the World') });
    await jukebox.pollSpotifyPlayback();
    fake.setPlaybackState({ is_playing: false, progress_ms: 0, item: track('auto1', 'Around the World') });
    await jukebox.pollSpotifyPlayback();
    await jukebox.downloads.idle();
    expect(media.downloads).toHaveLength(downloadsBeforeReplay);
    expect(jukebox.queue.state().nowPlaying).toBeNull();
    jukebox.stop();
  });

  it('does not download or immediately re-adopt when a Spotify Auto-DJ track is skipped or removed prematurely', async () => {
    const fake = fakeSpotify();
    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    const ensureSpy = vi.spyOn(jukebox.downloads, 'ensure');
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);
    fake.setPlaybackState({ is_playing: true, progress_ms: 20_000, item: track('autoSkip', 'Skipped Song') });
    await jukebox.pollSpotifyPlayback();
    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('autoSkip');

    // Host skips prematurely while Spotify still reports autoSkip playing -> no download, no zombie re-adoption
    await request(app).post('/api/player/skip').expect(200);
    expect(jukebox.queue.state().nowPlaying).toBeNull();
    expect(ensureSpy).not.toHaveBeenCalled();

    // Transient 204 (null) or paused state must NOT clear suppression on the skipped track
    fake.setPlaybackState(null);
    await jukebox.pollSpotifyPlayback();
    fake.setPlaybackState({ is_playing: false, progress_ms: 21_000, item: track('autoSkip', 'Skipped Song') });
    await jukebox.pollSpotifyPlayback();
    fake.setPlaybackState({ is_playing: true, progress_ms: 22_000, item: track('autoSkip', 'Skipped Song') });
    await jukebox.pollSpotifyPlayback();
    expect(jukebox.queue.state().nowPlaying).toBeNull();

    // Playback coming from a different Spotify device must NOT be adopted or clear suppression
    fake.setPlaybackState({
      is_playing: true,
      progress_ms: 4_000,
      device: { id: 'tv-quarto', name: 'TV Quarto', type: 'TV', is_active: true, is_restricted: false, volume_percent: 40 },
      item: track('otherDev', 'Other Room Song'),
    });
    await jukebox.pollSpotifyPlayback();
    expect(jukebox.queue.state().nowPlaying).toBeNull();

    // Still suppresses autoSkip on the selected speaker even after the other-device poll
    fake.setPlaybackState({
      is_playing: true,
      progress_ms: 24_000,
      device: { id: 'spk-sala', name: 'Caixa da Sala', type: 'Speaker', is_active: true, is_restricted: false, volume_percent: 65 },
      item: track('autoSkip', 'Skipped Song'),
    });
    await jukebox.pollSpotifyPlayback();
    expect(jukebox.queue.state().nowPlaying).toBeNull();

    // Once Spotify moves to a new track on the selected device, adoption resumes normally
    fake.setPlaybackState({
      is_playing: true,
      progress_ms: 4_000,
      device: { id: 'spk-sala', name: 'Caixa da Sala', type: 'Speaker', is_active: true, is_restricted: false, volume_percent: 65 },
      item: track('autoFresh', 'Fresh Song'),
    });
    await jukebox.pollSpotifyPlayback();
    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('autoFresh');

    // Host removes playing track prematurely -> no download
    const playingId = jukebox.queue.state().nowPlaying!.item.id;
    await request(app).delete(`/api/queue/${playingId}`).expect(204);
    expect(ensureSpy).not.toHaveBeenCalled();

    // Skipping an adopted track when the queued next track is unavailable on Spotify must keep the skipped URI suppressed
    fake.setPlaybackState({ is_playing: true, progress_ms: 5_000, item: track('autoQueued', 'Queued Followup') });
    await jukebox.pollSpotifyPlayback();
    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('autoQueued');
    const unavailableFake = fakeSpotify({ searchEmptyFor: ['Unavailable Followup'] });
    const ctx2 = setup(SPOTIFY_ENV, unavailableFake.fetchFn);
    const app2 = createApp({ config: ctx2.config, jukebox: ctx2.jukebox });
    const state2 = new URL((await request(app2).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app2).get('/api/spotify/callback').query({ code: 'c', state: state2 });
    await request(app2).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);
    unavailableFake.setPlaybackState({ is_playing: true, progress_ms: 10_000, item: track('autoBeforeFail', 'Before Fail') });
    await ctx2.jukebox.pollSpotifyPlayback();
    await request(app2).post('/api/queue').send({ result: ytResult('unavail0002', 'Unavailable Followup', 'Nobody'), clientId: 'u2', force: true }).expect(201);
    await request(app2).post('/api/player/skip').expect(200);
    await vi.waitFor(() => expect(ctx2.jukebox.queue.state().nowPlaying).toBeNull());
    await ctx2.jukebox.pollSpotifyPlayback();
    expect(ctx2.jukebox.queue.state().nowPlaying).toBeNull();
    ctx2.jukebox.stop();

    jukebox.stop();
  });

  it('prioritizes compatible official YouTube music videos and falls back safely to audio search', async () => {
    const candidates = [
      { source: 'youtube' as const, sourceId: 'react111111', title: 'Daft Punk - Digital Love Reaction!', artist: 'Reactor', durationSec: 205 },
      { source: 'youtube' as const, sourceId: 'short222222', title: 'Daft Punk - Digital Love (Official Music Video)', artist: 'Daft Punk', durationSec: 45 },
      { source: 'youtube' as const, sourceId: 'other333333', title: 'Daft Punk - Instant Love (Official Music Video)', artist: 'Daft Punk', durationSec: 202 },
      { source: 'youtube' as const, sourceId: 'wrong444444', title: 'Daft Punk - Harder Better Faster (Official Music Video)', artist: 'Daft Punk', durationSec: 200 },
      { source: 'youtube' as const, sourceId: 'audio333333', title: 'Daft Punk - Digital Love (Official Audio)', artist: 'Daft Punk - Topic', durationSec: 200 },
      { source: 'youtube' as const, sourceId: 'clip4444444', title: 'Daft Punk - Digital Love (Official Music Video)', artist: 'Daft Punk', durationSec: 208 },
    ];
    expect(pickYoutubeVideoCandidate(candidates, { title: 'Digital Love', artist: 'Daft Punk', durationSec: 200 })?.sourceId).toBe(
      'clip4444444',
    );

    // Must NOT pick another song by the same artist even if it has Official Music Video + compatible duration
    expect(
      pickYoutubeVideoCandidate(
        [
          { source: 'youtube', sourceId: 'other333333', title: 'Daft Punk - Instant Love (Official Music Video)', artist: 'Daft Punk', durationSec: 202 },
          { source: 'youtube', sourceId: 'wrong444444', title: 'Daft Punk - Harder Better Faster (Official Music Video)', artist: 'Daft Punk', durationSec: 200 },
        ],
        { title: 'Digital Love', artist: 'Daft Punk', durationSec: 200 },
      ),
    ).toBeNull();

    // Short 2-letter tokens must match whole words only (e.g. "De" must NOT match inside "Video")
    expect(
      pickYoutubeVideoCandidate(
        [{ source: 'youtube', sourceId: 'sub55555555', title: 'Artista - Outra Musica (Official Video)', artist: 'Artista', durationSec: 180 }],
        { title: 'De', artist: 'Artista', durationSec: 180 },
      ),
    ).toBeNull();

    const fake = fakeSpotify();
    const { jukebox, media } = setup(SPOTIFY_ENV, fake.fetchFn);
    const searchSpy = vi.spyOn(media, 'search').mockImplementation(async (query: string) => {
      media.searches.push(query);
      if (query.includes('official video')) {
        return [
          { source: 'youtube', sourceId: 'audio000001', title: 'Daft Punk - Digital Love (Official Audio)', artist: 'Daft Punk - Topic', durationSec: 200 },
          { source: 'youtube', sourceId: 'video000002', title: 'Daft Punk - Digital Love (Clipe Oficial)', artist: 'Daft Punk', durationSec: 206 },
        ];
      }
      return [ytResult('fallback001', 'Digital Love Audio', 'Daft Punk')];
    });

    const spotifyTrack = jukebox.tracks.upsertFromResult({
      source: 'spotify',
      sourceId: 'sp-vid-1',
      title: 'Digital Love',
      artist: 'Daft Punk',
      durationSec: 200,
      spotifyUri: 'spotify:track:sp-vid-1',
    });

    expect(jukebox.downloads.ensure(spotifyTrack.id)).toBe(false);
    await jukebox.downloads.idle();

    expect(media.searches[0]).toBe('Daft Punk - Digital Love official video');
    expect(media.downloads).toEqual(['video000002']);
    expect(media.videoDownloads).toEqual(['video000002']);
    const saved = jukebox.tracks.get(spotifyTrack.id)!;
    expect(saved.status).toBe('ready');
    expect(saved.youtubeId).toBe('video000002');
    expect(saved.videoPath).toBeTruthy();

    // Fallback when video search fails or has no compatible duration
    searchSpy.mockImplementation(async (query: string) => {
      media.searches.push(query);
      if (query.includes('official video')) throw new Error('search failed');
      return [ytResult('fallback999', 'Fallback Audio', 'Daft Punk')];
    });
    const fallbackTrack = jukebox.tracks.upsertFromResult({
      source: 'spotify',
      sourceId: 'sp-vid-2',
      title: 'Harder Better Faster',
      artist: 'Daft Punk',
      durationSec: 224,
      spotifyUri: 'spotify:track:sp-vid-2',
    });
    jukebox.downloads.ensure(fallbackTrack.id);
    await jukebox.downloads.idle();
    expect(jukebox.tracks.get(fallbackTrack.id)?.youtubeId).toBe('fallback999');
    jukebox.stop();
  });

  it('resolves youtubeId and caches muted video in background during Spotify Connect playback without blocking audio or off mode', async () => {
    // 1. VIDEO_MODE=cache: adopted Spotify Connect track downloads MP4 video only, emits WS updates, and streams /video
    const fakeCache = fakeSpotify();
    const cacheCtx = setup({ ...SPOTIFY_ENV, VIDEO_MODE: 'cache' }, fakeCache.fetchFn);
    const cacheServer = http.createServer(createApp({ config: cacheCtx.config, jukebox: cacheCtx.jukebox }));
    const wss = attachRealtime(cacheServer, cacheCtx.jukebox);
    await new Promise<void>((r) => cacheServer.listen(0, r));
    const wsUrl = `ws://127.0.0.1:${(cacheServer.address() as AddressInfo).port}/ws`;
    const ws = new WebSocket(wsUrl);
    const wsMessages: any[] = [];
    ws.on('message', (raw) => wsMessages.push(JSON.parse(String(raw))));
    await vi.waitFor(() => expect(wsMessages.some((m) => m.type === 'state')).toBe(true));

    const authState = new URL((await request(cacheServer).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(cacheServer).get('/api/spotify/callback').query({ code: 'c', state: authState });
    await request(cacheServer).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);

    fakeCache.setPlaybackState({
      is_playing: true,
      progress_ms: 15_000,
      item: track('spVidCache1', 'Around the World'),
    });
    await cacheCtx.jukebox.pollSpotifyPlayback();
    await cacheCtx.jukebox.downloads.idle();

    const cachedCurrent = cacheCtx.jukebox.queue.state().nowPlaying!.item.track;
    expect(cachedCurrent.status).toBe('pending');
    expect(cachedCurrent.youtubeId).toBeTruthy();
    expect(cachedCurrent.videoPath).toBeTruthy();
    expect(fs.existsSync(cachedCurrent.videoPath!)).toBe(true);
    expect(cacheCtx.media.downloads).toEqual([]);
    expect(cacheCtx.media.videoDownloads).toEqual([cachedCurrent.youtubeId]);

    // Video endpoint streams 200 MP4 even while track audio status is still pending
    const videoRes = await request(cacheServer).get(`/api/tracks/${cachedCurrent.id}/video`).expect(200);
    expect(videoRes.headers['content-type']).toBe('video/mp4');

    // Realtime WebSocket broadcasted state with videoPath + download notification
    await vi.waitFor(() => {
      expect(wsMessages.some((m) => m.type === 'download' && m.trackId === cachedCurrent.id)).toBe(true);
      expect(
        wsMessages.some(
          (m) =>
            m.type === 'state' &&
            m.state.nowPlaying?.item.track.id === cachedCurrent.id &&
            Boolean(m.state.nowPlaying?.item.track.videoPath),
        ),
      ).toBe(true);
    });

    // Switching Local -> Spotify while a ready audio-only track is playing also triggers background video download
    await request(cacheServer).post('/api/spotify/device').send({ deviceId: null }).expect(200);
    await request(cacheServer).post('/api/player/skip').expect(200);
    const localOnlyTrack = cacheCtx.jukebox.tracks.upsertFromResult({
      source: 'spotify',
      sourceId: 'spLocalReady',
      title: 'Digital Love',
      artist: 'Daft Punk',
      durationSec: 200,
      spotifyUri: 'spotify:track:spLocalReady',
    });
    cacheCtx.jukebox.tracks.update(localOnlyTrack.id, { status: 'ready', filePath: `${cacheCtx.config.musicDir}/local.m4a` });
    cacheCtx.jukebox.queue.enqueue(localOnlyTrack.id, 'u1', 'Ana');
    await request(cacheServer).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);
    await cacheCtx.jukebox.downloads.idle();
    expect(cacheCtx.jukebox.tracks.get(localOnlyTrack.id)?.videoPath).toBeTruthy();

    ws.close();
    wss.close();
    await new Promise<void>((r) => cacheServer.close(() => r()));
    cacheCtx.jukebox.stop();

    // 2. VIDEO_MODE=embed: resolves youtubeId and emits state without downloading MP4
    const fakeEmbed = fakeSpotify();
    const embedCtx = setup({ ...SPOTIFY_ENV, VIDEO_MODE: 'embed' }, fakeEmbed.fetchFn);
    const embedApp = createApp({ config: embedCtx.config, jukebox: embedCtx.jukebox });
    const embedAuth = new URL((await request(embedApp).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(embedApp).get('/api/spotify/callback').query({ code: 'c', state: embedAuth });
    await request(embedApp).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);

    fakeEmbed.setPlaybackState({ is_playing: true, progress_ms: 8_000, item: track('spEmbed1', 'Veridis Quo') });
    await embedCtx.jukebox.pollSpotifyPlayback();
    await embedCtx.jukebox.downloads.idle();

    const embedTrack = embedCtx.jukebox.queue.state().nowPlaying!.item.track;
    expect(embedTrack.youtubeId).toBeTruthy();
    expect(embedTrack.videoPath).toBeNull();
    expect(embedCtx.media.videoDownloads).toEqual([]);
    embedCtx.jukebox.stop();

    // 3. VIDEO_MODE=off: skips both youtubeId lookup and video download
    const fakeOff = fakeSpotify();
    const offCtx = setup({ ...SPOTIFY_ENV, VIDEO_MODE: 'off' }, fakeOff.fetchFn);
    const offApp = createApp({ config: offCtx.config, jukebox: offCtx.jukebox });
    const offAuth = new URL((await request(offApp).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(offApp).get('/api/spotify/callback').query({ code: 'c', state: offAuth });
    await request(offApp).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);

    fakeOff.setPlaybackState({ is_playing: true, progress_ms: 8_000, item: track('spOff1', 'Face to Face') });
    await offCtx.jukebox.pollSpotifyPlayback();
    await offCtx.jukebox.downloads.idle();

    const offTrack = offCtx.jukebox.queue.state().nowPlaying!.item.track;
    expect(offTrack.youtubeId).toBeNull();
    expect(offTrack.videoPath).toBeNull();
    expect(offCtx.media.searches).toEqual([]);
    expect(offCtx.media.videoDownloads).toEqual([]);
    offCtx.jukebox.stop();
  });

  it('accepts 200 OK plain-text snapshot responses and empty 2xx bodies on Spotify playback controls', async () => {
    // Cobertura em server/test/spotify.test.ts para 200 OK com corpo texto-plano (ex.: "j7zJr8gqhn...")
    let responseMode: 'text-plain' | 'no-content-type' | 'empty-200' = 'text-plain';
    const buildControlResponse = (): Response => {
      if (responseMode === 'empty-200') {
        return new Response('', { status: 200 });
      }
      if (responseMode === 'no-content-type') {
        const raw = new Response(new TextEncoder().encode('j7zJr8gqhn...'), { status: 200 });
        raw.headers.delete('content-type');
        return raw;
      }
      return new Response('j7zJr8gqhn...', {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    };

    const observedContentTypes: (string | null)[] = [];
    const baseFake = fakeSpotify();
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/v1/me/player') && (method === 'PUT' || method === 'POST')) {
        const res = buildControlResponse();
        observedContentTypes.push(res.headers.get('content-type'));
        return res;
      }
      return baseFake.fetchFn(input, init);
    };

    const { config, jukebox } = setup(SPOTIFY_ENV, fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    for (const mode of ['text-plain', 'no-content-type', 'empty-200'] as const) {
      responseMode = mode;
      await expect(jukebox.spotify.playTrack('spotify:track:t2', 'spk-sala', 1500)).resolves.toBeUndefined();
      await expect(jukebox.spotify.pausePlayback('spk-sala')).resolves.toBeUndefined();
      await expect(jukebox.spotify.resumePlayback('spk-sala')).resolves.toBeUndefined();
      await expect(jukebox.spotify.transferPlayback('tv-quarto', true)).resolves.toBeUndefined();
      await expect(jukebox.spotify.setVolume(70, 'tv-quarto')).resolves.toBeUndefined();
      await expect(jukebox.spotify['api']('/me/player/next', { method: 'POST' }, 'user')).resolves.toBeUndefined();
      await expect(jukebox.spotify['api']('/me/player/previous', { method: 'POST' }, 'user')).resolves.toBeUndefined();
    }

    expect(observedContentTypes).toContain('text/plain; charset=utf-8');
    expect(observedContentTypes).toContain(null);
    jukebox.stop();
  });

  it('keeps parsing application/json endpoints and rejects invalid JSON where JSON is expected', async () => {
    let corruptJson = false;
    const playlistId = '37i9dQZF1DXcBWIGoYBM5M';
    const baseFake = fakeSpotify({
      playbackState: {
        is_playing: true,
        progress_ms: 9_000,
        item: track('t1', 'One More Time'),
      },
    });

    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.endsWith('/api/token')) return baseFake.fetchFn(input, init);
      if (corruptJson && method === 'GET') {
        return new Response('j7zJr8gqhn...', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes(`/v1/playlists/${playlistId}`) && method === 'GET') {
        return json({
          id: playlistId,
          name: 'Playlist JSON Valida',
          tracks: { items: [{ item: track('t1', 'One More Time') }], next: null, total: 1 },
        });
      }
      return baseFake.fetchFn(input, init);
    };

    const { config, jukebox } = setup(SPOTIFY_ENV, fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    const devices = await jukebox.spotify.getDevices();
    expect(devices).toHaveLength(2);
    const playback = await jukebox.spotify.getPlaybackState();
    expect(playback?.trackId).toBe('t1');
    const searchResults = await jukebox.spotify.search('One More Time');
    expect(searchResults[0]?.sourceId).toBe('t1');
    const playlistDetails = await jukebox.spotify.getPlaylistDetails(playlistId);
    expect(playlistDetails.title).toBe('Playlist JSON Valida');
    expect(playlistDetails.tracks).toHaveLength(1);

    corruptJson = true;
    await expect(jukebox.spotify.getDevices({ forceRefresh: true })).rejects.toThrow(SyntaxError);
    await expect(jukebox.spotify.getPlaybackState()).rejects.toThrow(SyntaxError);
    await expect(jukebox.spotify.search('One More Time (corrupt)')).rejects.toThrow(SyntaxError);
    await expect(jukebox.spotify.getPlaylistDetails(playlistId)).rejects.toThrow(SyntaxError);
    jukebox.stop();
  });

  it('skips, pauses, and resumes on Spotify Connect without error toast or state desync when API returns 200 OK plain text', async () => {
    // Reproduz o fluxo completo: selecionar dispositivo Spotify Connect, iniciar reprodução e clicar em pular faixa / pausar / retomar
    // sem emitir toast de erro para clientes conectados quando a API responde 200 OK texto-plano ("j7zJr8gqhn...").
    const baseFake = fakeSpotify();
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/v1/me/player') && method === 'PUT') {
        return new Response('j7zJr8gqhn...', {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        });
      }
      return baseFake.fetchFn(input, init);
    };

    const { config, jukebox } = setup(SPOTIFY_ENV, fetchFn);
    const app = createApp({ config, jukebox });
    const notices: { message: string; error: boolean }[] = [];
    jukebox.on('notice', (message, error) => notices.push({ message, error }));

    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    await request(app).post('/api/spotify/device').send({ deviceId: 'spk-sala' }).expect(200);

    const t2 = (await request(app).get('/api/search').query({ q: 'https://open.spotify.com/track/t2' })).body.results[0];
    const t3 = (await request(app).get('/api/search').query({ q: 'https://open.spotify.com/track/t3' })).body.results[0];
    await request(app).post('/api/queue').send({ result: t2, clientId: 'u1', name: 'Ana' }).expect(201);
    await request(app).post('/api/queue').send({ result: t3, clientId: 'u2', name: 'Leo' }).expect(201);

    await vi.waitFor(() => expect(jukebox['activeSpotifyTrackUri']).toBe('spotify:track:t2'));
    expect(jukebox.queue.state().nowPlaying?.paused).toBe(false);
    expect(jukebox['spotifyPollTimer']).not.toBeNull();

    // Pular faixa com resposta 200 OK texto-plano mantém polling ativo e não marca como pausada nem emite toast de erro
    await request(app).post('/api/player/skip').expect(200);
    await vi.waitFor(() => expect(jukebox['activeSpotifyTrackUri']).toBe('spotify:track:t3'));
    expect(jukebox.queue.state().nowPlaying?.item.track.sourceId).toBe('t3');
    expect(jukebox.queue.state().nowPlaying?.paused).toBe(false);
    expect(jukebox['spotifyPollTimer']).not.toBeNull();

    await request(app).post('/api/spotify/player/pause').expect(200, { ok: true, paused: true });
    await request(app).post('/api/spotify/player/resume').expect(200, { ok: true, paused: false });
    await request(app).post('/api/spotify/player/volume').send({ volume: 55 }).expect(200, { ok: true, volume: 55 });

    expect(notices.filter((n) => n.error)).toEqual([]);
    await jukebox.downloads.idle();
    jukebox.stop();
  });

  it('activates global circuit-breaker on HTTP 429 respecting Retry-After and blocks calls until cooldown expires (#151)', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-10T23:00:00Z'));
      let apiCalls = 0;
      let shouldRateLimit = true;
      const baseFake = fakeSpotify();
      const fetchFn: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.startsWith('https://api.spotify.com/v1/')) {
          apiCalls += 1;
          if (shouldRateLimit) {
            return new Response(JSON.stringify({ error: { message: 'Too many requests' } }), {
              status: 429,
              headers: { 'Retry-After': '45', 'Content-Type': 'application/json' },
            });
          }
        }
        return baseFake.fetchFn(input, init);
      };

      const { jukebox } = setup(SPOTIFY_ENV, fetchFn);
      await expect(jukebox.spotify.search('daft punk')).rejects.toMatchObject({
        status: 429,
        code: 'RATE_LIMITED',
      });
      expect(apiCalls).toBe(1);
      expect(jukebox.spotify.isRateLimited).toBe(true);
      expect(jukebox.spotify.rateLimitRemainingSec).toBe(45);
      expect(jukebox.spotify.status()).toMatchObject({
        rateLimitRemainingSec: 45,
      });

      // Subsequent calls during cooldown must NOT hit the network
      await expect(jukebox.spotify.search('daft punk 2')).rejects.toBeInstanceOf(SpotifyError);
      await expect(jukebox.spotify.getTrack('t1')).rejects.toThrow(/429/);
      expect(apiCalls).toBe(1);

      // Advance 44s: still in cooldown
      vi.advanceTimersByTime(44_000);
      expect(jukebox.spotify.isRateLimited).toBe(true);
      await expect(jukebox.spotify.search('daft punk 3')).rejects.toMatchObject({ status: 429 });
      expect(apiCalls).toBe(1);

      // Advance 2s more (46s total): cooldown expired, calls resume
      shouldRateLimit = false;
      vi.advanceTimersByTime(2_000);
      expect(jukebox.spotify.isRateLimited).toBe(false);
      expect(jukebox.spotify.rateLimitRemainingSec).toBe(0);
      const results = await jukebox.spotify.search('one more time');
      expect(results.length).toBeGreaterThan(0);
      expect(apiCalls).toBe(2);
      jukebox.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves spotifyUri in updateTrackLinks when getTrack fails with 429 and prioritizes urgent download for nowPlaying (#151)', async () => {
    const baseFake = fakeSpotify();
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/v1/tracks/4cOdK2wGLETKBW3PvgPWqT')) {
        return new Response(JSON.stringify({ error: { message: 'Too many requests' } }), {
          status: 429,
          headers: { 'Retry-After': '30', 'Content-Type': 'application/json' },
        });
      }
      return baseFake.fetchFn(input, init);
    };

    const { jukebox } = setup(SPOTIFY_ENV, fetchFn);
    const ensureSpy = vi.spyOn(jukebox.downloads, 'ensure');

    // Enqueue a YouTube track so it becomes nowPlaying
    const yt = ytResult('ytClipOld11', 'Track One', 'Artist One');
    const enqueued = jukebox.enqueue({ result: yt, requesterId: 'host', requesterName: 'Host' });
    await jukebox.downloads.idle();
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(enqueued.item.track.id);

    // Update both spotifyUri (with updateSpotifyMetadata=true hitting 429) and youtubeId on nowPlaying
    const { track: updated } = await jukebox.updateTrackLinks(enqueued.item.track.id, {
      spotifyUri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
      updateSpotifyMetadata: true,
      youtubeId: 'ytClipNew22',
    });

    // spotifyUri is preserved despite 429 on getTrack, and youtubeId is updated
    expect(updated.spotifyUri).toBe('spotify:track:4cOdK2wGLETKBW3PvgPWqT');
    expect(updated.youtubeId).toBe('ytClipNew22');
    expect(jukebox.spotify.isRateLimited).toBe(true);
    expect(ensureSpy).toHaveBeenCalledWith(enqueued.item.track.id, 'urgent', { forceVideo: true });

    await jukebox.downloads.idle();
    jukebox.stop();
  });

  it('deduplicates concurrent accessToken (client_credentials and refresh_token), getDevices and getPlaybackState calls (#185)', async () => {
    let appTokenCalls = 0;
    let refreshTokenCalls = 0;
    let devicesCalls = 0;
    let playbackCalls = 0;
    const baseFake = fakeSpotify({
      playbackState: {
        is_playing: true,
        progress_ms: 12_000,
        device: {
          id: 'spk-sala',
          name: 'Caixa da Sala',
          type: 'Speaker',
          is_active: true,
          is_restricted: false,
          volume_percent: 65,
        },
        item: track('t1', 'One More Time'),
      },
    });

    const delay = () => new Promise((r) => setTimeout(r, 15));
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/token')) {
        const params = new URLSearchParams(String(init?.body ?? ''));
        const grant = params.get('grant_type');
        await delay();
        if (grant === 'client_credentials') appTokenCalls += 1;
        if (grant === 'refresh_token') refreshTokenCalls += 1;
      } else if (url.endsWith('/v1/me/player/devices')) {
        devicesCalls += 1;
        await delay();
      } else if (url.endsWith('/v1/me/player') && (init?.method ?? 'GET') === 'GET') {
        playbackCalls += 1;
        await delay();
      }
      return baseFake.fetchFn(input, init);
    };

    const { config, jukebox } = setup(SPOTIFY_ENV, fetchFn);
    // 1) Concurrent client_credentials requests trigger only one POST /api/token
    await Promise.all([
      jukebox.spotify.getTrack('t2'),
      jukebox.spotify.getTrack('t3'),
      jukebox.spotify.search('daft punk'),
    ]);
    expect(appTokenCalls).toBe(1);

    // Connect user account and expire token to test refresh_token single-flight
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });
    jukebox.settings?.set('spotify_tokens', {
      accessToken: 'expired-token',
      refreshToken: 'refresh',
      expiresAt: Date.now() - 1000,
      scope: ALL_SCOPES,
    });

    // 2) Concurrent getDevices + getPlaybackState share a single refresh_token and single-flight per endpoint
    const [d1, d2, p1, p2] = await Promise.all([
      jukebox.spotify.getDevices(),
      jukebox.spotify.getDevices(),
      jukebox.spotify.getPlaybackState(),
      jukebox.spotify.getPlaybackState(),
    ]);
    expect(refreshTokenCalls).toBe(1);
    expect(devicesCalls).toBe(1);
    expect(playbackCalls).toBe(1);
    expect(d1).toHaveLength(2);
    expect(d2).toHaveLength(2);
    expect(p1?.trackId).toBe('t1');
    expect(p2?.trackId).toBe('t1');

    jukebox.stop();
  });

  it('caches getDevices (15s TTL with invalidation) and search (30s TTL) to avoid redundant API hits (#185)', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-13T12:00:00Z'));
      let devicesCalls = 0;
      let searchCalls = 0;
      const baseFake = fakeSpotify();
      const fetchFn: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.endsWith('/v1/me/player/devices') && (init?.method ?? 'GET') === 'GET') {
          devicesCalls += 1;
        } else if (url.includes('/v1/search')) {
          searchCalls += 1;
        }
        return baseFake.fetchFn(input, init);
      };

      const { config, jukebox } = setup(SPOTIFY_ENV, fetchFn);
      const app = createApp({ config, jukebox });
      const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
      await request(app).get('/api/spotify/callback').query({ code: 'c', state });

      // getDevices: cached within 15s
      await jukebox.spotify.getDevices();
      await jukebox.spotify.getDevices();
      expect(devicesCalls).toBe(1);

      // forceRefresh bypasses cache
      await jukebox.spotify.getDevices({ forceRefresh: true });
      expect(devicesCalls).toBe(2);

      // transferPlayback invalidates devices cache
      await jukebox.spotify.transferPlayback('spk-sala', false);
      await jukebox.spotify.getDevices();
      expect(devicesCalls).toBe(3);

      // TTL expiry (15s) refreshes devices cache
      vi.advanceTimersByTime(16_000);
      await jukebox.spotify.getDevices();
      expect(devicesCalls).toBe(4);

      // disconnect invalidates devices cache
      jukebox.spotify.disconnect();
      const state2 = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
      await request(app).get('/api/spotify/callback').query({ code: 'c', state: state2 });
      await jukebox.spotify.getDevices();
      expect(devicesCalls).toBe(5);

      // search: cached for 30s for identical normalized queries
      await jukebox.spotify.search('Daft Punk');
      await jukebox.spotify.search('  daft punk  ');
      expect(searchCalls).toBe(1);

      // Different query hits API
      await jukebox.spotify.search('Justice');
      expect(searchCalls).toBe(2);

      // After 31s, original query refreshes
      vi.advanceTimersByTime(31_000);
      await jukebox.spotify.search('Daft Punk');
      expect(searchCalls).toBe(3);

      jukebox.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('logs explicit 429 observability line with method, path, Retry-After and cooldown seconds (#185)', async () => {
    const logs: string[] = [];
    const baseFake = fakeSpotify();
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/v1/search')) {
        return new Response(JSON.stringify({ error: { message: 'Too many requests' } }), {
          status: 429,
          headers: { 'Retry-After': '120', 'Content-Type': 'application/json' },
        });
      }
      return baseFake.fetchFn(input, init);
    };

    const { config } = setup(SPOTIFY_ENV);
    const jukebox = createJukebox(config, {
      media: new FakeMedia(),
      fetchFn,
      log: (msg) => logs.push(msg),
      externalClassifierLookup: false,
    });

    await expect(jukebox.spotify.search('daft punk')).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
    });
    expect(
      logs.some((line) => /\[spotify\] 429 em GET \/search\?.* \(Retry-After: 120 -> cooldown 120s\)/.test(line)),
    ).toBe(true);
    jukebox.stop();
  });

  it('halts reviewTrackCovers immediately when Spotify becomes rate-limited and avoids further findSpotifyMatch calls (#185)', async () => {
    let searchCalls = 0;
    const baseFake = fakeSpotify();
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/v1/search')) {
        searchCalls += 1;
        return new Response(JSON.stringify({ error: { message: 'Too many requests' } }), {
          status: 429,
          headers: { 'Retry-After': '60', 'Content-Type': 'application/json' },
        });
      }
      return baseFake.fetchFn(input, init);
    };

    const { jukebox } = setup(SPOTIFY_ENV, fetchFn);
    jukebox.tracks.upsertFromResult(ytResult('ytCover0001', 'Track Alpha', 'Artist Alpha'));
    jukebox.tracks.upsertFromResult(ytResult('ytCover0002', 'Track Beta', 'Artist Beta'));
    jukebox.tracks.upsertFromResult(ytResult('ytCover0003', 'Track Gamma', 'Artist Gamma'));

    const summary = await jukebox.reviewLibraryCovers();
    expect(summary.checked).toBe(3);
    expect(jukebox.spotify.isRateLimited).toBe(true);
    // Must stop immediately after the first 429 instead of continuing through the remaining tracks
    expect(searchCalls).toBe(1);
    jukebox.stop();
  });

  it('respects 429 cooldown in pollSpotifyPlayback and pollSpotifyFollow without hammering the API (#185)', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-13T12:00:00Z'));
      let playerCalls = 0;
      let rateLimitActive = true;
      const baseFake = fakeSpotify();
      const fetchFn: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.endsWith('/v1/me/player') && (init?.method ?? 'GET') === 'GET') {
          playerCalls += 1;
          if (rateLimitActive) {
            return new Response(JSON.stringify({ error: { message: 'Too many requests' } }), {
              status: 429,
              headers: { 'Retry-After': '60', 'Content-Type': 'application/json' },
            });
          }
          return new Response(null, { status: 204 });
        }
        return baseFake.fetchFn(input, init);
      };

      const { config, jukebox } = setup(SPOTIFY_ENV, fetchFn);
      const app = createApp({ config, jukebox });
      const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
      await request(app).get('/api/spotify/callback').query({ code: 'c', state });

      // Follow mode triggers 429 on first poll and schedules next poll after full 60s cooldown
      await jukebox.setSpotifyFollowMode();
      expect(playerCalls).toBe(1);
      expect(jukebox.spotify.isRateLimited).toBe(true);

      // Even if pollSpotifyFollow or pollSpotifyPlayback is invoked repeatedly during cooldown, no API calls happen
      await jukebox.pollSpotifyFollow();
      await jukebox.pollSpotifyPlayback();
      vi.advanceTimersByTime(30_000);
      await jukebox.pollSpotifyFollow();
      await jukebox.pollSpotifyPlayback();
      expect(playerCalls).toBe(1);

      // After cooldown expires (>60s), scheduled polling resumes automatically
      rateLimitActive = false;
      await vi.advanceTimersByTimeAsync(31_000);
      expect(jukebox.spotify.isRateLimited).toBe(false);
      expect(playerCalls).toBe(2);

      jukebox.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not re-persist tokens or stale devices cache when disconnect() runs during in-flight requests (#185)', async () => {
    let resolveRefresh!: (res: Response) => void;
    let resolveDevices!: (res: Response) => void;
    const baseFake = fakeSpotify();
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/api/token') && String(init?.body ?? '').includes('grant_type=refresh_token')) {
        return new Promise<Response>((resolve) => {
          resolveRefresh = resolve;
        });
      }
      if (url.endsWith('/v1/me/player/devices')) {
        return new Promise<Response>((resolve) => {
          resolveDevices = resolve;
        });
      }
      return baseFake.fetchFn(input, init);
    };

    const { config, jukebox } = setup(SPOTIFY_ENV, fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });

    // 1. Force token expired and start refresh in-flight, then disconnect before it resolves
    jukebox.settings!.set('spotify_tokens', {
      accessToken: 'expired',
      refreshToken: 'old-refresh',
      expiresAt: Date.now() - 1000,
      scope: 'user-read-playback-state user-modify-playback-state',
    });
    const refreshPromise = jukebox.spotify.getPlaybackState();
    await new Promise((r) => setTimeout(r, 10));
    jukebox.spotify.disconnect();
    resolveRefresh(
      new Response(JSON.stringify({ access_token: 'rotated-access', refresh_token: 'rotated-refresh', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await expect(refreshPromise).rejects.toThrow(/Conecte uma conta Spotify primeiro/);
    expect(jukebox.spotify.connected).toBe(false);

    // 2. Reconnect, start getDevices in-flight, disconnect before it resolves -> must not populate stale cache
    const state2 = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c2', state: state2 });
    const devicesPromise = jukebox.spotify.getDevices();
    await new Promise((r) => setTimeout(r, 10));
    jukebox.spotify.disconnect();
    resolveDevices(
      new Response(JSON.stringify({ devices: [{ id: 'stale-dev', name: 'Stale', type: 'Speaker', is_active: true, is_restricted: false, volume_percent: 50 }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await devicesPromise;
    // Reconnect again and verify getDevices triggers a fresh call (not stale cache)
    const state3 = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c3', state: state3 });
    const freshPromise = jukebox.spotify.getDevices();
    await new Promise((r) => setTimeout(r, 10));
    resolveDevices(
      new Response(JSON.stringify({ devices: [{ id: 'fresh-dev', name: 'Fresh', type: 'Speaker', is_active: true, is_restricted: false, volume_percent: 80 }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const freshDevices = await freshPromise;
    expect(freshDevices.map((d) => d.id)).toEqual(['fresh-dev']);
    jukebox.stop();
  });

  it('deduplicates concurrent search() calls and does not cache search errors (#185)', async () => {
    let searchCalls = 0;
    let shouldFail = true;
    const baseFake = fakeSpotify();
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/v1/search?')) {
        searchCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        if (shouldFail) {
          return new Response(JSON.stringify({ error: { message: 'Temporary error' } }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return baseFake.fetchFn(input, init);
      }
      return baseFake.fetchFn(input, init);
    };

    const { jukebox } = setup(SPOTIFY_ENV, fetchFn);
    // Error must not be cached
    await expect(jukebox.spotify.search('Bohemian Rhapsody', 5)).rejects.toThrow();
    expect(searchCalls).toBe(1);

    // Concurrent calls with normalized equivalent queries coalesce into a single API request
    shouldFail = false;
    const [r1, r2] = await Promise.all([
      jukebox.spotify.search('  Bohemian Rhapsody  ', 5),
      jukebox.spotify.search('bohemian rhapsody', 5),
    ]);
    expect(searchCalls).toBe(2);
    expect(r1.length).toBeGreaterThan(0);
    expect(r2.length).toBe(r1.length);
    jukebox.stop();
  });

  it('respects multi-hour Retry-After up to 24h and persists cooldown across restarts (#191)', async () => {
    const baseFake = fakeSpotify();
    let apiCalls = 0;
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/v1/search?')) {
        apiCalls += 1;
        return new Response(JSON.stringify({ error: { message: 'Too many requests' } }), {
          status: 429,
          headers: { 'Retry-After': '25395', 'Content-Type': 'application/json' },
        });
      }
      return baseFake.fetchFn(input, init);
    };

    const { config, jukebox } = setup(SPOTIFY_ENV, fetchFn);
    await expect(jukebox.spotify.search('Queen', 5)).rejects.toThrow(/25395s/);
    expect(jukebox.spotify.rateLimitRemainingSec).toBeGreaterThan(25_000);
    expect(apiCalls).toBe(1);

    // Simulate process restart reusing the same SQLite settings store
    const { SpotifyService } = await import('../src/services/spotify.js');
    const restarted = new SpotifyService(config.spotify, jukebox.settings!, fetchFn, () => {});
    expect(restarted.isRateLimited).toBe(true);
    expect(restarted.rateLimitRemainingSec).toBeGreaterThan(25_000);
    await expect(restarted.search('Queen', 5)).rejects.toThrow(/cooldown \(429\)/);
    expect(apiCalls).toBe(1);
    jukebox.stop();
  });

  it('skips paginating playlist /items when snapshot_id has not changed (#191)', async () => {
    let snapshotId = 'snap-v1';
    let itemsCalls = 0;
    let metaCalls = 0;
    const baseFake = fakeSpotify();
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/v1/playlists/pl-1?fields=snapshot_id')) {
        metaCalls += 1;
        return new Response(JSON.stringify({ snapshot_id: snapshotId }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/v1/playlists/pl-1/items')) {
        itemsCalls += 1;
        return new Response(JSON.stringify({ items: [], next: null, total: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return baseFake.fetchFn(input, init);
    };

    const { config, jukebox } = setup(SPOTIFY_ENV, fetchFn);
    const app = createApp({ config, jukebox });
    const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
    await request(app).get('/api/spotify/callback').query({ code: 'c', state });
    jukebox.settings!.set('spotify_playlist_id', 'pl-1');

    // First check: no saved snapshot -> fetches items once and stores snap-v1
    await jukebox.spotify.fetchNewPlaylistTracks();
    expect(metaCalls).toBe(1);
    expect(itemsCalls).toBe(1);

    // Second check with same snapshot_id -> skips /items completely
    const second = await jukebox.spotify.fetchNewPlaylistTracks();
    expect(second).toEqual([]);
    expect(metaCalls).toBe(2);
    expect(itemsCalls).toBe(1);

    // Snapshot changes -> fetches /items again
    snapshotId = 'snap-v2';
    await jukebox.spotify.fetchNewPlaylistTracks();
    expect(metaCalls).toBe(3);
    expect(itemsCalls).toBe(2);
    jukebox.stop();
  });

  it('pauses background jobs when token bucket drops below backgroundMinTokens (#191)', async () => {
    const baseFake = fakeSpotify();
    const { jukebox } = setup(SPOTIFY_ENV, baseFake.fetchFn);
    jukebox.spotify.maxRequestsPerMinute = 20;
    jukebox.spotify.bucketCapacity = 6;
    jukebox.spotify.backgroundMinTokens = 5;

    // Fresh bucket (6+ tokens): background allowed
    expect(jukebox.spotify.hasBackgroundBudget()).toBe(true);
    // Spend tokens via 6 interactive searches (different queries to bypass search cache)
    for (let i = 0; i < 6; i += 1) {
      await jukebox.spotify.search(`unique-query-${i}`, 5);
    }
    // Now bucket is below backgroundMinTokens -> background jobs pause to preserve user headroom
    expect(jukebox.spotify.hasBackgroundBudget()).toBe(false);
    jukebox.stop();
  });

  it('pauses startSpotifyImport while in standby and resumes after exitStandby (#191)', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-14T12:00:00Z'));
      let snapshotCalls = 0;
      const baseFake = fakeSpotify();
      const fetchFn: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('/v1/playlists/pl-standby?fields=snapshot_id')) {
          snapshotCalls += 1;
          return new Response(JSON.stringify({ snapshot_id: 'snap-1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/v1/playlists/pl-standby/items')) {
          return new Response(JSON.stringify({ items: [], next: null, total: 0 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return baseFake.fetchFn(input, init);
      };

      const { config, jukebox } = setup(SPOTIFY_ENV, fetchFn);
      const app = createApp({ config, jukebox });
      const state = new URL((await request(app).get('/api/spotify/auth')).headers.location).searchParams.get('state');
      await request(app).get('/api/spotify/callback').query({ code: 'c', state });
      jukebox.settings!.set('spotify_playlist_id', 'pl-standby');

      jukebox.startSpotifyImport(60);
      jukebox.setStandby(true, 'manual');
      await vi.advanceTimersByTimeAsync(180_000);
      expect(snapshotCalls).toBe(0);

      jukebox.setStandby(false, 'manual');
      await vi.advanceTimersByTimeAsync(65_000);
      expect(snapshotCalls).toBeGreaterThanOrEqual(1);
      jukebox.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes concurrent acquireRequestToken calls without stampeding when bucket is empty (#191)', async () => {
    const baseFake = fakeSpotify();
    const { jukebox } = setup(SPOTIFY_ENV, baseFake.fetchFn);
    // 10 req/min => 1 token every 6000ms (> 5000ms max wait), burst capacity = 1
    jukebox.spotify.maxRequestsPerMinute = 10;
    jukebox.spotify.bucketCapacity = 1;
    // Drain the single available token
    await jukebox.spotify.search('drain-0', 5);

    // Two concurrent searches when empty must both fail fast (waitMs=6000 > 5000) without stampede
    const results = await Promise.allSettled([
      jukebox.spotify.search('concurrent-a', 5),
      jukebox.spotify.search('concurrent-b', 5),
    ]);
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    jukebox.stop();
  });
});
