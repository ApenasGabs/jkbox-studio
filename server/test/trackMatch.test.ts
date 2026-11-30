import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import {
  cleanTrackForSpotifySearch,
  computeTitleSimilarity,
  findSpotifyMatch,
  isSpotifyDurationCompatible,
  scoreSpotifyCandidate,
  type SpotifySearchProvider,
} from '../src/lib/trackMatch.js';
import type { SearchResult } from '../src/types.js';
import { setup, ytResult } from './helpers.js';

function spResult(
  id: string,
  title: string,
  artist: string,
  durationSec = 200,
): SearchResult {
  return {
    source: 'spotify',
    sourceId: id,
    title,
    artist,
    album: 'Album',
    durationSec,
    thumbnail: 'https://img/cover.jpg',
    spotifyUri: `spotify:track:${id}`,
  };
}

const SPOTIFY_ENV = {
  SPOTIFY_CLIENT_ID: 'cid',
  SPOTIFY_CLIENT_SECRET: 'secret',
  PUBLIC_URL: 'http://192.168.0.10:3000',
};

describe('trackMatch — cleanTrackForSpotifySearch & findSpotifyMatch (#93)', () => {
  it('cleans bracketed noise, strips "Artist - " prefix, removes prod./feat./Official Video, and extracts real artist when channel is a label', () => {
    const hadouken = cleanTrackForSpotifySearch(
      'Hadouken! - M.A.D. [Official Music Video]',
      'NettwerkMusic',
    );
    expect(hadouken.title).toBe('M.A.D.');
    expect(hadouken.artist).toBe('Hadouken!');
    expect(hadouken.extractedArtistFromTitle).toBe(true);
    expect(hadouken.artistCandidates).toEqual(['Hadouken!']);

    const bbnoImma = cleanTrackForSpotifySearch(
      'bbno$ - imma prod. lentra (Official Music Video)',
      'bbno$',
    );
    expect(bbnoImma.title).toBe('imma');
    expect(bbnoImma.artist).toBe('bbno$');
    expect(bbnoImma.extractedArtistFromTitle).toBe(false);

    const bbnoMoves = cleanTrackForSpotifySearch('bbno$ - moves', 'bbno$');
    expect(bbnoMoves.title).toBe('moves');
    expect(bbnoMoves.artist).toBe('bbno$');

    const hadoukenHq = cleanTrackForSpotifySearch('Hadouken - M.A.D. HQ', 'RandomUploader99');
    expect(hadoukenHq.title).toBe('M.A.D.');
    expect(hadoukenHq.artist).toBe('Hadouken');

    const evidencias = cleanTrackForSpotifySearch(
      'Chitãozinho & Xororó - Evidências (1991) [Clipe Oficial]',
      'Chitãozinho & Xororó - Topic',
    );
    expect(evidencias.title).toBe('Evidências');
    expect(evidencias.artist).toBe('Chitãozinho & Xororó');
    expect(evidencias.artistCandidates).toContain('Chitãozinho & Xororó');

    const withFeat = cleanTrackForSpotifySearch(
      'Artista Principal - Música Nova ft. Convidado Especial (Official Audio)',
      '',
    );
    expect(withFeat.title).toBe('Música Nova');
    expect(withFeat.artistCandidates).toEqual(['Artista Principal', 'Convidado Especial']);
  });

  it('validates duration tolerance (±10s for standard tracks, ±15% when > 6min)', () => {
    // Standard 200s track -> ±10s
    expect(isSpotifyDurationCompatible(200, 200)).toBe(true);
    expect(isSpotifyDurationCompatible(210, 200)).toBe(true);
    expect(isSpotifyDurationCompatible(190, 200)).toBe(true);
    expect(isSpotifyDurationCompatible(211, 200)).toBe(false);
    expect(isSpotifyDurationCompatible(189, 200)).toBe(false);

    // Long track (> 360s, e.g. 500s -> ±15% = ±75s)
    expect(isSpotifyDurationCompatible(565, 500)).toBe(true);
    expect(isSpotifyDurationCompatible(430, 500)).toBe(true);
    expect(isSpotifyDurationCompatible(580, 500)).toBe(false);

    // Unknown duration does not reject
    expect(isSpotifyDurationCompatible(null, 200)).toBe(true);
    expect(isSpotifyDurationCompatible(200, null)).toBe(true);
  });

  it('matches "Hadouken! - M.A.D. [Official Music Video]" (NettwerkMusic) to "M.A.D / Hadouken!" and rejects "Fire In the Booth – Nines" and "Hadouken – Rick Prado"', async () => {
    const queries: string[] = [];
    const fakeProvider: SpotifySearchProvider = {
      search: vi.fn(async (q: string) => {
        queries.push(q);
        return [
          spResult('0ZM4bI6LyFlzcJN6poXGr5', 'Fire In the Booth, Pt. 1', 'Nines', 213),
          spResult('rickPrado1', 'Hadouken', 'Rick Prado', 210),
          spResult('madHadouken1', 'M.A.D.', 'Hadouken!', 207),
        ];
      }),
    };

    const matched = await findSpotifyMatch(
      {
        title: 'Hadouken! - M.A.D. [Official Music Video]',
        artist: 'NettwerkMusic',
        durationSec: 213,
      },
      fakeProvider,
    );

    expect(queries[0]).toBe('track:"M.A.D." artist:"Hadouken!"');
    expect(matched).not.toBeNull();
    expect(matched?.spotifyUri).toBe('spotify:track:madHadouken1');
    expect(matched?.title).toBe('M.A.D.');
    expect(matched?.artist).toBe('Hadouken!');

    // Also test "Hadouken - M.A.D. HQ" when Spotify only returns "Hadouken – Rick Prado" -> must return null!
    const onlyRickPrado: SpotifySearchProvider = {
      search: vi.fn(async () => [
        spResult('rickPrado1', 'Hadouken', 'Rick Prado', 208),
        spResult('0ZM4bI6LyFlzcJN6poXGr5', 'Fire In the Booth', 'Nines', 208),
      ]),
    };
    const rejectedHq = await findSpotifyMatch(
      { title: 'Hadouken - M.A.D. HQ', artist: 'SomeChannel', durationSec: 208 },
      onlyRickPrado,
    );
    expect(rejectedHq).toBeNull();

    // When Spotify returns M.A.D without dots ("M.A.D" or "MAD") by "Hadouken!", it matches cleanly
    const madNoDotProvider: SpotifySearchProvider = {
      search: vi.fn(async () => [
        spResult('rickPrado1', 'Hadouken', 'Rick Prado', 208),
        spResult('madNoDot', 'M.A.D', 'Hadouken!', 206),
      ]),
    };
    const matchedHq = await findSpotifyMatch(
      { title: 'Hadouken - M.A.D. HQ', artist: '', durationSec: 208 },
      madNoDotProvider,
    );
    expect(matchedHq?.spotifyUri).toBe('spotify:track:madNoDot');
  });

  it('handles bbno$ "imma prod. lentra" and "moves": rejects wrong songs ("boom", "come to brazil") and accepts only the real track or null', async () => {
    // 1. When Spotify returns wrong bbno$ songs ("boom", "come to brazil"), findSpotifyMatch returns null
    const wrongBbnoProvider: SpotifySearchProvider = {
      search: vi.fn(async () => [
        spResult('boomId', 'boom', 'bbno$', 165),
        spResult('brazilId', 'come to brazil', 'bbno$', 158),
        spResult('edamameId', 'edamame (feat. Rich Brian)', 'bbno$, Rich Brian', 134),
      ]),
    };

    expect(
      await findSpotifyMatch(
        {
          title: 'bbno$ - imma prod. lentra (Official Music Video)',
          artist: 'bbno$',
          durationSec: 165,
        },
        wrongBbnoProvider,
      ),
    ).toBeNull();

    expect(
      await findSpotifyMatch(
        {
          title: 'bbno$ - moves',
          artist: 'bbno$',
          durationSec: 158,
        },
        wrongBbnoProvider,
      ),
    ).toBeNull();

    // 2. When Spotify returns the real "imma" / "moves" among noise, it picks the exact match
    const rightBbnoProvider: SpotifySearchProvider = {
      search: vi.fn(async (q: string) => {
        if (q.toLowerCase().includes('imma')) {
          return [
            spResult('boomId', 'boom', 'bbno$', 165),
            spResult('immaId', 'imma', 'bbno$, lentra', 162),
          ];
        }
        return [
          spResult('brazilId', 'come to brazil', 'bbno$', 158),
          spResult('movesId', 'moves', 'bbno$', 155),
        ];
      }),
    };

    const immaMatch = await findSpotifyMatch(
      {
        title: 'bbno$ - imma prod. lentra (Official Music Video)',
        artist: 'bbno$',
        durationSec: 165,
      },
      rightBbnoProvider,
    );
    expect(immaMatch?.spotifyUri).toBe('spotify:track:immaId');

    const movesMatch = await findSpotifyMatch(
      {
        title: 'bbno$ - moves',
        artist: 'bbno$',
        durationSec: 158,
      },
      rightBbnoProvider,
    );
    expect(movesMatch?.spotifyUri).toBe('spotify:track:movesId');
  });

  it('rejects type beats and instrumentals so they never match commercial tracks by other artists', async () => {
    const typeBeatProvider: SpotifySearchProvider = {
      search: vi.fn(async () => [
        spResult('drake1', 'Gods Plan', 'Drake', 198),
        spResult('matue1', 'Máquina do Tempo', 'Matuê', 195),
        spResult('travis1', 'FE!N', 'Travis Scott', 192),
      ]),
    };

    expect(
      await findSpotifyMatch(
        {
          title: '[FREE] Matuê x Travis Scott Type Beat - "Máquina do Tempo"',
          artist: 'ProdByBeatmaker',
          durationSec: 195,
        },
        typeBeatProvider,
      ),
    ).toBeNull();

    // Even if the uploader put "Matuê" as artist in a type beat, special version marker "type beat" rejects non-type-beat Spotify song
    expect(
      await findSpotifyMatch(
        {
          title: 'Matuê - Máquina do Tempo (Type Beat)',
          artist: 'Matuê',
          durationSec: 195,
        },
        typeBeatProvider,
      ),
    ).toBeNull();
  });

  it('matches "Evidências (1991)" to "Evidências" by Chitãozinho & Xororó', async () => {
    const evidenciasProvider: SpotifySearchProvider = {
      search: vi.fn(async () => [
        spResult('otherEv', 'Evidências', 'Outro Cantor', 278),
        spResult('chitaozinhoEv', 'Evidências', 'Chitãozinho & Xororó', 279),
      ]),
    };

    const match1 = await findSpotifyMatch(
      {
        title: 'Evidências (1991)',
        artist: 'Chitãozinho & Xororó',
        durationSec: 279,
      },
      evidenciasProvider,
    );
    expect(match1?.spotifyUri).toBe('spotify:track:chitaozinhoEv');
    expect(match1?.artist).toBe('Chitãozinho & Xororó');

    const match2 = await findSpotifyMatch(
      {
        title: 'Chitãozinho & Xororó - Evidências (1991)',
        artist: '',
        durationSec: 275,
      },
      evidenciasProvider,
    );
    expect(match2?.spotifyUri).toBe('spotify:track:chitaozinhoEv');

    expect(computeTitleSimilarity('Evidências', 'Evidências - Remastered')).toBeGreaterThanOrEqual(0.65);
    expect(scoreSpotifyCandidate(
      { title: 'Evidências (1991)', artist: 'Chitãozinho & Xororó', durationSec: 279 },
      spResult('wrongDur', 'Evidências', 'Chitãozinho & Xororó', 150),
    )).toBeNull();
  });
});

