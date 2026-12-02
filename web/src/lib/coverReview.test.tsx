import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaylistManagerPanel } from '../components/PlaylistManagerPanel';
import { api } from './api';
import { coverReviewMessage } from './coverReview';
import type { PlaylistSummary } from './types';

const playlist = (overrides: Partial<PlaylistSummary> = {}): PlaylistSummary => ({
  id: 'pl-1',
  name: 'Radio',
  description: null,
  source: 'spotify',
  sourceId: '37i9dQZF1E8ABWfNWImBVL',
  thumbnail: null,
  trackCount: 3,
  cover: null,
  createdAt: 0,
  updatedAt: 0,
  ...overrides,
});

describe('coverReviewMessage (#85)', () => {
  it('reports fixed and unresolved covers', () => {
    expect(coverReviewMessage({ checked: 5, updated: 3, unchanged: 1, failed: 1 }, 'em "Radio"')).toBe(
      '3 capa(s) corrigida(s) · 1 sem capa oficial encontrada em "Radio"',
    );
  });

  it('tells the Host when nothing needed fixing', () => {
    expect(coverReviewMessage({ checked: 4, updated: 0, unchanged: 4, failed: 0 }, 'no acervo')).toBe(
      'Todas as capas já estavam corretas no acervo',
    );
    expect(coverReviewMessage({ checked: 0, updated: 0, unchanged: 0, failed: 0 }, 'no acervo')).toBe(
      'Nenhuma faixa para revisar no acervo',
    );
  });
});

describe('Revisar capas actions (#85)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows "Revisar capas" only for playlists with tracks', () => {
    const html = renderToStaticMarkup(
      <PlaylistManagerPanel
        playlists={[playlist(), playlist({ id: 'pl-2', name: 'Vazia', trackCount: 0 })]}
        onChanged={() => {}}
        onToast={() => {}}
      />,
    );
    expect(html).toContain('aria-label="Revisar capas da playlist Radio"');
    expect(html).not.toContain('aria-label="Revisar capas da playlist Vazia"');
  });

  it.each([
    ['playlist', () => api.reviewPlaylistCovers('pl 1'), '/api/playlists/pl%201/review-covers'],
    ['library', () => api.reviewLibraryCovers(), '/api/library/review-covers'],
  ])('%s review POSTs with the Host PIN', async (_name, call, expectedUrl) => {
    const body = { checked: 2, updated: 1, unchanged: 1, failed: 0 };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'jkbox.hostPin' ? '4321' : null),
      setItem: () => {},
    });

    await expect(call()).resolves.toMatchObject(body);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(expectedUrl);
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('x-host-pin')).toBe('4321');
  });
});
