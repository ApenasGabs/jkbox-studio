import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatPlaybackToggleLabel, toggleActivePlayback } from '../components/HostControls';
import { RemoteHostPanel } from '../components/RemoteHostPanel';
import { SpotifyConnectSelector } from '../components/SpotifyConnectSelector';
import { SpotifyFollowSidebar } from '../components/SpotifyFollowSidebar';
import { api } from './api';
import type { AppConfig, PlaybackOutput, SpotifyFollowState, Track } from './types';

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: 'tr-1',
    source: 'spotify',
    sourceId: 'sp-1',
    title: 'One More Time',
    artist: 'Daft Punk',
    album: 'Discovery',
    genre: null,
    subgenre: null,
    genreManual: false,
    year: 2001,
    trackNumber: 1,
    durationSec: 320,
    thumbnail: null,
    youtubeId: 'yt-1',
    videoPath: null,
    status: 'ready',
    progress: 1,
    error: null,
    ...overrides,
  };
}

function makeConfig(): AppConfig {
  return {
    publicUrl: null,
    hostPinRequired: false,
    audioFormat: 'm4a',
    videoMode: 'cache',
    autoDjEnabled: false,
    playbackOutput: { type: 'local' },
    spotify: {
      configured: true,
      connected: true,
      playbackAuthorized: true,
      playbackReadAuthorized: true,
      playlistId: null,
      playlistUrl: null,
      redirectUri: null,
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Spotify Follow UI helpers and components', () => {
  it('makes toggleActivePlayback a strict no-op in spotify_follow mode', async () => {
    const pauseSpy = vi.spyOn(api, 'spotifyPause').mockResolvedValue({ ok: true, paused: true });
    const resumeSpy = vi.spyOn(api, 'spotifyResume').mockResolvedValue({ ok: true, paused: false });
    const kioskSpy = vi.fn().mockResolvedValue(undefined);
    const followOutput: PlaybackOutput = { type: 'spotify_follow', deviceName: 'Echo da Sala' };

    expect(formatPlaybackToggleLabel(followOutput, false)).toBe('Acompanhar Spotify · Echo da Sala (somente leitura)');
    await toggleActivePlayback(followOutput, false, kioskSpy);
    await toggleActivePlayback(followOutput, true, kioskSpy);

    expect(pauseSpy).not.toHaveBeenCalled();
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(kioskSpy).not.toHaveBeenCalled();
  });

  it('renders Modo (Espelho, Local, Alto-falantes Spotify) directly and hides speaker list/volume in Espelho and Local', () => {
    const followHtml = renderToStaticMarkup(
      <SpotifyConnectSelector
        config={makeConfig()}
        playbackOutput={{ type: 'spotify_follow', deviceName: 'iPhone do Gabs' }}
        volume={80}
        onVolumeChange={() => {}}
      />,
    );

    expect(followHtml).toContain('data-testid="playback-mode-selector"');
    expect(followHtml).toContain('data-testid="spotify-follow-button"');
    expect(followHtml).toContain('data-testid="playback-mode-local-button"');
    expect(followHtml).toContain('data-testid="playback-mode-spotify-button"');
    expect(followHtml).toContain('Espelho');
    expect(followHtml).toContain('Local');
    expect(followHtml).toContain('Alto-falantes Spotify');
    expect(followHtml).toContain('Observando iPhone do Gabs');
    expect(followHtml).toContain('Ativo');
    expect(followHtml).not.toContain('<details');
    expect(followHtml).not.toContain('Trocar saída');
    expect(followHtml).not.toContain('data-testid="spotify-speakers-panel"');
    expect(followHtml).not.toContain('data-testid="spotify-refresh-devices-button"');
    expect(followHtml).not.toContain('Volume do Spotify Connect');

    const localHtml = renderToStaticMarkup(
      <SpotifyConnectSelector
        config={makeConfig()}
        playbackOutput={{ type: 'local' }}
        volume={80}
        onVolumeChange={() => {}}
      />,
    );
    expect(localHtml).not.toContain('data-testid="spotify-speakers-panel"');
    expect(localHtml).not.toContain('data-testid="spotify-refresh-devices-button"');
    expect(localHtml).not.toContain('Volume do Spotify Connect');

    const spotifyHtml = renderToStaticMarkup(
      <SpotifyConnectSelector
        config={makeConfig()}
        playbackOutput={{ type: 'spotify', deviceId: 'dev-1', deviceName: 'Sala' }}
        volume={80}
        onVolumeChange={() => {}}
      />,
    );
    expect(spotifyHtml).toContain('data-testid="spotify-speakers-panel"');
    expect(spotifyHtml).toContain('data-testid="spotify-refresh-devices-button"');
    expect(spotifyHtml).toContain('Volume do Spotify Connect');
  });

  it('hides play/pause and skip controls in RemoteHostPanel while spotify_follow is active', () => {
    const html = renderToStaticMarkup(
      <RemoteHostPanel
        config={makeConfig()}
        playbackOutput={{ type: 'spotify_follow', deviceName: 'Echo da Sala' }}
        paused={false}
        currentTitle="One More Time"
        spotifyVolume={80}
        onSpotifyVolumeChange={() => {}}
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

    expect(html).toContain('data-testid="host-panel-follow-readonly"');
    expect(html).toContain('Modo Espelho ativo');
    expect(html).not.toContain('data-testid="host-panel-play-pause"');
    expect(html).not.toContain('Pular faixa');
  });

  it('renders SpotifyFollowSidebar with current track, lookahead video statuses, and preserved queue note', () => {
    const follow: SpotifyFollowState = {
      active: true,
      deviceName: 'iPhone do Gabs',
      nowPlaying: {
        track: makeTrack({ id: 'cur', title: 'Around The World', videoPath: null, status: 'downloading', progress: 0.45 }),
        positionSec: 30,
        paused: false,
        updatedAt: Date.now(),
      },
      upNext: [
        makeTrack({ id: 'n1', title: 'Aerodynamic', videoPath: '/music/n1.video.mp4' }),
        makeTrack({ id: 'n2', title: 'Digital Love', videoPath: null, status: 'pending', progress: 0 }),
      ],
    };

    const html = renderToStaticMarkup(
      <SpotifyFollowSidebar
        follow={follow}
        downloads={{}}
        preservedQueueCount={2}
        onOpenSettings={() => {}}
      />,
    );

    expect(html).toContain('iPhone do Gabs');
    expect(html).toContain('Around The World');
    expect(html).toContain('Baixando 45%');
    expect(html).toContain('Aerodynamic');
    expect(html).toContain('Vídeo pronto');
    expect(html).toContain('Digital Love');
    expect(html).toContain('Preparando vídeo…');
    expect(html).toContain('2 faixas');
  });
});
