import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { createJukebox } from '../src/container.js';
import { attachRealtime } from '../src/realtime.js';
import { FakeMedia, setup, ytResult } from './helpers.js';

const SPOTIFY_ENV = {
  SPOTIFY_CLIENT_ID: 'cid',
  SPOTIFY_CLIENT_SECRET: 'secret',
  PUBLIC_URL: 'http://192.168.0.10:3000',
  VIDEO_MODE: 'cache',
};

const READ_ONLY_SCOPE = 'user-read-playback-state';
const ALL_SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
  'user-read-playback-state',
  'user-modify-playback-state',
].join(' ');

const spTrack = (id: string, name: string, duration_ms = 200_000, artist = 'Daft Punk') => ({
  id,
  uri: `spotify:track:${id}`,
  name,
  duration_ms,
  artists: [{ name: artist }],
  album: { name: 'Discovery', images: [{ url: `https://img.example/${id}.jpg`, width: 640 }] },
  type: 'track',
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

interface FakePlayback {
  is_playing: boolean;
  progress_ms: number;
  device?: {
    id: string;
    name: string;
    type: string;
    is_active: boolean;
    is_restricted: boolean;
    volume_percent: number | null;
  };
  item?: ReturnType<typeof spTrack> | null;
}

function fakeSpotifyFollowApi(
  options: { tokenScope?: string; playback?: FakePlayback | null; queue?: ReturnType<typeof spTrack>[] } = {},
) {
  const calls: { method: string; url: string; body?: string }[] = [];
  let playback: FakePlayback | null = options.playback ?? null;
  let queue: ReturnType<typeof spTrack>[] = options.queue ?? [];

  const fetchFn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ method, url, body: init.body as string | undefined });

    if (url.endsWith('/api/token')) {
      const params = new URLSearchParams(init.body as string);
      if (params.get('grant_type') === 'client_credentials') {
        return json({ access_token: 'app-token', expires_in: 3600 });
      }
      return json({
        access_token: 'user-token',
        refresh_token: 'refresh-token',
        expires_in: 3600,
        scope: options.tokenScope ?? ALL_SCOPES,
      });
    }
    if (url.endsWith('/v1/me/player/queue') && method === 'GET') {
      return json({ currently_playing: playback?.item ?? null, queue });
    }
    if (url.endsWith('/v1/me/player') && method === 'GET') {
      if (!playback) return new Response(null, { status: 204 });
      return json(playback);
    }
    if (url.endsWith('/v1/me/player/devices') && method === 'GET') {
      return json({ devices: playback?.device ? [playback.device] : [] });
    }
    if (url.includes('/v1/me/player')) {
      return new Response(null, { status: 204 });
    }
    return json({ error: { message: 'not found' } }, 404);
  });

  return {
    fetchFn: fetchFn as unknown as typeof fetch,
    calls,
    setPlayback(next: FakePlayback | null) {
      playback = next;
    },
    setQueue(next: ReturnType<typeof spTrack>[]) {
      queue = next;
    },
  };
}

async function connectSpotify(app: ReturnType<typeof createApp>) {
  const authRes = await request(app).get('/api/spotify/auth').expect(302);
  const state = new URL(authRes.headers.location).searchParams.get('state')!;
  await request(app).get('/api/spotify/callback').query({ code: 'oauth-code', state }).expect(302);
}

