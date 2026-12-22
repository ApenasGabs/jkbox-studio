import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RemoteHostPanel } from '../components/RemoteHostPanel';
import { SpotifyConnectSelector } from '../components/SpotifyConnectSelector';
import { ToastBanner } from '../components/Toast';
import { Remote } from '../pages/Remote';
import { buildGuestHistory } from './remoteGuestHistory';
import type { AppConfig, JukeboxState, MediaStatus, QueueEntry, Track } from './types';

function makeTrack(id: string, overrides: Partial<Track> = {}): Track {
  return {
    id,
    source: 'youtube',
    sourceId: `yt-${id}`,
    title: `Música ${id}`,
    artist: 'Artista Teste',
    album: null,
    genre: 'Rock',
    subgenre: 'Indie Rock',
    genreManual: false,
    year: 2024,
    trackNumber: null,
    durationSec: 210,
    thumbnail: null,
    youtubeId: `yt-${id}`,
    videoPath: null,
    status: 'ready',
    progress: 1,
    error: null,
    ...overrides,
  };
}

function makeHistoryEntry(id: number, trackId: string, requesterName = 'Gabriel'): QueueEntry {
  return {
    id,
    trackId,
    track: makeTrack(trackId),
    requesterId: 'guest-1',
    requesterName,
    finishedAt: 1_700_000_100_000 + id * 1000,
    status: 'played',
    votes: 0,
    voters: [],
    boostChance: 0,
    addedAt: 1_700_000_000_000 + id * 1000,
    pinnedByHost: false,
  };
}

const BASE_CONFIG: AppConfig = {
  publicUrl: null,
  hostPinRequired: true,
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

describe('Remote Fase 3 — Visão de convidado limpa e melhorias do Host (#144)', () => {
  it('buildGuestHistory deduplicates by source:sourceId and caps at 20 items', () => {
    const entries: QueueEntry[] = [];
    for (let i = 1; i <= 25; i++) {
      entries.push(makeHistoryEntry(i, `t-${i}`));
    }
    // Add duplicates of t-1 and t-2
    entries.unshift(makeHistoryEntry(99, 't-1'));
    entries.splice(5, 0, makeHistoryEntry(98, 't-2'));

    const result = buildGuestHistory(entries);
    expect(result).toHaveLength(20);
    expect(result[0].id).toBe(99);
    const keys = result.map((e) => `${e.track.source}:${e.track.sourceId}`);
    expect(new Set(keys).size).toBe(20);
  });

  it('hides technical device jargon, source badges and subgenres for guests', () => {
    const state: JukeboxState = {
      nowPlaying: {
        item: makeHistoryEntry(1, 'np-1', 'Ana'),
        startedAt: Date.now(),
        positionSec: 10,
        paused: false,
      },
      queue: [],
    };
    const html = renderToStaticMarkup(
      <Remote
        initialView="history"
        initialConfig={{
          ...BASE_CONFIG,
          playbackOutput: { type: 'spotify', deviceId: 'dev-1', deviceName: 'Echo da Sala' },
        }}
        initialState={state}
        initialHistory={[makeHistoryEntry(10, 'h-1', 'Mariana Oliveira')]}
      />,
    );

    expect(html).toContain('Tocando no Spotify');
    expect(html).not.toContain('Acompanhando · Echo da Sala');
    expect(html).not.toContain('Spotify Connect');
    expect(html).not.toContain('no disco');
    expect(html).toContain('Rock');
    expect(html).not.toContain('Indie Rock');
    expect(html).toContain('Pedir de novo');
    expect(html).toContain('por Mariana Oliveira');
  });

  it('uses unified Host nomenclature and shows Host health card when YouTube is blocked', () => {
    const blockedStatus: MediaStatus = {
      ytdlpVersion: '2026.01.01',
      poToken: { active: true, version: '1.0.0' },
      kioskLogin: { connected: false, account: null, loginOpen: false, supported: true, updatedAt: null },
      cookies: { present: false, updatedAt: null, sizeBytes: null },
      youtube: {
        status: 'bot_check',
        message: 'O YouTube bloqueou o download de músicas novas agora.',
        checkedAt: Date.now(),
      },
    };

    const html = renderToStaticMarkup(
      <RemoteHostPanel
        config={BASE_CONFIG}
        playbackOutput={{ type: 'local' }}
        paused={false}
        currentTitle={null}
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
        onOpenYoutubeRemoteLogin={() => {}}
        onClose={() => {}}
        initialMediaStatus={blockedStatus}
      />,
    );

    expect(html).toContain('Configurações · Host');
    expect(html).not.toContain('Controlador Principal');
    expect(html).toContain('data-testid="host-health-card"');
    expect(html).toContain('YouTube bloqueado: atualize os cookies');
    expect(html).toContain('Atualizar cookies');
  });

  it('groups Acervo maintenance tools under collapsible Manutenção and simplifies Spotify Connect output', () => {
    const libraryHtml = renderToStaticMarkup(
      <RemoteHostPanel
        config={BASE_CONFIG}
        playbackOutput={{ type: 'local' }}
        paused={false}
        currentTitle={null}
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
        initialTab="dj"
      />,
    );
    expect(libraryHtml).toContain('Auto-DJ e Mistura IA');
    expect(libraryHtml).toContain('Fila de downloads');
    expect(libraryHtml).toContain('Gerenciar playlists');
    expect(libraryHtml).toContain('Sincronizar capas e letras');

    const spotifyHtml = renderToStaticMarkup(
      <SpotifyConnectSelector
        config={BASE_CONFIG}
        playbackOutput={{ type: 'spotify', deviceId: 'dev-1', deviceName: 'Sala' }}
        volume={75}
        onVolumeChange={() => {}}
      />,
    );
    expect(spotifyHtml).toContain('data-testid="spotify-active-output"');
    expect(spotifyHtml).toContain('Sala');
    expect(spotifyHtml).toContain('Modo');
    expect(spotifyHtml).toContain('Espelho');
    expect(spotifyHtml).toContain('Local');
    expect(spotifyHtml).toContain('Alto-falantes Spotify');
    expect(spotifyHtml).not.toContain('Trocar saída');
  });

  it('positions ToastBanner at bottom so it never covers the header logo', () => {
    const html = renderToStaticMarkup(<ToastBanner text="Modo Host ativado" />);
    expect(html).toContain('bottom-20');
    expect(html).not.toContain('top-4');
  });
});
