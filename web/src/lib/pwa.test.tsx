import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PwaInstallPanel } from '../components/PwaInstallPanel';
import { Remote } from '../pages/Remote';
import {
  __resetPwaRuntimeForTests,
  type BeforeInstallPromptEvent,
  canOfferPwaInstall,
  detectIosPlatform,
  isStandaloneDisplayMode,
  readPwaSnapshot,
  shouldMaintainPwaShell,
  syncPwaHeadAccess,
  triggerPwaInstall,
} from './pwa';
import type { AppConfig } from './types';

afterEach(() => {
  __resetPwaRuntimeForTests();
  vi.unstubAllGlobals();
});

class FakeElement {
  readonly attrs = new Map<string, string>();
  removed = false;

  constructor(
    readonly tagName: string,
    private readonly parentList: FakeElement[],
  ) {}

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  remove(): void {
    this.removed = true;
    const idx = this.parentList.indexOf(this);
    if (idx >= 0) this.parentList.splice(idx, 1);
  }
}

function createFakeDocument() {
  const children: FakeElement[] = [];
  const head = {
    appendChild(el: FakeElement) {
      children.push(el);
      return el;
    },
    querySelector(selector: string): FakeElement | null {
      const exact = selector.match(/^\[data-jkbox-pwa="([^"]+)"\]$/);
      if (!exact) return null;
      return children.find((c) => c.getAttribute('data-jkbox-pwa') === exact[1]) ?? null;
    },
    querySelectorAll(selector: string): FakeElement[] {
      if (selector === '[data-jkbox-pwa]') {
        return children.filter((c) => c.getAttribute('data-jkbox-pwa') !== null);
      }
      return [];
    },
  };

  const doc = {
    head,
    createElement(tag: string) {
      return new FakeElement(tag, children);
    },
  };

  return { doc: doc as unknown as Document, children };
}

const sampleConfig = (hostPinRequired: boolean): AppConfig =>
  ({
    publicUrl: null,
    hostPinRequired,
    audioFormat: 'mp3',
    videoMode: 'off',
    autoDjEnabled: true,
    autoDjMode: 'vibe',
    playbackOutput: { type: 'local' },
    spotify: {
      configured: false,
      connected: false,
      playbackAuthorized: false,
      playlistUrl: null,
      redirectUri: 'https://jkbox.example.com/api/spotify/callback',
    },
    mdns: null,
  }) as unknown as AppConfig;

