import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { createJukebox } from '../src/container.js';
import { openDb } from '../src/db.js';
import { pickAutoDjTrack } from '../src/lib/autoDj.js';
import { DEFAULT_EXPLICIT_FILTER, detectExplicitTitleMarker } from '../src/lib/explicit.js';
import { normalizeYoutubeMetadata } from '../src/lib/metadata.js';
import { attachRealtime } from '../src/realtime.js';
import { ClassifierService } from '../src/services/classifier.js';
import { spotifyTrackToResult } from '../src/services/spotify.js';
import { TrackRepository } from '../src/services/tracks.js';
import { entryToResult } from '../src/services/ytdlp.js';
import { FakeMedia, tempConfig } from './helpers.js';

let activeServer: http.Server | null = null;
afterEach(() =>
  new Promise<void>((resolve) => {
    if (!activeServer) return resolve();
    activeServer.closeAllConnections?.();
    activeServer.close(() => {
      activeServer = null;
      resolve();
    });
  }),
);

function nextWsMessage(ws: WebSocket, predicate: (msg: any) => boolean): Promise<any> {
  return new Promise((resolve) => {
    const onMessage = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(String(raw));
      if (predicate(msg)) {
        ws.off('message', onMessage);
        resolve(msg);
      }
    };
    ws.on('message', onMessage);
  });
}

