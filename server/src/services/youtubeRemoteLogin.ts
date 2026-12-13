import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import type { MediaHealthService, MediaStatus } from './mediaHealth.js';

export type YoutubeRemoteLoginPhase = 'idle' | 'starting' | 'ready' | 'completing' | 'done' | 'error';

export interface YoutubeRemoteLoginStatus {
  active: boolean;
  phase: YoutubeRemoteLoginPhase;
  url: string | null;
  message: string | null;
  viewport: { width: number; height: number };
}

export interface YoutubeRemoteLoginFrame {
  data: string;
  width: number;
  height: number;
  url: string | null;
}

export interface YoutubeRemoteLoginEvents {
  status: [status: YoutubeRemoteLoginStatus];
  frame: [frame: YoutubeRemoteLoginFrame];
  completed: [mediaStatus: MediaStatus];
}

export interface CdpSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  on(event: 'open', cb: () => void): unknown;
  on(event: 'message', cb: (data: unknown) => void): unknown;
  on(event: 'close', cb: () => void): unknown;
  on(event: 'error', cb: (err: Error) => void): unknown;
}

export interface YoutubeRemoteLoginOptions {
  cdpPort?: number;
  fetchFn?: typeof fetch;
  createSocket?: (url: string) => CdpSocketLike;
  log?: (msg: string) => void;
  /** How long to wait for the TV Chromium CDP endpoint to appear (ms). */
  connectTimeoutMs?: number;
  /** Interval (ms) between auth-cookie checks via CDP. */
  authPollIntervalMs?: number;
  /** Auto-close an abandoned interactive login session after this many ms. */
  idleTimeoutMs?: number;
  /** Delay (ms) before closing the login window once auth cookies are detected so SQLite flushes cleanly. */
  cookieFlushDelayMs?: number;
}

export const ALLOWED_REMOTE_KEYS = new Set([
  'Enter',
  'Backspace',
  'Tab',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
] as const);

export type AllowedRemoteKey = typeof ALLOWED_REMOTE_KEYS extends Set<infer T> ? T : never;

const KEY_CODES: Record<AllowedRemoteKey, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Backspace: { code: 'Backspace', keyCode: 8 },
  Tab: { code: 'Tab', keyCode: 9 },
  Escape: { code: 'Escape', keyCode: 27 },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
};

const YOUTUBE_AUTH_COOKIES = new Set(['LOGIN_INFO', 'SAPISID', '__Secure-3PSID', '__Secure-1PSID']);
const LOGIN_URL = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F';
const VIEWPORT_WIDTH = 460;
const VIEWPORT_HEIGHT = 740;
const MAX_TEXT_LENGTH = 512;

interface CdpTarget {
  id: string;
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

interface CdpPending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const isLoginOrYoutubeUrl = (url: string): boolean =>
  /^https:\/\/([a-z0-9-]+\.)?(google\.com|youtube\.com)(\/|$)/i.test(url);

/**
 * Picks the Chromium page targets that belong to a YouTube/Google login (#171).
 * The kiosk page is served over plain `http://127.0.0.1` and therefore never matches.
 */
export function selectLoginTabIds(targets: ReadonlyArray<{ id?: string; type?: string; url?: string }>): string[] {
  return targets
    .filter((t) => t.type === 'page' && typeof t.id === 'string' && typeof t.url === 'string' && isLoginOrYoutubeUrl(t.url))
    .map((t) => t.id as string);
}

/** The kiosk page itself (plain http on loopback), used to bring the jukebox back to front. */
export function selectKioskTabId(targets: ReadonlyArray<{ id?: string; type?: string; url?: string }>): string | null {
  const kiosk = targets.find(
    (t) =>
      t.type === 'page' &&
      typeof t.id === 'string' &&
      typeof t.url === 'string' &&
      /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(t.url),
  );
  return kiosk?.id ?? null;
}

/** `remote`: mirrored on the phone (screencast + input). `tv`: typed on the TV itself, only watched. */
export type YoutubeLoginWatchMode = 'remote' | 'tv';

const isYoutubeDestinationUrl = (url: string): boolean =>
  /^https:\/\/(www\.|m\.)?youtube\.com(\/|$)/i.test(url);

/**
 * Mirrors the TV's real Chromium Google/YouTube login session into `/remote` via localhost-only CDP
 * (`127.0.0.1:<cdpPort>`), forwarding Host touch/keyboard input without ever logging credentials
 * and auto-closing as soon as real YouTube session cookies are stored (#125).
 */
export class YoutubeRemoteLoginService extends EventEmitter<YoutubeRemoteLoginEvents> {
  private readonly cdpPort: number;
  private readonly fetchFn: typeof fetch;
  private readonly createSocket: (url: string) => CdpSocketLike;
  private readonly log: (msg: string) => void;
  private readonly connectTimeoutMs: number;
  private readonly authPollIntervalMs: number;
  private readonly idleTimeoutMs: number;
  private readonly cookieFlushDelayMs: number;

