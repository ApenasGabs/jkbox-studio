import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Remote } from '../pages/Remote';
import {
  buildGuestOrders,
  formatGuestOrdersSummary,
  formatGuestWaitMessage,
  MY_ORDERS_COLLAPSED_KEY,
  MY_ORDERS_PREVIEW_LIMIT,
  readMyOrdersCollapsed,
  resolvePredictedUpNext,
  resolveQueueTabLabel,
  sliceGuestOrdersPreview,
  toggleMyOrdersCollapsedState,
  triggerGuestVibrate,
  writeMyOrdersCollapsed,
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

  it('buildGuestOrders includes only active orders (playing, downloading, queued, error) and excludes played', () => {
    const playing = makeEntry(1, 'me-1', 'playing');
    const downloading = makeEntry(2, 'me-1', 'queued', { status: 'downloading', progress: 0.45 });
    const other = makeEntry(3, 'other-1', 'queued', { durationSec: 240 });
    const queued = makeEntry(4, 'me-1', 'queued', { status: 'ready', durationSec: 180 });
    const failed = makeEntry(5, 'me-1', 'queued', { status: 'error', error: 'timeout' });

    const orders = buildGuestOrders({
      clientId: 'me-1',
      nowPlaying: { item: playing, startedAt: 1000, positionSec: 60, paused: false },
      queue: [downloading, other, queued, failed],
      downloads: {},
      currentRemainingSec: 120,
      isSpotifyOutput: false,
    });

    expect(orders.map((o) => o.orderState)).toEqual(['playing', 'downloading', 'queued', 'error']);
    expect(orders[0]).toMatchObject({ stateLabel: 'Tocando agora', canCancel: false });
    expect(orders[1]).toMatchObject({ stateLabel: 'Baixando', progress: 45, position: 1, canCancel: true });
    // queued is at index 2 (position 3): remaining(120) + downloading(180) + other(240) = 540s (~9 min)
    expect(orders[2]).toMatchObject({ stateLabel: 'Na fila', position: 3, etaLabel: '~9 min', canCancel: true });
    expect(formatGuestWaitMessage(orders[2].position, orders[2].etaLabel)).toBe('#3 na fila · o seu toca em ~9 min');
    expect(orders[3]).toMatchObject({ stateLabel: 'Com erro', position: null, etaSec: null, etaLabel: null, canCancel: true });
  });

  it('formatGuestOrdersSummary formats active counts for collapsed header', () => {
    const orders = buildGuestOrders({
      clientId: 'me-1',
      nowPlaying: null,
      queue: [
        makeEntry(1, 'me-1', 'queued', { status: 'ready' }),
        makeEntry(2, 'me-1', 'queued', { status: 'ready' }),
        makeEntry(3, 'me-1', 'queued', { status: 'ready' }),
        makeEntry(4, 'me-1', 'queued', { status: 'error' }),
      ],
      downloads: {},
      currentRemainingSec: 0,
      isSpotifyOutput: false,
    });
    expect(formatGuestOrdersSummary(orders)).toBe('3 na fila · 1 com erro');
    expect(formatGuestOrdersSummary([])).toBe('');
  });

  it('sliceGuestOrdersPreview caps visible orders to MY_ORDERS_PREVIEW_LIMIT unless showAll is true', () => {
    const orders = buildGuestOrders({
      clientId: 'me-1',
      nowPlaying: null,
      queue: [1, 2, 3, 4, 5].map((id) => makeEntry(id, 'me-1', 'queued')),
      downloads: {},
      currentRemainingSec: 0,
      isSpotifyOutput: false,
    });

    const capped = sliceGuestOrdersPreview(orders, false);
    expect(capped.visibleOrders).toHaveLength(MY_ORDERS_PREVIEW_LIMIT);
    expect(capped.hasMore).toBe(true);
    expect(capped.hiddenCount).toBe(5 - MY_ORDERS_PREVIEW_LIMIT);

    const expanded = sliceGuestOrdersPreview(orders, true);
    expect(expanded.visibleOrders).toHaveLength(5);
    expect(expanded.hasMore).toBe(true);
    expect(expanded.hiddenCount).toBe(0);
  });

  it('excludes error items from subsequent position and ETA while keeping guest error items visible (#173)', () => {
    const otherErr = makeEntry(1, 'other-1', 'queued', { status: 'error', durationSec: 300, error: 'fail' });
    const myDownloading = makeEntry(2, 'me-1', 'queued', { status: 'downloading', progress: 0.4, durationSec: 180 });
    const myErr = makeEntry(3, 'me-1', 'queued', { status: 'error', durationSec: 240, error: 'timeout' });
    const otherLiveErr = makeEntry(4, 'other-2', 'queued', { status: 'downloading', durationSec: 360 });
    const otherReady = makeEntry(5, 'other-1', 'queued', { status: 'ready', durationSec: 120 });
    const myQueued = makeEntry(6, 'me-1', 'queued', { status: 'ready', durationSec: 200 });

    const orders = buildGuestOrders({
      clientId: 'me-1',
      nowPlaying: null,
      queue: [otherErr, myDownloading, myErr, otherLiveErr, otherReady, myQueued],
      downloads: {
        [otherLiveErr.trackId]: { status: 'error', progress: 0, error: 'live fail' },
      },
      currentRemainingSec: 100,
      isSpotifyOutput: false,
    });

    expect(orders.map((o) => [o.entry.id, o.orderState])).toEqual([
      [2, 'downloading'],
      [3, 'error'],
      [6, 'queued'],
    ]);
    // otherErr (300s) is skipped -> myDownloading is #1 with ETA = 100s (~2 min)
    expect(orders[0]).toMatchObject({ position: 1, etaSec: 100, etaLabel: '~2 min' });
    // myErr stays visible with error status and no position/ETA
    expect(orders[1]).toMatchObject({
      stateLabel: 'Com erro',
      position: null,
      etaSec: null,
      etaLabel: null,
      hasDownloadError: true,
    });
    // myErr (240s) and otherLiveErr (360s) are skipped -> playable queue is [myDownloading(180), otherReady(120), myQueued(200)]
    // myQueued is #3 with ETA = 100 + 180 + 120 = 400s (~7 min)
    expect(orders[2]).toMatchObject({ position: 3, etaSec: 400, etaLabel: '~7 min' });

    // In Spotify output mode, local download errors do not skip playback
    const spotifyOrders = buildGuestOrders({
      clientId: 'me-1',
      nowPlaying: null,
      queue: [otherErr, myQueued],
      downloads: {},
      currentRemainingSec: 60,
      isSpotifyOutput: true,
    });
    expect(spotifyOrders[0]).toMatchObject({ position: 2, etaSec: 360, etaLabel: '~6 min', hasDownloadError: false });
  });

  it('readMyOrdersCollapsed, writeMyOrdersCollapsed and toggleMyOrdersCollapsedState persist state safely', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    expect(readMyOrdersCollapsed(storage)).toBe(false);
    writeMyOrdersCollapsed(true, storage);
    expect(store.get(MY_ORDERS_COLLAPSED_KEY)).toBe('1');
    expect(readMyOrdersCollapsed(storage)).toBe(true);
    writeMyOrdersCollapsed(false, storage);
    expect(readMyOrdersCollapsed(storage)).toBe(false);

    expect(toggleMyOrdersCollapsedState(false, storage)).toBe(true);
    expect(store.get(MY_ORDERS_COLLAPSED_KEY)).toBe('1');
    expect(toggleMyOrdersCollapsedState(true, storage)).toBe(false);
    expect(store.get(MY_ORDERS_COLLAPSED_KEY)).toBe('0');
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

  it('renders active-only "Meus pedidos" without played history, with collapsible toggle and preview cap', () => {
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
        makeEntry(13, 'me-1', 'queued', { title: 'Minha Com Erro', status: 'error' }),
        makeEntry(14, 'me-1', 'queued', { title: 'Minha Quarta', status: 'ready' }),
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
    expect(html).toContain('data-testid="my-orders-toggle"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('Meus pedidos (4)');
    expect(html).toContain('Baixando 50%');
    expect(html).toContain('Na fila');
    expect(html).toContain('Com erro');
    expect(html).not.toContain('Minha Que Tocou');
    expect(html).toContain('data-testid="my-order-item-13"');
    expect(html).not.toContain('data-testid="my-order-item-14"');
    expect(html).toContain('Ver todos (4)');
    expect(html).toContain('o seu toca em ~12 min');
    expect(html).toContain('Cancelar pedido Minha Na Fila');
    expect(html).not.toContain('Você:');
  });

  it('renders collapsed "Meus pedidos" with active summary, hidden list and no dangling aria-controls (#173)', () => {
    const state: JukeboxState = {
      nowPlaying: null,
      queue: [
        makeEntry(21, 'me-1', 'queued', { title: 'Pedido 1', status: 'ready' }),
        makeEntry(22, 'me-1', 'queued', { title: 'Pedido 2', status: 'ready' }),
        makeEntry(23, 'me-1', 'queued', { title: 'Pedido 3', status: 'ready' }),
        makeEntry(24, 'me-1', 'queued', { title: 'Pedido Erro', status: 'error' }),
      ],
    };

    const html = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialConfig={BASE_CONFIG}
        initialState={state}
        initialMyOrdersCollapsed={true}
        clientId="me-1"
      />,
    );

    expect(html).toContain('Meus pedidos (4)');
    expect(html).toContain('data-testid="my-orders-summary"');
    expect(html).toContain('3 na fila · 1 com erro');
    expect(html).not.toContain('id="my-orders-list"');
    const toggleTag = html.match(/<button\b[^>]*data-testid="my-orders-toggle"[^>]*>/)?.[0] ?? '';
    expect(toggleTag).toContain('aria-expanded="false"');
    expect(toggleTag).not.toContain('aria-controls=');
  });

  it('persists collapsed state via localStorage and restores it on Remote render (#173)', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    };
    const originalWindow = globalThis.window;
    const originalLocalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'window', {
      value: { localStorage: mockStorage, location: { href: 'http://jkbox.local/remote' } },
      configurable: true,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockStorage,
      configurable: true,
    });

    try {
      const state: JukeboxState = {
        nowPlaying: null,
        queue: [makeEntry(31, 'me-1', 'queued', { title: 'Pedido Persistido', status: 'ready' })],
      };

      const collapsed = toggleMyOrdersCollapsedState(false);
      expect(collapsed).toBe(true);
      expect(store.get(MY_ORDERS_COLLAPSED_KEY)).toBe('1');

      const collapsedHtml = renderToStaticMarkup(
        <Remote initialView="queue" initialConfig={BASE_CONFIG} initialState={state} clientId="me-1" />,
      );
      expect(collapsedHtml).toContain('data-testid="my-orders-summary"');
      expect(collapsedHtml).not.toContain('id="my-orders-list"');

      const expanded = toggleMyOrdersCollapsedState(true);
      expect(expanded).toBe(false);
      expect(store.get(MY_ORDERS_COLLAPSED_KEY)).toBe('0');

      const expandedHtml = renderToStaticMarkup(
        <Remote initialView="queue" initialConfig={BASE_CONFIG} initialState={state} clientId="me-1" />,
      );
      expect(expandedHtml).toContain('id="my-orders-list"');
      expect(expandedHtml).toContain('aria-controls="my-orders-list"');
    } finally {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow,
        configurable: true,
      });
      Object.defineProperty(globalThis, 'localStorage', {
        value: originalLocalStorage,
        configurable: true,
      });
    }
  });

  it('renders "Mostrar menos" and all items when expanded via initialShowAllGuestOrders (#173)', () => {
    const state: JukeboxState = {
      nowPlaying: {
        item: makeEntry(40, 'other-1', 'playing', { durationSec: 120 }),
        startedAt: Date.now(),
        positionSec: 0,
        paused: false,
      },
      queue: [
        makeEntry(41, 'me-1', 'queued', { title: 'Pedido 1', status: 'ready', durationSec: 180 }),
        makeEntry(42, 'me-1', 'queued', { title: 'Pedido 2', status: 'ready', durationSec: 180 }),
        makeEntry(43, 'me-1', 'queued', { title: 'Pedido Erro', status: 'error', durationSec: 300 }),
        makeEntry(44, 'me-1', 'queued', { title: 'Pedido 4', status: 'ready', durationSec: 180 }),
      ],
    };

    const html = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialConfig={BASE_CONFIG}
        initialState={state}
        initialShowAllGuestOrders={true}
        clientId="me-1"
      />,
    );

    expect(html).toContain('data-testid="my-order-item-44"');
    expect(html).toContain('Mostrar menos');
    expect(html).not.toContain('Ver todos (4)');
    const showAllBtn = html.match(/<button\b[^>]*data-testid="my-orders-show-all"[^>]*>/)?.[0] ?? '';
    expect(showAllBtn).toContain('aria-expanded="true"');
    // Pedido 4 excludes Pedido Erro (300s): position #3, ETA = 120 + 180 + 180 = 480s (~8 min)
    expect(html).toContain('#3 na fila · o seu toca em ~8 min');
  });

  it('hides "Meus pedidos" completely when there are 0 active orders even with played history (#173)', () => {
    const state: JukeboxState = {
      nowPlaying: {
        item: makeEntry(50, 'other-1', 'playing', { title: 'Tocando Outro' }),
        startedAt: Date.now(),
        positionSec: 10,
        paused: false,
      },
      queue: [makeEntry(51, 'other-2', 'queued', { title: 'Fila Outro' })],
    };

    const html = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialConfig={BASE_CONFIG}
        initialState={state}
        initialHistory={[makeEntry(52, 'me-1', 'played', { title: 'Minha Antiga' })]}
        clientId="me-1"
      />,
    );

    expect(html).not.toContain('data-testid="my-orders-section"');
    expect(html).not.toContain('Meus pedidos');
  });

  it('renders Host recovery actions (Escolher outra versão / Remover) for errored orders only when Host (#173)', () => {
    const state: JukeboxState = {
      nowPlaying: null,
      queue: [makeEntry(61, 'host-1', 'queued', { title: 'Faixa Quebrada', status: 'error', error: 'timeout' })],
    };

    const hostHtml = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialConfig={BASE_CONFIG}
        initialState={state}
        initialHostVerified={true}
        initialName="Gabs"
        clientId="host-1"
      />,
    );
    expect(hostHtml).toContain('Com erro');
    expect(hostHtml).toContain('Escolher outra versão');
    expect(hostHtml).toContain('aria-label="Escolher outra versão para Faixa Quebrada"');
    expect(hostHtml).toContain('aria-label="Remover Faixa Quebrada do acervo"');
    expect(hostHtml).toContain('aria-label="Cancelar pedido Faixa Quebrada"');

    const guestHtml = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialConfig={BASE_CONFIG}
        initialState={state}
        initialHostVerified={false}
        initialName="Ana"
        clientId="host-1"
      />,
    );
    expect(guestHtml).toContain('Com erro');
    expect(guestHtml).not.toContain('Escolher outra versão');
    expect(guestHtml).not.toContain('do acervo');
    expect(guestHtml).toContain('aria-label="Cancelar pedido Faixa Quebrada"');
  });
});
