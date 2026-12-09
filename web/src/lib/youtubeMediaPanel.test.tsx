import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { YoutubeMediaPanel, formatYoutubeAccountLabel, youtubeHealthLabel } from '../components/YoutubeMediaPanel';
import {
  buildYoutubeLoginQrUrl,
  takeYoutubeLoginParamFromUrl,
  YoutubeRemoteLoginModal,
} from '../components/YoutubeRemoteLoginModal';
import type { MediaStatus } from './types';

const makeStatus = (overrides: Partial<MediaStatus> = {}): MediaStatus => ({
  ytdlpVersion: '2026.11.29',
  poToken: { active: true, version: '2.0.2' },
  kioskLogin: {
    connected: false,
    account: null,
    updatedAt: null,
    loginOpen: false,
    supported: true,
  },
  cookies: { present: false, updatedAt: null, sizeBytes: null },
  youtube: null,
  ...overrides,
});

describe('YoutubeMediaPanel (#92, #105)', () => {
  it('shows PO token status, TV login button, secondary account recommendation and collapsed Advanced cookies.txt', () => {
    const html = renderToStaticMarkup(<YoutubeMediaPanel initialStatus={makeStatus()} onToast={() => {}} />);
    expect(html).toContain('YouTube (downloads)');
    expect(html).toContain('Token automático: ativo');
    expect(html).toContain('(v2.0.2)');
    expect(html).toContain('Não conectada');
    expect(html).toContain('2026.11.29');
    expect(html).toContain('Testar YouTube agora');
    expect(html).toContain('Entrar no YouTube pela TV');
    expect(html).toContain('conta secundária');
    expect(html).toContain('Avançado (enviar cookies.txt manual)');
    expect(html).toContain('Enviar cookies.txt');
    expect(html).toContain('aria-label="Arquivo cookies.txt do YouTube"');
    expect(html).not.toContain('Remover cookies');
  });

  it('shows connected TV account and logout button when signed in on the Kiosk TV', () => {
    const html = renderToStaticMarkup(
      <YoutubeMediaPanel
        initialStatus={makeStatus({
          poToken: { active: false, version: null },
          kioskLogin: {
            connected: true,
            account: 'festa@secondary.test',
            updatedAt: 1_700_000_000_000,
            loginOpen: true,
            supported: true,
          },
          youtube: { status: 'ok', message: null, checkedAt: 1_700_000_000_000 },
        })}
        onToast={() => {}}
      />,
    );
    expect(html).toContain('Token automático: inativo');
    expect(html).toContain('Conectado ao YouTube ✓ (conta festa@secondary.test)');
    expect(html).toContain('Concluir login na TV');
    expect(html).toContain('>Sair<');
  });

  it('explains a bot check in plain PT-BR, with a non color-only status', () => {
    const html = renderToStaticMarkup(
      <YoutubeMediaPanel
        initialStatus={makeStatus({
          youtube: {
            status: 'bot_check',
            message:
              'O YouTube bloqueou o IP desta rede mesmo com o token automático ativo. Use "Entrar no YouTube pela TV" (recomendado usar uma conta secundária).',
            checkedAt: 1_700_000_000_000,
          },
        })}
        onToast={() => {}}
      />,
    );
    expect(html).toContain('▲ Bloqueado pelo YouTube');
    expect(html).toContain('O YouTube bloqueou o IP desta rede');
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

  it('labels every health and account state', () => {
    expect(youtubeHealthLabel(null)).toBe('Não testado');
    expect(youtubeHealthLabel(makeStatus({ youtube: { status: 'outdated', message: null, checkedAt: 1 } }))).toBe(
      'yt-dlp desatualizado',
    );
    expect(youtubeHealthLabel(makeStatus({ youtube: { status: 'network', message: null, checkedAt: 1 } }))).toBe(
      'Sem conexão',
    );
    expect(
      formatYoutubeAccountLabel(
        makeStatus({
          kioskLogin: { connected: true, account: 'x@gmail.com', updatedAt: 1, loginOpen: false, supported: true },
        }),
      ),
    ).toBe('Conectado ao YouTube ✓ (conta x@gmail.com)');
  });

  it('uses phone-first button label on /remote and renders interactive login modal + QR helpers (#125)', () => {
    const panelHtml = renderToStaticMarkup(
      <YoutubeMediaPanel initialStatus={makeStatus()} onToast={() => {}} onOpenRemoteLogin={() => {}} />,
    );
    expect(panelHtml).toContain('Entrar no YouTube pelo celular');

    expect(buildYoutubeLoginQrUrl('http://jkbox.local/remote')).toBe('http://jkbox.local/remote?youtubeLogin=1');
    expect(buildYoutubeLoginQrUrl('http://192.168.1.50/remote?pin=1234')).toBe(
      'http://192.168.1.50/remote?pin=1234&youtubeLogin=1',
    );
    expect(takeYoutubeLoginParamFromUrl('http://jkbox.local/remote?youtubeLogin=1')).toBe(true);
    expect(takeYoutubeLoginParamFromUrl('http://jkbox.local/remote')).toBe(false);

    const modalHtml = renderToStaticMarkup(
      <YoutubeRemoteLoginModal open onClose={() => {}} onCompleted={() => {}} onToast={() => {}} />,
    );
    expect(modalHtml).toContain('Entrar no YouTube pelo celular');
    expect(modalHtml).toContain('Modo senha');
    expect(modalHtml).toContain('Enter ↵');
    expect(modalHtml).toContain('Já concluí, validar agora');
  });
});
