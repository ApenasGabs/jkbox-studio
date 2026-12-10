import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RemoteHostPanel } from '../components/RemoteHostPanel';
import { Remote } from '../pages/Remote';
import { DEFAULT_GUEST_LIMITS, evaluateGuestLimit, getVisibleSearchTabs } from './guestLimits';
import type { AppConfig, QueueEntry, SearchResult, Track } from './types';

function makeTrack(id: string, durationSec = 180): Track {
  return {
    id,
    source: 'youtube',
    sourceId: id,
    title: `Song ${id}`,
    artist: 'Artist',
    album: null,
    genre: null,
    subgenre: null,
    genreManual: false,
    year: null,
    trackNumber: null,
    durationSec,
    thumbnail: null,
    youtubeId: id,
    spotifyUri: null,
    status: 'ready',
    progress: 100,
    error: null,
  };
}

function makeQueueEntry(id: number, trackId: string, requesterId: string, finishedAt?: number): QueueEntry {
  return {
    id,
    trackId,
    requesterId,
    requesterName: 'Convidado',
    addedAt: 1000,
    finishedAt: finishedAt ?? null,
    status: finishedAt ? 'played' : 'queued',
    votes: 0,
    voters: [],
    pinnedByHost: false,
    boostChance: 0,
    track: makeTrack(trackId),
  };
}

const GUEST_CONFIG: AppConfig = {
  hostPinRequired: true,
  publicUrl: 'http://localhost:3000',
  audioFormat: 'mp3',
  videoMode: 'cache',
  autoDjEnabled: false,
  playbackOutput: { type: 'local' },
  guestLimits: DEFAULT_GUEST_LIMITS,
  spotify: {
    configured: true,
    connected: false,
    playbackAuthorized: false,
    playlistId: null,
    playlistUrl: null,
    redirectUri: null,
  },
};

const HOST_CONFIG: AppConfig = {
  ...GUEST_CONFIG,
  hostPinRequired: false,
};

