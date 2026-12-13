import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DownloadQueuePanel } from '../components/DownloadQueuePanel';
import { QueueList } from '../components/QueueList';
import { TrackMatchModal } from '../components/TrackMatchModal';
import { Remote } from '../pages/Remote';
import {
  buildMatchSearchQuery,
  buildTrackLinksPatch,
  extractSpotifyUriInput,
  extractYoutubeIdInput,
  matchTargetFromDownloadEntry,
  matchTargetFromResult,
  matchTargetFromTrack,
} from './trackMatch';
import type { AppConfig, DownloadQueueEntry, JukeboxState, QueueEntry, SearchResult, Track } from './types';

const SAMPLE_TRACK: Track = {
  id: 'yt:dQw4w9WgXcQ',
  source: 'youtube',
  sourceId: 'dQw4w9WgXcQ',
  title: 'Never Gonna Give You Up',
  artist: 'Rick Astley',
  album: 'Whenever You Need Somebody',
  durationSec: 213,
  thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
  youtubeId: 'dQw4w9WgXcQ',
  spotifyUri: null,
  status: 'ready',
  progress: 1,
  error: null,
};

const HOST_CONFIG: AppConfig = {
  hostPinRequired: false,
  publicUrl: 'http://localhost:3000',
  audioFormat: 'mp3',
  videoMode: 'cache',
  autoDjEnabled: false,
  playbackOutput: { type: 'local' },
  spotify: {
    configured: true,
    connected: true,
    playbackAuthorized: true,
    playlistId: null,
    playlistUrl: null,
    redirectUri: null,
  },
};

const GUEST_CONFIG: AppConfig = {
  ...HOST_CONFIG,
  hostPinRequired: true,
};

