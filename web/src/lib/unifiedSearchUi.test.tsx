import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SourceBadge } from '../components/SourceBadge';
import { Remote } from '../pages/Remote';
import { isResultCached, mergeMaterializedResult, resolvePlaylistTrackForResult } from './catalog';
import type { AppConfig, DownloadTrackOutcome, SearchResult, Track } from './types';

describe('unified search UI (#95)', () => {
  it('SourceBadge renders multiple available source pills in canonical order without duplicating Acervo/no disco', () => {
    const html = renderToStaticMarkup(
      <SourceBadge source="youtube" sources={['youtube', 'spotify', 'local']} cached />,
    );
    expect(html).toContain('Acervo');
    expect(html).toContain('Spotify');
    expect(html).toContain('YouTube');
    expect(html).not.toContain('no disco');
    const acervoIdx = html.indexOf('Acervo');
    const spotifyIdx = html.indexOf('Spotify');
    const youtubeIdx = html.indexOf('YouTube');
    expect(acervoIdx).toBeLessThan(spotifyIdx);
    expect(spotifyIdx).toBeLessThan(youtubeIdx);
  });

  it('Remote shows a single unified card with Spotify + YouTube badges and one + Fila action', () => {
    const card: SearchResult = {
      source: 'youtube',
      sourceId: 'ytOffEvid11',
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      durationSec: 279,
      spotifyUri: 'spotify:track:spEvid1',
      availableSources: ['spotify', 'youtube'],
      playable: true,
    };

    const hostHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialResults={[card]}
        initialHostVerified
        initialConfig={{
          publicUrl: null,
          hostPinRequired: true,
          audioFormat: 'm4a',
          videoMode: 'cache',
          autoDjEnabled: false,
          playbackOutput: { type: 'local' },
          spotify: {
            configured: true,
            connected: false,
            playbackAuthorized: false,
            playlistId: null,
            playlistUrl: null,
            redirectUri: null,
          },
        }}
        clientId="host-1"
      />,
    );
    expect(hostHtml).toContain('Evidências');
    expect(hostHtml).toContain('Chitãozinho &amp; Xororó');
    expect(hostHtml).toContain('Spotify');
    expect(hostHtml).toContain('YouTube');
    expect(hostHtml.match(/\+ Fila/g)).toHaveLength(1);

    const guestHtml = renderToStaticMarkup(
      <Remote initialView="search" initialResults={[card]} clientId="guest-1" />,
    );
    expect(guestHtml).toContain('Evidências');
    expect(guestHtml).not.toContain('>Spotify<');
    expect(guestHtml).not.toContain('>YouTube<');
  });

  it('Remote renders "Nenhum resultado para \'…\'" after an empty search and keeps the initial hint before searching', () => {
    const emptySearchHtml = renderToStaticMarkup(
      <Remote initialView="search" initialResults={[]} initialSearchedQuery="asdkjhqwe" clientId="guest-1" />,
    );
    expect(emptySearchHtml).toContain("Nenhum resultado para &#x27;asdkjhqwe&#x27;");
    expect(emptySearchHtml).not.toContain('Busque por nome ou cole um link');

    const initialHtml = renderToStaticMarkup(
      <Remote initialView="search" initialResults={[]} initialSearchedQuery={null} clientId="guest-1" />,
    );
    expect(initialHtml).toContain('Busque por nome ou cole um link');
    expect(initialHtml).not.toContain('Nenhum resultado para');
  });

  it('distinguishes source filter chips from the Buscar CTA and separates Karaokê as a switch modifier', () => {
    const html = renderToStaticMarkup(<Remote initialView="search" clientId="guest-1" />);
    expect(html).toContain('role="group" aria-label="Fonte da busca"');
    expect(html).toContain('data-testid="search-karaoke-toggle"');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    // Active source chip uses white pill (bg-white text-zinc-900) instead of competing with solid bg-accent Buscar CTA
    expect(html).toContain('border-white bg-white font-semibold text-zinc-900');
  });
});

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

