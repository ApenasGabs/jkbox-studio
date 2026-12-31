import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app.js';
import { createJukebox } from '../src/container.js';
import { orderQueue, pickNextPlayableWithBoost } from '../src/lib/fairQueue.js';
import {
  MAX_PENDING_UNVOTED_SMART_SHUFFLE,
  SMART_SHUFFLE_REQUESTER_ID,
  SMART_SHUFFLE_REQUESTER_NAME,
  computeSmartShuffleNeeded,
  isAdoptedSmartShuffleItem,
  isSmartShuffleItem,
  resolveSessionGospelScope,
  shouldPurgeOnDisable,
} from '../src/lib/smartShuffle.js';
import { attachRealtime } from '../src/realtime.js';
import type { FetchFn } from '../src/services/spotify.js';
import { FakeMedia, tempConfig } from './helpers.js';

let server: http.Server | null = null;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function seedLocalTrack(
  jukebox: ReturnType<typeof createJukebox>,
  dir: string,
  meta: { title: string; artist: string; genre?: string | null; subgenre?: string | null },
) {
  const filePath = path.join(dir, `${meta.title.replace(/\W+/g, '_')}_${Math.random().toString(36).slice(2, 7)}.mp3`);
  fs.writeFileSync(filePath, Buffer.alloc(256, 3));
  return jukebox.tracks.insertLocal(filePath, meta);
}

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