describe('trackMatch helpers (#141)', () => {
  it('extracts YouTube 11-char IDs from URLs and raw IDs', () => {
    expect(extractYoutubeIdInput('dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYoutubeIdInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12s')).toBe('dQw4w9WgXcQ');
    expect(extractYoutubeIdInput('https://youtu.be/dQw4w9WgXcQ?si=abc')).toBe('dQw4w9WgXcQ');
    expect(extractYoutubeIdInput('https://youtube.com/shorts/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYoutubeIdInput('https://music.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYoutubeIdInput('https://example.com/not-youtube')).toBeNull();
    expect(extractYoutubeIdInput('too-short')).toBeNull();
  });

  it('extracts Spotify track URIs from URIs, URLs and 22-char IDs', () => {
    expect(extractSpotifyUriInput('spotify:track:4cOdK2wGLETKBW3PvgPWqT')).toBe('spotify:track:4cOdK2wGLETKBW3PvgPWqT');
    expect(extractSpotifyUriInput('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=xyz')).toBe(
      'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
    );
    expect(extractSpotifyUriInput('https://open.spotify.com/intl-pt/track/4cOdK2wGLETKBW3PvgPWqT')).toBe(
      'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
    );
    expect(extractSpotifyUriInput('4cOdK2wGLETKBW3PvgPWqT')).toBe('spotify:track:4cOdK2wGLETKBW3PvgPWqT');
    expect(extractSpotifyUriInput('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M')).toBeNull();
  });

  it('builds valid PATCH /api/tracks/:id/links payloads for YouTube and Spotify', () => {
    const ytCandidate: SearchResult = {
      source: 'youtube',
      sourceId: 'abc12345678',
      title: 'Clipe Oficial',
      artist: 'Canal Oficial',
      durationSec: 210,
    };
    expect(
      buildTrackLinksPatch({
        tab: 'youtube',
        selectedCandidate: ytCandidate,
        directUrl: '',
        updateSpotifyMetadata: true,
      }),
    ).toEqual({ ok: true, patch: { youtubeId: 'abc12345678' } });

    expect(
      buildTrackLinksPatch({
        tab: 'youtube',
        selectedCandidate: ytCandidate,
        directUrl: 'https://youtu.be/xyz98765432',
        updateSpotifyMetadata: true,
      }),
    ).toEqual({ ok: true, patch: { youtubeId: 'xyz98765432' } });

    const spCandidate: SearchResult = {
      source: 'spotify',
      sourceId: '4cOdK2wGLETKBW3PvgPWqT',
      title: 'Never Gonna Give You Up',
      artist: 'Rick Astley',
      spotifyUri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
    };
    expect(
      buildTrackLinksPatch({
        tab: 'spotify',
        selectedCandidate: spCandidate,
        directUrl: '',
        updateSpotifyMetadata: false,
      }),
    ).toEqual({
      ok: true,
      patch: { spotifyUri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT', updateSpotifyMetadata: false },
    });

    expect(
      buildTrackLinksPatch({
        tab: 'youtube',
        selectedCandidate: null,
        directUrl: '',
        updateSpotifyMetadata: true,
      }),
    ).toEqual({
      ok: false,
      error: 'Selecione um vídeo nos resultados ou cole uma URL do YouTube.',
    });
  });

  it('normalizes Track and SearchResult into TrackMatchTarget and builds clean search query', () => {
    const fromTrack = matchTargetFromTrack(SAMPLE_TRACK);
    expect(fromTrack.youtubeId).toBe('dQw4w9WgXcQ');
    expect(fromTrack.spotifyUri).toBeNull();
    expect(buildMatchSearchQuery(fromTrack)).toBe('Rick Astley Never Gonna Give You Up');

    expect(
      matchTargetFromResult({
        source: 'local',
        sourceId: 'track-1',
        title: 'Evidências',
        artist: 'Chitãozinho & Xororó',
      }),
    ).toBeNull();

    const fromResult = matchTargetFromResult({
      source: 'spotify',
      sourceId: '4cOdK2wGLETKBW3PvgPWqT',
      trackId: 'sp:4cOdK2wGLETKBW3PvgPWqT',
      title: 'Never Gonna Give You Up',
      artist: 'Rick Astley',
      cached: true,
    });
    expect(fromResult?.id).toBe('sp:4cOdK2wGLETKBW3PvgPWqT');
    expect(fromResult?.spotifyUri).toBe('spotify:track:4cOdK2wGLETKBW3PvgPWqT');
  });
});

describe('TrackMatchModal & Remote Host actions (#141)', () => {
  it('renders TrackMatchModal with YouTube and Spotify tabs, direct URL field, and Spotify metadata option', () => {
    const target = matchTargetFromTrack(SAMPLE_TRACK);
    const ytHtml = renderToStaticMarkup(
      <TrackMatchModal track={target} initialTab="youtube" spotifyConfigured onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    expect(ytHtml).toContain('Corrigir clipe / Casar Spotify');
    expect(ytHtml).toContain('YouTube (Clipe)');
    expect(ytHtml).toContain('Spotify (Casar faixa)');
    expect(ytHtml).toContain('YouTube: dQw4w9WgXcQ');
    expect(ytHtml).toContain('Ou cole a URL / ID do YouTube');
    expect(ytHtml).toContain('Salvar clipe YouTube');

    const spHtml = renderToStaticMarkup(
      <TrackMatchModal track={target} initialTab="spotify" spotifyConfigured onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    expect(spHtml).toContain('Ou cole a URL / URI do Spotify');
    expect(spHtml).toContain('Atualizar capa, título, artista e álbum oficiais do Spotify');
    expect(spHtml).toContain('Casar com Spotify');
  });

  it('exposes Corrigir / Casar in Now Playing and QueueList only in Host mode', () => {
    const entry: QueueEntry = {
      id: 1,
      trackId: SAMPLE_TRACK.id,
      requesterId: 'guest-1',
      requesterName: 'Ana',
      addedAt: 1000,
      votes: 0,
      voters: [],
      pinnedByHost: false,
      boostChance: 0,
      track: SAMPLE_TRACK,
    };
    const state: JukeboxState = {
      nowPlaying: { item: entry, startedAt: 1000, positionSec: 10, paused: false },
      queue: [{ ...entry, id: 2 }],
    };

    const hostHtml = renderToStaticMarkup(
      <Remote initialConfig={HOST_CONFIG} initialState={state} initialView="queue" clientId="host-1" />,
    );
    expect(hostHtml).toContain('Corrigir / Casar');
    expect(hostHtml).toContain('Mais ações para Never Gonna Give You Up');

    const guestHtml = renderToStaticMarkup(
      <Remote initialConfig={GUEST_CONFIG} initialState={state} initialView="queue" clientId="guest-2" />,
    );
    expect(guestHtml).not.toContain('Corrigir / Casar');

    const queueWithMatch = renderToStaticMarkup(
      <QueueList queue={[entry]} downloads={{}} onMatchTrack={vi.fn()} />,
    );
    expect(queueWithMatch).toContain('Mais ações para Never Gonna Give You Up');
  });

  it('renders TrackMatchModal in failed-replacement mode and builds target from DownloadQueueEntry (#165)', () => {
    const dlEntry: DownloadQueueEntry = {
      trackId: 't-err-1',
      title: 'Música com Erro',
      artist: 'Banda X',
      thumbnail: null,
      status: 'error',
      progress: 0,
      error: 'Erro no YouTube',
      priority: 'normal',
      queuePosition: null,
      youtubeId: 'badYtId0001',
      spotifyUri: null,
      playlistIds: [],
      playlistNames: [],
    };
    const target = matchTargetFromDownloadEntry(dlEntry);
    expect(target.status).toBe('error');
    expect(target.youtubeId).toBe('badYtId0001');

    const html = renderToStaticMarkup(
      <TrackMatchModal track={target} initialTab="youtube" spotifyConfigured onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    expect(html).toContain('Escolher outra versão');
    expect(html).toContain('Baixar esta versão');
    expect(html).toContain('Ou cole a URL / ID do YouTube');

    const spFailedHtml = renderToStaticMarkup(
      <TrackMatchModal track={target} initialTab="spotify" spotifyConfigured onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    expect(spFailedHtml).toContain('Escolher outra versão');
    expect(spFailedHtml).toContain('Baixar esta versão');
  });

  it('uses live error status override for Meus pedidos and opens modal as Escolher outra versão (#174)', () => {
    const staleDownloadingTrack: Track = {
      ...SAMPLE_TRACK,
      id: 'yt:liveErr0001',
      title: 'Pedido Com Erro Ao Vivo',
      status: 'downloading',
      progress: 0.4,
      error: null,
    };
    const targetWithLiveError = matchTargetFromTrack(staleDownloadingTrack, 'error');
    expect(targetWithLiveError.status).toBe('error');

    const modalHtml = renderToStaticMarkup(
      <TrackMatchModal
        track={targetWithLiveError}
        initialTab="youtube"
        spotifyConfigured
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    expect(modalHtml).toContain('Escolher outra versão');
    expect(modalHtml).not.toContain('Corrigir clipe / Casar Spotify');

    const entry: QueueEntry = {
      id: 42,
      trackId: staleDownloadingTrack.id,
      requesterId: 'host-1',
      requesterName: 'Host',
      addedAt: 1000,
      votes: 0,
      voters: [],
      pinnedByHost: false,
      boostChance: 0,
      track: staleDownloadingTrack,
    };
    const remoteHtml = renderToStaticMarkup(
      <Remote
        initialConfig={HOST_CONFIG}
        initialState={{ nowPlaying: null, queue: [entry] }}
        initialDownloads={{ [staleDownloadingTrack.id]: { status: 'error', progress: 0, error: 'Falha YouTube' } }}
        initialView="queue"
        clientId="host-1"
      />,
    );
    expect(remoteHtml).toContain('aria-label="Escolher outra versão para Pedido Com Erro Ao Vivo"');
    expect(remoteHtml).toContain('aria-label="Remover Pedido Com Erro Ao Vivo do acervo"');
  });

  it('renders failed-track actions in DownloadQueuePanel (Acervo) only for failed entries (#174)', () => {
    const failedEntry: DownloadQueueEntry = {
      trackId: 't-fail',
      title: 'Faixa Quebrada',
      artist: 'Banda Erro',
      thumbnail: null,
      status: 'error',
      progress: 0,
      error: 'Video unavailable',
      priority: 'normal',
      queuePosition: null,
      youtubeId: 'brokenYt001',
      spotifyUri: null,
      playlistIds: [],
      playlistNames: [],
    };
    const runningEntry: DownloadQueueEntry = {
      trackId: 't-run',
      title: 'Faixa Baixando',
      artist: 'Banda Ok',
      thumbnail: null,
      status: 'downloading',
      progress: 0.5,
      error: null,
      priority: 'urgent',
      queuePosition: 0,
      youtubeId: 'runYtId0001',
      spotifyUri: null,
      playlistIds: [],
      playlistNames: [],
    };
    const waitingEntry: DownloadQueueEntry = {
      trackId: 't-wait',
      title: 'Faixa Na Espera',
      artist: 'Banda Espera',
      thumbnail: null,
      status: 'pending',
      progress: 0,
      error: null,
      priority: 'normal',
      queuePosition: 1,
      youtubeId: 'waitYtId001',
      spotifyUri: null,
      playlistIds: [],
      playlistNames: [],
    };

    const html = renderToStaticMarkup(
      <DownloadQueuePanel
        version={1}
        initialEntries={[runningEntry, waitingEntry, failedEntry]}
        onToast={vi.fn()}
        onChooseAlternative={vi.fn()}
        onDeleteTrack={vi.fn()}
      />,
    );

    expect(html).toContain('aria-label="Tentar baixar de novo: Faixa Quebrada"');
    expect(html).toContain('aria-label="Escolher outra versão para Faixa Quebrada"');
    expect(html).toContain('aria-label="Remover Faixa Quebrada do acervo"');
    expect(html).toContain('aria-label="Baixar agora: Faixa Na Espera"');
    expect(html).not.toContain('aria-label="Escolher outra versão para Faixa Baixando"');
    expect(html).not.toContain('aria-label="Escolher outra versão para Faixa Na Espera"');
    expect(html).not.toContain('aria-label="Remover Faixa Na Espera do acervo"');

    // Live WebSocket error on a previously running entry also surfaces the failed controls
    const liveErrHtml = renderToStaticMarkup(
      <DownloadQueuePanel
        version={2}
        initialEntries={[runningEntry]}
        liveDownloads={{ 't-run': { status: 'error', progress: 0, error: 'Falhou ao vivo' } }}
        onToast={vi.fn()}
        onChooseAlternative={vi.fn()}
        onDeleteTrack={vi.fn()}
      />,
    );
    expect(liveErrHtml).toContain('aria-label="Escolher outra versão para Faixa Baixando"');
    expect(liveErrHtml).toContain('aria-label="Remover Faixa Baixando do acervo"');
  });
});