describe('Spotify Follow (passive companion mode)', () => {
  it('validates connection and user-read-playback-state scope before enabling follow mode', async () => {
    const fakeNoScope = fakeSpotifyFollowApi({ tokenScope: 'playlist-read-private' });
    const { config, jukebox } = setup(SPOTIFY_ENV, fakeNoScope.fetchFn);
    const app = createApp({ config, jukebox });

    // Not connected yet -> 409
    await request(app).post('/api/spotify/follow').expect(409);

    // Connected without user-read-playback-state -> 403 INSUFFICIENT_SCOPE
    await connectSpotify(app);
    const res = await request(app).post('/api/spotify/follow').expect(403);
    expect(res.body.code).toBe('INSUFFICIENT_SCOPE');
    expect(jukebox.playbackOutput).toEqual({ type: 'local' });

    jukebox.stop();
  });

  it('works with read-only scope, issues zero Spotify write commands, and pre-downloads current + next 3 (video + audio)', async () => {
    const tNow = spTrack('sp-now', 'Around The World');
    const tNext1 = spTrack('sp-n1', 'Aerodynamic');
    const tNext2 = spTrack('sp-n2', 'Digital Love');
    const tNext3 = spTrack('sp-n3', 'Harder Better Faster');
    const tNext4 = spTrack('sp-n4', 'Crescendolls');

    const fake = fakeSpotifyFollowApi({
      tokenScope: READ_ONLY_SCOPE,
      playback: {
        is_playing: true,
        progress_ms: 42_000,
        device: {
          id: 'phone-1',
          name: 'iPhone do Gabs',
          type: 'Smartphone',
          is_active: true,
          is_restricted: false,
          volume_percent: 80,
        },
        item: tNow,
      },
      // Includes duplicate of current and 4th item beyond lookahead window of 3
      queue: [tNow, tNext1, tNext2, tNext2, tNext3, tNext4],
    });

    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    jukebox.setSpotifyFollowPollIntervals(60_000, 60_000, 60_000);
    const app = createApp({ config, jukebox });
    await connectSpotify(app);

    // Status exposes playbackReadAuthorized even without write scope
    const statusRes = await request(app).get('/api/spotify/status').expect(200);
    expect(statusRes.body.playbackReadAuthorized).toBe(true);
    expect(statusRes.body.playbackAuthorized).toBe(false);

    const followRes = await request(app).post('/api/spotify/follow').expect(200);
    expect(followRes.body.playbackOutput).toEqual({
      type: 'spotify_follow',
      deviceName: 'iPhone do Gabs',
    });
    expect(followRes.body.spotifyFollow.active).toBe(true);
    expect(followRes.body.spotifyFollow.nowPlaying.track.title).toBe('Around The World');
    expect(followRes.body.spotifyFollow.nowPlaying.positionSec).toBeGreaterThanOrEqual(42);
    expect(followRes.body.spotifyFollow.nowPlaying.positionSec).toBeLessThan(45);
    expect(followRes.body.spotifyFollow.nowPlaying.paused).toBe(false);
    expect(followRes.body.spotifyFollow.upNext.map((t: { title: string }) => t.title)).toEqual([
      'Aerodynamic',
      'Digital Love',
      'Harder Better Faster',
    ]);

    // Wait for downloads (audio + video) of current + next 3 to complete
    await jukebox.downloads.idle();

    const stateRes = await request(app).get('/api/state').expect(200);
    const currentTrack = stateRes.body.spotifyFollow.nowPlaying.track;
    expect(currentTrack.status).toBe('ready');
    expect(currentTrack.filePath && fs.existsSync(currentTrack.filePath)).toBe(true);
    expect(currentTrack.videoPath && fs.existsSync(currentTrack.videoPath)).toBe(true);

    for (const nextTrack of stateRes.body.spotifyFollow.upNext) {
      expect(nextTrack.status).toBe('ready');
      expect(nextTrack.filePath && fs.existsSync(nextTrack.filePath)).toBe(true);
      expect(nextTrack.videoPath && fs.existsSync(nextTrack.videoPath)).toBe(true);
    }

    // 4th queue track must NOT have been upserted/downloaded (lookahead cap = 3)
    expect(jukebox.tracks.findBySource('spotify', 'sp-n4')).toBeNull();

    // Control endpoints must be blocked (409) in follow mode
    await request(app).post('/api/spotify/player/pause').expect(409);
    await request(app).post('/api/spotify/player/resume').expect(409);
    await request(app).post('/api/spotify/player/volume').send({ volume: 50 }).expect(409);
    await request(app).post('/api/player/skip').expect(409);

    // Switching back to local must NOT send pausePlayback to Spotify
    await request(app).post('/api/spotify/device').send({ deviceId: null }).expect(200);
    expect(jukebox.playbackOutput).toEqual({ type: 'local' });

    // Strictly zero PUT/POST calls to /v1/me/player*
    const playerWriteCalls = fake.calls.filter((c) => c.url.includes('/v1/me/player') && c.method !== 'GET');
    expect(playerWriteCalls).toEqual([]);

    jukebox.stop();
  });

  it('tracks device changes, song transitions, pause/idle, and preserves Jukebox queue + blocks Auto-DJ', async () => {
    const t1 = spTrack('sp-1', 'One More Time');
    const t2 = spTrack('sp-2', 'Something About Us');
    const fake = fakeSpotifyFollowApi({
      playback: {
        is_playing: true,
        progress_ms: 10_000,
        device: {
          id: 'echo-1',
          name: 'Echo da Sala',
          type: 'Speaker',
          is_active: true,
          is_restricted: false,
          volume_percent: 70,
        },
        item: t1,
      },
      queue: [t2],
    });

    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    jukebox.setSpotifyFollowPollIntervals(60_000, 60_000, 60_000);
    const app = createApp({ config, jukebox });
    await connectSpotify(app);

    // Populate a local Jukebox queue item and enable Auto-DJ
    jukebox.setAutoDjEnabled(true);
    jukebox.enqueue({
      result: ytResult('aaaaaaaaaaa', 'Local Track 1'),
      requesterId: 'u1',
      requesterName: 'Gabs',
      syncSpotify: false,
    });
    await jukebox.downloads.idle();
    jukebox.enqueue({
      result: ytResult('bbbbbbbbbbb', 'Local Track 2'),
      requesterId: 'u1',
      requesterName: 'Gabs',
      syncSpotify: false,
    });
    await jukebox.downloads.idle();
    const queueBefore = jukebox.queue.state();
    expect(queueBefore.nowPlaying?.item.track.title).toBe('Local Track 1');
    expect(queueBefore.queue).toHaveLength(1);

    // Activate follow mode: local queue stays untouched and Auto-DJ never fires
    await request(app).post('/api/spotify/follow').expect(200);
    await jukebox.downloads.idle();
    expect(jukebox.maybeEnqueueAutoDj()).toBeNull();
    expect(jukebox.queue.state().nowPlaying?.item.track.title).toBe('Local Track 1');
    expect(jukebox.queue.state().queue).toHaveLength(1);

    // User switches to another device (TV) and next track starts playing
    fake.setPlayback({
      is_playing: true,
      progress_ms: 5_000,
      device: {
        id: 'tv-sala',
        name: 'TV da Sala',
        type: 'TV',
        is_active: true,
        is_restricted: false,
        volume_percent: 50,
      },
      item: t2,
    });
    fake.setQueue([]);
    await jukebox.pollSpotifyFollow();
    await jukebox.downloads.idle();

    expect(jukebox.playbackOutput).toEqual({ type: 'spotify_follow', deviceName: 'TV da Sala' });
    expect(jukebox.spotifyFollowState.nowPlaying?.track.title).toBe('Something About Us');
    expect(jukebox.spotifyFollowState.nowPlaying?.track.videoPath).toBeTruthy();

    // Spotify stops (204 No Content) -> clean idle state, mode remains spotify_follow
    fake.setPlayback(null);
    await jukebox.pollSpotifyFollow();
    expect(jukebox.playbackOutput.type).toBe('spotify_follow');
    expect(jukebox.spotifyFollowState.active).toBe(true);
    expect(jukebox.spotifyFollowState.nowPlaying).toBeNull();
    expect(jukebox.spotifyFollowState.upNext).toEqual([]);

    // Queue still untouched!
    expect(jukebox.queue.state().nowPlaying?.item.track.title).toBe('Local Track 1');
    expect(jukebox.queue.state().queue).toHaveLength(1);

    jukebox.stop();
  });

  it('persists spotify_follow across restart and broadcasts realtime follow updates over WebSocket', async () => {
    const t1 = spTrack('sp-ws-1', 'Voyager');
    const t2 = spTrack('sp-ws-2', 'Veridis Quo');
    const fake = fakeSpotifyFollowApi({
      playback: {
        is_playing: true,
        progress_ms: 15_000,
        device: {
          id: 'pc-1',
          name: 'Notebook',
          type: 'Computer',
          is_active: true,
          is_restricted: false,
          volume_percent: 90,
        },
        item: t1,
      },
      queue: [t2],
    });

    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    jukebox.setSpotifyFollowPollIntervals(60_000, 60_000, 60_000);
    const app = createApp({ config, jukebox });
    await connectSpotify(app);
    await request(app).post('/api/spotify/follow').expect(200);
    await jukebox.downloads.idle();
    jukebox.stop();

    // Reboot server using the same SQLite DB & music dir
    const rebooted = createJukebox(config, {
      media: new FakeMedia(),
      fetchFn: fake.fetchFn,
      log: () => {},
      externalClassifierLookup: true,
    });
    rebooted.setSpotifyFollowPollIntervals(60_000, 60_000, 60_000);
    expect(rebooted.playbackOutput.type).toBe('spotify_follow');

    const server = http.createServer(createApp({ config, jukebox: rebooted }));
    const wss = attachRealtime(server, rebooted);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    const received: Record<string, unknown>[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    ws.on('message', (data) => {
      received.push(JSON.parse(String(data)) as Record<string, unknown>);
    });

    // Trigger startup sync -> polls Spotify passively and emits follow updates
    rebooted.syncStartupPlayback();
    await new Promise((r) => setTimeout(r, 150));

    // Same track advances -> emits lightweight spotify_follow_progress
    fake.setPlayback({
      is_playing: true,
      progress_ms: 20_000,
      device: {
        id: 'pc-1',
        name: 'Notebook',
        type: 'Computer',
        is_active: true,
        is_restricted: false,
        volume_percent: 90,
      },
      item: t1,
    });
    await rebooted.pollSpotifyFollow();
    await new Promise((r) => setTimeout(r, 80));

    expect(
      received.some((m) => m.type === 'state' && (m.playbackOutput as { type?: string })?.type === 'spotify_follow'),
    ).toBe(true);
    expect(
      received.some(
        (m) =>
          m.type === 'spotify_follow' &&
          (m.spotifyFollow as { nowPlaying?: { track?: { title?: string } } })?.nowPlaying?.track?.title === 'Voyager',
      ),
    ).toBe(true);
    expect(
      received.some((m) => m.type === 'spotify_follow_progress' && m.positionSec === 20 && m.paused === false),
    ).toBe(true);

    ws.close();
    wss.close();
    server.close();
    rebooted.stop();
  });

  it('blocks Smart Shuffle / queue promotion, avoids retrying failed lookahead tracks, projects elapsed time, and survives failed device switches', async () => {
    const tNow = spTrack('sp-reg-now', 'Face to Face');
    const tBad = spTrack('sp-reg-bad', 'Broken Song');
    const fake = fakeSpotifyFollowApi({
      playback: {
        is_playing: true,
        progress_ms: 30_000,
        device: {
          id: 'spk-1',
          name: 'Caixa Sala',
          type: 'Speaker',
          is_active: true,
          is_restricted: false,
          volume_percent: 60,
        },
        item: tNow,
      },
      queue: [tBad],
    });

    const { config, media, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    jukebox.setSpotifyFollowPollIntervals(60_000, 60_000, 0);
    const app = createApp({ config, jukebox });
    await connectSpotify(app);

    // Enable Smart Shuffle before entering follow mode
    jukebox.setSmartShuffleEnabled(true);
    await request(app).post('/api/spotify/follow').expect(200);
    await jukebox.downloads.idle();

    // Smart Shuffle and queue promotion must be blocked while in follow mode
    expect(await jukebox.maybeReplenishSmartShuffle()).toEqual([]);
    expect(jukebox.promoteActiveQueueDownloads()).toBe(0);

    // Mark the lookahead track as failed and poll again (queueRefreshMs = 0 forces queue refresh)
    const badTrack = jukebox.tracks.findBySource('spotify', 'sp-reg-bad')!;
    expect(badTrack).toBeTruthy();
    jukebox.tracks.update(badTrack.id, { status: 'error', filePath: null, error: 'unavailable' });
    const downloadsBefore = media.downloads.length;
    await jukebox.pollSpotifyFollow();
    await jukebox.downloads.idle();
    expect(media.downloads.length).toBe(downloadsBefore);
    expect(jukebox.tracks.get(badTrack.id)?.status).toBe('error');

    // Elapsed position projection advances smoothly while playing
    await new Promise((r) => setTimeout(r, 60));
    expect((jukebox.spotifyFollowState.nowPlaying?.positionSec ?? 0) > 30).toBe(true);

    // Failed attempt to switch to an offline Connect device must preserve spotify_follow
    await request(app).post('/api/spotify/device').send({ deviceId: 'missing-device' }).expect(404);
    expect(jukebox.playbackOutput.type).toBe('spotify_follow');
    // Subsequent follow poll still works cleanly
    fake.setPlayback({
      is_playing: true,
      progress_ms: 45_000,
      device: {
        id: 'spk-1',
        name: 'Caixa Sala',
        type: 'Speaker',
        is_active: true,
        is_restricted: false,
        volume_percent: 60,
      },
      item: tNow,
    });
    await jukebox.pollSpotifyFollow();
    expect((jukebox.spotifyFollowState.nowPlaying?.positionSec ?? 0) >= 45).toBe(true);

    jukebox.stop();
  });

  it('always boots into spotify_follow when Spotify is connected with read scope, regardless of saved local/spotify output, and falls back to local otherwise', async () => {
    const fake = fakeSpotifyFollowApi({
      tokenScope: READ_ONLY_SCOPE,
      playback: null,
    });
    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    // Disconnected at boot -> fallback to local
    expect(jukebox.playbackOutput).toEqual({ type: 'local' });

    const app = createApp({ config, jukebox });
    await connectSpotify(app);

    // Explicitly switch to local (persisted in SQLite) and stop
    await request(app).post('/api/spotify/device').send({ deviceId: null }).expect(200);
    expect(jukebox.playbackOutput).toEqual({ type: 'local' });
    jukebox.stop();

    // Reboot with Spotify connected + read scope -> must boot in spotify_follow without starting local queue/Auto-DJ
    const rebooted = createJukebox(config, {
      media: new FakeMedia(),
      fetchFn: fake.fetchFn,
      log: () => {},
    });
    expect(rebooted.playbackOutput).toEqual({ type: 'spotify_follow', deviceName: null });
    rebooted.setAutoDjEnabled(true);
    rebooted.syncStartupPlayback();
    expect(rebooted.queue.state().nowPlaying).toBeNull();
    expect(rebooted.queue.state().queue).toHaveLength(0);
    rebooted.stop();

    // Reboot without user-read-playback-state scope -> safe fallback to local
    const noScope = fakeSpotifyFollowApi({
      tokenScope: 'user-read-email',
      playback: null,
    });
    const { config: noScopeCfg, jukebox: noScopeJb } = setup(SPOTIFY_ENV, noScope.fetchFn);
    const noScopeApp = createApp({ config: noScopeCfg, jukebox: noScopeJb });
    await connectSpotify(noScopeApp);
    noScopeJb.stop();

    const rebootedNoScope = createJukebox(noScopeCfg, {
      media: new FakeMedia(),
      fetchFn: noScope.fetchFn,
      log: () => {},
    });
    expect(rebootedNoScope.playbackOutput).toEqual({ type: 'local' });
    rebootedNoScope.stop();
  });

  it('triggers auto-standby when idle/paused in spotify_follow and auto-wakes on playback with manual standby loop protection', async () => {
    const t1 = spTrack('sp-wake-1', 'Digital Love');
    const t2 = spTrack('sp-wake-2', 'Harder Better');
    const fake = fakeSpotifyFollowApi({
      tokenScope: READ_ONLY_SCOPE,
      playback: null,
    });

    const { config, jukebox } = setup(SPOTIFY_ENV, fake.fetchFn);
    jukebox.setSpotifyFollowPollIntervals(60_000, 60_000, 60_000);
    const app = createApp({ config, jukebox });
    await connectSpotify(app);

    vi.useFakeTimers();
    jukebox.updateKioskSettings({ autoStandbyMinutes: 1 });
    await jukebox.setSpotifyFollowMode();
    await jukebox.pollSpotifyFollow();
    expect(jukebox.standby).toBe(false);

    // 1) Idle (204) for autoStandbyMinutes -> enters auto_standby
    await vi.advanceTimersByTimeAsync(60_500);
    expect(jukebox.standby).toBe(true);

    // 2) Spotify starts playing while in auto_standby -> auto-wakes!
    fake.setPlayback({
      is_playing: true,
      progress_ms: 5_000,
      device: {
        id: 'spk-1',
        name: 'Sala',
        type: 'Speaker',
        is_active: true,
        is_restricted: false,
        volume_percent: 80,
      },
      item: t1,
    });
    await jukebox.pollSpotifyFollow();
    expect(jukebox.standby).toBe(false);

    // 3) Manual standby while t1 is ALREADY playing -> loop protection must NOT wake for continuous t1
    jukebox.setStandby(true, 'manual');
    expect(jukebox.standby).toBe(true);
    await jukebox.pollSpotifyFollow();
    expect(jukebox.standby).toBe(true);

    // 4) Track changes to t2 while in manual standby -> wakes up!
    fake.setPlayback({
      is_playing: true,
      progress_ms: 1_000,
      device: {
        id: 'spk-1',
        name: 'Sala',
        type: 'Speaker',
        is_active: true,
        is_restricted: false,
        volume_percent: 80,
      },
      item: t2,
    });
    await jukebox.pollSpotifyFollow();
    expect(jukebox.standby).toBe(false);

    // 5) Manual standby while t2 is playing, then pause, then resume -> wakes up on resume!
    jukebox.setStandby(true, 'manual');
    expect(jukebox.standby).toBe(true);
    fake.setPlayback({
      is_playing: false,
      progress_ms: 10_000,
      device: {
        id: 'spk-1',
        name: 'Sala',
        type: 'Speaker',
        is_active: true,
        is_restricted: false,
        volume_percent: 80,
      },
      item: t2,
    });
    await jukebox.pollSpotifyFollow();
    expect(jukebox.standby).toBe(true);

    fake.setPlayback({
      is_playing: true,
      progress_ms: 11_000,
      device: {
        id: 'spk-1',
        name: 'Sala',
        type: 'Speaker',
        is_active: true,
        is_restricted: false,
        volume_percent: 80,
      },
      item: t2,
    });
    await jukebox.pollSpotifyFollow();
    expect(jukebox.standby).toBe(false);

    vi.useRealTimers();
    jukebox.stop();
  });
});