describe('guest limits & unified search (#144)', () => {
  it('evaluates duration, active count, and repeat cooldown for guests while keeping Host unblocked', () => {
    const longResult: SearchResult = {
      source: 'youtube',
      sourceId: 'long1',
      title: 'Álbum Completo 1h',
      artist: 'Banda',
      durationSec: 3600,
    };
    const normalResult: SearchResult = {
      source: 'youtube',
      sourceId: 'normal1',
      title: 'Música Normal',
      artist: 'Banda',
      durationSec: 210,
    };

    const durationBlock = evaluateGuestLimit(longResult, {
      isHost: false,
      guestLimits: DEFAULT_GUEST_LIMITS,
      clientId: 'g1',
      nowPlaying: null,
      queue: [],
    });
    expect(durationBlock?.reason).toBe('duration');
    expect(durationBlock?.buttonLabel).toBe('Máx. 10 min');

    expect(
      evaluateGuestLimit(longResult, {
        isHost: true,
        guestLimits: DEFAULT_GUEST_LIMITS,
        clientId: 'h1',
        nowPlaying: null,
        queue: [],
      }),
    ).toBeNull();

    const activeBlock = evaluateGuestLimit(normalResult, {
      isHost: false,
      guestLimits: { maxDurationSec: 600, maxActivePerGuest: 2, repeatCooldownMin: 30 },
      clientId: 'g1',
      nowPlaying: null,
      queue: [makeQueueEntry(1, 't1', 'g1'), makeQueueEntry(2, 't2', 'g1')],
    });
    expect(activeBlock?.reason).toBe('active');
    expect(activeBlock?.buttonLabel).toBe('Limite (2/2)');

    // Already queued song is allowed (vote)
    expect(
      evaluateGuestLimit(normalResult, {
        isHost: false,
        guestLimits: { maxDurationSec: 600, maxActivePerGuest: 2, repeatCooldownMin: 30 },
        clientId: 'g1',
        nowPlaying: null,
        queue: [makeQueueEntry(1, 'normal1', 'g2'), makeQueueEntry(2, 't1', 'g1'), makeQueueEntry(3, 't2', 'g1')],
      }),
    ).toBeNull();

    const now = 1_000_000;
    const repeatBlock = evaluateGuestLimit(normalResult, {
      isHost: false,
      guestLimits: DEFAULT_GUEST_LIMITS,
      clientId: 'g1',
      nowPlaying: null,
      queue: [],
      history: [makeQueueEntry(9, 'normal1', 'g2', now - 5 * 60_000)],
      now,
    });
    expect(repeatBlock?.reason).toBe('repeat');
    expect(repeatBlock?.buttonLabel).toBe('Tocada há pouco');
  });

  it('hides YouTube/Spotify filter pills for guests while keeping Acervo, and shows them for Host', () => {
    expect(getVisibleSearchTabs(false, true).map((t) => t.id)).toEqual(['all', 'local']);
    expect(getVisibleSearchTabs(true, true).map((t) => t.id)).toEqual(['all', 'youtube', 'spotify', 'local']);

    const guestHtml = renderToStaticMarkup(
      <Remote initialView="search" initialConfig={GUEST_CONFIG} clientId="guest-1" />,
    );
    expect(guestHtml).toContain('Tudo');
    expect(guestHtml).toContain('Acervo');
    expect(guestHtml).not.toContain('>YouTube</button>');
    expect(guestHtml).not.toContain('>Spotify</button>');

    const hostHtml = renderToStaticMarkup(
      <Remote initialView="search" initialConfig={HOST_CONFIG} clientId="host-1" />,
    );
    expect(hostHtml).toContain('>YouTube</button>');
    expect(hostHtml).toContain('>Spotify</button>');
    expect(hostHtml).toContain('>Acervo</button>');
  });

  it('renders "toca na hora" for cached Acervo results and disabled limit label for long tracks in guest mode', () => {
    const cachedCard: SearchResult = {
      source: 'local',
      sourceId: '/music/evidencias.mp3',
      trackId: 'tr-1',
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      durationSec: 279,
      cached: true,
      availableSources: ['local', 'spotify'],
    };
    const longCard: SearchResult = {
      source: 'youtube',
      sourceId: 'ytLong12345',
      title: 'Sertanejo Antigo 1 Hora',
      artist: 'Compilação',
      durationSec: 3600,
      cached: false,
    };

    const html = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialConfig={GUEST_CONFIG}
        initialResults={[cachedCard, longCard]}
        clientId="guest-1"
      />,
    );
    expect(html).toContain('toca na hora');
    expect(html).toContain('Máx. 10 min');
    expect(html).toContain('disabled=""');
  });

  it('renders GuestLimitsPanel inside RemoteHostPanel for the Host', () => {
    const html = renderToStaticMarkup(
      <RemoteHostPanel
        config={HOST_CONFIG}
        playbackOutput={{ type: 'local' }}
        paused={false}
        currentTitle={null}
        spotifyVolume={80}
        onSpotifyVolumeChange={() => {}}
        guestLimits={DEFAULT_GUEST_LIMITS}
        playlists={[]}
        reloadKey={0}
        mdns={null}
        onMdnsUpdated={() => {}}
        onToast={() => {}}
        onConfigChanged={() => {}}
        onCatalogChanged={() => {}}
        onPlaylistsChanged={() => {}}
        onOpenCatalog={() => {}}
        onOpenPlaylistsTab={() => {}}
        onDiscoverVibe={() => {}}
        onAddCurrentToPlaylist={() => {}}
        onClose={() => {}}
      />,
    );
    expect(html).toContain('Limites para convidados');
    expect(html).toContain('Duração máxima por faixa');
    expect(html).toContain('Máximo de pedidos ativos por convidado');
    expect(html).toContain('Bloquear música repetida nos últimos');
  });
});
