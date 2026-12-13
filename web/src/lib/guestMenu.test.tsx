import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatGuestDisplayName,
  GUEST_DEFAULT_NAME,
  GUEST_MENU_PANEL_ID,
  GuestMenu,
  handleGuestMenuKeyDown,
  isOutsideGuestMenu,
  normalizeGuestName,
  persistGuestName,
} from '../components/GuestMenu';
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

describe('GuestMenu & /remote guest hamburger menu (#177)', () => {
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

  it('renders hamburger menu button in /remote header outside Host mode even with empty queue', () => {
    const html = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialConfig={CONFIG_WITH_PIN}
        initialState={EMPTY_STATE}
        initialHostVerified={false}
        clientId="guest-1"
      />,
    );

    const headerMatch = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/);
    expect(headerMatch).not.toBeNull();
    const headerHtml = headerMatch![1];

    expect(headerHtml).toContain('data-testid="guest-menu-trigger"');
    expect(headerHtml).toContain('aria-label="Menu do convidado"');
    expect(headerHtml).toContain('aria-expanded="false"');
    // aria-controls must NOT be rendered when closed
    expect(headerHtml).not.toContain(`aria-controls="${GUEST_MENU_PANEL_ID}"`);
    expect(headerHtml).not.toContain('data-testid="guest-menu-panel"');
  });

  it('opens menu with aria-expanded="true", aria-controls, current name "Convidado", editor form and guest actions', () => {
    const html = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialConfig={CONFIG_WITH_PIN}
        initialState={EMPTY_STATE}
        initialHostVerified={false}
        initialGuestMenuOpen={true}
        clientId="guest-1"
      />,
    );

    expect(html).toContain('data-testid="guest-menu-trigger"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain(`aria-controls="${GUEST_MENU_PANEL_ID}"`);
    expect(html).toContain(`id="${GUEST_MENU_PANEL_ID}"`);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('data-testid="guest-menu-current-name"');
    expect(html).toContain(`>${GUEST_DEFAULT_NAME}<`);
    expect(html).toContain('data-testid="guest-menu-name-input"');
    expect(html).toContain('data-testid="guest-menu-save-btn"');
    expect(html).toContain('data-testid="guest-menu-clear-btn"');
    expect(html).toContain('data-testid="guest-menu-connection"');
    expect(html).toContain('data-testid="guest-menu-host-btn"');
    expect(html).toContain('Entrar no modo Host');
    // Guests must not be offered PWA install per canOfferPwaInstall policy
    expect(html).not.toContain('data-testid="guest-menu-install-btn"');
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
    expect(embeddedHtml).toContain('data-testid="guest-menu-panel"');
    expect(embeddedHtml).not.toContain('data-testid="guest-menu-host-btn"');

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
    expect(noPinHtml).not.toContain('data-testid="guest-menu-host-btn"');
  });

  it('does NOT render guest hamburger menu in Host mode (no regression)', () => {
    const hostHtml = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialConfig={CONFIG_WITH_PIN}
        initialState={EMPTY_STATE}
        initialHostVerified={true}
        clientId="host-1"
      />,
    );

    expect(hostHtml).not.toContain('data-testid="guest-menu-trigger"');
    expect(hostHtml).not.toContain('data-testid="guest-menu-panel"');
    expect(hostHtml).toContain('data-remote-settings-btn="true"');
    expect(hostHtml).toContain('data-host-state="unlocked"');
  });

  it('persists guest name from "Convidado" to a custom name via setName/localStorage and supports clearing back', () => {
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    });

    // Starts as default "Convidado" with empty storage and no orders
    expect(getName()).toBe('');
    expect(formatGuestDisplayName(getName())).toBe('Convidado');
    expect(hasPromptedGuestName()).toBe(false);

    // Edit & save custom name
    const saved = persistGuestName('  Maria Clara  ', {
      setStorageName: setName,
      markPrompted: markGuestNamePrompted,
    });
    expect(saved).toBe('Maria Clara');
    expect(getName()).toBe('Maria Clara');
    expect(hasPromptedGuestName()).toBe(true);

    // Reflects immediately in GuestMenu UI
    const updatedHtml = renderToStaticMarkup(
      <GuestMenu name={getName()} onSaveName={() => {}} connected={true} initialOpen={true} />,
    );
    expect(updatedHtml).toContain('>Maria Clara<');
    expect(updatedHtml).toContain('value="Maria Clara"');

    // Clear name back to "Convidado"
    const cleared = persistGuestName('   ', {
      setStorageName: setName,
      markPrompted: markGuestNamePrompted,
    });
    expect(cleared).toBe('');
    expect(getName()).toBe('');
    expect(formatGuestDisplayName(getName())).toBe('Convidado');

    // Enforces maxLength cap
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

  it('enforces >=44px touch targets on all interactive controls inside GuestMenu (open and closed)', () => {
    const openHtml = renderToStaticMarkup(
      <GuestMenu
        name="Ana"
        onSaveName={() => {}}
        connected={false}
        canEnterHostMode={true}
        onEnterHostMode={() => {}}
        canInstallPwa={true}
        onInstallPwa={() => {}}
        initialOpen={true}
      />,
    );

    expect(openHtml).toContain('reconectando');
    expect(openHtml).toContain('data-testid="guest-menu-install-btn"');

    const tags = [...openHtml.matchAll(/<(button|input|a)\b[^>]*>/g)].map((m) => m[0]);
    expect(tags.length).toBeGreaterThanOrEqual(6);
    for (const tag of tags) {
      const classMatch = tag.match(/class="([^"]*)"/);
      expect(classMatch, `Expected class attribute on ${tag}`).not.toBeNull();
      expect(hasMinTouchClass(classMatch![1]), `Expected >=44px touch target class on ${tag}`).toBe(true);
    }
  });
});
