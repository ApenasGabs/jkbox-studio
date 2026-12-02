import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createJukebox } from '../src/container.js';
import {
  groupAndRankSearchResults,
  isSpotifyResultRelevant,
  normalizeSearchGroupKey,
} from '../src/lib/trackMatch.js';
import type { FetchFn } from '../src/services/spotify.js';
import type { SearchResult } from '../src/types.js';
import { FakeMedia, tempConfig } from './helpers.js';

const SPOTIFY_ENV = {
  SPOTIFY_CLIENT_ID: 'cid',
  SPOTIFY_CLIENT_SECRET: 'secret',
  PUBLIC_URL: 'http://192.168.0.10:3000',
};

function spApiTrack(id: string, name: string, artist: string, durationMs = 279_000, album = 'Album') {
  return {
    id,
    uri: `spotify:track:${id}`,
    name,
    duration_ms: durationMs,
    artists: [{ name: artist }],
    album: { name: album, images: [{ url: `https://img/${id}.jpg`, width: 640 }] },
    type: 'track',
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

class CustomMedia extends FakeMedia {
  constructor(private readonly byQuery: (q: string) => SearchResult[]) {
    super();
  }
  override async search(query: string, limit = 10): Promise<SearchResult[]> {
    this.searches.push(query);
    return this.byQuery(query).slice(0, limit);
  }
}

describe('unified search grouping, relevance & ranking (#95)', () => {
  it('filters irrelevant Spotify tracks and accepts typos/accents/artist matches', () => {
    const evidencias: SearchResult = {
      source: 'spotify',
      sourceId: 'sp1',
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
    };
    const boateAzul: SearchResult = {
      source: 'spotify',
      sourceId: 'sp2',
      title: 'Boate Azul',
      artist: 'Bruno & Marrone',
    };
    const mad: SearchResult = {
      source: 'spotify',
      sourceId: 'sp3',
      title: 'M.A.D.',
      artist: 'Hadouken!',
    };

    expect(isSpotifyResultRelevant(evidencias, 'evidencias')).toBe(true);
    expect(isSpotifyResultRelevant(evidencias, 'evidncias')).toBe(true);
    expect(isSpotifyResultRelevant(evidencias, 'chitaozinho evidencias')).toBe(true);
    expect(isSpotifyResultRelevant(boateAzul, 'evidencias')).toBe(false);
    expect(isSpotifyResultRelevant(boateAzul, 'asdkjhqwe')).toBe(false);
    expect(isSpotifyResultRelevant(evidencias, 'asdkjhqwe')).toBe(false);
    expect(isSpotifyResultRelevant(mad, 'mad')).toBe(true);
  });

  it('normalizes swapped "Title - Artist", "&" vs "e", and separates karaoke/cover from canonical songs', () => {
    const sp: SearchResult = {
      source: 'spotify',
      sourceId: 'sp1',
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      spotifyUri: 'spotify:track:sp1',
      durationSec: 279,
    };
    const ytSwapped: SearchResult = {
      source: 'youtube',
      sourceId: 'ytLetter111',
      title: 'Evidências - Chitãozinho e Xororó (Letra)',
      artist: 'Letras Sertanejas',
      durationSec: 280,
    };
    const ytKaraoke: SearchResult = {
      source: 'youtube',
      sourceId: 'ytKaraoke11',
      title: 'Evidências - Chitãozinho & Xororó (Karaokê)',
      artist: 'Karaoke Brasil',
      durationSec: 279,
    };
    const ytCover: SearchResult = {
      source: 'youtube',
      sourceId: 'ytCover1111',
      title: 'Evidências (Cover Acústico)',
      artist: 'João Cantor',
      durationSec: 220,
    };

    expect(normalizeSearchGroupKey(sp)).toBe('chitaozinho xororo::evidencias::');
    expect(normalizeSearchGroupKey(ytKaraoke)).toContain('::karaoke');
    expect(normalizeSearchGroupKey(ytCover)).toContain('::cover');

    const grouped = groupAndRankSearchResults([ytSwapped, ytKaraoke, ytCover, sp], 'evidencias');
    expect(grouped[0]).toMatchObject({
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      availableSources: ['spotify', 'youtube'],
    });
    expect(grouped).toHaveLength(3);
  });

  it('ranks Acervo > exact title/artist > official and demotes lyrics, cover, karaoke, 1h and compilations', () => {
    const query = 'evidencias';
    const inputs: SearchResult[] = [
      { source: 'youtube', sourceId: 'yt1h0000001', title: 'As Melhores Evidências 1 Hora', artist: 'Mix Sertanejo', durationSec: 3600 },
      { source: 'youtube', sourceId: 'ytComp00001', title: 'Evidências Compilação Sucessos', artist: 'Sertanejo Hits', durationSec: 1800 },
      { source: 'youtube', sourceId: 'ytKaraoke01', title: 'Evidências Karaokê', artist: 'Karaoke Channel', durationSec: 279 },
      { source: 'youtube', sourceId: 'ytCover0001', title: 'Evidências (Cover)', artist: 'Maria Silva', durationSec: 210 },
      { source: 'youtube', sourceId: 'ytLetra0001', title: 'Evidências (Letra)', artist: 'Fã Clube', durationSec: 280 },
      { source: 'youtube', sourceId: 'ytOff000001', title: 'Chitãozinho & Xororó - Evidências (Clipe Oficial)', artist: 'Chitãozinho & Xororó - Topic', durationSec: 279 },
      { source: 'local', sourceId: '/music/evid.mp3', title: 'Evidências', artist: 'Chitãozinho & Xororó', trackId: 'loc-1', cached: true, durationSec: 279 },
    ];

    const ranked = groupAndRankSearchResults(inputs, query);
    expect(ranked[0]).toMatchObject({
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      cached: true,
      availableSources: ['local', 'youtube'],
    });
    // Lyrics, cover, karaoke, 1h and compilation are all demoted below the canonical song; 1h/compilations sit at the bottom.
    const bottomTwo = new Set(ranked.slice(-2).map((r) => r.sourceId));
    expect(bottomTwo).toEqual(new Set(['yt1h0000001', 'ytComp00001']));
    const karaokeIdx = ranked.findIndex((r) => r.sourceId === 'ytKaraoke01');
    const coverIdx = ranked.findIndex((r) => r.sourceId === 'ytCover0001');
    const letraIdx = ranked.findIndex((r) => r.sourceId === 'ytLetra0001');
    expect(letraIdx).toBeGreaterThan(0);
    expect(coverIdx).toBeGreaterThan(letraIdx);
    expect(karaokeIdx).toBeGreaterThan(coverIdx);

    // When the user explicitly searches for karaoke, karaoke rises to the top!
    const karaokeRanked = groupAndRankSearchResults(inputs, 'evidencias karaoke');
    expect(karaokeRanked[0]?.sourceId).toBe('ytKaraoke01');
  });

  it('groups "evidencias" end-to-end via /api/search, deduplicates Spotify/YouTube, filters gibberish, and picks best source per output', async () => {
    const fetchFn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      if (url.endsWith('/api/token')) {
        return json({ access_token: 'app-token', expires_in: 3600 });
      }
      if (url.includes('/v1/search')) {
        const q = new URL(url).searchParams.get('q') ?? '';
        if (q.toLowerCase().includes('asdkjhqwe')) {
          return json({
            tracks: {
              items: Array.from({ length: 9 }, (_, i) => spApiTrack(`rand${i}`, `Random Track ${i}`, `Random Artist ${i}`)),
            },
          });
        }
        if (q.toLowerCase().includes('inefavel')) {
          return json({
            tracks: {
              items: [
                spApiTrack('inef1', 'INEFÁVEL', 'Artista X'),
                spApiTrack('inef2', 'INEFÁVEL', 'Artista X'),
              ],
            },
          });
        }
        return json({
          tracks: {
            items: [
              spApiTrack('spEvid1', 'Evidências', 'Chitãozinho & Xororó', 279_000, 'Cowboy do Asfalto'),
              spApiTrack('spEvid2', 'Evidências', 'Chitãozinho & Xororó', 280_000, 'Grandes Sucessos'),
              spApiTrack('spBoate1', 'Boate Azul', 'Bruno & Marrone', 210_000),
              spApiTrack('spPense1', 'Pense em Mim', 'Leandro & Leonardo', 200_000),
              spApiTrack('spInef1', 'INEFÁVEL', 'Artista X', 190_000),
              spApiTrack('spInef2', 'INEFÁVEL', 'Artista X', 190_000),
            ],
          },
        });
      }
      if (url.includes('/v1/me/player/devices')) {
        return json({
          devices: [{ id: 'spk-1', name: 'Sala', type: 'Speaker', is_active: true, is_restricted: false, volume_percent: 50 }],
        });
      }
      if (url.endsWith('/v1/me/player') && method === 'PUT') {
        return new Response(null, { status: 204 });
      }
      return json({ error: { message: 'not found' } }, 404);
    });

    const media = new CustomMedia((q) => {
      if (q.toLowerCase().includes('asdkjhqwe')) return [];
      return [
        { source: 'youtube', sourceId: 'ytLetra1111', title: 'Evidências - Chitãozinho e Xororó (Letra)', artist: 'LetrasBR', durationSec: 280 },
        { source: 'youtube', sourceId: 'ytLive7m111', title: 'Chitãozinho & Xororó - Evidências (Ao Vivo)', artist: 'Fã Sertanejo', durationSec: 435 },
        { source: 'youtube', sourceId: 'ytOffEvid11', title: 'Chitãozinho & Xororó - Evidências [Clipe Oficial]', artist: 'Chitãozinho & Xororó - Topic', durationSec: 279 },
        { source: 'youtube', sourceId: 'ytKaraoke11', title: 'Evidências - Chitãozinho & Xororó (Karaokê)', artist: 'Karaoke Brasil', durationSec: 279 },
      ];
    });

    const config = tempConfig(SPOTIFY_ENV);
    const jukebox = createJukebox(config, {
      media,
      fetchFn: fetchFn as unknown as FetchFn,
      log: () => {},
      externalClassifierLookup: false,
    });
    // Authorize Spotify playback so we can also test Spotify Connect output switching.
    jukebox.settings?.set('spotify_tokens', {
      accessToken: 'user-tok',
      refreshToken: 'ref-tok',
      expiresAt: Date.now() + 3600_000,
      scope: 'user-read-playback-state user-modify-playback-state',
    });
    const app = createApp({ config, jukebox });

    // 1. "evidencias" on local output -> 1st card is canonical Evidências with Spotify + YouTube badges,
    //    official YouTube video selected, no duplicates, and unrelated Spotify tracks filtered out.
    const localRes = await request(app).get('/api/search').query({ q: 'evidencias' }).expect(200);
    expect(localRes.body.results).toHaveLength(2); // Evidências + Karaokê
    expect(localRes.body.results[0]).toMatchObject({
      source: 'youtube',
      sourceId: 'ytOffEvid11',
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      spotifyUri: 'spotify:track:spEvid1',
      availableSources: ['spotify', 'youtube'],
      playable: true,
    });
    expect(localRes.body.results[1].title).toContain('Karaokê');

    // 2. Gibberish query returns empty results.
    const gibberishRes = await request(app).get('/api/search').query({ q: 'asdkjhqwe' }).expect(200);
    expect(gibberishRes.body.results).toEqual([]);

    // 3. Source filter "spotify" deduplicates INEFÁVEL 2x -> 1 card and filters gibberish.
    const spOnly = await request(app).get('/api/search').query({ q: 'inefavel', source: 'spotify' }).expect(200);
    expect(spOnly.body.results).toHaveLength(1);
    expect(spOnly.body.results[0]).toMatchObject({
      source: 'spotify',
      title: 'INEFÁVEL',
      availableSources: ['spotify'],
    });

    const spGibberish = await request(app).get('/api/search').query({ q: 'asdkjhqwe', source: 'spotify' }).expect(200);
    expect(spGibberish.body.results).toEqual([]);

    // 4. Switch output to Spotify Connect -> 1st card selects Spotify sourceId while keeping both badges.
    await jukebox.setPlaybackOutput('spk-1');
    const spOutputRes = await request(app).get('/api/search').query({ q: 'evidencias' }).expect(200);
    expect(spOutputRes.body.results[0]).toMatchObject({
      source: 'spotify',
      sourceId: 'spEvid1',
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      availableSources: ['spotify', 'youtube'],
      playable: true,
    });

    // 5. Cached track in Acervo gains 'local' badge alongside Spotify + YouTube and wins ranking.
    const audioFile = path.join(config.musicDir, 'evidencias.m4a');
    fs.writeFileSync(audioFile, Buffer.alloc(128, 1));
    const cachedTrack = jukebox.tracks.upsertFromResult({
      source: 'youtube',
      sourceId: 'ytOffEvid11',
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      durationSec: 279,
    });
    jukebox.tracks.update(cachedTrack.id, { status: 'ready', progress: 1, filePath: audioFile });

    const withAcervo = await request(app).get('/api/search').query({ q: 'evidencias' }).expect(200);
    expect(withAcervo.body.results[0]).toMatchObject({
      source: 'spotify',
      sourceId: 'spEvid1',
      trackId: cachedTrack.id,
      cached: true,
      availableSources: ['local', 'spotify', 'youtube'],
    });

    jukebox.stop();
  });
});
