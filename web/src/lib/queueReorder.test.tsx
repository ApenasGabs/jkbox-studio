import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CatalogBrowser } from '../components/CatalogBrowser';
import { QueueList } from '../components/QueueList';
import { Remote } from '../pages/Remote';
import {
  applyOptimisticQueueOrder,
  createQueueReorderController,
  moveQueueItem,
  resolveDropIndexFromMidpoints,
} from './queueReorder';
import type { AppConfig, JukeboxState, QueueEntry, SearchResult } from './types';

function makeEntry(overrides: Partial<QueueEntry> & { id: number; trackId: string; title?: string }): QueueEntry {
  const { id, trackId, title = `Faixa ${id}`, track: trackOverride, ...rest } = overrides;
  return {
    id,
    trackId,
    requesterId: `guest-${id}`,
    requesterName: `Pessoa ${id}`,
    addedAt: 1_700_000_000_000 + id,
    votes: 0,
    voters: [],
    pinnedByHost: false,
    hostOrder: null,
    boostChance: 0,
    track: {
      id: trackId,
      source: 'youtube',
      sourceId: `yt-${trackId}`,
      title,
      artist: 'Artista Teste',
      album: null,
      durationSec: 180,
      thumbnail: null,
      status: 'ready',
      progress: 1,
      error: null,
      ...trackOverride,
    },
    ...rest,
  };
}

