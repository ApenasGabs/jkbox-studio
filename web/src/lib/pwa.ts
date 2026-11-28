import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  prompt: () => Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type PwaPlatformHint = 'installed' | 'native-prompt' | 'ios' | 'manual';

export interface PwaInstallSnapshot {
  installed: boolean;
  canPromptNatively: boolean;
  isIos: boolean;
  isSecureContext: boolean;
  swUpdateAvailable: boolean;
  platformHint: PwaPlatformHint;
}

export type PwaInstallOutcome = 'accepted' | 'dismissed' | 'manual' | 'already-installed';

export interface MinimalWindowLike {
  matchMedia?: (query: string) => { matches: boolean; addEventListener?: (type: string, cb: () => void) => void };
  navigator?: { userAgent?: string; maxTouchPoints?: number; standalone?: boolean };
  isSecureContext?: boolean;
}

const PWA_ATTR = 'data-jkbox-pwa';

/** Detects iPhone, iPod, iPad and desktop-class iPadOS Safari (`Macintosh` + touch points). */
export function detectIosPlatform(userAgent: string, maxTouchPoints = 0): boolean {
  if (!userAgent) return false;
  if (/iPad|iPhone|iPod/i.test(userAgent)) return true;
  return /\bMacintosh\b/i.test(userAgent) && maxTouchPoints > 1;
}