describe('explicit content filter & detection (#208)', () => {
  it('migrates database to v11 with explicit columns and index', () => {
    const db = openDb(':memory:');
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(version.user_version).toBeGreaterThanOrEqual(11);

    const cols = db.prepare('PRAGMA table_info(tracks)').all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    expect(names.has('explicit')).toBe(true);
    expect(names.has('explicit_manual')).toBe(true);
    expect(names.has('explicit_source')).toBe(true);

    const idx = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_tracks_explicit'")
      .get() as { name: string } | undefined;
    expect(idx?.name).toBe('idx_tracks_explicit');
    db.close();
  });

  it('extracts explicit/clean markers from raw YouTube titles before noise stripping and maps age_limit/spotify', () => {
    expect(detectExplicitTitleMarker('MC Kevin - Cavalo de Troia (Explicit)')).toBe(true);
    expect(detectExplicitTitleMarker('Artist - Track [18+]')).toBe(true);
    expect(detectExplicitTitleMarker('MC Pipokinha - Proibidão')).toBe(true);
    expect(detectExplicitTitleMarker('Artist - Track (Clean)')).toBe(false);
    expect(detectExplicitTitleMarker('Artist - Track (Radio Edit)')).toBe(false);
    expect(detectExplicitTitleMarker('Artist - Track (Versão Limpa)')).toBe(false);
    expect(detectExplicitTitleMarker('Artist - Normal Song')).toBeUndefined();

    const normExp = normalizeYoutubeMetadata({ title: 'MC Kevin - Cavalo de Troia (Explicit) [Official Video]' });
    expect(normExp.title).toBe('Cavalo de Troia');
    expect(normExp.artist).toBe('MC Kevin');
    expect(normExp.explicit).toBe(true);

    const ytAge = entryToResult({ id: 'abcdefghijk', title: 'Track Name', artist: 'Artist', age_limit: 18 });
    expect(ytAge.explicit).toBe(true);

    const spRes = spotifyTrackToResult({
      id: 'sp123',
      uri: 'spotify:track:sp123',
      name: 'Track',
      artists: [{ name: 'Artist' }],
      explicit: true,
    });
    expect(spRes.explicit).toBe(true);
  });

  it('detects explicit content via Spotify -> Deezer -> iTunes cascade, respects manual lock, and never infers from genre', async () => {
    const db = openDb(':memory:');
    const tracks = new TrackRepository(db);

    const funkTrack = tracks.insertLocal('/music/funk.mp3', {
      title: 'Baile Pesado',
      artist: 'MC Desconhecido',
      genre: 'Funk',
      subgenre: 'Funk Proibidão',
    });
    const deezerTrack = tracks.insertLocal('/music/deezer.mp3', {
      title: 'Explicit Hit',
      artist: 'Deezer Artist',
    });
    const itunesCleanedTrack = tracks.insertLocal('/music/itunes.mp3', {
      title: 'Clean Hit',
      artist: 'iTunes Artist',
    });
    const manualTrack = tracks.insertLocal('/music/manual.mp3', {
      title: 'Manual Song',
      artist: 'Deezer Artist',
      explicit: false,
      explicitManual: true,
      explicitSource: 'manual',
    });

    const fetchFn = (async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.deezer.com/search')) {
        if (url.includes('Deezer+Artist')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 1,
                  title: 'Explicit Hit',
                  explicit_lyrics: true,
                  artist: { name: 'Deezer Artist' },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.startsWith('https://itunes.apple.com/search')) {
        if (url.includes('iTunes+Artist')) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  artistName: 'iTunes Artist',
                  trackName: 'Clean Hit',
                  trackExplicitness: 'cleaned',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const classifier = new ClassifierService(db, tracks, undefined, fetchFn, () => {}, true);
    const summary = await classifier.detectExplicitLibrary();

    expect(summary.processed).toBe(3);
    expect(summary.skippedManual).toBe(1);
    expect(summary.markedExplicit).toBe(1);
    expect(summary.markedClean).toBe(1);
    expect(summary.unknown).toBe(1);
    expect(summary.bySource).toEqual({ deezer: 1, itunes: 1, unknown: 1 });

    // Genre "Funk Proibidão" must NOT be inferred as explicit without external verdict
    const updatedFunk = tracks.get(funkTrack.id)!;
    expect(updatedFunk.explicit).toBe(false);
    expect(updatedFunk.explicitSource).toBe('unknown');

    const updatedDeezer = tracks.get(deezerTrack.id)!;
    expect(updatedDeezer.explicit).toBe(true);
    expect(updatedDeezer.explicitSource).toBe('deezer');

    const updatedItunes = tracks.get(itunesCleanedTrack.id)!;
    expect(updatedItunes.explicit).toBe(false);
    expect(updatedItunes.explicitSource).toBe('itunes');

    // Manual track must never be overwritten even with force: true
    const forcedRes = await classifier.detectExplicitForTrack(tracks.get(manualTrack.id)!, { force: true });
    expect(forcedRes.skippedManual).toBe(true);
    expect(tracks.get(manualTrack.id)!.explicit).toBe(false);
    expect(tracks.get(manualTrack.id)!.explicitSource).toBe('manual');

    db.close();
  });

  it('excludes explicit tracks in pickAutoDjTrack across all modes when excludeExplicit is true', () => {
    const pool = [
      { id: 'exp-1', genre: 'Funk', subgenre: 'Mandelão', explicit: true },
      { id: 'clean-1', genre: 'Funk', subgenre: 'Melody', explicit: false },
    ];

    expect(pickAutoDjTrack(pool, [], { mode: 'random', excludeExplicit: true })?.id).toBe('clean-1');
    expect(pickAutoDjTrack(pool, [], { mode: 'category', category: 'Funk', excludeExplicit: true })?.id).toBe('clean-1');
    expect(pickAutoDjTrack(pool, [], { mode: 'playlist', playlistTrackIds: ['exp-1', 'clean-1'], excludeExplicit: true })?.id).toBe('clean-1');
    expect(pickAutoDjTrack(pool, [], { mode: 'vibe', lastTrack: pool[0], excludeExplicit: true })?.id).toBe('clean-1');
    expect(pickAutoDjTrack([pool[0]], [], { mode: 'random', excludeExplicit: true })).toBeNull();
  });

  it('enforces guest 422, host 409/force, playlist skip, clear-explicit, mark-explicit, and WebSocket sync', async () => {
    const media = new FakeMedia();
    media.hold();
    const cfg = tempConfig({ HOST_PIN: '1234' });
    const jukebox = createJukebox(cfg, { media, externalClassifierLookup: false });
    const app = createApp({ config: cfg, jukebox });

    activeServer = http.createServer(app);
    const wss = attachRealtime(activeServer, jukebox);
    await new Promise<void>((r) => activeServer!.listen(0, r));
    const wsUrl = `ws://127.0.0.1:${(activeServer.address() as AddressInfo).port}/ws`;
    const ws = new WebSocket(wsUrl);
    const initMsg = await nextWsMessage(ws, (m) => m.type === 'state');
    expect(initMsg.explicitFilter).toEqual(DEFAULT_EXPLICIT_FILTER);

    const cfgRes = await request(app).get('/api/config').expect(200);
    expect(cfgRes.body.explicitFilter).toEqual(DEFAULT_EXPLICIT_FILTER);

    // Seed an explicit and a clean track in DB with real files on disk so they are playable
    const expPath = path.join(cfg.musicDir, 'exp.mp3');
    const cleanPath = path.join(cfg.musicDir, 'clean.mp3');
    fs.mkdirSync(cfg.musicDir, { recursive: true });
    fs.writeFileSync(expPath, 'fake-audio');
    fs.writeFileSync(cleanPath, 'fake-audio');

    const expTrack = jukebox.tracks.insertLocal(expPath, {
      title: 'Explicit Track',
      artist: 'Artist A',
      explicit: true,
      explicitSource: 'spotify',
    });
    const cleanTrack = jukebox.tracks.insertLocal(cleanPath, {
      title: 'Clean Track',
      artist: 'Artist B',
      explicit: false,
      explicitSource: 'spotify',
    });

    // Enable blockExplicit and observe WebSocket broadcast
    const filterWsPromise = nextWsMessage(ws, (m) => m.type === 'explicit_filter');
    const patchRes = await request(app)
      .patch('/api/content-filter')
      .set('x-host-pin', '1234')
      .send({ blockExplicit: true, hideExplicitWhenBlocked: true })
      .expect(200);
    expect(patchRes.body.explicitFilter).toEqual({
      blockExplicit: true,
      hideExplicitWhenBlocked: true,
      autoRemoveQueuedOnBlock: false,
    });
    expect((await filterWsPromise).explicitFilter.blockExplicit).toBe(true);

    // Guest blocked with 422
    const guestBlocked = await request(app)
      .post('/api/queue')
      .send({ result: jukebox.trackToResult(expTrack), clientId: 'guest-1', name: 'Guest' })
      .expect(422);
    expect(guestBlocked.body.code).toBe('explicit_blocked');

    // Host without force gets 409 confirm prompt
    const hostConfirm = await request(app)
      .post('/api/queue')
      .set('x-host-pin', '1234')
      .send({ result: jukebox.trackToResult(expTrack), clientId: 'host-1', name: 'Host' })
      .expect(409);
    expect(hostConfirm.body.code).toBe('explicit_blocked_host_confirm');
    expect(hostConfirm.body.explicit).toBe(true);

    // Host with force: true overrides block
    await request(app)
      .post('/api/queue')
      .set('x-host-pin', '1234')
      .send({ result: jukebox.trackToResult(expTrack), clientId: 'host-1', name: 'Host', force: true })
      .expect(201);

    // Playlist enqueue skips explicit tracks
    const playlist = jukebox.playlists!.create({ name: 'Party Mix' });
    jukebox.playlists!.addTrack(playlist.id, expTrack.id);
    jukebox.playlists!.addTrack(playlist.id, cleanTrack.id);
    const plEnq = await request(app)
      .post(`/api/playlists/${playlist.id}/enqueue`)
      .send({ clientId: 'guest-2', name: 'Guest 2' })
      .expect(200);
    expect(plEnq.body.enqueued).toBe(1);
    expect(plEnq.body.skippedExplicit).toBe(1);

    // Mark cleanTrack as explicit + skip/remove from queue
    const markRes = await request(app)
      .post(`/api/tracks/${cleanTrack.id}/mark-explicit`)
      .set('x-host-pin', '1234')
      .send({ explicit: true, removeFromQueue: true, skipIfPlaying: true })
      .expect(200);
    expect(markRes.body.track.explicit).toBe(true);
    expect(markRes.body.track.explicitManual).toBe(true);
    expect(markRes.body.track.explicitSource).toBe('manual');
    expect(markRes.body.removedFromQueue).toBe(1);

    // Clear explicit from queue (including currently playing expTrack)
    const clearRes = await request(app)
      .post('/api/queue/clear-explicit')
      .set('x-host-pin', '1234')
      .send({ skipCurrent: true })
      .expect(200);
    expect(clearRes.body.skippedCurrent).toBe(true);

    // Stats endpoint
    const statsRes = await request(app).get('/api/library/explicit-stats').expect(200);
    expect(statsRes.body.total).toBe(2);
    expect(statsRes.body.explicit).toBe(2);
    expect(statsRes.body.manual).toBe(1);

    ws.close();
    wss.close();
    jukebox.stop();
  });
});