const HOST_REQUIRED_CONFIG: AppConfig = {
  publicUrl: null,
  hostPinRequired: true,
  audioFormat: 'mp3',
  videoMode: 'off',
  autoDjEnabled: false,
  playbackOutput: { type: 'local' },
  spotify: {
    configured: false,
    connected: false,
    playbackAuthorized: false,
    playlistId: null,
    playlistUrl: null,
    redirectUri: null,
  },
};

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>>[] {
  const matches: ReactElement<Record<string, unknown>>[] = [];
  const visit = (cur: ReactNode) => {
    if (Array.isArray(cur)) {
      for (const item of cur) visit(item);
      return;
    }
    if (!isValidElement(cur)) return;
    const el = cur as ReactElement<Record<string, unknown>>;
    if (predicate(el)) matches.push(el);
    if (el.props) {
      for (const value of Object.values(el.props)) {
        if (isValidElement(value) || Array.isArray(value)) visit(value as ReactNode);
      }
    }
  };
  visit(node);
  return matches;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('queueReorder helpers & Pointer Events drag controller (#76)', () => {
  it('moves items safely and maps pointer Y coordinates symmetrically (up & down)', () => {
    expect(moveQueueItem(['a', 'b', 'c', 'd'], 3, 1)).toEqual(['a', 'd', 'b', 'c']);
    expect(moveQueueItem(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);

    const rects = [
      { top: 0, height: 60 },
      { top: 68, height: 60 },
      { top: 136, height: 60 },
    ];
    // Boundaries at 64 and 132
    expect(resolveDropIndexFromMidpoints(15, rects)).toBe(0);
    expect(resolveDropIndexFromMidpoints(63, rects)).toBe(0);
    expect(resolveDropIndexFromMidpoints(72, rects)).toBe(1);
    expect(resolveDropIndexFromMidpoints(131, rects)).toBe(1);
    expect(resolveDropIndexFromMidpoints(140, rects)).toBe(2);
    expect(resolveDropIndexFromMidpoints(400, rects)).toBe(2);
  });

  it('applies optimistic order while preserving newly arrived items at the tail', () => {
    const e1 = makeEntry({ id: 1, trackId: 't1' });
    const e2 = makeEntry({ id: 2, trackId: 't2' });
    const e3 = makeEntry({ id: 3, trackId: 't3' });
    expect(applyOptimisticQueueOrder([e1, e2, e3], [2, 1]).map((e) => e.id)).toEqual([2, 1, 3]);
    expect(applyOptimisticQueueOrder([e1, e2], null).map((e) => e.id)).toEqual([1, 2]);
  });

  it('drives touch drag lifecycle, commits reorder, handles cancel, and rolls back optimistic order on error', async () => {
    const reorderQueue = vi.fn().mockResolvedValue({});
    const playNext = vi.fn().mockResolvedValue({});
    const toasts: Array<{ message: string; error?: boolean }> = [];
    const dragStates: Array<unknown> = [];
    const optimisticHistory: Array<number[] | null> = [];

    const controller = createQueueReorderController({
      apiClient: { reorderQueue, playNext },
      onToast: (message, error) => toasts.push({ message, error }),
      onDragChange: (st) => dragStates.push(st),
      onOptimisticOrderChange: (ids) => optimisticHistory.push(ids),
    });

    const queue = [
      makeEntry({ id: 10, trackId: 't10', title: 'Dez' }),
      makeEntry({ id: 20, trackId: 't20', title: 'Vinte' }),
      makeEntry({ id: 30, trackId: 't30', title: 'Trinta' }),
    ];
    const rects = [
      { top: 0, height: 64 },
      { top: 72, height: 64 },
      { top: 144, height: 64 },
    ];

    // Drag item 30 (index 2) up to index 0
    expect(controller.beginDrag(30, 2, 7)).toBe(true);
    expect(controller.moveDrag(7, 80, rects)).toBe(1);
    expect(controller.moveDrag(7, 12, rects)).toBe(0);
    expect(await controller.finishDrag(7, queue)).toBe(true);

    expect(reorderQueue).toHaveBeenCalledWith({ orderedIds: [30, 10, 20] });
    expect(optimisticHistory).toEqual([[30, 10, 20]]);

    // Pointer cancel aborts drag without calling API
    controller.beginDrag(20, 1, 9);
    controller.moveDrag(9, 10, rects);
    controller.abortDrag(9);
    expect(controller.getDragState()).toBeNull();
    expect(reorderQueue).toHaveBeenCalledTimes(1);

    // Failed reorder rolls back optimisticIds and shows error toast
    reorderQueue.mockRejectedValueOnce(new Error('PIN do host inválido'));
    expect(await controller.reorderEntries([20, 10, 30])).toBe(false);
    expect(optimisticHistory[optimisticHistory.length - 1]).toBeNull();
    expect(toasts).toContainEqual({ message: 'PIN do host inválido', error: true });

    // Play Next action
    expect(await controller.playNextEntry(queue[1])).toBe(true);
    expect(playNext).toHaveBeenCalledWith(20);
    expect(toasts).toContainEqual({ message: '"Vinte" vai tocar a seguir 👑', error: undefined });
  });
});

describe('QueueList, Remote & CatalogBrowser — Badges (👑 / 🔥 %) e Controles do Host vs Convidado (#76)', () => {
  const pinnedEntry = makeEntry({
    id: 1,
    trackId: 't-pinned',
    title: 'Hino do Host',
    pinnedByHost: true,
    hostOrder: 0,
    votes: 3,
    boostChance: 75,
  });
  const boostedEntry = makeEntry({
    id: 2,
    trackId: 't-boost',
    title: 'Pedida Votada',
    pinnedByHost: false,
    votes: 2,
    voters: ['v1', 'v2'],
    boostChance: 55,
  });
  const plainEntry = makeEntry({
    id: 3,
    trackId: 't-plain',
    title: 'Música Normal',
    pinnedByHost: false,
    votes: 0,
    boostChance: 0,
  });

  const sampleState: JukeboxState = {
    nowPlaying: null,
    queue: [pinnedEntry, boostedEntry, plainEntry],
  };

  it('exibe badge "👑 Fixada" em itens soberanos (sem 🔥 %) e "🔥 55%" com tooltip em itens colaborativos votados', () => {
    const guestHtml = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialState={sampleState}
        initialConfig={HOST_REQUIRED_CONFIG}
        initialHostVerified={false}
        clientId="guest-viewer"
        locationHref="http://192.168.31.50:3000/remote"
      />,
    );

    expect(guestHtml).toContain('data-testid="queue-badge-pinned"');
    expect(guestHtml).toContain('Fixada');
    expect(guestHtml).toContain('data-testid="queue-badge-boost"');
    expect(guestHtml).toContain('55%');
    expect(guestHtml).not.toContain('75%');
    expect(guestHtml).toContain('55% de chance de furar a fila para tocar a seguir');

    // Convidado NÃO vê alça ⠿ nem botões rápidos de reordenação
    expect(guestHtml).not.toContain('queue-drag-handle-');
    expect(guestHtml).not.toContain('aria-label="Mover Pedida Votada para cima"');
    expect(guestHtml).not.toContain('aria-label="Tocar a seguir Pedida Votada"');
  });

  it('no modo Host exibe alça touch (⠿ com touch-action: none exclusivo), preview de arraste e botões ⏭ / ↑ / ↓ funcionais', async () => {
    const onPlayNext = vi.fn();
    const onMoveItem = vi.fn();
    const onReorder = vi.fn();

    const hostHtml = renderToStaticMarkup(
      <QueueList
        queue={[pinnedEntry, boostedEntry, plainEntry]}
        downloads={{}}
        clientId="host-me"
        canReorder
        onPlayNext={onPlayNext}
        onMoveItem={onMoveItem}
        onReorder={onReorder}
        drag={{ dragState: { draggingId: 3, fromIndex: 2, overIndex: 1 } }}
      />,
    );

    expect(hostHtml).toContain('data-testid="queue-drag-handle-1"');
    expect(hostHtml).toContain('touch-action:none');
    expect(hostHtml).toContain('data-dragging="true"');
    expect(hostHtml).toContain('Soltar em #2');
    // Ações secundárias (Tocar a seguir / Remover) ficam agrupadas no menu "..."
    // Sem onRemove, item #1 (index 0) não tem ações extras no menu
    expect(hostHtml).not.toContain('aria-label="Mais ações para Hino do Host"');
    expect(hostHtml).toContain('aria-label="Mais ações para Pedida Votada"');
    expect(hostHtml).toContain('aria-label="Mais ações para Música Normal"');
    expect(hostHtml).not.toContain('aria-label="Tocar a seguir Hino do Host"');

    // Verifica que touch-none / touchAction: 'none' está APENAS nas alças ⠿, nunca em <ol> ou <li>
    const tree = QueueList({
      queue: [pinnedEntry, boostedEntry, plainEntry],
      downloads: {},
      clientId: 'host-me',
      canReorder: true,
      onPlayNext,
      onMoveItem,
      onReorder,
    });

    const listContainers = findElements(tree, (el) => el.type === 'ol' || el.type === 'li');
    for (const container of listContainers) {
      expect(String(container.props.className ?? '')).not.toContain('touch-none');
      expect(container.props.style).toBeUndefined();
    }

    const buttons = findElements(tree, (el) => el.type === 'button');
    const handles = buttons.filter((b) => String(b.props['data-testid'] ?? '').startsWith('queue-drag-handle-'));
    expect(handles).toHaveLength(3);
    for (const handle of handles) {
      expect(handle.props.style).toEqual({ touchAction: 'none' });
    }

    const moveUpFirst = buttons.find((b) => b.props['aria-label'] === 'Mover Hino do Host para cima')!;
    const moveDownLast = buttons.find((b) => b.props['aria-label'] === 'Mover Música Normal para baixo')!;
    const moveUpSecond = buttons.find((b) => b.props['aria-label'] === 'Mover Pedida Votada para cima')!;
    const moveDownSecond = buttons.find((b) => b.props['aria-label'] === 'Mover Pedida Votada para baixo')!;

    expect(moveUpFirst.props.disabled).toBe(true);
    expect(moveDownLast.props.disabled).toBe(true);

    // QueueEntryMenu recebe showPlayNext=false para o item #1 e showPlayNext=true para os demais
    const menus = findElements(
      tree,
      (el) => typeof el.type === 'function' && (el.type as { name?: string }).name === 'QueueEntryMenu',
    );
    expect(menus).toHaveLength(3);
    expect(menus[0]!.props.showPlayNext).toBe(false);
    expect(menus[1]!.props.showPlayNext).toBe(true);
    await (menus[1]!.props.onPlayNext as () => void)();

    await (moveUpSecond.props.onClick as () => void)();
    await (moveDownSecond.props.onClick as () => void)();

    expect(onPlayNext).toHaveBeenCalledWith(boostedEntry);
    expect(onMoveItem).toHaveBeenCalledWith(boostedEntry, 0);
    expect(onMoveItem).toHaveBeenCalledWith(boostedEntry, 2);
  });

  it('exibe botão "⏭ A seguir" na Busca, no Histórico e no CatalogBrowser apenas quando o usuário é Host', () => {
    const sampleResult: SearchResult = {
      source: 'youtube',
      sourceId: 'yt-evidencias',
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      durationSec: 279,
      cached: true,
      trackId: 'tr-evidencias',
    };

    const guestSearchHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialResults={[sampleResult]}
        initialConfig={HOST_REQUIRED_CONFIG}
        initialHostVerified={false}
        locationHref="http://192.168.31.50:3000/remote"
      />,
    );
    expect(guestSearchHtml).toContain('+ Fila');
    expect(guestSearchHtml).not.toContain('aria-label="Tocar a seguir Evidências"');

    const hostSearchHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialResults={[sampleResult]}
        initialConfig={HOST_REQUIRED_CONFIG}
        initialHostVerified={true}
        locationHref="http://192.168.31.50:3000/remote"
      />,
    );
    expect(hostSearchHtml).toContain('A seguir');
    expect(hostSearchHtml).toContain('aria-label="Tocar a seguir Evidências"');
    expect(hostSearchHtml).toContain('title="Tocar a seguir"');

    const hostHistoryHtml = renderToStaticMarkup(
      <Remote
        initialView="history"
        initialHistory={[plainEntry]}
        initialConfig={HOST_REQUIRED_CONFIG}
        initialHostVerified={true}
        locationHref="http://192.168.31.50:3000/remote"
      />,
    );
    expect(hostHistoryHtml).toContain('aria-label="Tocar a seguir Música Normal"');

    const guestHistoryHtml = renderToStaticMarkup(
      <Remote
        initialView="history"
        initialHistory={[plainEntry]}
        initialConfig={HOST_REQUIRED_CONFIG}
        initialHostVerified={false}
        locationHref="http://192.168.31.50:3000/remote"
      />,
    );
    expect(guestHistoryHtml).not.toContain('aria-label="Tocar a seguir Música Normal"');

    // CatalogBrowser component prop check (canEditMetadata + onPlayNext)
    const catalogHostHtml = renderToStaticMarkup(
      <CatalogBrowser
        tab="all"
        onTabChange={() => {}}
        history={[{ kind: 'root' }]}
        onHistoryChange={() => {}}
        reloadKey={0}
        addingKey={null}
        onAdd={() => {}}
        onPlayNext={() => {}}
        canEditMetadata={true}
        onEditTrack={() => {}}
      />,
    );
    expect(catalogHostHtml).toBeTruthy();
  });
});
