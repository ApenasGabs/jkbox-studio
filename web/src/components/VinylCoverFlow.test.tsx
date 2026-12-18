import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SearchResult, Track } from '../lib/types';
import { VinylCoverFlow, VinylPeekBar } from './VinylCoverFlow';

const sampleTracks: SearchResult[] = [
  {
    source: 'local',
    sourceId: 't-1',
    title: 'Evidências',
    artist: 'Chitãozinho & Xororó',
    album: 'Cowboy do Asfalto',
    durationSec: 270,
    thumbnail: 'https://example.com/1.jpg',
    cached: true,
    trackId: 't-1',
  },
  {
    source: 'local',
    sourceId: 't-2',
    title: 'Anna Júlia',
    artist: 'Los Hermanos',
    album: 'Los Hermanos',
    durationSec: 212,
    thumbnail: 'https://example.com/2.jpg',
    cached: true,
    trackId: 't-2',
  },
];

const playingTrack: Track = {
  id: 't-1',
  source: 'local',
  sourceId: 't-1',
  title: 'Evidências',
  artist: 'Chitãozinho & Xororó',
  album: 'Cowboy do Asfalto',
  durationSec: 270,
  thumbnail: 'https://example.com/1.jpg',
  status: 'ready',
  progress: 1,
  error: null,
};

describe('VinylCoverFlow & VinylPeekBar', () => {
  it('renders Cover Flow center & adjacent covers with 44px touch targets and reduced-motion classes', () => {
    const html = renderToStaticMarkup(
      <VinylCoverFlow
        tracks={sampleTracks}
        addingKey={null}
        onPlayNow={() => {}}
        onAddToQueue={() => {}}
      />,
    );

    expect(html).toContain('data-testid="vinyl-cover-flow"');
    expect(html).toContain('data-testid="cover-flow-center"');
    expect(html).toContain('data-testid="cover-flow-item-1"');
    expect(html).toContain('motion-reduce:transform-none');
    expect(html).toContain('min-h-11');
    expect(html).toContain('Tocar em seguida');
    expect(html).toContain('+ Fila');
    expect(html).toContain('1 / 2');
  });

  it('filters tracks by filterQuery and renders empty state when nothing matches', () => {
    const filteredHtml = renderToStaticMarkup(
      <VinylCoverFlow
        tracks={sampleTracks}
        filterQuery="Los Hermanos"
        addingKey={null}
        onPlayNow={() => {}}
        onAddToQueue={() => {}}
      />,
    );
    expect(filteredHtml).toContain('Anna Júlia');
    expect(filteredHtml).toContain('1 / 1');

    const emptyHtml = renderToStaticMarkup(
      <VinylCoverFlow
        tracks={sampleTracks}
        filterQuery="inexistente"
        addingKey={null}
        onPlayNow={() => {}}
        onAddToQueue={() => {}}
      />,
    );
    expect(emptyHtml).toContain('data-testid="vinyl-cover-flow-empty"');
    expect(emptyHtml).toContain('Nenhuma faixa encontrada na estante');
  });

  it('renders VinylPeekBar with current track, progress bar, and Palco Vivo return action', () => {
    const html = renderToStaticMarkup(
      <VinylPeekBar
        track={playingTrack}
        playing
        progressPct={42}
        onTogglePlay={() => {}}
        onReturnToStage={() => {}}
      />,
    );

    expect(html).toContain('data-testid="vinyl-peek-bar"');
    expect(html).toContain('Evidências');
    expect(html).toContain('width:42%');
    expect(html).toContain('Palco Vivo');
    expect(html).toContain('Pausar faixa atual');
  });
});