/** Checks whether the app is already running as an installed standalone/fullscreen PWA. */
export function isStandaloneDisplayMode(win?: MinimalWindowLike | null): boolean {
  const target = win ?? (typeof window !== 'undefined' ? (window as unknown as MinimalWindowLike) : null);
  if (!target) return false;
  if (target.navigator?.standalone === true) return true;
  if (typeof target.matchMedia === 'function') {
    try {
      if (target.matchMedia('(display-mode: standalone)')?.matches) return true;
      if (target.matchMedia('(display-mode: fullscreen)')?.matches) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Only authenticated Hosts (never Guests and never the embedded Guest drawer on Kiosk TV)
 * may see or trigger PWA installation.
 */
export function canOfferPwaInstall(opts: { hasHostAccess: boolean; embedded?: boolean }): boolean {
  if (opts.embedded) return false;
  return Boolean(opts.hasHostAccess);
}

/**
 * Keeps `<link rel="manifest">` and the Service Worker active for authenticated Hosts AND for
 * already-installed standalone sessions (so cold-booting from the home screen keeps PWA metadata
 * while `/api/config` resolves), while stripping them completely for Guests.
 */
export function shouldMaintainPwaShell(opts: {
  hasHostAccess: boolean;
  embedded?: boolean;
  standalone?: boolean;
}): boolean {
  if (opts.embedded) return false;
  return Boolean(opts.hasHostAccess || opts.standalone);
}

export function resolvePwaPlatformHint(state: {
  installed: boolean;
  canPromptNatively: boolean;
  isIos: boolean;
}): PwaPlatformHint {
  if (state.installed) return 'installed';
  if (state.canPromptNatively) return 'native-prompt';
  if (state.isIos) return 'ios';
  return 'manual';
}

function upsertHeadElement(
  head: HTMLElement,
  doc: Document,
  key: string,
  tagName: 'link' | 'meta',
  attrs: Record<string, string>,
): void {
  let el = head.querySelector<HTMLElement>(`[${PWA_ATTR}="${key}"]`);
  if (!el) {
    el = doc.createElement(tagName);
    el.setAttribute(PWA_ATTR, key);
    head.appendChild(el);
  }
  for (const [attr, value] of Object.entries(attrs)) {
    if (el.getAttribute(attr) !== value) {
      el.setAttribute(attr, value);
    }
  }
}

/**
 * Dynamically attaches or removes Web App Manifest & iOS standalone tags in `<head>`.
 * Guests without Host access never receive `<link rel="manifest">`.
 */
export function syncPwaHeadAccess(allowed: boolean, doc?: Document | null): void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  const head = targetDoc?.head;
  if (!targetDoc || !head || typeof head.querySelectorAll !== 'function') return;

  if (!allowed) {
    for (const el of Array.from(head.querySelectorAll(`[${PWA_ATTR}]`))) {
      el.remove();
    }
    return;
  }

  upsertHeadElement(head, targetDoc, 'manifest', 'link', {
    rel: 'manifest',
    href: '/manifest.webmanifest',
  });
  upsertHeadElement(head, targetDoc, 'apple-icon', 'link', {
    rel: 'apple-touch-icon',
    href: '/icons/apple-touch-icon.png',
  });
  upsertHeadElement(head, targetDoc, 'mobile-capable', 'meta', {
    name: 'mobile-web-app-capable',
    content: 'yes',
  });
  upsertHeadElement(head, targetDoc, 'apple-capable', 'meta', {
    name: 'apple-mobile-web-app-capable',
    content: 'yes',
  });
  upsertHeadElement(head, targetDoc, 'apple-status', 'meta', {
    name: 'apple-mobile-web-app-status-bar-style',
    content: 'black-translucent',
  });
  upsertHeadElement(head, targetDoc, 'apple-title', 'meta', {
    name: 'apple-mobile-web-app-title',
    content: 'jkbox-studio',
  });
}

// --- Singleton Runtime Store ------------------------------------------------

let runtimeInitialized = false;
let deferredPromptEvent: BeforeInstallPromptEvent | null = null;
let installedLatch = false;
let waitingRegistration: ServiceWorkerRegistration | null = null;
let swRegistrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function readPwaSnapshot(win?: MinimalWindowLike | null): PwaInstallSnapshot {
  const target = win ?? (typeof window !== 'undefined' ? (window as unknown as MinimalWindowLike) : null);
  const ua = target?.navigator?.userAgent ?? '';
  const touchPoints = target?.navigator?.maxTouchPoints ?? 0;
  const installed = installedLatch || isStandaloneDisplayMode(target);
  const canPromptNatively = !installed && deferredPromptEvent !== null;
  const isIos = detectIosPlatform(ua, touchPoints);
  const isSecureContext = target?.isSecureContext ?? true;
  const swUpdateAvailable = Boolean(waitingRegistration?.waiting);

  return {
    installed,
    canPromptNatively,
    isIos,
    isSecureContext,
    swUpdateAvailable,
    platformHint: resolvePwaPlatformHint({ installed, canPromptNatively, isIos }),
  };
}

/**
 * Intercepts `beforeinstallprompt` from boot so mobile browsers NEVER show unsolicited install
 * banners to party guests, while preserving the event for authenticated Hosts in Settings.
 */
export function initPwaRuntime(): void {
  if (runtimeInitialized) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  runtimeInitialized = true;

  if (isStandaloneDisplayMode()) {
    installedLatch = true;
  }

  window.addEventListener('beforeinstallprompt', (event: Event) => {
    event.preventDefault();
    deferredPromptEvent = event as BeforeInstallPromptEvent;
    notifyListeners();
  });

  window.addEventListener('appinstalled', () => {
    installedLatch = true;
    deferredPromptEvent = null;
    notifyListeners();
  });

  if (typeof window.matchMedia === 'function') {
    try {
      const mql = window.matchMedia('(display-mode: standalone)');
      mql?.addEventListener?.('change', () => {
        if (mql.matches) {
          installedLatch = true;
          deferredPromptEvent = null;
        }
        notifyListeners();
      });
    } catch {
      // Ignore matchMedia listener errors on legacy WebViews.
    }
  }
}

function trackSwRegistration(registration: ServiceWorkerRegistration): void {
  if (registration.waiting) {
    waitingRegistration = registration;
    notifyListeners();
  }

  registration.addEventListener('updatefound', () => {
    const installing = registration.installing;
    if (!installing) return;
    installing.addEventListener('statechange', () => {
      if (installing.state === 'installed' && typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
        waitingRegistration = registration;
        notifyListeners();
      }
    });
  });
}

export function ensureServiceWorkerRegistered(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return Promise.resolve(null);
  }
  if (window.isSecureContext === false || !('serviceWorker' in navigator)) {
    return Promise.resolve(null);
  }
  if (swRegistrationPromise) return swRegistrationPromise;

  swRegistrationPromise = navigator.serviceWorker
    .register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then((registration) => {
      trackSwRegistration(registration);
      return registration;
    })
    .catch(() => {
      swRegistrationPromise = null;
      return null;
    });

  return swRegistrationPromise;
}

export function applyPwaServiceWorkerUpdate(): boolean {
  const waiting = waitingRegistration?.waiting;
  if (!waiting || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;

  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
  waiting.postMessage({ type: 'SKIP_WAITING' });
  waitingRegistration = null;
  notifyListeners();
  return true;
}

export async function triggerPwaInstall(allowed: boolean): Promise<PwaInstallOutcome> {
  if (!allowed) return 'dismissed';
  if (readPwaSnapshot().installed) return 'already-installed';
  const promptEvent = deferredPromptEvent;
  if (!promptEvent) return 'manual';

  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    deferredPromptEvent = null;
    if (choice?.outcome === 'accepted') {
      installedLatch = true;
      notifyListeners();
      return 'accepted';
    }
    notifyListeners();
    return 'dismissed';
  } catch {
    deferredPromptEvent = null;
    notifyListeners();
    return 'manual';
  }
}

export function subscribePwaSnapshot(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Synchronizes `<head>` manifest tags and Service Worker registration with current Host access. */
export function usePwaAccessSync(opts: { hasHostAccess: boolean; embedded?: boolean }): void {
  const { hasHostAccess, embedded = false } = opts;

  useEffect(() => {
    initPwaRuntime();
    const standalone = isStandaloneDisplayMode();
    const shellAllowed = shouldMaintainPwaShell({ hasHostAccess, embedded, standalone });
    syncPwaHeadAccess(shellAllowed);
    if (shellAllowed) {
      void ensureServiceWorkerRegistered();
    }
  }, [hasHostAccess, embedded]);
}

export function usePwaInstall(opts: {
  hasHostAccess: boolean;
  embedded?: boolean;
  initialSnapshot?: PwaInstallSnapshot;
}) {
  const { hasHostAccess, embedded = false, initialSnapshot } = opts;
  const allowed = canOfferPwaInstall({ hasHostAccess, embedded });
  const [snapshot, setSnapshot] = useState<PwaInstallSnapshot>(() => initialSnapshot ?? readPwaSnapshot());

  usePwaAccessSync({ hasHostAccess, embedded });

  useEffect(() => {
    if (initialSnapshot) return;
    initPwaRuntime();
    setSnapshot(readPwaSnapshot());
    return subscribePwaSnapshot(() => {
      setSnapshot(readPwaSnapshot());
    });
  }, [initialSnapshot]);

  const promptInstall = useCallback(() => triggerPwaInstall(allowed), [allowed]);
  const applyUpdate = useCallback(() => applyPwaServiceWorkerUpdate(), []);

  return {
    allowed,
    snapshot,
    promptInstall,
    applyUpdate,
  };
}

/** Test-only reset helper for deterministic unit tests. */
export function __resetPwaRuntimeForTests(state?: {
  deferredPrompt?: BeforeInstallPromptEvent | null;
  installed?: boolean;
}): void {
  deferredPromptEvent = state?.deferredPrompt ?? null;
  installedLatch = state?.installed ?? false;
  waitingRegistration = null;
  swRegistrationPromise = null;
  notifyListeners();
}
