import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DeleteTracksConfirmModal } from '../components/DeleteTracksConfirmModal';
import { QueueList } from '../components/QueueList';
import { Remote } from '../pages/Remote';
import type { AppConfig, QueueEntry, SearchResult, Track } from './types';

const HOST_CONFIG: AppConfig = {
  hostPinRequired: true,
  publicUrl: 'http://localhost:3000',
  audioFormat: 'mp3',
  videoMode: 'cache',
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

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: 'track-1',
    source: 'local',
    sourceId: 'local-1',
    title: 'Evidências',
    artist: 'Chitãozinho & Xororó',
    album: 'Clássicos',
    genre: 'Sertanejo',
    subgenre: null,
    genreManual: false,
    year: 1990,
    trackNumber: 1,
    durationSec: 279,
    thumbnail: null,
    youtubeId: 'yt-1',
    spotifyUri: null,
    status: 'ready',
    progress: 1,
    error: null,
    ...overrides,
  };
}

function makeEntry(overrides: Partial<QueueEntry> = {}): QueueEntry {
  const track = overrides.track ?? makeTrack();
  return {
    id: 1,
    trackId: track.id,
    requesterId: 'guest-1',
    requesterName: 'Ana',
    addedAt: 1000,
    status: 'queued',
    votes: 0,
    voters: [],
    pinnedByHost: false,
    hostOrder: null,
    boostChance: 0,
    track,
    ...overrides,
  };
}

describe('Track deletion UI (#150)', () => {
  it('DeleteTracksConfirmModal renders explicit single and batch confirmation dialogs', () => {
    const emptyHtml = renderToStaticMarkup(
      <DeleteTracksConfirmModal target={null} busy={false} onClose={vi.fn()} onConfirm={vi.fn()} />,
    );
    expect(emptyHtml).toBe('');

    const singleHtml = renderToStaticMarkup(
      <DeleteTracksConfirmModal
        target={{ trackIds: ['track-1'], label: 'Evidências' }}
        busy={false}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(singleHtml).toContain('Excluir faixa do acervo?');
    expect(singleHtml).toContain('Evidências');
    expect(singleHtml).toContain('Excluir definitivamente');

    const batchHtml = renderToStaticMarkup(
      <DeleteTracksConfirmModal
        target={{ trackIds: ['track-1', 'track-2', 'track-3'] }}
        busy={true}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    expect(batchHtml).toContain('Excluir 3 faixas do acervo?');
    expect(batchHtml).toContain('3 faixa(s) selecionada(s)');
    expect(batchHtml).toContain('Excluindo…');
    expect(batchHtml).toContain('disabled=""');
  });

  it('QueueList exposes "Mais ações" menu with delete handler only when onDeleteTrack is provided (Host)', () => {
    const entry = makeEntry();
    const hostHtml = renderToStaticMarkup(
      <QueueList
        queue={[entry]}
        downloads={{}}
        clientId="host-me"
        onDeleteTrack={vi.fn()}
      />,
    );
    expect(hostHtml).toContain('aria-label="Mais ações para Evidências"');

    const guestHtml = renderToStaticMarkup(
      <QueueList queue={[entry]} downloads={{}} clientId="guest-2" />,
    );
    expect(guestHtml).not.toContain('aria-label="Mais ações para Evidências"');
  });

  it('Remote exposes "Excluir do acervo" in search and history menus only in Host mode', () => {
    const cachedResult: SearchResult = {
      source: 'local',
      sourceId: 'local-1',
      trackId: 'track-1',
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      durationSec: 279,
      cached: true,
      playable: true,
    };

    const hostSearchHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialConfig={HOST_CONFIG}
        initialHostVerified={true}
        initialResults={[cachedResult]}
        initialOpenCardMenuKey="search:local:local-1"
        clientId="host-me"
      />,
    );
    expect(hostSearchHtml).toContain('Excluir do acervo');
    expect(hostSearchHtml).toContain('aria-label="Excluir Evidências do acervo"');

    const guestSearchHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialConfig={HOST_CONFIG}
        initialHostVerified={false}
        initialResults={[cachedResult]}
        initialOpenCardMenuKey="search:local:local-1"
        clientId="guest-1"
      />,
    );
    expect(guestSearchHtml).not.toContain('Excluir do acervo');

    const historyEntry = makeEntry({ id: 42, status: 'played' });
    const hostHistoryHtml = renderToStaticMarkup(
      <Remote
        initialView="history"
        initialConfig={HOST_CONFIG}
        initialHostVerified={true}
        initialHistory={[historyEntry]}
        initialOpenCardMenuKey="history:42"
        clientId="host-me"
      />,
    );
    expect(hostHistoryHtml).toContain('Excluir do acervo');
    expect(hostHistoryHtml).toContain('aria-label="Excluir Evidências do acervo"');

    const guestHistoryHtml = renderToStaticMarkup(
      <Remote
        initialView="history"
        initialConfig={HOST_CONFIG}
        initialHostVerified={false}
        initialHistory={[historyEntry]}
        initialOpenCardMenuKey="history:42"
        clientId="guest-1"
      />,
    );
    expect(guestHistoryHtml).not.toContain('Excluir do acervo');
  });
});
