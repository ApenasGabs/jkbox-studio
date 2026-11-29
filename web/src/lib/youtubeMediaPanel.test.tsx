import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { YoutubeMediaPanel, youtubeHealthLabel } from '../components/YoutubeMediaPanel';
import type { MediaStatus } from './types';

const makeStatus = (overrides: Partial<MediaStatus> = {}): MediaStatus => ({
  ytdlpVersion: '2026.11.29',
  cookies: { present: false, updatedAt: null, sizeBytes: null },
  youtube: null,
  ...overrides,
});

describe('YoutubeMediaPanel (#92)', () => {
  it('shows version, missing cookies and the upload action when not tested yet', () => {
    const html = renderToStaticMarkup(<YoutubeMediaPanel initialStatus={makeStatus()} onToast={() => {}} />);
    expect(html).toContain('YouTube (downloads)');
    expect(html).toContain('2026.11.29');
    expect(html).toContain('Não configurados');
    expect(html).toContain('Não testado');
    expect(html).toContain('Testar YouTube agora');
    expect(html).toContain('Enviar cookies.txt');
    expect(html).toContain('aria-label="Arquivo cookies.txt do YouTube"');
    expect(html).not.toContain('Remover cookies');
  });

  it('explains a bot check in plain PT-BR, with a non color-only status', () => {
    const html = renderToStaticMarkup(
      <YoutubeMediaPanel
        initialStatus={makeStatus({
          youtube: {
            status: 'bot_check',
            message: 'O YouTube bloqueou o download nesta rede. O Host precisa configurar os cookies do YouTube em Config → Acervo &amp; Rede.',
            checkedAt: 1_700_000_000_000,
          },
        })}
        onToast={() => {}}
      />,
    );
    expect(html).toContain('▲ Bloqueado pelo YouTube');
    expect(html).toContain('O YouTube bloqueou o download nesta rede');
    expect(html).toContain('Último teste:');
    expect(html).not.toMatch(/Sign in to confirm/);
  });

  it('offers replace/remove once cookies are configured and the probe passes', () => {
    const html = renderToStaticMarkup(
      <YoutubeMediaPanel
        initialStatus={makeStatus({
          cookies: { present: true, updatedAt: 1_700_000_000_000, sizeBytes: 2048 },
          youtube: { status: 'ok', message: null, checkedAt: 1_700_000_000_000 },
        })}
        onToast={() => {}}
      />,
    );
    expect(html).toContain('● Funcionando');
    expect(html).toContain('Configurados');
    expect(html).toContain('Trocar cookies.txt');
    expect(html).toContain('Remover cookies');
    expect(html).toContain('min-h-11');
  });

  it('labels every health state', () => {
    expect(youtubeHealthLabel(null)).toBe('Não testado');
    expect(youtubeHealthLabel(makeStatus({ youtube: { status: 'outdated', message: null, checkedAt: 1 } }))).toBe(
      'yt-dlp desatualizado',
    );
    expect(youtubeHealthLabel(makeStatus({ youtube: { status: 'network', message: null, checkedAt: 1 } }))).toBe(
      'Sem conexão',
    );
  });
});