describe('search quick library & playlist actions (#141)', () => {
  const uncachedCard: SearchResult = {
    source: 'youtube',
    sourceId: 'ytOffEvid11',
    title: 'Evidências',
    artist: 'Chitãozinho & Xororó',
    durationSec: 279,
    spotifyUri: 'spotify:track:spEvid1',
    availableSources: ['spotify', 'youtube'],
    cached: false,
    playable: true,
  };

  it('shows the ... menu with "Baixar para o acervo" and "+ Playlist" for uncached results in host mode without polluting the card', () => {
    const closedHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialResults={[uncachedCard]}
        initialConfig={HOST_CONFIG}
        initialHostVerified
        clientId="host-1"
      />,
    );
    expect(closedHtml).toContain('Mais ações para Evidências');
    expect(closedHtml).toContain('A seguir');
    expect(closedHtml).toContain('+ Fila');
    expect(closedHtml).not.toContain('role="menu"');

    const openHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialResults={[uncachedCard]}
        initialConfig={HOST_CONFIG}
        initialHostVerified
        initialOpenCardMenuKey="search:youtube:ytOffEvid11"
        clientId="host-1"
      />,
    );
    expect(openHtml).toContain('role="menu"');
    expect(openHtml).toContain('Baixar para o acervo');
    expect(openHtml).toContain('+ Playlist');
    expect(openHtml).not.toContain('Editar metadados');
  });

  it('hides "Baixar para o acervo" and keeps "+ Playlist" and "Editar metadados" when the search result is already cached', () => {
    const cachedCard: SearchResult = {
      ...uncachedCard,
      trackId: 'track-cached-1',
      cached: true,
    };
    const html = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialResults={[cachedCard]}
        initialConfig={HOST_CONFIG}
        initialHostVerified
        initialOpenCardMenuKey="search:youtube:ytOffEvid11"
        clientId="host-1"
      />,
    );
    expect(html).not.toContain('Baixar para o acervo');
    expect(html).toContain('Editar metadados');
    expect(html).toContain('+ Playlist');
  });

  it('does not expose host-only library/playlist actions to guests', () => {
    const html = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialResults={[uncachedCard]}
        initialConfig={HOST_CONFIG}
        initialHostVerified={false}
        clientId="guest-1"
      />,
    );
    expect(html).not.toContain('Mais ações para Evidências');
    expect(html).not.toContain('Baixar para o acervo');
    expect(html).not.toContain('+ Playlist');
  });

  it('materializes an uncached search result before opening AddToPlaylistModal without calling enqueue', async () => {
    const track: Track = {
      id: 'track-new-1',
      source: 'youtube',
      sourceId: 'ytOffEvid11',
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      album: null,
      durationSec: 279,
      thumbnail: 'https://img.example/evid.jpg',
      status: 'downloading',
      progress: 0,
      error: null,
    };
    const downloadToLibrary = vi.fn(async (): Promise<DownloadTrackOutcome> => ({ track, cached: false }));

    const resolved = await resolvePlaylistTrackForResult(uncachedCard, downloadToLibrary);
    expect(downloadToLibrary).toHaveBeenCalledTimes(1);
    expect(downloadToLibrary).toHaveBeenCalledWith({ result: uncachedCard });
    expect(resolved.pickerTrack).toEqual({
      id: 'track-new-1',
      title: 'Evidências',
      artist: 'Chitãozinho & Xororó',
      thumbnail: 'https://img.example/evid.jpg',
    });

    const updated = mergeMaterializedResult(uncachedCard, resolved.outcome!);
    expect(updated.trackId).toBe('track-new-1');
    expect(updated.cached).toBe(false);
    expect(isResultCached(updated)).toBe(false);

    const readyTrack: SearchResult = { ...updated, cached: true };
    const cachedResolved = await resolvePlaylistTrackForResult(readyTrack, downloadToLibrary);
    expect(downloadToLibrary).toHaveBeenCalledTimes(1);
    expect(cachedResolved.outcome).toBeNull();
    expect(cachedResolved.pickerTrack.id).toBe('track-new-1');
    expect(isResultCached({ ...uncachedCard, source: 'local' })).toBe(true);
  });
});