  private socket: CdpSocketLike | null = null;
  private cdpTargetId: string | null = null;
  private createdDedicatedTarget = false;
  private watchMode: YoutubeLoginWatchMode = 'remote';
  private cmdSeq = 0;
  private readonly pending = new Map<number, CdpPending>();
  private authPollTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private startingPromise: Promise<YoutubeRemoteLoginStatus> | null = null;
  private startingMode: YoutubeLoginWatchMode | null = null;
  private completing = false;
  private lastFrame: YoutubeRemoteLoginFrame | null = null;

  private _status: YoutubeRemoteLoginStatus = {
    active: false,
    phase: 'idle',
    url: null,
    message: null,
    viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
  };

  constructor(
    private readonly mediaHealth: MediaHealthService,
    options: YoutubeRemoteLoginOptions = {},
  ) {
    super();
    this.cdpPort = options.cdpPort ?? mediaHealth.cdpPort ?? 9223;
    this.fetchFn = options.fetchFn ?? fetch;
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url));
    this.log = options.log ?? (() => {});
    this.connectTimeoutMs = options.connectTimeoutMs ?? 8_000;
    this.authPollIntervalMs = options.authPollIntervalMs ?? 2_000;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 10 * 60_000;
    this.cookieFlushDelayMs = options.cookieFlushDelayMs ?? 600;
  }

  get status(): YoutubeRemoteLoginStatus {
    return { ...this._status, viewport: { ...this._status.viewport } };
  }

  get latestFrame(): YoutubeRemoteLoginFrame | null {
    return this.lastFrame ? { ...this.lastFrame } : null;
  }

  private setStatus(patch: Partial<YoutubeRemoteLoginStatus>): YoutubeRemoteLoginStatus {
    this._status = {
      ...this._status,
      ...patch,
      viewport: patch.viewport ?? this._status.viewport,
    };
    this.emit('status', this.status);
    return this.status;
  }

  private touchIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (!this._status.active || this.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.log('[youtube-remote-login] sessão encerrada por inatividade');
      void this.cancelSession('Sessão encerrada por inatividade.');
    }, this.idleTimeoutMs);
    this.idleTimer.unref();
  }

  /** Starts (or joins) an interactive YouTube login session backed by the TV Chromium CDP. */
  async startSession(): Promise<YoutubeRemoteLoginStatus> {
    if (this._status.active && this._status.phase === 'ready' && this.socket && this.watchMode === 'remote') {
      this.touchIdleTimer();
      return this.status;
    }
    if (this.startingPromise && this.startingMode === 'tv') {
      // A TV watch is still connecting: let it settle, then upgrade to a full mirrored session (#171).
      return this.startingPromise.catch(() => this.status).then(() => this.startSession());
    }
    if (this.startingPromise) return this.startingPromise;

    this.startingMode = 'remote';
    this.startingPromise = this.runStart().finally(() => {
      this.startingPromise = null;
      this.startingMode = null;
    });
    return this.startingPromise;
  }

  /**
   * Watches a login typed directly on the TV (no phone mirror) and completes it automatically once
   * YouTube session cookies exist (#171). Without this the login tab stayed on top of the kiosk.
   */
  async watchTvLogin(): Promise<YoutubeRemoteLoginStatus> {
    if (this.startingPromise) return this.startingPromise;
    if (this._status.active && this.socket) return this.status;
    this.startingMode = 'tv';
    this.startingPromise = this.runWatchTv().finally(() => {
      this.startingPromise = null;
      this.startingMode = null;
    });
    return this.startingPromise;
  }

  /**
   * Call BEFORE re-running the TV login script: it closes the current login tab, and an attached CDP
   * socket would read that as "login finished" and then close the freshly opened tab too (#171).
   * Tears the CDP session down without closing tabs or completing anything.
   */
  prepareForTvLogin(): void {
    this.cleanupCdpOnly();
    this.completing = false;
    this.createdDedicatedTarget = false;
    if (this._status.active) {
      this.setStatus({ active: false, phase: 'idle', message: 'Reabrindo o login do YouTube na TV…' });
    }
  }

  private async runWatchTv(): Promise<YoutubeRemoteLoginStatus> {
    this.cleanupCdpOnly();
    this.completing = false;
    this.lastFrame = null;
    this.watchMode = 'tv';
    try {
      const target = await this.waitForLoginTarget({ openIfMissing: false });
      if (!target.webSocketDebuggerUrl) throw new Error('Navegador da TV sem canal CDP disponível.');
      this.cdpTargetId = target.id;
      await this.connectCdp(target.webSocketDebuggerUrl);
      await this.sendCdp('Page.enable');
      await this.sendCdp('Network.enable');
      this.setStatus({
        active: true,
        phase: 'ready',
        url: target.url,
        message: 'Entre na sua conta pela TV. A jukebox volta sozinha quando o login terminar.',
      });
      this.startAuthPolling();
      this.touchIdleTimer();
      return this.status;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`[youtube-remote-login] não foi possível acompanhar o login na TV: ${msg}`);
      this.cleanupCdpOnly();
      this.setStatus({ active: false, phase: 'error', message: msg });
      throw err;
    }
  }

  private async runStart(): Promise<YoutubeRemoteLoginStatus> {
    this.cleanupCdpOnly();
    this.watchMode = 'remote';
    this.completing = false;
    this.lastFrame = null;
    this.setStatus({
      active: true,
      phase: 'starting',
      url: LOGIN_URL,
      message: 'Abrindo tela de login do Google no navegador da TV…',
    });

    try {
      await this.mediaHealth.startTvLogin({ remote: true });
      const target = await this.waitForLoginTarget();
      if (!target.webSocketDebuggerUrl) {
        throw new Error('Navegador da TV iniciou sem canal CDP disponível.');
      }
      this.cdpTargetId = target.id;
      await this.connectCdp(target.webSocketDebuggerUrl);

      await this.sendCdp('Page.enable');
      await this.sendCdp('Network.enable');
      await this.sendCdp('Emulation.setDeviceMetricsOverride', {
        width: VIEWPORT_WIDTH,
        height: VIEWPORT_HEIGHT,
        deviceScaleFactor: 1,
        mobile: false,
      });
      if (!isLoginOrYoutubeUrl(target.url)) {
        await this.sendCdp('Page.navigate', { url: LOGIN_URL });
      }
      await this.sendCdp('Page.startScreencast', {
        format: 'jpeg',
        quality: 65,
        maxWidth: VIEWPORT_WIDTH,
        maxHeight: VIEWPORT_HEIGHT,
        everyNthFrame: 1,
      });

      this.setStatus({
        active: true,
        phase: 'ready',
        url: isLoginOrYoutubeUrl(target.url) ? target.url : LOGIN_URL,
        message: 'Toque nos campos acima e use o teclado abaixo para entrar no Google.',
      });
      this.startAuthPolling();
      this.touchIdleTimer();
      return this.status;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.cleanupCdpOnly();
      this.setStatus({
        active: false,
        phase: 'error',
        message: msg,
      });
      throw err;
    }
  }

  private async waitForLoginTarget(options: { openIfMissing?: boolean } = {}): Promise<CdpTarget> {
    const openIfMissing = options.openIfMissing ?? true;
    const base = `http://127.0.0.1:${this.cdpPort}`;
    const deadline = Date.now() + this.connectTimeoutMs;
    let lastErr: unknown = null;

    while (Date.now() <= deadline) {
      try {
        const res = await this.fetchFn(`${base}/json/list`, { signal: AbortSignal.timeout(1500) });
        if (res.ok) {
          const targets = (await res.json()) as CdpTarget[];
          const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
          const loginPage = pages.find((t) => isLoginOrYoutubeUrl(t.url));
          if (loginPage) {
            this.createdDedicatedTarget = false;
            return loginPage;
          }
          if (!openIfMissing) {
            await new Promise((r) => setTimeout(r, 200));
            continue;
          }
          // Existing kiosk Chromium already running on this CDP port: open a dedicated login tab.
          const newRes = await this.fetchFn(`${base}/json/new?${encodeURIComponent(LOGIN_URL)}`, {
            method: 'PUT',
            signal: AbortSignal.timeout(2000),
          });
          if (newRes.ok) {
            const created = (await newRes.json()) as CdpTarget;
            if (created?.webSocketDebuggerUrl) {
              this.createdDedicatedTarget = true;
              return created;
            }
          }
          if (pages[0]) return pages[0];
        }
      } catch (err) {
        lastErr = err;
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    const detail = lastErr instanceof Error ? lastErr.message : 'CDP indisponível';
    throw new Error(
      `Não foi possível conectar ao navegador da TV na porta local ${this.cdpPort} (${detail}). Verifique se a jukebox está rodando no modo Kiosk nativo.`,
    );
  }

  private connectCdp(wsUrl: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const sock = this.createSocket(wsUrl);
      this.socket = sock;
      let settled = false;

      sock.on('message', (raw) => {
        this.handleCdpMessage(String(raw));
      });

      sock.on('close', () => {
        if (this.socket === sock) {
          this.socket = null;
          this.rejectAllPending(new Error('Conexão com o navegador da TV encerrada'));
          if (this._status.active && !this.completing && this._status.phase === 'ready') {
            void this.finishSession();
          }
        }
      });

      sock.on('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      if (sock.readyState === WebSocket.OPEN) {
        settled = true;
        resolve();
        return;
      }

      sock.on('open', () => {
        if (settled) return;
        settled = true;
        resolve();
      });
    });
  }

  private handleCdpMessage(raw: string): void {
    let msg: { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (typeof msg.id === 'number') {
      const entry = this.pending.get(msg.id);
      if (entry) {
        clearTimeout(entry.timer);
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message || 'Erro CDP'));
        else entry.resolve(msg.result);
      }
      return;
    }

    if (msg.method === 'Page.screencastFrame' && msg.params) {
      const data = typeof msg.params.data === 'string' ? msg.params.data : '';
      const sessionId = typeof msg.params.sessionId === 'number' ? msg.params.sessionId : null;
      const meta = (msg.params.metadata ?? {}) as { deviceWidth?: number; deviceHeight?: number };
      if (sessionId !== null) {
        void this.sendCdp('Page.screencastFrameAck', { sessionId }).catch((err) => {
          this.log(`[youtube-remote-login] aviso ao confirmar frame CDP: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
      if (data) {
        const frame: YoutubeRemoteLoginFrame = {
          data,
          width: typeof meta.deviceWidth === 'number' && meta.deviceWidth > 0 ? meta.deviceWidth : VIEWPORT_WIDTH,
          height: typeof meta.deviceHeight === 'number' && meta.deviceHeight > 0 ? meta.deviceHeight : VIEWPORT_HEIGHT,
          url: this._status.url,
        };
        this.lastFrame = frame;
        this.emit('frame', frame);
      }
    } else if (msg.method === 'Page.frameNavigated' && msg.params) {
      const frame = msg.params.frame as { parentId?: string; url?: string } | undefined;
      if (frame && !frame.parentId && typeof frame.url === 'string') {
        this._status.url = frame.url;
        this.emit('status', this.status);
        if (this.watchMode === 'tv') this.touchIdleTimer();
        if (isYoutubeDestinationUrl(frame.url)) {
          void this.checkAuthCompletion();
        }
      }
    }
  }

  private sendCdp<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const sock = this.socket;
    if (!sock || sock.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Sessão interativa do YouTube não está conectada'));
    }
    const id = ++this.cmdSeq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout no comando CDP ${method}`));
      }, 5_000);
      timer.unref();
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      sock.send(JSON.stringify({ id, method, params }));
    });
  }

  private startAuthPolling(): void {
    if (this.authPollTimer) clearInterval(this.authPollTimer);
    if (this.authPollIntervalMs <= 0) return;
    this.authPollTimer = setInterval(() => {
      void this.checkAuthCompletion();
    }, this.authPollIntervalMs);
    this.authPollTimer.unref();
  }

  private async checkAuthCompletion(): Promise<void> {
    if (!this.socket || !this._status.active || this.completing) return;
    try {
      const nav = await this.sendCdp<{ currentIndex?: number; entries?: Array<{ url?: string }> }>(
        'Page.getNavigationHistory',
      );
      const currentUrl =
        typeof nav?.currentIndex === 'number' && Array.isArray(nav.entries)
          ? (nav.entries[nav.currentIndex]?.url ?? this._status.url ?? '')
          : (this._status.url ?? '');
      if (currentUrl && currentUrl !== this._status.url) {
        this._status.url = currentUrl;
        this.emit('status', this.status);
      }
      if (!isYoutubeDestinationUrl(currentUrl)) return;

      const res = await this.sendCdp<{ cookies?: Array<{ name?: string; domain?: string }> }>('Network.getCookies', {
        urls: ['https://www.youtube.com', 'https://accounts.google.com'],
      });
      const hasAuthCookie = (res?.cookies ?? []).some(
        (c) =>
          typeof c.name === 'string' &&
          YOUTUBE_AUTH_COOKIES.has(c.name) &&
          typeof c.domain === 'string' &&
          /(?:^|\.)(?:youtube\.com|google\.com)$/i.test(c.domain),
      );
      if (hasAuthCookie) {
        await this.finishSession();
      }
    } catch {
      // Transient CDP error during page navigation; next poll retries.
    }
  }

  async click(rawX: number, rawY: number): Promise<void> {
    this.touchIdleTimer();
    const x = Math.max(0, Math.min(VIEWPORT_WIDTH, Math.round(rawX)));
    const y = Math.max(0, Math.min(VIEWPORT_HEIGHT, Math.round(rawY)));
    await this.sendCdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.sendCdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.sendCdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  async scroll(rawX: number, rawY: number, deltaY: number): Promise<void> {
    this.touchIdleTimer();
    const x = Math.max(0, Math.min(VIEWPORT_WIDTH, Math.round(rawX)));
    const y = Math.max(0, Math.min(VIEWPORT_HEIGHT, Math.round(rawY)));
    const clampedDelta = Math.max(-1200, Math.min(1200, Math.round(deltaY)));
    await this.sendCdp('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX: 0,
      deltaY: clampedDelta,
    });
  }

  /** Types text into the focused Google input without ever logging its content. */
  async typeText(text: string): Promise<void> {
    this.touchIdleTimer();
    const safe = text.slice(0, MAX_TEXT_LENGTH);
    if (!safe) return;
    await this.sendCdp('Input.insertText', { text: safe });
  }

  async pressKey(key: AllowedRemoteKey): Promise<void> {
    this.touchIdleTimer();
    const spec = KEY_CODES[key];
    if (!spec) return;
    await this.sendCdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code: spec.code,
      windowsVirtualKeyCode: spec.keyCode,
      nativeVirtualKeyCode: spec.keyCode,
      ...(spec.text ? { text: spec.text } : {}),
    });
    await this.sendCdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code: spec.code,
      windowsVirtualKeyCode: spec.keyCode,
      nativeVirtualKeyCode: spec.keyCode,
    });
  }

  async goBack(): Promise<void> {
    this.touchIdleTimer();
    const nav = await this.sendCdp<{ currentIndex?: number; entries?: Array<{ id?: number }> }>(
      'Page.getNavigationHistory',
    );
    if (typeof nav?.currentIndex === 'number' && nav.currentIndex > 0 && nav.entries?.[nav.currentIndex - 1]?.id) {
      await this.sendCdp('Page.navigateToHistoryEntry', { entryId: nav.entries[nav.currentIndex - 1]!.id });
    }
  }

  async reload(): Promise<void> {
    this.touchIdleTimer();
    await this.sendCdp('Page.reload');
  }

  /** Completes login, waits briefly for Chromium cookie flush, closes the login tab/window and probes yt-dlp. */
  async finishSession(): Promise<MediaStatus> {
    if (this.completing) return this.mediaHealth.status();
    this.completing = true;
    this.setStatus({
      active: true,
      phase: 'completing',
      message: 'Login detectado! Validando sessão do YouTube na jukebox…',
    });

    if (this.cookieFlushDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.cookieFlushDelayMs));
    }

    await this.closeAllLoginTabs();

    try {
      const mediaStatus = await this.mediaHealth.finishTvLogin();
      const ok = mediaStatus.youtube?.status === 'ok';
      this.setStatus({
        active: false,
        phase: 'done',
        message: ok
          ? 'YouTube conectado e liberado ✓'
          : mediaStatus.kioskLogin.connected
            ? 'Conta conectada na TV, mas o YouTube ainda respondeu com restrição.'
            : 'Sessão encerrada sem conta conectada.',
      });
      this.emit('completed', mediaStatus);
      return mediaStatus;
    } finally {
      this.completing = false;
    }
  }

  async cancelSession(message = 'Login cancelado.'): Promise<void> {
    await this.closeAllLoginTabs();
    await this.mediaHealth.cancelTvLogin().catch((err) => {
      this.log(`[youtube-remote-login] aviso ao encerrar janela de login: ${err instanceof Error ? err.message : String(err)}`);
    });
    this.setStatus({
      active: false,
      phase: 'idle',
      message,
    });
  }

  /**
   * Tears down the CDP session FIRST (so the socket 'close' handler can't turn a cancel into a finish),
   * then closes every Google/YouTube login tab of the kiosk Chromium. Closing by target id instead of
   * by PID is what actually works: the login Chromium hands its URL to the running kiosk instance and
   * exits immediately, so the stored PID is already dead (#171).
   */
  private async closeAllLoginTabs(): Promise<void> {
    const dedicatedId = this.createdDedicatedTarget ? this.cdpTargetId : null;
    this.createdDedicatedTarget = false;
    this.cleanupCdpOnly();
    const base = `http://127.0.0.1:${this.cdpPort}`;
    const ids = new Set<string>(dedicatedId ? [dedicatedId] : []);
    let kioskId: string | null = null;
    try {
      const res = await this.fetchFn(`${base}/json/list`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const targets = (await res.json()) as CdpTarget[];
        for (const id of selectLoginTabIds(targets)) ids.add(id);
        kioskId = selectKioskTabId(targets);
      }
    } catch {
      // CDP unavailable (non-kiosk host): nothing to close.
    }
    for (const id of ids) {
      try {
        await this.fetchFn(`${base}/json/close/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(1500) });
      } catch {
        // Best-effort tab close
      }
    }
    if (ids.size > 0) {
      this.log(`[youtube-remote-login] ${ids.size} aba(s) de login fechada(s) no navegador da TV`);
      if (kioskId) {
        try {
          // Bring the jukebox back to front after the login window/tab goes away.
          await this.fetchFn(`${base}/json/activate/${encodeURIComponent(kioskId)}`, { signal: AbortSignal.timeout(1500) });
        } catch {
          // best-effort
        }
      }
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  private cleanupCdpOnly(): void {
    if (this.authPollTimer) {
      clearInterval(this.authPollTimer);
      this.authPollTimer = null;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const sock = this.socket;
    this.socket = null;
    this.cdpTargetId = null;
    this.rejectAllPending(new Error('Sessão CDP encerrada'));
    if (sock) {
      try {
        sock.close();
      } catch {
        // Ignore close error
      }
    }
  }

  stop(): void {
    this.cleanupCdpOnly();
  }
}
