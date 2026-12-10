import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Remote } from '../pages/Remote';
import {
  buildGuestOrders,
  formatGuestWaitMessage,
  resolvePredictedUpNext,
  resolveQueueTabLabel,
  triggerGuestVibrate,
} from './remoteGuestOrders';
import type { AppConfig, JukeboxState, QueueEntry, Track } from './types';

function makeTrack(id: string, title = `Música ${id}`, durationSec = 180): Track {
  return {
    id,
    source: 'youtube',
    sourceId: `yt-${id}`,
    title,
    artist: `Artista ${id}`,
    album: null,
    durationSec,
    thumbnail: null,
    status: 'ready',
    progress: 1,
    error: null,
  };
}

function makeEntry(
  id: number,
  requesterId: string,
  status: QueueEntry['status'] = 'queued',
  trackOverrides: Partial<Track> = {},
): QueueEntry {
  return {
    id,
    trackId: `t-${id}`,
    requesterId,
    requesterName: requesterId === 'me-1' ? 'Ana' : 'Outro',
    addedAt: 1000 + id,
    finishedAt: status === 'played' ? Date.now() - 120_000 : null,
    status,
    votes: 0,
    voters: [],
    pinnedByHost: false,
    boostChance: 0,
    track: { ...makeTrack(`t-${id}`), ...trackOverrides },
  };
}

const BASE_CONFIG: AppConfig = {
  publicUrl: 'http://jkbox.local',
  hostPinRequired: true,
  audioFormat: 'mp3',
  videoMode: 'off',
  autoDjEnabled: false,
  playbackOutput: { type: 'local' },
  spotify: { configured: false, connected: false, playbackAuthorized: false, playlistId: null, playlistUrl: null, redirectUri: null },
};

describe('remoteGuestOrders helpers (#144 Fase 1)', () => {
  it('resolvePredictedUpNext & resolveQueueTabLabel never show Fila (0) when Auto-DJ or Spotify Follow has next track', () => {
    const nextTrack = makeTrack('dj-1', 'Evidências');
    const autoDjUpNext = resolvePredictedUpNext({
      isSpotifyFollow: false,
      spotifyFollow: null,
      autoDjEnabled: true,
      autoDjNext: nextTrack,
    });
    expect(autoDjUpNext).toEqual({
      source: 'auto_dj',
      label: 'A seguir · Auto-DJ',
      tracks: [nextTrack],
    });
    expect(resolveQueueTabLabel(0, autoDjUpNext!.tracks.length)).toBe('A seguir (1)');

    const spotifyUpNext = resolvePredictedUpNext({
      isSpotifyFollow: true,
      spotifyFollow: {
        active: true,
        deviceName: 'Sala',
        nowPlaying: null,
        upNext: [makeTrack('sp-1'), makeTrack('sp-2')],
      },
      autoDjEnabled: false,
      autoDjNext: null,
    });
    expect(spotifyUpNext?.source).toBe('spotify_follow');
    expect(resolveQueueTabLabel(0, spotifyUpNext!.tracks.length)).toBe('A seguir (2)');
    expect(resolveQueueTabLabel(3, 1)).toBe('Fila (3)');
    expect(resolveQueueTabLabel(0, 0)).toBe('Fila (0)');
  });

  it('buildGuestOrders tracks baixando -> na fila -> tocando -> tocou with position, ETA and cancelability', () => {
    const playing = makeEntry(1, 'me-1', 'playing');
    const downloading = makeEntry(2, 'me-1', 'queued', { status: 'downloading', progress: 0.45 });
    const other = makeEntry(3, 'other-1', 'queued', { durationSec: 240 });
    const queued = makeEntry(4, 'me-1', 'queued', { status: 'ready', durationSec: 180 });
    const played = makeEntry(5, 'me-1', 'played');

    const orders = buildGuestOrders({
      clientId: 'me-1',
      nowPlaying: { item: playing, startedAt: 1000, positionSec: 60, paused: false },
      queue: [downloading, other, queued],
      history: [played],
      downloads: {},
      currentRemainingSec: 120,
      isSpotifyOutput: false,
    });

    expect(orders.map((o) => o.orderState)).toEqual(['playing', 'downloading', 'queued', 'played']);
    expect(orders[0]).toMatchObject({ stateLabel: 'Tocando agora', canCancel: false });
    expect(orders[1]).toMatchObject({ stateLabel: 'Baixando', progress: 45, position: 1, canCancel: true });
    // queued is at index 2 (position 3): remaining(120) + downloading(180) + other(240) = 540s (~9 min)
    expect(orders[2]).toMatchObject({ stateLabel: 'Na fila', position: 3, etaLabel: '~9 min', canCancel: true });
    expect(formatGuestWaitMessage(orders[2].position, orders[2].etaLabel)).toBe('#3 na fila · o seu toca em ~9 min');
    expect(orders[3]).toMatchObject({ stateLabel: 'Tocou', canCancel: false });
  });

  it('triggerGuestVibrate calls navigator.vibrate when supported and returns false otherwise', () => {
    const vibrateMock = vi.fn().mockReturnValue(true);
    const originalNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      value: { vibrate: vibrateMock },
      configurable: true,
    });
    expect(triggerGuestVibrate([200, 100, 200])).toBe(true);
    expect(vibrateMock).toHaveBeenCalledWith([200, 100, 200]);

    Object.defineProperty(globalThis, 'navigator', {
      value: {},
      configurable: true,
    });
    expect(triggerGuestVibrate()).toBe(false);

    Object.defineProperty(globalThis, 'navigator', {
      value: originalNav,
      configurable: true,
    });
  });
});

