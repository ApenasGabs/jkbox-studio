import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatGuestDisplayName,
  GUEST_DEFAULT_NAME,
  GuestMenu,
  handleGuestMenuKeyDown,
  isOutsideGuestMenu,
  normalizeGuestName,
  persistGuestName,
  REMOTE_MENU_PANEL_ID,
  RemoteSettingsMenu,
} from '../components/RemoteSettingsMenu';
import { Remote } from '../pages/Remote';
import { getName, hasPromptedGuestName, markGuestNamePrompted, setName } from './api';
import type { AppConfig, JukeboxState } from './types';

const CONFIG_WITH_PIN: AppConfig = {
  publicUrl: 'http://jkbox.local',
  hostPinRequired: true,
  audioFormat: 'm4a',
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

const EMPTY_STATE: JukeboxState = {
  nowPlaying: null,
  queue: [],
};

function hasMinTouchClass(className: string): boolean {
  return /(?:^|\s)(?:min-h-11|min-h-\[44px\]|h-11|h-12|h-14)(?=\s|$)/.test(className);
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('RemoteSettingsMenu & unified /remote hamburger menu (#177, #186)', () => {
  const originalLocalStorage = globalThis.localStorage;

  afterEach(() => {
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', {
        value: originalLocalStorage,
        configurable: true,
        writable: true,
      });
    }
  });

  it('keeps /remote header clean for both Guest and Host with a single right-anchored hamburger trigger', () => {
    for (const hostVerified of [false, true]) {
      const html = renderToStaticMarkup(
        <Remote
          initialView="search"
          initialConfig={CONFIG_WITH_PIN}
          initialState={EMPTY_STATE}
          initialHostVerified={hostVerified}
          clientId={hostVerified ? 'host-1' : 'guest-1'}
        />,
      );

      const headerMatch = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/);
      expect(headerMatch).not.toBeNull();
      const headerHtml = headerMatch![1];

      expect(headerHtml).toContain('ml-auto flex items-center justify-end');
      expect(headerHtml).toContain('data-testid="remote-menu-trigger"');
      expect(headerHtml).toContain('aria-label="Menu e configurações"');
      expect(headerHtml).toContain('aria-expanded="false"');
      // aria-controls must NOT be rendered when closed
      expect(headerHtml).not.toContain(`aria-controls="${REMOTE_MENU_PANEL_ID}"`);
      expect(headerHtml).not.toContain('data-testid="remote-menu-panel"');
      // No loose settings/host/downloads buttons cluttering the header
      expect(headerHtml).not.toContain('data-remote-settings-btn="true"');
      expect(headerHtml).not.toContain('data-host-state=');
      expect(headerHtml).not.toContain('data-testid="remote-downloads-badge"');
    }
  });

  it('opens unified menu in Guest mode in read-only profile mode without auto-opening name input, with connection status and Entrar no modo Host', () => {
    const html = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialConfig={CONFIG_WITH_PIN}
        initialState={EMPTY_STATE}
        initialHostVerified={false}
        initialMenuOpen={true}
        clientId="guest-1"
      />,
    );

    expect(html).toContain('data-testid="remote-menu-trigger"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain(`aria-controls="${REMOTE_MENU_PANEL_ID}"`);
    expect(html).toContain(`id="${REMOTE_MENU_PANEL_ID}"`);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('shadow-lg');
    expect(html).not.toContain('shadow-2xl');
    expect(html).toContain('data-testid="remote-menu-role-badge"');
    expect(html).toContain('>Convidado<');
    expect(html).toContain('data-testid="remote-menu-current-name"');
    expect(html).toContain(`>${GUEST_DEFAULT_NAME}<`);
    // Read-only profile section with Editar button, name input must NOT be open by default
    expect(html).toContain('data-testid="remote-menu-profile-readonly"');
    expect(html).toContain('data-testid="remote-menu-edit-name-btn"');
    expect(html).toContain('aria-label="Editar nome"');
    expect(html).toContain('>Editar<');
    expect(html).not.toContain('data-testid="remote-menu-name-input"');
    expect(html).not.toContain('data-testid="remote-menu-save-btn"');
    expect(html).not.toContain('data-testid="remote-menu-clear-btn"');
    expect(html).not.toContain('data-testid="remote-menu-cancel-btn"');
    expect(html).toContain('data-testid="remote-menu-connection"');
    expect(html).toContain('data-testid="remote-menu-host-btn"');
    expect(html).toContain('data-host-state="locked"');
    expect(html).toContain('Entrar no modo Host');
    // Guests must NOT see Host management shortcuts or PWA install
    expect(html).not.toContain('data-testid="remote-menu-host-section"');
    expect(html).not.toContain('data-testid="remote-menu-install-btn"');
  });

  it('opens unified menu in Host mode in read-only profile mode with direct Host tab shortcuts, downloads badge, Spotify badge, PWA install, and Bloquear modo Host', () => {
    const spotifyConfig: AppConfig = {
      ...CONFIG_WITH_PIN,
      playbackOutput: { type: 'spotify', deviceId: 'dev-1', deviceName: 'Sala TV' },
    };
    const hostHtml = renderToStaticMarkup(
      <Remote
        locationHref="https://jkbox.example.com/remote"
        initialView="search"
        initialConfig={spotifyConfig}
        initialState={EMPTY_STATE}
        initialDownloads={{
          'dl-1': { status: 'downloading', progress: 0.4, error: null },
          'dl-2': { status: 'downloading', progress: 0, error: null },
        }}
        initialHostVerified={true}
        initialMenuOpen={true}
        initialName="DJ Gabs"
        clientId="host-1"
      />,
    );

    // Trigger badge reflects active downloads and keeps WCAG 2.5.3 accessible name
    expect(hostHtml).toContain('data-testid="remote-menu-trigger-downloads"');
    expect(hostHtml).toContain('aria-label="Menu e configurações (2 downloads ativos)"');

    // Panel has Host role badge AND read-only profile mode by default
    expect(hostHtml).toContain('>Host<');
    expect(hostHtml).toContain('>DJ Gabs<');
    expect(hostHtml).toContain('data-testid="remote-menu-profile-readonly"');
    expect(hostHtml).toContain('data-testid="remote-menu-edit-name-btn"');
    expect(hostHtml).not.toContain('data-testid="remote-menu-name-input"');

    // Host management shortcuts (4 unified pillars with badges in correct places)
    expect(hostHtml).toContain('data-testid="remote-menu-host-section"');
    expect(hostHtml).toContain('data-testid="remote-menu-tab-stage"');
    expect(hostHtml).toContain('Palco &amp; Festa');
    expect(hostHtml).toContain('Standby, Rádio local');
    expect(hostHtml).toContain('data-testid="remote-menu-tab-dj"');
    expect(hostHtml).toContain('DJ &amp; Acervo');
    expect(hostHtml).toContain('data-testid="remote-downloads-badge"');
    expect(hostHtml).toContain('2 baixando');
    expect(hostHtml).toContain('data-testid="remote-menu-tab-sources"');
    expect(hostHtml).toContain('Fontes');
    expect(hostHtml).toContain('Sala TV');
    expect(hostHtml).toContain('data-testid="remote-menu-tab-system"');
    expect(hostHtml).toContain('Acesso &amp; Sistema');
    expect(hostHtml).toContain('data-testid="remote-menu-install-btn"');
    expect(hostHtml).toContain('Instalar app na tela inicial');

    // Host lock toggle
    expect(hostHtml).toContain('data-testid="remote-menu-host-btn"');
    expect(hostHtml).toContain('data-host-state="unlocked"');
    expect(hostHtml).toContain('Bloquear modo Host');
  });

  it('renders name editor on demand with input, Salvar, Limpar, and Cancelar when editing is active', () => {
    const editingHtml = renderToStaticMarkup(
      <RemoteSettingsMenu
        name="Lucas"
        onSaveName={() => {}}
        connected={true}
        initialOpen={true}
        initialEditingName={true}
      />,
    );

    expect(editingHtml).not.toContain('data-testid="remote-menu-profile-readonly"');
    expect(editingHtml).not.toContain('data-testid="remote-menu-edit-name-btn"');
    expect(editingHtml).toContain('data-testid="remote-menu-name-form"');
    expect(editingHtml).toContain('data-testid="remote-menu-name-input"');
    expect(editingHtml).toContain('value="Lucas"');
    expect(editingHtml).toContain('data-testid="remote-menu-save-btn"');
    expect(editingHtml).toContain('>Salvar<');
    expect(editingHtml).toContain('data-testid="remote-menu-clear-btn"');
    expect(editingHtml).toContain('>Limpar<');
    expect(editingHtml).toContain('data-testid="remote-menu-cancel-btn"');
    expect(editingHtml).toContain('>Cancelar<');
  });

  it('hides Host mode action when embedded on Kiosk or when hostPinRequired is false', () => {
    const embeddedHtml = renderToStaticMarkup(
      <Remote
        embedded
        initialView="search"
        initialConfig={CONFIG_WITH_PIN}
        initialState={EMPTY_STATE}
        initialGuestMenuOpen={true}
        clientId="guest-kiosk"
      />,
    );
    expect(embeddedHtml).toContain('data-testid="remote-menu-panel"');
    expect(embeddedHtml).not.toContain('data-testid="remote-menu-host-btn"');

    const noPinHtml = renderToStaticMarkup(
      <GuestMenu
        name="Lucas"
        onSaveName={() => {}}
        connected={true}
        canEnterHostMode={false}
        initialOpen={true}
      />,
    );
    expect(noPinHtml).toContain('>Lucas<');
    expect(noPinHtml).not.toContain('data-testid="remote-menu-host-btn"');
  });

  it('persists display name from "Convidado" to a custom name via setName/localStorage and supports clearing back', () => {
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    });

    expect(getName()).toBe('');
    expect(formatGuestDisplayName(getName())).toBe('Convidado');
    expect(hasPromptedGuestName()).toBe(false);

    const saved = persistGuestName('  Maria Clara  ', {
      setStorageName: setName,
      markPrompted: markGuestNamePrompted,
    });
    expect(saved).toBe('Maria Clara');
    expect(getName()).toBe('Maria Clara');
    expect(hasPromptedGuestName()).toBe(true);

    const updatedHtml = renderToStaticMarkup(
      <RemoteSettingsMenu
        name={getName()}
        onSaveName={() => {}}
        connected={true}
        initialOpen={true}
        initialEditingName={true}
      />,
    );
    expect(updatedHtml).toContain('>Maria Clara<');
    expect(updatedHtml).toContain('value="Maria Clara"');

    const cleared = persistGuestName('   ', {
      setStorageName: setName,
      markPrompted: markGuestNamePrompted,
    });
    expect(cleared).toBe('');
    expect(getName()).toBe('');
    expect(formatGuestDisplayName(getName())).toBe('Convidado');

    const longName = 'A'.repeat(60);
    expect(normalizeGuestName(longName)).toHaveLength(40);
  });

  it('handles Escape dismissal and outside-click detection cleanly', () => {
    const onClose = vi.fn();
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();

    expect(
      handleGuestMenuKeyDown(
        { key: 'Enter', defaultPrevented: false, preventDefault, stopPropagation },
        onClose,
      ),
    ).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    expect(
      handleGuestMenuKeyDown(
        { key: 'Escape', defaultPrevented: true, preventDefault, stopPropagation },
        onClose,
      ),
    ).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    expect(
      handleGuestMenuKeyDown(
        { key: 'Escape', defaultPrevented: false, preventDefault, stopPropagation },
        onClose,
      ),
    ).toBe(true);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    const insideNode = {} as Node;
    const outsideNode = {} as Node;
    const fakeContainer = { contains: (node: Node | null) => node === insideNode };
    expect(isOutsideGuestMenu(fakeContainer, insideNode as unknown as EventTarget)).toBe(false);
    expect(isOutsideGuestMenu(fakeContainer, outsideNode as unknown as EventTarget)).toBe(true);
    expect(isOutsideGuestMenu(null, outsideNode as unknown as EventTarget)).toBe(false);
  });

  it('enforces >=44px touch targets on all interactive controls inside RemoteSettingsMenu (read-only and editing)', () => {
    const hostReadonlyHtml = renderToStaticMarkup(
      <RemoteSettingsMenu
        name="Ana"
        onSaveName={() => {}}
        connected={false}
        isHost={true}
        hostVerified={true}
        canLockHostMode={true}
        onLockHostMode={() => {}}
        onOpenHostTab={() => {}}
        downloadsActive={3}
        spotifyBadge="Sala"
        canInstallPwa={true}
        onInstallPwa={() => {}}
        initialOpen={true}
      />,
    );

    expect(hostReadonlyHtml).toContain('reconectando');
    expect(hostReadonlyHtml).toContain('data-testid="remote-menu-edit-name-btn"');
    expect(hostReadonlyHtml).toContain('data-testid="remote-menu-install-btn"');

    const readonlyTags = [...hostReadonlyHtml.matchAll(/<(button|input|a)\b[^>]*>/g)].map((m) => m[0]);
    expect(readonlyTags.length).toBeGreaterThanOrEqual(9);
    for (const tag of readonlyTags) {
      const classMatch = tag.match(/class="([^"]*)"/);
      expect(classMatch, `Expected class attribute on ${tag}`).not.toBeNull();
      expect(hasMinTouchClass(classMatch![1]), `Expected >=44px touch target class on ${tag}`).toBe(true);
    }

    const hostEditingHtml = renderToStaticMarkup(
      <RemoteSettingsMenu
        name="Ana"
        onSaveName={() => {}}
        connected={true}
        isHost={true}
        hostVerified={true}
        canLockHostMode={true}
        onLockHostMode={() => {}}
        onOpenHostTab={() => {}}
        initialOpen={true}
        initialEditingName={true}
      />,
    );

    expect(hostEditingHtml).toContain('data-testid="remote-menu-cancel-btn"');
    const editingTags = [...hostEditingHtml.matchAll(/<(button|input|a)\b[^>]*>/g)].map((m) => m[0]);
    expect(editingTags.length).toBeGreaterThanOrEqual(11);
    for (const tag of editingTags) {
      const classMatch = tag.match(/class="([^"]*)"/);
      expect(classMatch, `Expected class attribute on ${tag}`).not.toBeNull();
      expect(hasMinTouchClass(classMatch![1]), `Expected >=44px touch target class on ${tag}`).toBe(true);
    }
  });
});
