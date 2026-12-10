import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SourceBadge } from '../components/SourceBadge';
import { Remote } from '../pages/Remote';
import type { SearchResult } from './types';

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

    const html = renderToStaticMarkup(
      <Remote initialView="search" initialResults={[card]} clientId="guest-1" />,
    );
    expect(html).toContain('Evidências');
    expect(html).toContain('Chitãozinho &amp; Xororó');
    expect(html).toContain('Spotify');
    expect(html).toContain('YouTube');
    expect(html.match(/\+ Fila/g)).toHaveLength(1);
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
