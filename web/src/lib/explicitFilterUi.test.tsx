import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ExplicitBadge, formatExplicitSourceLabel } from '../components/ExplicitBadge';
import {
  filterResultsByExplicit,
  GuestExplicitBanner,
  HostExplicitFilterBar,
} from '../components/ExplicitFilterBanner';
import { ExplicitOverrideModal } from '../components/ExplicitOverrideModal';
import { LibraryMaintenancePanel } from '../components/HostControls';
import { PalcoVivoCoverStage } from '../components/PalcoVivoCoverStage';
import { QueueList } from '../components/QueueList';
import { TrackMetadataModal } from '../components/TrackMetadataModal';
import { UnifiedHostSettings } from '../components/UnifiedHostSettings';
import { Remote } from '../pages/Remote';
import { evaluateGuestLimit } from './guestLimits';
import type { AppConfig, QueueEntry, SearchResult, Track } from './types';

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: 'track-1',
    source: 'youtube',
    sourceId: 'yt-1',
    title: 'Faixa Teste',
    artist: 'Artista Teste',
    album: 'Álbum Teste',
    genre: 'Rap',
    subgenre: null,
    genreManual: false,
    explicit: false,
    explicitManual: false,
    explicitSource: null,
    year: 2024,
    trackNumber: 1,
    durationSec: 210,
    thumbnail: 'https://example.com/cover.jpg',
    youtubeId: 'yt-1',
    spotifyUri: null,
    status: 'ready',
    progress: 1,
    error: null,
    ...overrides,
  };
}

function makeQueueEntry(id: number, trackOverrides: Partial<Track> = {}): QueueEntry {
  const track = makeTrack({ id: `track-${id}`, ...trackOverrides });
  return {
    id,
    trackId: track.id,
    requesterId: 'guest-1',
    requesterName: 'Convidado',
    addedAt: 1000,
    finishedAt: null,
    status: 'queued',
    votes: 0,
    voters: [],
    pinnedByHost: false,
    boostChance: 0,
    track,
  };
}

const baseConfig: AppConfig = {
  publicUrl: null,
  hostPinRequired: false,
  audioFormat: 'mp3',
  videoMode: 'off',
  autoDjEnabled: true,
  playbackOutput: { type: 'local' },
  spotify: { configured: false, connected: false, playbackAuthorized: false, playlistId: null, playlistUrl: null, redirectUri: null },
  explicitFilter: {
    blockExplicit: true,
    hideExplicitWhenBlocked: false,
    autoRemoveQueuedOnBlock: false,
  },
};

