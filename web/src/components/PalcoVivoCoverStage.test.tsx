import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Track, TrackLyrics } from '../lib/types';
import { PalcoVivoCoverStage } from './PalcoVivoCoverStage';

const sampleTrack: Track = {
  id: 'track-1',
  source: 'youtube',
  sourceId: 'yt-1',
  title: 'Tempo Perdido',
  artist: 'Legião Urbana',
  album: 'Dois',
  year: 1986,
  durationSec: 300,
  thumbnail: 'https://example.com/cover.jpg',
  status: 'ready',
  progress: 1,
  error: null,
};

const sampleLyrics: TrackLyrics = {
  trackId: 'track-1',
  source: 'lrclib',
  instrumental: false,
  plainLyrics: 'Todos os dias quando acordo',
  syncedLrc: '[00:05.00]Todos os dias quando acordo\n[00:10.00]Não tenho mais o tempo que passou',
  offsetMs: 0,
  fetchedAt: 0,
};

describe('PalcoVivoCoverStage', () => {
  it('renders boxless display title, artist, album/year, and requester info', () => {
    const html = renderToStaticMarkup(
      <PalcoVivoCoverStage
        track={sampleTrack}
        requesterName="Maria"
        cinemaMode={false}
        playing
        lyrics={null}
        currentTimeSec={0}
      />,
    );

    expect(html).toContain('data-testid="kiosk-palco-vivo-cover"');
    expect(html).toContain('jk-font-display');
    expect(html).toContain('Tempo Perdido');
    expect(html).toContain('Legião Urbana · Dois (1986)');
    expect(html).toContain('pedido por Maria');
  });

  it('renders foreground synced-lyrics preview when active LRC line is reached', () => {
    const html = renderToStaticMarkup(
      <PalcoVivoCoverStage
        track={sampleTrack}
        requesterName="Maria"
        cinemaMode={false}
        playing
        lyrics={sampleLyrics}
        currentTimeSec={6}
      />,
    );

    expect(html).toContain('data-testid="palco-vivo-lyrics-preview"');
    expect(html).toContain('Todos os dias quando acordo');
    expect(html).toContain('Não tenho mais o tempo que passou');
  });
});
