import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AddToPlaylistModal } from '../components/AddToPlaylistModal';
import { ClearQueueConfirmModal } from '../components/ClearQueueConfirmModal';
import { DeleteTracksConfirmModal } from '../components/DeleteTracksConfirmModal';
import { ExplicitOverrideModal } from '../components/ExplicitOverrideModal';
import { QueueList } from '../components/QueueList';
import { TrackMatchModal } from '../components/TrackMatchModal';
import { TrackMetadataModal } from '../components/TrackMetadataModal';
import { YoutubeRemoteLoginModal } from '../components/YoutubeRemoteLoginModal';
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

  it('garante hierarquia de z-index para modais destrutivos e sub-modais acima de Configurações', () => {
    const deleteHtml = renderToStaticMarkup(
      <DeleteTracksConfirmModal
        target={{ trackIds: ['track-1'], label: 'Evidências' }}
        busy={false}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(deleteHtml).toContain('z-[70]');

    const clearQueueHtml = renderToStaticMarkup(
      <ClearQueueConfirmModal open={true} queueCount={3} busy={false} onClose={() => {}} onConfirm={() => {}} />,
    );
    expect(clearQueueHtml).toContain('z-[70]');

    const explicitHtml = renderToStaticMarkup(
      <ExplicitOverrideModal
        target={{
          result: {
            source: 'local',
            sourceId: 'local-1',
            trackId: 'track-1',
            title: 'Faixa Teste',
            artist: 'Artista',
            durationSec: 180,
            thumbnail: null,
            cached: true,
            playable: true,
            explicit: false,
          },
          playNext: false,
        }}
        busy={false}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(explicitHtml).toContain('z-[60]');

    const matchHtml = renderToStaticMarkup(
      <TrackMatchModal
        track={{
          id: 'track-1',
          title: 'Faixa Teste',
          artist: 'Artista',
          durationSec: 180,
          thumbnail: null,
        }}
        spotifyConfigured={false}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    expect(matchHtml).toContain('z-[60]');

    const metadataHtml = renderToStaticMarkup(
      <TrackMetadataModal
        track={{
          id: 'track-1',
          title: 'Faixa Teste',
          artist: 'Artista',
          album: null,
          genre: null,
          subgenre: null,
          year: null,
          trackNumber: null,
          explicit: false,
          thumbnail: null,
        }}
        categorySuggestions={[]}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    expect(metadataHtml).toContain('z-[60]');

    const playlistHtml = renderToStaticMarkup(
      <AddToPlaylistModal
        track={{ id: 'track-1', title: 'Faixa Teste', artist: 'Artista', thumbnail: null }}
        onClose={() => {}}
        onChanged={() => {}}
        onToast={() => {}}
      />,
    );
    expect(playlistHtml).toContain('z-[60]');

    const youtubeHtml = renderToStaticMarkup(
      <YoutubeRemoteLoginModal open={true} onClose={() => {}} onCompleted={() => {}} onToast={() => {}} />,
    );
    expect(youtubeHtml).toContain('z-[60]');
  });
});