describe('Explicit Content Filter UI v2.1 (#208)', () => {
  it('1. ExplicitBadge and evaluateGuestLimit block explicit tracks for guests only', () => {
    const badgeHtml = renderToStaticMarkup(<ExplicitBadge variant="blocked" />);
    expect(badgeHtml).toContain('aria-label="Conteúdo explícito"');
    expect(badgeHtml).toContain('>E<');

    const explicitResult: SearchResult = {
      source: 'spotify',
      sourceId: 'sp-1',
      title: 'Explicit Song',
      artist: 'MC',
      explicit: true,
    };

    const guestBlock = evaluateGuestLimit(explicitResult, {
      isHost: false,
      explicitFilter: { blockExplicit: true, hideExplicitWhenBlocked: false, autoRemoveQueuedOnBlock: false },
      clientId: 'guest-1',
      nowPlaying: null,
      queue: [],
    });
    expect(guestBlock?.reason).toBe('explicit_blocked');
    expect(guestBlock?.title).toContain('Bloqueada pelo Host');

    const hostBlock = evaluateGuestLimit(explicitResult, {
      isHost: true,
      explicitFilter: { blockExplicit: true, hideExplicitWhenBlocked: false, autoRemoveQueuedOnBlock: false },
      clientId: 'host',
      nowPlaying: null,
      queue: [],
    });
    expect(hostBlock).toBeNull();
  });

  it('2. GuestExplicitBanner & filterResultsByExplicit handle Boards 01 and 02', () => {
    const items: SearchResult[] = [
      { source: 'local', sourceId: '1', title: 'Clean Song', artist: 'A', explicit: false },
      { source: 'local', sourceId: '2', title: 'Explicit Song', artist: 'B', explicit: true },
    ];

    // Board 01: visible + blocked
    const board1 = filterResultsByExplicit(items, {
      isHost: false,
      explicitFilter: { blockExplicit: true, hideExplicitWhenBlocked: false, autoRemoveQueuedOnBlock: false },
      hideExplicitLocal: false,
    });
    expect(board1.visible).toHaveLength(2);
    expect(board1.hiddenExplicitCount).toBe(0);

    const banner1Html = renderToStaticMarkup(
      <GuestExplicitBanner
        explicitFilter={{ blockExplicit: true, hideExplicitWhenBlocked: false, autoRemoveQueuedOnBlock: false }}
        hideExplicitLocal={false}
        onToggleHideLocal={() => {}}
        hiddenCount={0}
      />,
    );
    expect(banner1Html).toContain('Explícitas bloqueadas');
    expect(banner1Html).toContain('Ocultar');

    // Board 02: hidden locally
    const board2 = filterResultsByExplicit(items, {
      isHost: false,
      explicitFilter: { blockExplicit: true, hideExplicitWhenBlocked: false, autoRemoveQueuedOnBlock: false },
      hideExplicitLocal: true,
    });
    expect(board2.visible).toHaveLength(1);
    expect(board2.hiddenExplicitCount).toBe(1);

    const banner2Html = renderToStaticMarkup(
      <GuestExplicitBanner
        explicitFilter={{ blockExplicit: true, hideExplicitWhenBlocked: false, autoRemoveQueuedOnBlock: false }}
        hideExplicitLocal={true}
        onToggleHideLocal={() => {}}
        hiddenCount={1}
      />,
    );
    expect(banner2Html).toContain('1 música explícita ocultada');
    expect(banner2Html).toContain('Mostrar');

    // Remote guest search view renders blocked subtitle and E badge
    const remoteGuestHtml = renderToStaticMarkup(
      <Remote
        embedded
        initialConfig={baseConfig}
        initialHostVerified={false}
        initialView="search"
        initialResults={items}
      />,
    );
    expect(remoteGuestHtml).toContain('Bloqueada pelo Host');
    expect(remoteGuestHtml).toContain('data-testid="explicit-badge"');
  });

  it('3. Host Now Playing mark-on-fly and QueueList explicit banner + E? quick action (Board 03)', () => {
    const nowPlayingEntry = makeQueueEntry(1, { explicit: false, explicitSource: null });
    const queuedExplicit = makeQueueEntry(2, { explicit: true, explicitSource: 'spotify' });
    const queuedUnknown = makeQueueEntry(3, { explicit: false, explicitSource: null });

    const remoteHostHtml = renderToStaticMarkup(
      <Remote
        initialConfig={baseConfig}
        initialHostVerified={true}
        initialState={{
          nowPlaying: { item: nowPlayingEntry, startedAt: 1000, positionSec: 10, paused: false },
          queue: [queuedExplicit, queuedUnknown],
        }}
      />,
    );
    expect(remoteHostHtml).toContain('Sem tag nas bases');
    expect(remoteHostHtml).toContain('Marcar explícita');
    expect(remoteHostHtml).toContain('Explícita e pular');

    const queueHtml = renderToStaticMarkup(
      <QueueList
        queue={[queuedExplicit, queuedUnknown]}
        downloads={{}}
        explicitFilterBlockActive={true}
        onClearExplicitQueue={() => {}}
        onMarkExplicit={() => {}}
      />,
    );
    expect(queueHtml).toContain('data-testid="queue-explicit-banner"');
    expect(queueHtml).toContain('1 música explícita pendente na fila');
    expect(queueHtml).toContain('data-testid="queue-clear-explicit-btn"');
    expect(queueHtml).toContain('data-testid="queue-mark-explicit-3"');
    expect(queueHtml).toContain('E?');
  });

  it('4. ExplicitOverrideModal & HostExplicitFilterBar render Board 04 override flow', () => {
    const modalHtml = renderToStaticMarkup(
      <ExplicitOverrideModal
        target={{
          result: {
            source: 'local',
            sourceId: '1',
            trackId: 'track-1',
            title: 'Faixa Pesada',
            artist: 'MC Teste',
            explicit: true,
            explicitSource: 'spotify',
          },
          playNext: false,
          explicitSource: 'spotify',
        }}
        busy={false}
        onClose={() => {}}
        onConfirm={() => {}}
        onUnmarkExplicit={() => {}}
      />,
    );
    expect(modalHtml).toContain('Tocar mesmo assim');
    expect(modalHtml).toContain('Cancelar');
    expect(modalHtml).toContain('Detectado via Spotify');
    expect(modalHtml).toContain('Não é explícita? Remover marcação E desta faixa');

    const filterBarHtml = renderToStaticMarkup(
      <HostExplicitFilterBar value="explicit" onChange={() => {}} />,
    );
    expect(filterBarHtml).toContain('Tudo');
    expect(filterBarHtml).toContain('Só Limpas');
    expect(filterBarHtml).toContain('Explícitas (E)');
  });

  it('5. UnifiedHostSettings Palco & Festa renders Conteúdo explícito (E) switches and quick actions (Board 05)', () => {
    const settingsHtml = renderToStaticMarkup(
      <UnifiedHostSettings
        variant="remote"
        config={baseConfig}
        playbackOutput={{ type: 'local' }}
        currentTitle="Faixa Atual"
        spotifyVolume={80}
        onSpotifyVolumeChange={() => {}}
        accessTargets={{ qrUrl: 'http://localhost:3000', activeMode: 'ip', mdnsRemoteUrl: null, ipRemoteUrl: 'http://localhost:3000', alternateUrl: null, canToggleMode: false }}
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
        explicitFilter={{ blockExplicit: true, hideExplicitWhenBlocked: false, autoRemoveQueuedOnBlock: true }}
        explicitQueuedCount={2}
        currentTrackExplicit={true}
      />,
    );
    expect(settingsHtml).toContain('Conteúdo explícito (E)');
    expect(settingsHtml).toContain('data-testid="switch-block-explicit"');
    expect(settingsHtml).toContain('data-testid="switch-hide-explicit"');
    expect(settingsHtml).toContain('data-testid="switch-autoremove-explicit"');
    expect(settingsHtml).toContain('data-testid="settings-skip-explicit-btn"');
    expect(settingsHtml).toContain('data-testid="settings-clear-explicit-btn"');
  });

  it('6. TrackMetadataModal, LibraryMaintenancePanel & PalcoVivoCoverStage render explicit metadata (Board 06)', () => {
    expect(formatExplicitSourceLabel('deezer')).toBe('Detectado via Deezer');
    expect(formatExplicitSourceLabel('itunes')).toBe('Detectado via iTunes');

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
          thumbnail: null,
          explicit: true,
          explicitManual: true,
          explicitSource: 'manual',
        }}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    expect(metadataHtml).toContain('data-testid="metadata-explicit-switch"');
    expect(metadataHtml).toContain('Trava manual');
    expect(metadataHtml).toContain('data-testid="metadata-detect-explicit-btn"');
    expect(metadataHtml).toContain('Reconsultar bases agora');

    const maintenanceHtml = renderToStaticMarkup(
      <LibraryMaintenancePanel
        onCatalogChanged={() => {}}
        run={async () => {}}
      />,
    );
    expect(maintenanceHtml).toContain('Classificar conteúdo explícito nas bases');
    expect(maintenanceHtml).toContain('data-testid="detect-library-explicit-btn"');
    expect(maintenanceHtml).toContain('Analisar agora');

    const palcoHtml = renderToStaticMarkup(
      <PalcoVivoCoverStage
        track={makeTrack({ explicit: true })}
        requesterName="Maria"
        cinemaMode={false}
        playing={true}
        lyrics={null}
        currentTimeSec={0}
        explicitFilterBlockActive={true}
      />,
    );
    expect(palcoHtml).toContain('data-testid="explicit-badge"');
    expect(palcoHtml).toContain('Auto-DJ Modo Família');
  });
});
