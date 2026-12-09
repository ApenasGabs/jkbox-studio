import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { classifyYtdlpError, ytdlpErrorMessage, YtdlpError, type YtdlpErrorKind } from '../lib/ytdlpErrors.js';
import { inspectKioskYoutubeSession, type KioskYoutubeSessionInfo, type MediaProvider } from './ytdlp.js';

const execFileAsync = promisify(execFile);

export type YoutubeHealth = 'ok' | YtdlpErrorKind;

export interface PoTokenStatus {
  active: boolean;
  version: string | null;
}

export interface KioskLoginStatus extends KioskYoutubeSessionInfo {
  loginOpen: boolean;
  supported: boolean;
  /** True when `/remote` can mirror and control the TV Chromium login interactively via local CDP (#125). */
  remoteInteractive?: boolean;
}

export interface YoutubeLoginStateEvent {
  active: boolean;
  connected: boolean;
  account: string | null;
}

export interface MediaHealthEvents {
  login_state: [event: YoutubeLoginStateEvent];
}

export interface MediaStatus {
  ytdlpVersion: string | null;
  poToken: PoTokenStatus;
  kioskLogin: KioskLoginStatus;
  cookies: { present: boolean; updatedAt: number | null; sizeBytes: number | null };
  youtube: { status: YoutubeHealth; message: string | null; checkedAt: number } | null;
}

/** Max accepted cookies.txt size (a real YouTube export is a few KB). */
export const MAX_COOKIES_BYTES = 512 * 1024;

export class CookiesValidationError extends Error {}

export class KioskLoginError extends Error {
  constructor(
    message: string,
    readonly status = 500,
  ) {
    super(message);
  }
}

export type KioskBrowserRunner = (args: string[]) => Promise<void>;

export interface MediaHealthOptions {
  /** Local bgutil PO token HTTP provider base URL (`http://127.0.0.1:4416`). */
  potProviderUrl?: string | null;
  /** Chromium profile directory used by the Kiosk (`~/.config/chromium/Default`). */
  kioskProfileDir?: string | null;
  /** Kiosk browser helper script (`os/jkbox-kiosk-browser.sh`). */
  kioskBrowserHelper?: string | null;
  /** Custom fetch function for tests. */
  fetchFn?: typeof fetch;
  /** Custom helper runner for tests. */
  runKioskBrowser?: KioskBrowserRunner;
  /** Timeout (ms) when pinging the local PO token server. */
  potTimeoutMs?: number;
  /** Localhost-only CDP port passed to `jkbox-kiosk-browser.sh` for interactive `/remote` login (#125). */
  cdpPort?: number;
}

/**
 * Validates a Netscape-format cookies export: at least one 7-field tab-separated line for a
 * YouTube/Google domain. Rejects anything else so arbitrary files never reach yt-dlp.
 */