describe('Detecção de plataforma e modo standalone do PWA', () => {
  it('identifica iPhone, iPad e iPadOS desktop-class sem falsos positivos em Android ou Desktop', () => {
    expect(detectIosPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15', 5)).toBe(true);
    expect(detectIosPlatform('Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15', 5)).toBe(true);
    expect(detectIosPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 5)).toBe(true);
    expect(detectIosPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', 0)).toBe(false);
    expect(detectIosPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0', 5)).toBe(false);
  });

  it('detecta modo standalone via matchMedia ou navigator.standalone e tolera window sem matchMedia', () => {
    expect(isStandaloneDisplayMode(null)).toBe(false);
    expect(isStandaloneDisplayMode({})).toBe(false);
    expect(isStandaloneDisplayMode({ navigator: { standalone: true } })).toBe(true);
    expect(
      isStandaloneDisplayMode({
        matchMedia: (q) => ({ matches: q === '(display-mode: standalone)' }),
      }),
    ).toBe(true);
    expect(
      isStandaloneDisplayMode({
        matchMedia: () => ({ matches: false }),
      }),
    ).toBe(false);
  });
});

describe('Controle de acesso do PWA (exclusivo para Host)', () => {
  it('bloqueia oferta de instalação para convidados comuns e modo convidado embutido no Kiosk', () => {
    expect(canOfferPwaInstall({ hasHostAccess: false })).toBe(false);
    expect(canOfferPwaInstall({ hasHostAccess: true, embedded: true })).toBe(false);
    expect(canOfferPwaInstall({ hasHostAccess: true, embedded: false })).toBe(true);

    expect(shouldMaintainPwaShell({ hasHostAccess: false, standalone: false })).toBe(false);
    expect(shouldMaintainPwaShell({ hasHostAccess: false, standalone: true })).toBe(true);
    expect(shouldMaintainPwaShell({ hasHostAccess: true, embedded: true, standalone: true })).toBe(false);
    expect(shouldMaintainPwaShell({ hasHostAccess: true, embedded: false, standalone: false })).toBe(true);
  });

  it('injeta <link rel="manifest"> e meta tags mobile apenas quando autorizado e remove ao bloquear', () => {
    const { doc, children } = createFakeDocument();

    syncPwaHeadAccess(false, doc);
    expect(children).toHaveLength(0);

    syncPwaHeadAccess(true, doc);
    const manifest = children.find((c) => c.getAttribute('data-jkbox-pwa') === 'manifest');
    const appleIcon = children.find((c) => c.getAttribute('data-jkbox-pwa') === 'apple-icon');
    const appleCapable = children.find((c) => c.getAttribute('data-jkbox-pwa') === 'apple-capable');
    expect(manifest?.getAttribute('href')).toBe('/manifest.webmanifest');
    expect(appleIcon?.getAttribute('href')).toBe('/icons/apple-touch-icon.png');
    expect(appleCapable?.getAttribute('content')).toBe('yes');

    // Quando o usuário volta para Convidado (bloqueia o PIN), o manifest é removido do DOM.
    syncPwaHeadAccess(false, doc);
    expect(children).toHaveLength(0);
  });

  it('executa prompt nativo apenas para Host autorizado e bloqueia execução por convidado', async () => {
    const promptFn = vi.fn().mockResolvedValue(undefined);
    const fakePrompt = {
      prompt: promptFn,
      userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
    } as unknown as BeforeInstallPromptEvent;

    __resetPwaRuntimeForTests({ deferredPrompt: fakePrompt, installed: false });
    expect(readPwaSnapshot().canPromptNatively).toBe(true);

    // Convidado não consegue disparar o prompt mesmo que o navegador tenha emitido o evento.
    expect(await triggerPwaInstall(false)).toBe('dismissed');
    expect(promptFn).not.toHaveBeenCalled();

    // Host dispara o prompt com 1 toque e marca como instalado ao aceitar.
    expect(await triggerPwaInstall(true)).toBe('accepted');
    expect(promptFn).toHaveBeenCalledTimes(1);
    expect(readPwaSnapshot().installed).toBe(true);
  });

  it('retorna modo manual quando não há beforeinstallprompt nativo (ex.: iOS Safari ou HTTP LAN)', async () => {
    __resetPwaRuntimeForTests({ deferredPrompt: null, installed: false });
    expect(await triggerPwaInstall(true)).toBe('manual');
  });
});

describe('Botão Instalar nas Configurações (/remote e PwaInstallPanel)', () => {
  it('oculta completamente Configurações e botão Instalar para convidados sem PIN no /remote', () => {
    const guestHtml = renderToStaticMarkup(
      <Remote
        locationHref="https://jkbox.example.com/remote"
        initialConfig={sampleConfig(true)}
        initialHostVerified={false}
        initialMenuOpen={true}
        initialHostPanelOpen={true}
      />,
    );
    expect(guestHtml).not.toContain('data-remote-settings-btn="true"');
    expect(guestHtml).not.toContain('data-testid="remote-menu-install-btn"');
    expect(guestHtml).not.toContain('data-pwa-install-panel="true"');
    expect(guestHtml).not.toContain('data-pwa-install-btn="true"');
  });

  it('oculta Configurações e botão Instalar no modo convidado embutido sobre o Kiosk', () => {
    const embeddedHtml = renderToStaticMarkup(
      <Remote
        embedded
        onClose={() => {}}
        locationHref="https://jkbox.example.com/"
        initialConfig={sampleConfig(false)}
        initialHostVerified={true}
        initialMenuOpen={true}
        initialHostPanelOpen={true}
      />,
    );
    expect(embeddedHtml).not.toContain('data-remote-settings-btn="true"');
    expect(embeddedHtml).not.toContain('data-testid="remote-menu-install-btn"');
    expect(embeddedHtml).not.toContain('data-pwa-install-panel="true"');
    expect(embeddedHtml).not.toContain('data-pwa-install-btn="true"');
  });

  it('exibe atalhos de Configurações e o botão Instalar para o Host autenticado no /remote', () => {
    const hostHtml = renderToStaticMarkup(
      <Remote
        locationHref="https://jkbox.example.com/remote"
        initialConfig={sampleConfig(true)}
        initialHostVerified={true}
        initialMenuOpen={true}
        initialHostPanelOpen={true}
      />,
    );
    expect(hostHtml).toContain('data-remote-settings-btn="true"');
    expect(hostHtml).toContain('data-testid="remote-menu-install-btn"');
    expect(hostHtml).toContain('Configurações e manejo');
    expect(hostHtml).toContain('data-pwa-install-panel="true"');
    expect(hostHtml).toContain('data-pwa-install-btn="true"');
    expect(hostHtml).toContain('>Instalar<');
  });

  it('renderiza estados Instalado, atualização pendente e bloqueio quando allowed=false no PwaInstallPanel', () => {
    expect(renderToStaticMarkup(<PwaInstallPanel allowed={false} onToast={() => {}} />)).toBe('');

    const installedHtml = renderToStaticMarkup(
      <PwaInstallPanel
        allowed
        onToast={() => {}}
        initialSnapshot={{
          installed: true,
          canPromptNatively: false,
          isIos: false,
          isSecureContext: true,
          swUpdateAvailable: true,
          platformHint: 'installed',
        }}
      />,
    );
    expect(installedHtml).toContain('✓ Instalado');
    expect(installedHtml).not.toContain('data-pwa-install-btn="true"');
    expect(installedHtml).toContain('Atualizar app');
  });
});