describe('Jukebox — validated Spotify matching, playlist sync & boot backfill (#93)', () => {
  it('revalidates and fixes poisoned YouTube spotifyUri (e.g. Hadouken -> Nines) on boot backfill idempotently, and never pollutes shared playlist with unmatched tracks', async () => {
    const apiCalls: string[] = [];
    const addedToPlaylist: string[] = [];

    const fetchFn: typeof fetch = async (input, init = {}) => {
      const url = String(input);
      const method = (init.method ?? 'GET').toUpperCase();
      apiCalls.push(`${method} ${url}`);

      if (url.endsWith('/api/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'user-tok',
            refresh_token: 'ref-tok',
            expires_in: 3600,
            scope: 'playlist-read-private playlist-modify-private playlist-modify-public user-read-playback-state user-modify-playback-state',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/v1/tracks?ids=')) {
        return new Response(
          JSON.stringify({
            tracks: [
              {
                id: '0ZM4bI6LyFlzcJN6poXGr5',
                uri: 'spotify:track:0ZM4bI6LyFlzcJN6poXGr5',
                name: 'Fire In the Booth, Pt. 1',
                duration_ms: 213_000,
                artists: [{ name: 'Nines' }],
                album: { name: 'Fire In the Booth', images: [] },
                type: 'track',
              },
              {
                id: 'validEvidencias1234567',
                uri: 'spotify:track:validEvidencias1234567',
                name: 'Evidências',
                duration_ms: 279_000,
                artists: [{ name: 'Chitãozinho & Xororó' }],
                album: { name: 'Cowboy do Asfalto', images: [] },
                type: 'track',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('/v1/search')) {
        const q = new URL(url).searchParams.get('q') ?? '';
        if (q.includes('M.A.D') && q.includes('Hadouken')) {
          return new Response(
            JSON.stringify({
              tracks: {
                items: [
                  {
                    id: '0ZM4bI6LyFlzcJN6poXGr5',
                    uri: 'spotify:track:0ZM4bI6LyFlzcJN6poXGr5',
                    name: 'Fire In the Booth, Pt. 1',
                    duration_ms: 213_000,
                    artists: [{ name: 'Nines' }],
                    album: { name: 'Fire In the Booth', images: [] },
                    type: 'track',
                  },
                  {
                    id: 'realMadHadoukenId12345',
                    uri: 'spotify:track:realMadHadoukenId12345',
                    name: 'M.A.D.',
                    duration_ms: 207_000,
                    artists: [{ name: 'Hadouken!' }],
                    album: { name: 'For The Masses', images: [] },
                    type: 'track',
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        // Unrelated garbage search results (simulating Spotify always returning something)
        return new Response(
          JSON.stringify({
            tracks: {
              items: [
                {
                  id: '0ZM4bI6LyFlzcJN6poXGr5',
                  uri: 'spotify:track:0ZM4bI6LyFlzcJN6poXGr5',
                  name: 'Fire In the Booth, Pt. 1',
                  duration_ms: 213_000,
                  artists: [{ name: 'Nines' }],
                  album: { name: 'Fire In the Booth', images: [] },
                  type: 'track',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith('/v1/me/playlists') && method === 'POST') {
        return new Response(JSON.stringify({ id: 'pl-shared' }), { status: 201, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/v1/playlists/pl-shared/items') && method === 'POST') {
        const body = JSON.parse(String(init.body)) as { uris: string[] };
        addedToPlaylist.push(...body.uris);
        return new Response(JSON.stringify({ snapshot_id: 'snap' }), { status: 201, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/v1/playlists/pl-shared')) {
        return new Response(JSON.stringify({ id: 'pl-shared' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      return new Response(JSON.stringify({}), { status: 404 });
    };

    const { config, jukebox } = setup(SPOTIFY_ENV, fetchFn);
    const app = createApp({ config, jukebox });

    // Connect Spotify OAuth
    const authRes = await request(app).get('/api/spotify/auth').expect(302);
    const state = new URL(authRes.headers.location).searchParams.get('state')!;
    await request(app).get('/api/spotify/callback').query({ code: 'c', state }).expect(302);

    // 1. Insert poisoned Hadouken track (saved with Nines URI), poisoned type beat, and valid Evidências track
    const poisonedHadouken = jukebox.tracks.upsertFromResult({
      source: 'youtube',
      sourceId: 'ytHadouken1',
      title: 'Hadouken! - M.A.D. [Official Music Video]',
      artist: 'NettwerkMusic',
      durationSec: 213,
      spotifyUri: 'spotify:track:0ZM4bI6LyFlzcJN6poXGr5',
    });

    const poisonedTypeBeat = jukebox.tracks.upsertFromResult({
      source: 'youtube',
      sourceId: 'ytTypeBeat1',
      title: 'Free Travis Scott Type Beat 2026',
      artist: 'BeatChannel',
      durationSec: 180,
      spotifyUri: 'spotify:track:0ZM4bI6LyFlzcJN6poXGr5',
    });

    const validEvidencias = jukebox.tracks.upsertFromResult({
      source: 'youtube',
      sourceId: 'ytEvidencias1',
      title: 'Evidências (1991)',
      artist: 'Chitãozinho & Xororó',
      durationSec: 279,
      spotifyUri: 'spotify:track:validEvidencias1234567',
    });

    // 2. Run boot backfill
    const summary1 = await jukebox.revalidateYoutubeSpotifyUris();
    expect(summary1).toEqual({
      checked: 3,
      valid: 1,
      updated: 1,
      cleared: 1,
    });

    // Hadouken was healed to the real Spotify URI!
    expect(jukebox.tracks.get(poisonedHadouken.id)?.spotifyUri).toBe('spotify:track:realMadHadoukenId12345');
    // Type beat had its poisoned URI cleared to null!
    expect(jukebox.tracks.get(poisonedTypeBeat.id)?.spotifyUri).toBeNull();
    // Valid Evidências kept its URI!
    expect(jukebox.tracks.get(validEvidencias.id)?.spotifyUri).toBe('spotify:track:validEvidencias1234567');

    // 3. Second boot run is idempotent (0 tracks re-checked via HTTP)
    const callsBeforeSecondRun = apiCalls.length;
    const summary2 = await jukebox.revalidateYoutubeSpotifyUris();
    expect(summary2).toEqual({ checked: 0, valid: 0, updated: 0, cleared: 0 });
    expect(apiCalls.length).toBe(callsBeforeSecondRun);

    // 4. Enqueueing an unmatched YouTube track must NOT pollute the shared Spotify playlist
    await request(app)
      .post('/api/queue')
      .send({
        result: ytResult('ytUnmatch99', 'bbno$ - moves', 'bbno$'),
        clientId: 'guest-1',
        name: 'Gabs',
      })
      .expect(201);
    await jukebox.downloads.idle();
    expect(addedToPlaylist).toEqual([]);

    // Enqueueing a valid match (Hadouken) syncs the validated URI to the shared playlist
    await request(app)
      .post('/api/queue')
      .send({
        result: {
          ...ytResult('ytHadouken2', 'Hadouken - M.A.D. HQ', 'Uploader'),
          durationSec: 208,
        },
        clientId: 'guest-1',
        name: 'Gabs',
      })
      .expect(201);
    await vi.waitFor(() => {
      expect(addedToPlaylist).toEqual(['spotify:track:realMadHadoukenId12345']);
    });
    await jukebox.downloads.idle();
    jukebox.stop();
  });
});
