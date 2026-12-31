import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClearQueueConfirmModal } from '../components/ClearQueueConfirmModal';
import { QueueList } from '../components/QueueList';
import { SpotifyFollowSidebar } from '../components/SpotifyFollowSidebar';
import { ToastBanner, createToastController, type ToastMessage } from '../components/Toast';
import { UnifiedHostSettings } from '../components/UnifiedHostSettings';
import type { PlaybackOutput, QueueEntry, SpotifyFollowState, Track } from './types';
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

afterEach(() => {
  vi.useRealTimers();
});

describe('Clear Queue UI (#166 / #172)', () => {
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

  it('renders confirmation modal with exact count, dialog semantics, and empty-closed guard', () => {
    const html = renderToStaticMarkup(
      <ClearQueueConfirmModal open queueCount={3} busy={false} onClose={() => {}} onConfirm={() => {}} />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('Remover 3 músicas da fila? A música atual continua tocando.');
    expect(html).toContain('As faixas continuam salvas no acervo.');
    expect(html).toContain('Cancelar');
    expect(html).toContain('Limpar fila');

    const singularHtml = renderToStaticMarkup(
      <ClearQueueConfirmModal open queueCount={1} busy={false} onClose={() => {}} onConfirm={() => {}} />,
    );
    expect(singularHtml).toContain('Remover 1 música da fila? A música atual continua tocando.');

    const closedHtml = renderToStaticMarkup(
      <ClearQueueConfirmModal open={false} queueCount={3} busy={false} onClose={() => {}} onConfirm={() => {}} />,
    );
    expect(closedHtml).toBe('');
  });

  it('renders accessible keyboard-focusable ToastBanner with "Desfazer" button (WCAG 2.2.1)', () => {
    const html = renderToStaticMarkup(
      <ToastBanner text="3 músicas removidas da fila" actionLabel="Desfazer" onAction={() => {}} />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-atomic="true"');
    expect(html).toContain('pointer-events-auto');
    expect(html).toContain('data-testid="toast-action-button"');
    expect(html).toContain('focus-visible:ring-2');
    expect(html).toContain('3 músicas removidas da fila');
    expect(html).toContain('Desfazer');
  });

  it('protects the Undo toast from being overwritten and pauses on hover, focus, and busy action', () => {
    vi.useFakeTimers();
    const observed: Array<ToastMessage | null> = [];
    const ctrl = createToastController((msg) => {
      observed.push(msg);
    });

    const shown = ctrl.show('3 músicas removidas da fila', {
      durationMs: 7000,
      protected: true,
      actionLabel: 'Desfazer',
      onAction: () => {},
    });
    expect(shown).toBe(true);
    expect(ctrl.getState()?.text).toBe('3 músicas removidas da fila');

    // Routine toast MUST NOT overwrite the active Undo toast
    const overwritten = ctrl.show('Sua música começou a tocar: Evidências');
    expect(overwritten).toBe(false);
    expect(ctrl.getState()?.text).toBe('3 músicas removidas da fila');

    // Advance 3s, then hover -> timer pauses with ~4s remaining
    vi.advanceTimersByTime(3000);
    ctrl.setHovered(true);
    expect(ctrl.isPaused()).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(ctrl.getState()?.text).toBe('3 músicas removidas da fila');

    // Focus with keyboard while leaving mouse -> stays paused until blur too
    ctrl.setFocused(true);
    ctrl.setHovered(false);
    expect(ctrl.isPaused()).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(ctrl.getState()?.text).toBe('3 músicas removidas da fila');

    // Action busy also keeps the timer paused
    ctrl.setActionBusy(true);
    ctrl.setFocused(false);
    expect(ctrl.isPaused()).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(ctrl.getState()?.text).toBe('3 músicas removidas da fila');

    // Releasing actionBusy resumes the remaining 4000ms
    ctrl.setActionBusy(false);
    expect(ctrl.isPaused()).toBe(false);
    vi.advanceTimersByTime(3999);
    expect(ctrl.getState()?.text).toBe('3 músicas removidas da fila');
    vi.advanceTimersByTime(1);
    expect(ctrl.getState()).toBeNull();
    expect(observed.at(-1)).toBeNull();

    // After dismissal, normal toasts work again
    expect(ctrl.show('Aviso normal')).toBe(true);
    expect(ctrl.getState()?.text).toBe('Aviso normal');
    ctrl.destroy();
  });

  it('executes full modal -> clearQueue -> protected Undo toast -> restore flow and error recovery', async () => {
    vi.useFakeTimers();
    const ctrl = createToastController(() => {});

    const clearQueueMock = vi.fn().mockResolvedValue({ removed: 3, undoToken: 'undo-abc' });
    const restoreQueueMock = vi.fn().mockResolvedValue({ restored: 3 });

    const cleared = await executeClearQueue({
      apiClient: { clearQueue: clearQueueMock, restoreQueue: restoreQueueMock },
      showToast: (text, options) => {
        ctrl.show(text, options);
      },
      dismissToast: () => ctrl.dismiss(),
    });

    expect(cleared).toBe(true);
    expect(clearQueueMock).toHaveBeenCalledTimes(1);
    expect(ctrl.getState()?.text).toBe('3 músicas removidas da fila');
    expect(ctrl.getState()?.protected).toBe(true);
    expect(ctrl.getState()?.actionLabel).toBe('Desfazer');
    expect(ctrl.getState()?.durationMs).toBe(7000);

    // Unrelated notice during undo window cannot replace it
    expect(ctrl.show('Outro aviso')).toBe(false);
    expect(ctrl.getState()?.text).toBe('3 músicas removidas da fila');

    // Running undo dismisses the protected toast and shows the confirmation toast
    await ctrl.getState()?.onAction?.();
    expect(restoreQueueMock).toHaveBeenCalledWith('undo-abc');
    expect(ctrl.getState()?.text).toBe('3 músicas restauradas na fila');
    expect(ctrl.getState()?.protected).toBe(false);

    // If restore fails (e.g. 410 expired), Undo toast is dismissed and error toast is shown
    const expiredRestoreMock = vi.fn().mockRejectedValue(new Error('Tempo para desfazer expirou'));
    ctrl.dismiss();
    await executeClearQueue({
      apiClient: { clearQueue: clearQueueMock, restoreQueue: expiredRestoreMock },
      showToast: (text, options) => {
        ctrl.show(text, options);
      },
      dismissToast: () => ctrl.dismiss(),
    });
    await ctrl.getState()?.onAction?.();
    expect(ctrl.getState()?.text).toBe('Tempo para desfazer expirou');
    expect(ctrl.getState()?.error).toBe(true);

    // Modal confirm/cancel and busy state rendering check
    const modalHtml = renderToStaticMarkup(
      <ClearQueueConfirmModal open queueCount={2} busy={false} onClose={() => {}} onConfirm={() => {}} />,
    );
    expect(modalHtml).toContain('data-testid="confirm-clear-queue-button"');
    expect(modalHtml).toContain('Limpar fila');

    const busyModalHtml = renderToStaticMarkup(
      <ClearQueueConfirmModal open queueCount={2} busy={true} onClose={() => {}} onConfirm={() => {}} />,
    );
    expect(busyModalHtml).toContain('Limpando…');
    expect(busyModalHtml).toContain('disabled=""');

    ctrl.destroy();
  });

  it('exposes Limpar fila inside UnifiedHostSettings (Palco & Festa) and SpotifyFollowSidebar when authorized', () => {
    const output: PlaybackOutput = { type: 'local' };
    const accessTargets = {
      qrUrl: 'http://localhost:3008/remote',
      activeMode: 'ip' as const,
      mdnsRemoteUrl: null,
      ipRemoteUrl: 'http://localhost:3008/remote',
      alternateUrl: null,
      canToggleMode: false,
    };
    const settingsHtmlWithQueue = renderToStaticMarkup(
      <UnifiedHostSettings
        variant="remote"
        config={null}
        playbackOutput={output}
        currentTitle="Evidências"
        spotifyVolume={80}
        onSpotifyVolumeChange={() => {}}
        accessTargets={accessTargets}
        onSelectQrMode={() => {}}
        onToggleQrMode={() => {}}
        playlists={[]}
        reloadKey={0}
        mdns={null}
        onMdnsUpdated={() => {}}
        onToast={() => {}}
        onConfigChanged={() => {}}
        onCatalogChanged={() => {}}
        onPlaylistsChanged={() => {}}
        onOpenPlaylistsTab={() => {}}
        onDiscoverVibe={() => {}}
        onClose={() => {}}
        hostUnlocked
        queueCount={3}
        onClearQueue={() => {}}
      />,
    );
    expect(settingsHtmlWithQueue).toContain('data-testid="settings-clear-queue-row"');
    expect(settingsHtmlWithQueue).toContain('data-testid="settings-clear-queue-button"');
    expect(settingsHtmlWithQueue).toContain('3 músicas aguardando na fila');
    expect(settingsHtmlWithQueue).not.toContain('data-testid="settings-clear-queue-button" disabled=""');

    const settingsHtmlEmpty = renderToStaticMarkup(
      <UnifiedHostSettings
        variant="remote"
        config={null}
        playbackOutput={output}
        currentTitle={null}
        spotifyVolume={80}
        onSpotifyVolumeChange={() => {}}
        accessTargets={accessTargets}
        onSelectQrMode={() => {}}
        onToggleQrMode={() => {}}
        playlists={[]}
        reloadKey={0}
        mdns={null}
        onMdnsUpdated={() => {}}
        onToast={() => {}}
        onConfigChanged={() => {}}
        onCatalogChanged={() => {}}
        onPlaylistsChanged={() => {}}
        onOpenPlaylistsTab={() => {}}
        onDiscoverVibe={() => {}}
        onClose={() => {}}
        hostUnlocked
        queueCount={0}
        onClearQueue={() => {}}
      />,
    );
    expect(settingsHtmlEmpty).toContain('data-testid="settings-clear-queue-button"');
    expect(settingsHtmlEmpty).toContain('disabled=""');

    const follow: SpotifyFollowState = {
      active: true,
      deviceName: 'Echo Sala',
      nowPlaying: null,
      upNext: [],
    };
    const followHtmlHost = renderToStaticMarkup(
      <SpotifyFollowSidebar
        follow={follow}
        downloads={{}}
        preservedQueueCount={2}
        canClearQueue
        onClearQueue={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(followHtmlHost).toContain('data-testid="spotify-follow-clear-queue-button"');

    const followHtmlGuest = renderToStaticMarkup(
      <SpotifyFollowSidebar
        follow={follow}
        downloads={{}}
        preservedQueueCount={2}
        canClearQueue={false}
        onClearQueue={() => {}}
        onOpenSettings={() => {}}
      />,
    );
    expect(followHtmlGuest).not.toContain('data-testid="spotify-follow-clear-queue-button"');
  });
});
