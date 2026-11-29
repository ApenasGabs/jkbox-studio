import fs from 'node:fs';
import path from 'node:path';
import { classifyYtdlpError, ytdlpErrorMessage, YtdlpError, type YtdlpErrorKind } from '../lib/ytdlpErrors.js';
import type { MediaProvider } from './ytdlp.js';

export type YoutubeHealth = 'ok' | YtdlpErrorKind;

export interface MediaStatus {
  ytdlpVersion: string | null;
  cookies: { present: boolean; updatedAt: number | null; sizeBytes: number | null };
  youtube: { status: YoutubeHealth; message: string | null; checkedAt: number } | null;
}

/** Max accepted cookies.txt size (a real YouTube export is a few KB). */
export const MAX_COOKIES_BYTES = 512 * 1024;

export class CookiesValidationError extends Error {}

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

/** Tracks yt-dlp health (version, cookies, YouTube reachability) for the Host diagnostics panel. */
export class MediaHealthService {
  private lastCheck: MediaStatus['youtube'] = null;
  private inflight: Promise<MediaStatus['youtube']> | null = null;

  constructor(
    private readonly media: MediaProvider,
    private readonly cookiesFile: string,
    private readonly log: (msg: string) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  private cookiesInfo(): MediaStatus['cookies'] {
    try {
      const stat = fs.statSync(this.cookiesFile);
      return { present: true, updatedAt: Math.round(stat.mtimeMs), sizeBytes: stat.size };
    } catch {
      return { present: false, updatedAt: null, sizeBytes: null };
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
    return { ytdlpVersion: await this.version(), cookies: this.cookiesInfo(), youtube: this.lastCheck };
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
      return { status: kind, message: ytdlpErrorMessage(kind), checkedAt: this.now() };
    }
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