describe('smartShuffle pure helpers & fairQueue interleaving', () => {
  it('computes balanced recommendation targets capped at MAX_PENDING_UNVOTED_SMART_SHUFFLE', () => {
    expect(
      computeSmartShuffleNeeded({
        enabled: false,
        nowPlaying: { requesterId: 'guest-1' },
        queue: [
          { requesterId: 'guest-1', votes: 0 },
          { requesterId: 'guest-2', votes: 0 },
        ],
      }),
    ).toBe(0);

    // Completely idle session does not inject Smart Shuffle out of thin air
    expect(
      computeSmartShuffleNeeded({
        enabled: true,
        nowPlaying: null,
        queue: [],
      }),
    ).toBe(0);

    // Only unvoted smart-shuffle items without nowPlaying does not trigger more
    expect(
      computeSmartShuffleNeeded({
        enabled: true,
        nowPlaying: null,
        queue: [{ requesterId: SMART_SHUFFLE_REQUESTER_ID, votes: 0 }],
      }),
    ).toBe(0);

    // Trailing unvoted smart-shuffle item in nowPlaying with empty human queue must NOT self-feed infinitely
    expect(
      computeSmartShuffleNeeded({
        enabled: true,
        nowPlaying: { requesterId: SMART_SHUFFLE_REQUESTER_ID, votes: 0 },
        queue: [],
      }),
    ).toBe(0);

    // Adopted (voted) smart-shuffle item in nowPlaying still counts as an active party anchor
    expect(
      computeSmartShuffleNeeded({
        enabled: true,
        nowPlaying: { requesterId: SMART_SHUFFLE_REQUESTER_ID, votes: 2 },
        queue: [],
      }),
    ).toBe(1);

    // Active playback with empty queue keeps 1 suggestion ready in the needle
    expect(
      computeSmartShuffleNeeded({
        enabled: true,
        nowPlaying: { requesterId: 'guest-1' },
        queue: [],
      }),
    ).toBe(1);

    // 2 human songs -> 1 suggestion; 4+ human songs -> 2 suggestions (hard ceiling)
    expect(
      computeSmartShuffleNeeded({
        enabled: true,
        nowPlaying: { requesterId: 'guest-1' },
        queue: [
          { requesterId: 'guest-1', votes: 0 },
          { requesterId: 'guest-2', votes: 0 },
        ],
      }),
    ).toBe(1);

    expect(
      computeSmartShuffleNeeded({
        enabled: true,
        nowPlaying: { requesterId: 'guest-1' },
        queue: Array.from({ length: 8 }, (_, idx) => ({ requesterId: `guest-${idx}`, votes: 0 })),
      }),
    ).toBe(MAX_PENDING_UNVOTED_SMART_SHUFFLE);

    // Adopted suggestion (votes > 0) frees up an unvoted slot
    expect(
      computeSmartShuffleNeeded({
        enabled: true,
        nowPlaying: { requesterId: 'guest-1' },
        queue: [
          { requesterId: 'guest-1', votes: 0 },
          { requesterId: 'guest-2', votes: 0 },
          { requesterId: SMART_SHUFFLE_REQUESTER_ID, votes: 1 },
        ],
      }),
    ).toBe(1);
  });

  it('identifies smart-shuffle items, purge candidates, and Gospel session scope accurately', () => {
    expect(isSmartShuffleItem({ requesterId: SMART_SHUFFLE_REQUESTER_ID })).toBe(true);
    expect(isSmartShuffleItem({ requesterId: 'guest-1' })).toBe(false);

    expect(shouldPurgeOnDisable({ requesterId: SMART_SHUFFLE_REQUESTER_ID, votes: 0 })).toBe(true);
    expect(shouldPurgeOnDisable({ requesterId: SMART_SHUFFLE_REQUESTER_ID, votes: 2 })).toBe(false);
    expect(shouldPurgeOnDisable({ requesterId: 'guest-1', votes: 0 })).toBe(false);

    expect(isAdoptedSmartShuffleItem({ requesterId: SMART_SHUFFLE_REQUESTER_ID, votes: 1 })).toBe(true);
    expect(isAdoptedSmartShuffleItem({ requesterId: SMART_SHUFFLE_REQUESTER_ID, votes: 0 })).toBe(false);

    expect(resolveSessionGospelScope([{ genre: null }, { genre: 'Gospel' }])).toBe(true);
    expect(resolveSessionGospelScope([{ genre: 'Samba & Pagode' }, { genre: 'MPB' }])).toBe(false);
    expect(resolveSessionGospelScope([])).toBe(false);
  });

  it('interleaves unvoted smart-shuffle items every ~2 regular songs without jumping ahead of first requests or voted songs', () => {
    const mk = (id: number, requesterId: string, addedAt = id, votes = 0) => ({
      id,
      requesterId,
      addedAt,
      votes,
    });

    // Pre-buffered S1 (addedAt=1) must NOT jump ahead of Guest 1's first song (addedAt=10)
    expect(orderQueue([mk(1, SMART_SHUFFLE_REQUESTER_ID, 1), mk(2, 'guest-1', 10)]).map((i) => i.id)).toEqual([2, 1]);

    // 4 guest songs + 2 AI suggestions -> [G1, G2, S1, G3, G4, S2]
    const mixed = orderQueue([
      mk(1, 'guest-1', 10),
      mk(2, 'guest-2', 20),
      mk(3, 'guest-3', 30),
      mk(4, 'guest-4', 40),
      mk(5, SMART_SHUFFLE_REQUESTER_ID, 15),
      mk(6, SMART_SHUFFLE_REQUESTER_ID, 25),
    ]);
    expect(mixed.map((i) => i.id)).toEqual([1, 2, 5, 3, 4, 6]);

    // Never jumps ahead of voted items (votes > 0)
    const withVotes = orderQueue([
      mk(1, 'guest-1', 10, 3),
      mk(2, 'guest-2', 20, 2),
      mk(3, 'guest-3', 30, 1),
      mk(4, 'guest-4', 40, 0),
      mk(5, SMART_SHUFFLE_REQUESTER_ID, 5, 0),
    ]);
    expect(withVotes.map((i) => i.id)).toEqual([1, 2, 3, 5, 4]);

    // Adopted smart-shuffle item (votes > 0) stays in regular round-robin + participates in Vote Boost (55% at 2 votes)
    const adopted = orderQueue([
      mk(1, 'guest-1', 10, 0),
      mk(2, SMART_SHUFFLE_REQUESTER_ID, 20, 2),
    ]);
    expect(adopted.map((i) => i.id)).toEqual([1, 2]);
    expect(pickNextPlayableWithBoost(adopted, () => 0.25)?.id).toBe(2);

    // Advances to #1 once 2 consecutive non-smart songs have already started/played
    const afterTwoHumanSongs = orderQueue(
      [mk(3, 'guest-3', 30, 0), mk(5, SMART_SHUFFLE_REQUESTER_ID, 15, 0)],
      { nonSmartStreak: 2 },
    );
    expect(afterTwoHumanSongs.map((i) => i.id)).toEqual([5, 3]);
  });
});