export const validateYoutubeCookies = (raw: string): string => {
  const text = raw.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  if (!text.trim()) throw new CookiesValidationError('Arquivo de cookies vazio.');
  if (Buffer.byteLength(text, 'utf8') > MAX_COOKIES_BYTES) {
    throw new CookiesValidationError('Arquivo de cookies grande demais (máx. 512 KB).');
  }
  const cookieLines = text
    .split('\n')
    .filter((line) => line.trim() && (!line.startsWith('#') || line.startsWith('#HttpOnly_')))
    .map((line) => line.split('\t'));
  if (cookieLines.length === 0 || cookieLines.some((fields) => fields.length !== 7)) {
    throw new CookiesValidationError(
      'Formato inválido: exporte os cookies no formato Netscape (cookies.txt) com uma extensão como "Get cookies.txt LOCALLY".',
    );
  }
  const hasYoutube = cookieLines.some(([domain]) => /(?:^|\.)(?:youtube\.com|google\.com)$/i.test(domain.replace(/^#HttpOnly_/, '')));
  if (!hasYoutube) throw new CookiesValidationError('Nenhum cookie de youtube.com encontrado no arquivo.');
  return text.endsWith('\n') ? text : `${text}\n`;
};

const BOT_CHECK_WITH_POT_MESSAGE =
  'O YouTube bloqueou o IP desta rede mesmo com o token automático ativo. Use "Entrar no YouTube pela TV" (recomendado usar uma conta secundária).';
const BOT_CHECK_WITH_LOGIN_MESSAGE =
  'O YouTube continuou bloqueando mesmo com a conta conectada na TV. Tente sair e entrar novamente com outra conta secundária.';

/** Tracks yt-dlp health (version, PO token provider, TV kiosk login, cookies.txt, YouTube reachability). */
export class MediaHealthService extends EventEmitter<MediaHealthEvents> {
  private lastCheck: MediaStatus['youtube'] = null;
  private inflight: Promise<MediaStatus['youtube']> | null = null;
  private loginOpen = false;
  private readonly potProviderUrl: string | null;
  private readonly kioskProfileDir: string | null;
  private readonly kioskBrowserHelper: string | null;
  private readonly fetchFn: typeof fetch;
  private readonly runKioskBrowser: KioskBrowserRunner | null;
  private readonly potTimeoutMs: number;
  readonly cdpPort: number;

  constructor(
    private readonly media: MediaProvider,
    private readonly cookiesFile: string,
    private readonly log: (msg: string) => void = () => {},
    private readonly now: () => number = Date.now,
    options: MediaHealthOptions = {},
  ) {
    super();
    this.potProviderUrl = options.potProviderUrl?.trim().replace(/\/+$/, '') || null;
    this.kioskProfileDir = options.kioskProfileDir?.trim() || null;
    this.kioskBrowserHelper = options.kioskBrowserHelper?.trim() || null;
    this.fetchFn = options.fetchFn ?? fetch;
    this.runKioskBrowser = options.runKioskBrowser ?? null;
    this.potTimeoutMs = options.potTimeoutMs ?? 1500;
    this.cdpPort = options.cdpPort ?? 9223;
  }

  private emitLoginState(): void {
    const info = this.kioskLoginInfo();
    this.emit('login_state', {
      active: info.loginOpen,
      connected: info.connected,
      account: info.account,
    });
  }

  getLoginState(): YoutubeLoginStateEvent {
    const info = this.kioskLoginInfo();
    return {
      active: info.loginOpen,
      connected: info.connected,
      account: info.account,
    };
  }

  private cookiesInfo(): MediaStatus['cookies'] {
    try {
      const stat = fs.statSync(this.cookiesFile);
      return { present: true, updatedAt: Math.round(stat.mtimeMs), sizeBytes: stat.size };
    } catch {
      return { present: false, updatedAt: null, sizeBytes: null };
    }
  }

  private async poTokenInfo(): Promise<PoTokenStatus> {
    if (!this.potProviderUrl) return { active: false, version: null };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.potTimeoutMs);
    try {
      const res = await this.fetchFn(`${this.potProviderUrl}/ping`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) return { active: false, version: null };
      const data = (await res.json().catch(() => ({}))) as { version?: unknown };
      const version = typeof data?.version === 'string' && data.version.trim() ? data.version.trim() : null;
      return { active: true, version };
    } catch {
      return { active: false, version: null };
    } finally {
      clearTimeout(timer);
    }
  }

  private isKioskHelperSupported(): boolean {
    if (this.runKioskBrowser) return true;
    if (!this.kioskBrowserHelper) return false;
    try {
      return fs.existsSync(this.kioskBrowserHelper);
    } catch {
      return false;
    }
  }

  private kioskLoginInfo(): KioskLoginStatus {
    const session = inspectKioskYoutubeSession(this.kioskProfileDir);
    const helperSupported = this.isKioskHelperSupported();
    return {
      ...session,
      loginOpen: this.loginOpen,
      supported: helperSupported || Boolean(this.kioskProfileDir),
      remoteInteractive: helperSupported,
    };
  }

  private async invokeKioskHelper(args: string[]): Promise<void> {
    if (this.runKioskBrowser) {
      await this.runKioskBrowser(args);
      return;
    }
    if (!this.kioskBrowserHelper || !fs.existsSync(this.kioskBrowserHelper)) {
      throw new KioskLoginError(
        'Modo Kiosk na TV não encontrado neste servidor (disponível apenas na instalação nativa da jukebox).',
        503,
      );
    }
    try {
      await execFileAsync('bash', [this.kioskBrowserHelper, ...args], {
        timeout: 10_000,
        env: {
          ...process.env,
          ...(this.kioskProfileDir ? { JKBOX_CHROMIUM_PROFILE_DIR: this.kioskProfileDir } : {}),
        },
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new KioskLoginError(`Falha ao controlar navegador da TV: ${detail}`, 500);
    }
  }

  private async version(): Promise<string | null> {
    try {
      return (await this.media.version()).trim() || null;
    } catch {
      return null;
    }
  }

  async status(): Promise<MediaStatus> {
    const [ytdlpVersion, poToken] = await Promise.all([this.version(), this.poTokenInfo()]);
    return {
      ytdlpVersion,
      poToken,
      kioskLogin: this.kioskLoginInfo(),
      cookies: this.cookiesInfo(),
      youtube: this.lastCheck,
    };
  }

  /** Runs (or joins) a YouTube probe and caches the outcome. */
  async check(): Promise<MediaStatus> {
    this.inflight ??= this.runCheck().finally(() => {
      this.inflight = null;
    });
    this.lastCheck = await this.inflight;
    return this.status();
  }

  private async runCheck(): Promise<MediaStatus['youtube']> {
    if (!this.media.selfTest) return null;
    try {
      await this.media.selfTest();
      return { status: 'ok', message: null, checkedAt: this.now() };
    } catch (err) {
      const kind = err instanceof YtdlpError ? err.kind : classifyYtdlpError(String((err as Error)?.message ?? err));
      const detail = err instanceof YtdlpError ? err.detail : String((err as Error)?.message ?? err);
      this.log(`[yt-dlp] autoteste falhou (${kind}): ${detail}`);
      let message = ytdlpErrorMessage(kind);
      if (kind === 'bot_check') {
        const [pot, kioskLogin] = await Promise.all([this.poTokenInfo(), Promise.resolve(this.kioskLoginInfo())]);
        const hasCookies = this.cookiesInfo().present;
        if (kioskLogin.connected || hasCookies) {
          message = BOT_CHECK_WITH_LOGIN_MESSAGE;
        } else if (pot.active) {
          message = BOT_CHECK_WITH_POT_MESSAGE;
        }
      }
      return { status: kind, message, checkedAt: this.now() };
    }
  }

  /** Opens YouTube/Google login in the Kiosk Chromium on the TV (or mirrored via CDP in `/remote`, #125). */
  async startTvLogin(options: { remote?: boolean } = {}): Promise<MediaStatus> {
    const args = options.remote
      ? ['--youtube-login', '--remote-login', '--cdp-port', String(this.cdpPort)]
      : ['--youtube-login'];
    await this.invokeKioskHelper(args);
    this.loginOpen = true;
    this.emitLoginState();
    this.log(
      options.remote
        ? '[yt-dlp] sessão interativa de login do YouTube iniciada (CDP local para /remote)'
        : '[yt-dlp] janela de login do YouTube aberta na TV',
    );
    return this.status();
  }

  /** Cancels an active TV/remote login window without running the yt-dlp probe (#125). */
  async cancelTvLogin(): Promise<MediaStatus> {
    if (this.isKioskHelperSupported()) {
      try {
        await this.invokeKioskHelper(['--youtube-close']);
      } catch (err) {
        this.log(`[yt-dlp] aviso ao cancelar janela de login na TV: ${(err as Error).message}`);
      }
    }
    this.loginOpen = false;
    this.emitLoginState();
    return this.status();
  }

  /** Closes the temporary YouTube TV login window and immediately probes YouTube with the Kiosk browser cookies. */
  async finishTvLogin(): Promise<MediaStatus> {
    if (this.isKioskHelperSupported()) {
      try {
        await this.invokeKioskHelper(['--youtube-close']);
      } catch (err) {
        this.log(`[yt-dlp] aviso ao fechar janela de login na TV: ${(err as Error).message}`);
      }
    }
    this.loginOpen = false;
    this.emitLoginState();
    this.log('[yt-dlp] login do YouTube pela TV concluído; validando sessão');
    const next = await this.check();
    this.emitLoginState();
    return next;
  }

  /** Logs out of YouTube on the Kiosk TV by clearing the Chromium profile's Cookies SQLite files. */
  async logoutTv(): Promise<MediaStatus> {
    if (this.isKioskHelperSupported()) {
      try {
        await this.invokeKioskHelper(['--youtube-logout']);
      } catch (err) {
        this.log(`[yt-dlp] aviso ao limpar sessão via helper: ${(err as Error).message}`);
      }
    }
    if (this.kioskProfileDir) {
      for (const rel of ['Cookies', 'Cookies-journal', 'Cookies-wal', 'Cookies-shm', path.join('Network', 'Cookies'), path.join('Network', 'Cookies-journal'), path.join('Network', 'Cookies-wal'), path.join('Network', 'Cookies-shm')]) {
        try {
          fs.rmSync(path.join(this.kioskProfileDir, rel), { force: true });
        } catch {
          // Ignore missing files
        }
      }
    }
    this.loginOpen = false;
    this.lastCheck = null;
    this.emitLoginState();
    this.log('[yt-dlp] sessão do YouTube na TV encerrada pelo Host');
    return this.status();
  }

  /** Atomically stores a validated cookies export with owner-only permissions, then re-probes YouTube. */
  async saveCookies(raw: string): Promise<MediaStatus> {
    const content = validateYoutubeCookies(raw);
    fs.mkdirSync(path.dirname(this.cookiesFile), { recursive: true });
    const tmp = `${this.cookiesFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, content, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, this.cookiesFile);
    this.log('[yt-dlp] cookies do YouTube atualizados pelo Host');
    return this.check();
  }

  async removeCookies(): Promise<MediaStatus> {
    fs.rmSync(this.cookiesFile, { force: true });
    this.log('[yt-dlp] cookies do YouTube removidos pelo Host');
    this.lastCheck = null;
    return this.status();
  }
}