describe('Remote UI integration (#144 Fase 1)', () => {
  it('shows "A seguir" section and avoids "Fila (0)" when Auto-DJ has a predicted track', () => {
    const html = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialConfig={{
          ...BASE_CONFIG,
          autoDjEnabled: true,
          autoDjNext: makeTrack('dj-99', 'Bohemian Rhapsody'),
        }}
        initialState={{ nowPlaying: null, queue: [] }}
        clientId="me-1"
      />,
    );
    expect(html).toContain('A seguir (1)');
    expect(html).not.toContain('Fila (0)');
    expect(html).toContain('data-testid="up-next-section"');
    expect(html).toContain('Bohemian Rhapsody');
    expect(html).not.toContain('A fila está vazia');
    expect(html).not.toContain('Você:');
  });

  it('shows "A seguir" section and avoids "Fila (0)" when Spotify Follow has upNext tracks', () => {
    const html = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialConfig={{
          ...BASE_CONFIG,
          playbackOutput: { type: 'spotify_follow', deviceName: 'Sala' },
          spotifyFollow: {
            active: true,
            deviceName: 'Sala',
            nowPlaying: null,
            upNext: [makeTrack('sp-1', 'Tempo Perdido'), makeTrack('sp-2', 'Pais e Filhos')],
          },
        }}
        initialState={{ nowPlaying: null, queue: [] }}
        clientId="me-1"
      />,
    );
    expect(html).toContain('A seguir (2)');
    expect(html).not.toContain('Fila (0)');
    expect(html).toContain('A seguir no Spotify');
    expect(html).toContain('Tempo Perdido');
    expect(html).toContain('Pais e Filhos');
  });

  it('renders "Meus pedidos" with lifecycle states, ETA and Cancel button without permanent "Você: Convidado" chip', () => {
    const state: JukeboxState = {
      nowPlaying: {
        item: makeEntry(10, 'other-1', 'playing', { durationSec: 720 }),
        startedAt: Date.now(),
        positionSec: 0,
        paused: false,
      },
      queue: [
        makeEntry(11, 'me-1', 'queued', { title: 'Minha Baixando', status: 'downloading', progress: 0.5 }),
        makeEntry(12, 'me-1', 'queued', { title: 'Minha Na Fila', status: 'ready', durationSec: 180 }),
      ],
    };

    const html = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialConfig={BASE_CONFIG}
        initialState={state}
        initialHistory={[makeEntry(9, 'me-1', 'played', { title: 'Minha Que Tocou' })]}
        clientId="me-1"
      />,
    );

    expect(html).toContain('data-testid="my-orders-section"');
    expect(html).toContain('Meus pedidos (3)');
    expect(html).toContain('Baixando 50%');
    expect(html).toContain('Na fila');
    expect(html).toContain('Tocou');
    expect(html).toContain('o seu toca em ~12 min');
    expect(html).toContain('Cancelar pedido Minha Na Fila');
    expect(html).not.toContain('Você:');
  });
});