describe('Smart Shuffle API, Discovery integration, Gospel isolation & WebSocket', () => {
  it('enforces requireHost (403) on PUT /api/smart-shuffle, validates payload, and persists setting', async () => {
    const config = tempConfig({ HOST_PIN: '4321' });
    const media = new FakeMedia();
    const jukebox = createJukebox(config, { media, log: () => {}, externalClassifierLookup: false });
    const app = createApp({ config, jukebox });

    const initialCfg = await request(app).get('/api/config').expect(200);
    expect(initialCfg.body.smartShuffle).toEqual({ enabled: false });
    expect(initialCfg.body.smartShuffleEnabled).toBe(false);

    await request(app).get('/api/smart-shuffle').expect(200, { enabled: false });

    // Guests without PIN are rejected with 403
    await request(app).put('/api/smart-shuffle').send({ enabled: true }).expect(403);
    await request(app).put('/api/smart-shuffle').set('x-host-pin', '0000').send({ enabled: true }).expect(403);

    // Invalid payload rejected with 400
    await request(app)
      .put('/api/smart-shuffle')
      .set('x-host-pin', '4321')
      .send({ enabled: 'yes' })
      .expect(400);

    // Host enables Smart Shuffle and setting persists across Jukebox re-instantiation
    await request(app)
      .put('/api/smart-shuffle')
      .set('x-host-pin', '4321')
      .send({ enabled: true })
      .expect(200, { enabled: true, removed: 0 });

    await request(app).get('/api/smart-shuffle').expect(200, { enabled: true });

    const reloaded = createJukebox(config, { media, log: () => {}, externalClassifierLookup: false });
    expect(reloaded.smartShuffleEnabled).toBe(true);
    jukebox.stop();
    reloaded.stop();
  });

  it('injects recommendations in low priority, interleaves them, adopts voted tracks, and purges unvoted ones on disable', async () => {
    const config = tempConfig({ DOWNLOAD_CONCURRENCY: '1' });
    const media = new FakeMedia();
    const fetchFn: FetchFn = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://api.deezer.com')) {
        const parsed = new URL(url);
        if (parsed.pathname === '/search/artist') {
          return json({ data: [{ id: 10, name: 'Exaltasamba' }] });
        }
        if (parsed.pathname === '/artist/10/related') {
          return json({
            data: [
              { id: 11, name: 'Raça Negra' },
              { id: 12, name: 'Sorriso Maroto' },
            ],
          });
        }
        if (parsed.pathname === '/artist/10/top') {
          return json({ data: [] });
        }
        if (parsed.pathname === '/artist/11/top') {
          return json({
            data: [
              {
                id: 9101,
                title: 'Cheia de Manias',
                duration: 210,
                artist: { id: 11, name: 'Raça Negra' },
                album: { title: 'Raça Negra', cover_medium: 'https://cdn.example/rn.jpg' },
              },
            ],
          });
        }
        if (parsed.pathname === '/artist/12/top') {
          return json({
            data: [
              {
                id: 9102,
                title: 'Futuro Prometido',
                duration: 205,
                artist: { id: 12, name: 'Sorriso Maroto' },
                album: { title: 'Sorriso', cover_medium: 'https://cdn.example/sm.jpg' },
              },
            ],
          });
        }
        return json({ data: [] });
      }
      return json({}, 404);
    };

    const jukebox = createJukebox(config, {
      media,
      fetchFn,
      log: () => {},
      externalClassifierLookup: false,
    });
    const app = createApp({ config, jukebox });

    const seed = seedLocalTrack(jukebox, config.musicDir, {
      title: 'Tá Vendo Aquela Lua',
      artist: 'Exaltasamba',
      genre: 'Samba & Pagode',
      subgenre: 'Pagode 90',
    });
    const g1 = seedLocalTrack(jukebox, config.musicDir, {
      title: 'Livre Pra Voar',
      artist: 'Exaltasamba',
      genre: 'Samba & Pagode',
    });
    const g2 = seedLocalTrack(jukebox, config.musicDir, {
      title: 'Telegrama',
      artist: 'Exaltasamba',
      genre: 'Samba & Pagode',
    });
    const g3 = seedLocalTrack(jukebox, config.musicDir, {
      title: 'Me Apaixonei Pela Pessoa Errada',
      artist: 'Exaltasamba',
      genre: 'Samba & Pagode',
    });
    const g4 = seedLocalTrack(jukebox, config.musicDir, {
      title: 'Jogo de Sedução',
      artist: 'Exaltasamba',
      genre: 'Samba & Pagode',
    });

    // Start playing `seed` and queue 4 guest songs so Smart Shuffle needs 2 suggestions
    jukebox.queue.enqueue(seed.id, 'guest-0', 'Host');
    jukebox.queue.enqueue(g1.id, 'guest-1', 'Ana');
    jukebox.queue.enqueue(g2.id, 'guest-2', 'Bruno');
    jukebox.queue.enqueue(g3.id, 'guest-3', 'Carla');
    jukebox.queue.enqueue(g4.id, 'guest-4', 'Diego');

    // Hold downloads to verify Smart Shuffle uses low priority (guest requests preempt)
    media.hold();
    await request(app).put('/api/smart-shuffle').send({ enabled: true }).expect(200);
    await jukebox.smartShuffleIdle();

    const stateAfterEnable = jukebox.queue.state();
    const smartEntries = stateAfterEnable.queue.filter((q) => q.requesterId === SMART_SHUFFLE_REQUESTER_ID);
    expect(smartEntries).toHaveLength(2);
    expect(smartEntries[0].requesterName).toBe(SMART_SHUFFLE_REQUESTER_NAME);

    // Interleaving check: seed is playing (nonSmartStreak = 1), so g1 -> S1 -> g2 -> g3 -> S2 -> g4
    expect(stateAfterEnable.queue.map((q) => q.requesterId)).toEqual([
      'guest-1',
      SMART_SHUFFLE_REQUESTER_ID,
      'guest-2',
      'guest-3',
      SMART_SHUFFLE_REQUESTER_ID,
      'guest-4',
    ]);

    // Guest high-priority song queued while downloads are held must run before the 2nd low-priority suggestion
    await request(app)
      .post('/api/queue')
      .send({
        result: { source: 'youtube', sourceId: 'vipguest001', title: 'Pedido Urgente', artist: 'Péricles' },
        clientId: 'guest-vip',
        name: 'VIP',
      })
      .expect(201);

    media.release();
    await jukebox.downloads.idle();
    await jukebox.smartShuffleIdle();

    const vipDownloadIdx = media.downloads.indexOf('vipguest001');
    expect(vipDownloadIdx).toBe(1); // runs right after the 1st active slot, before the 2nd low-priority suggestion

    // Guest votes on the 1st Smart Shuffle track ("adotada pela galera")
    const adoptedEntry = smartEntries[0];
    await request(app)
      .post(`/api/queue/${adoptedEntry.id}/vote`)
      .send({ clientId: 'guest-2' })
      .expect(200, { voted: true });
    await jukebox.smartShuffleIdle();
    await jukebox.downloads.idle();

    // Turning Smart Shuffle OFF immediately removes unvoted AI tracks while preserving adopted + human tracks
    const disableRes = await request(app).put('/api/smart-shuffle').send({ enabled: false }).expect(200);
    expect(disableRes.body.enabled).toBe(false);
    expect(disableRes.body.removed).toBeGreaterThanOrEqual(1);

    const stateAfterDisable = jukebox.queue.state();
    const remainingIds = stateAfterDisable.queue.map((q) => q.id);
    expect(remainingIds).toContain(adoptedEntry.id);
    expect(
      stateAfterDisable.queue.filter((q) => q.requesterId === SMART_SHUFFLE_REQUESTER_ID && q.votes === 0),
    ).toHaveLength(0);
    expect(stateAfterDisable.queue.filter((q) => q.requesterId.startsWith('guest-')).length).toBe(5);

    jukebox.stop();
  });

  it('strictly isolates Gospel in both directions (including offline local-library fallback)', async () => {
    const config = tempConfig();
    const media = new FakeMedia();
    media.search = async () => [];
    const fetchFn: FetchFn = async () => json({ data: [] }, 503);

    // 1. Secular session must NEVER pick Gospel tracks from local fallback
    const secularJb = createJukebox(config, {
      media,
      fetchFn,
      log: () => {},
      externalClassifierLookup: false,
    });
    const pagodePlaying = seedLocalTrack(secularJb, config.musicDir, {
      title: 'Deixa Acontecer',
      artist: 'Grupo Revelação',
      genre: 'Samba & Pagode',
    });
    const mpbCandidate = seedLocalTrack(secularJb, config.musicDir, {
      title: 'Anunciação',
      artist: 'Alceu Valença',
      genre: 'MPB',
    });
    seedLocalTrack(secularJb, config.musicDir, {
      title: 'Lugar Secreto',
      artist: 'Gabriela Rocha',
      genre: 'Gospel',
      subgenre: 'Louvor & Adoração',
    });

    secularJb.queue.enqueue(pagodePlaying.id, 'guest-1', 'João');
    secularJb.setSmartShuffleEnabled(true);
    await secularJb.smartShuffleIdle();

    const secularQueued = secularJb.queue.state().queue;
    expect(secularQueued).toHaveLength(1);
    expect(secularQueued[0].trackId).toBe(mpbCandidate.id);
    expect(secularQueued[0].track.genre).not.toBe('Gospel');
    secularJb.stop();

    // 2. Gospel session must ONLY pick Gospel tracks and never leak secular tracks
    const gospelConfig = tempConfig();
    const gospelJb = createJukebox(gospelConfig, {
      media,
      fetchFn,
      log: () => {},
      externalClassifierLookup: false,
    });
    const gospelPlaying = seedLocalTrack(gospelJb, gospelConfig.musicDir, {
      title: 'Ressuscita-me',
      artist: 'Aline Barros',
      genre: 'Gospel',
      subgenre: 'Louvor & Adoração',
    });
    const gospelCandidate = seedLocalTrack(gospelJb, gospelConfig.musicDir, {
      title: 'Ninguém Explica Deus',
      artist: 'Preto no Branco',
      genre: 'Gospel',
      subgenre: 'Louvor & Adoração',
    });
    seedLocalTrack(gospelJb, gospelConfig.musicDir, {
      title: 'Show das Poderosas',
      artist: 'Anitta',
      genre: 'Funk',
    });
    seedLocalTrack(gospelJb, gospelConfig.musicDir, {
      title: 'Faixa Sem Categoria',
      artist: 'Desconhecido',
      genre: null,
    });

    gospelJb.queue.enqueue(gospelPlaying.id, 'guest-1', 'Maria');
    gospelJb.setSmartShuffleEnabled(true);
    await gospelJb.smartShuffleIdle();

    const gospelQueued = gospelJb.queue.state().queue;
    expect(gospelQueued).toHaveLength(1);
    expect(gospelQueued[0].trackId).toBe(gospelCandidate.id);
    expect(gospelQueued[0].track.genre).toBe('Gospel');
    gospelJb.stop();
  });

  it('broadcasts smart_shuffle state over WebSocket on handshake and live toggles and cancels in-flight replenish on disable', async () => {
    const config = tempConfig();
    const media = new FakeMedia();
    let releaseSuggest: (() => void) | null = null;
    const suggestGate = new Promise<void>((r) => {
      releaseSuggest = r;
    });

    const fetchFn: FetchFn = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://api.deezer.com')) {
        await suggestGate;
        return json({
          data: [
            {
              id: 7771,
              title: 'Faixa Atrasada',
              duration: 180,
              artist: { id: 99, name: 'Legião Urbana' },
              album: { title: 'Dois', cover_medium: 'https://cdn.example/lu.jpg' },
            },
          ],
        });
      }
      return json({}, 404);
    };

    const jukebox = createJukebox(config, {
      media,
      fetchFn,
      log: () => {},
      externalClassifierLookup: false,
    });
    const app = createApp({ config, jukebox });
    server = http.createServer(app);
    const wss = attachRealtime(server, jukebox);
    await new Promise<void>((r) => server!.listen(0, r));
    const wsUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;

    const rockSeed = seedLocalTrack(jukebox, config.musicDir, {
      title: 'Tempo Perdido',
      artist: 'Legião Urbana',
      genre: 'Rock',
      subgenre: 'Rock Nacional',
    });
    jukebox.queue.enqueue(rockSeed.id, 'guest-1', 'Lucas');

    const kiosk = new WebSocket(wsUrl);
    const phone = new WebSocket(wsUrl);
    const [initialSmart] = await Promise.all([
      nextWsMessage(kiosk, (m) => m.type === 'smart_shuffle'),
      nextWsMessage(phone, (m) => m.type === 'smart_shuffle'),
    ]);
    expect(initialSmart).toEqual({ type: 'smart_shuffle', smartShuffle: { enabled: false } });

    const phoneTurnedOn = nextWsMessage(
      phone,
      (m) => m.type === 'smart_shuffle' && m.smartShuffle.enabled === true,
    );
    await request(app).put('/api/smart-shuffle').send({ enabled: true }).expect(200);
    expect(await phoneTurnedOn).toEqual({ type: 'smart_shuffle', smartShuffle: { enabled: true } });

    // Disable BEFORE in-flight Deezer request finishes: must not enqueue zombie suggestion afterwards
    const kioskTurnedOff = nextWsMessage(
      kiosk,
      (m) => m.type === 'smart_shuffle' && m.smartShuffle.enabled === false,
    );
    await request(app).put('/api/smart-shuffle').send({ enabled: false }).expect(200);
    expect(await kioskTurnedOff).toEqual({ type: 'smart_shuffle', smartShuffle: { enabled: false } });

    releaseSuggest!();
    await jukebox.smartShuffleIdle();
    expect(jukebox.queue.state().queue).toHaveLength(0);

    kiosk.close();
    phone.close();
    wss.close();
    jukebox.stop();
  });

  it('purges stale unvoted Smart Shuffle items and updates discovery seeds when the party vibe shifts', async () => {
    const config = tempConfig();
    const media = new FakeMedia();
    media.search = async () => [];
    const queriedArtists: string[] = [];

    const fetchFn: FetchFn = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://api.deezer.com/search/artist')) {
        const q = new URL(url).searchParams.get('q') ?? '';
        queriedArtists.push(q);
        if (/legiao|legi[aã]o/i.test(q)) {
          return json({ data: [{ id: 10, name: 'Legião Urbana' }] });
        }
        if (/exalta/i.test(q)) {
          return json({ data: [{ id: 20, name: 'Exaltasamba' }] });
        }
      }
      if (url.startsWith('https://api.deezer.com/artist/10/top')) {
        return json({
          data: [
            {
              id: 101,
              title: 'Eduardo e Mônica',
              duration: 270,
              artist: { id: 10, name: 'Legião Urbana' },
              album: { title: 'Dois', cover_medium: 'https://cdn.example/lu1.jpg' },
            },
            {
              id: 102,
              title: 'Pais e Filhos',
              duration: 300,
              artist: { id: 10, name: 'Legião Urbana' },
              album: { title: 'As Quatro Estações', cover_medium: 'https://cdn.example/lu2.jpg' },
            },
          ],
        });
      }
      if (url.startsWith('https://api.deezer.com/artist/20/top')) {
        return json({
          data: [
            {
              id: 201,
              title: 'Tá Vendo Aquela Lua',
              duration: 210,
              artist: { id: 20, name: 'Exaltasamba' },
              album: { title: '25 Anos', cover_medium: 'https://cdn.example/ex1.jpg' },
            },
          ],
        });
      }
      return json({ data: [] });
    };

    const jukebox = createJukebox(config, {
      media,
      fetchFn,
      log: () => {},
      externalClassifierLookup: false,
    });

    const rockSeed = seedLocalTrack(jukebox, config.musicDir, {
      title: 'Tempo Perdido',
      artist: 'Legião Urbana',
      genre: 'Rock',
      subgenre: 'Rock Nacional',
    });
    const rockExtra = seedLocalTrack(jukebox, config.musicDir, {
      title: 'Que País É Este',
      artist: 'Legião Urbana',
      genre: 'Rock',
      subgenre: 'Rock Nacional',
    });
    const pagodeSeed = seedLocalTrack(jukebox, config.musicDir, {
      title: 'Deixa Acontecer',
      artist: 'Grupo Revelação',
      genre: 'Samba & Pagode',
      subgenre: 'Pagode',
    });
    const pagodeExtra = seedLocalTrack(jukebox, config.musicDir, {
      title: 'Gamei',
      artist: 'Exaltasamba',
      genre: 'Samba & Pagode',
      subgenre: 'Pagode 90',
    });

    // Enable Smart Shuffle while Rock is playing -> injects unvoted Rock suggestion(s)
    jukebox.queue.enqueue(rockSeed.id, 'guest-1', 'Lucas');
    jukebox.queue.enqueue(rockExtra.id, 'guest-1', 'Lucas');
    jukebox.setSmartShuffleEnabled(true);
    await jukebox.smartShuffleIdle();

    const initialQueue = jukebox.queue.state().queue;
    const initialSmart = initialQueue.filter((q) => q.requesterId === SMART_SHUFFLE_REQUESTER_ID);
    expect(initialSmart.length).toBeGreaterThan(0);
    expect(initialSmart.some((q) => q.track.artist === 'Legião Urbana')).toBe(true);
    // Ensure the mock track is classified as Rock to simulate stale Rock item when party shifts to Pagode
    for (const s of initialSmart) {
      if (!s.track.genre) {
        jukebox.tracks.update(s.trackId, { genre: 'Rock', subgenre: 'Rock Nacional' });
      }
    }

    // Finish Rock tracks and shift the party vibe to Pagode
    queriedArtists.length = 0;
    jukebox.queue.enqueue(pagodeSeed.id, 'guest-2', 'Maria');
    // Skip rockSeed -> rockExtra, then skip rockExtra -> pagodeSeed is nowPlaying
    jukebox.queue.skip();
    jukebox.queue.skip();
    await jukebox.smartShuffleIdle();

    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(pagodeSeed.id);
    const afterShiftQueue = jukebox.queue.state().queue;
    // Unvoted old Rock suggestions must be gone, replaced by Samba & Pagode
    expect(
      afterShiftQueue.some((q) => q.requesterId === SMART_SHUFFLE_REQUESTER_ID && q.track.artist === 'Legião Urbana'),
    ).toBe(false);
    expect(
      afterShiftQueue.some(
        (q) =>
          q.requesterId === SMART_SHUFFLE_REQUESTER_ID &&
          (q.trackId === pagodeExtra.id || q.track.artist === 'Exaltasamba'),
      ),
    ).toBe(true);
    // Discovery must not re-query Legião Urbana after shifting to Pagode
    expect(queriedArtists.some((a) => /legiao|legi[aã]o/i.test(a))).toBe(false);

    // Host-pinned Smart Shuffle item must be preserved even if the vibe shifts again
    const pagodeSmart = afterShiftQueue.find((q) => q.requesterId === SMART_SHUFFLE_REQUESTER_ID)!;
    jukebox.queue.playNext(pagodeSmart.id);
    const rockBack = seedLocalTrack(jukebox, config.musicDir, {
      title: 'Será',
      artist: 'Legião Urbana',
      genre: 'Rock',
      subgenre: 'Rock Nacional',
    });
    jukebox.queue.enqueue(rockBack.id, 'guest-3', 'Pedro');
    await jukebox.smartShuffleIdle();
    expect(jukebox.queue.state().queue.some((q) => q.id === pagodeSmart.id)).toBe(true);

    jukebox.stop();
  });
});
