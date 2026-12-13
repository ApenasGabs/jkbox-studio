import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ClearQueueConfirmModal } from '../components/ClearQueueConfirmModal';
import { QueueList } from '../components/QueueList';
import { ToastBanner, type ToastOptions } from '../components/Toast';
import type { QueueEntry, Track } from './types';
import { executeClearQueue } from './useClearQueue';

function makeTrack(id: string, title: string): Track {
  return {
    id,
    source: 'local',
    sourceId: id,
    title,
    artist: 'Artista',
    album: null,
    genre: null,
    subgenre: null,
    genreManual: false,
    year: null,
    trackNumber: null,
    durationSec: 180,
    thumbnail: null,
    youtubeId: null,
    spotifyUri: null,
    status: 'ready',
    progress: 1,
    error: null,
  };
}

function makeEntry(id: number, title: string): QueueEntry {
  const track = makeTrack(`trk-${id}`, title);
  return {
    id,
    trackId: track.id,
    requesterId: 'guest-1',
    requesterName: 'Convidado',
    addedAt: id * 1000,
    status: 'queued',
    votes: 0,
    voters: [],
    pinnedByHost: false,
    hostOrder: null,
    boostChance: 0,
    track,
  };
}

describe('Clear Queue UI (#166)', () => {
  it('shows "Limpar fila" only for Host when queue has items', () => {
    const hostHtml = renderToStaticMarkup(
      <QueueList
        queue={[makeEntry(1, 'Música Um'), makeEntry(2, 'Música Dois')]}
        downloads={{}}
        canClearQueue
        onClearQueue={() => {}}
      />,
    );
    expect(hostHtml).toContain('data-testid="clear-queue-button"');
    expect(hostHtml).toContain('Limpar fila');

    const guestHtml = renderToStaticMarkup(
      <QueueList
        queue={[makeEntry(1, 'Música Um'), makeEntry(2, 'Música Dois')]}
        downloads={{}}
        canClearQueue={false}
        onClearQueue={() => {}}
      />,
    );
    expect(guestHtml).not.toContain('data-testid="clear-queue-button"');
  });

  it('renders confirmation modal with exact count and message', () => {
    const html = renderToStaticMarkup(
      <ClearQueueConfirmModal open queueCount={3} busy={false} onClose={() => {}} onConfirm={() => {}} />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('Remover 3 músicas da fila? A música atual continua tocando.');
    expect(html).toContain('As faixas continuam salvas no acervo.');
    expect(html).toContain('Cancelar');
    expect(html).toContain('Limpar fila');
  });

  it('renders interactive ToastBanner with "Desfazer" button when action is provided', () => {
    const html = renderToStaticMarkup(
      <ToastBanner text="3 músicas removidas da fila" actionLabel="Desfazer" onAction={() => {}} />,
    );
    expect(html).toContain('pointer-events-auto');
    expect(html).toContain('3 músicas removidas da fila');
    expect(html).toContain('Desfazer');
  });

  it('executes clearQueue, displays undo toast, and restores queue when undo action runs', async () => {
    const toasts: Array<{ text: string; options?: boolean | ToastOptions }> = [];
    const dismissToast = vi.fn();
    const clearQueueMock = vi.fn().mockResolvedValue({ removed: 3, undoToken: 'undo-abc' });
    const restoreQueueMock = vi.fn().mockResolvedValue({ restored: 3 });

    const cleared = await executeClearQueue({
      apiClient: { clearQueue: clearQueueMock, restoreQueue: restoreQueueMock },
      showToast: (text, options) => toasts.push({ text, options }),
      dismissToast,
    });

    expect(cleared).toBe(true);
    expect(clearQueueMock).toHaveBeenCalledTimes(1);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.text).toBe('3 músicas removidas da fila');

    const opts = toasts[0]?.options as ToastOptions;
    expect(opts.actionLabel).toBe('Desfazer');
    expect(opts.durationMs).toBe(7000);

    await opts.onAction?.();
    expect(restoreQueueMock).toHaveBeenCalledWith('undo-abc');
    expect(dismissToast).toHaveBeenCalledTimes(1);
    expect(toasts[1]).toEqual({ text: '3 músicas restauradas na fila', options: undefined });
  });
});
