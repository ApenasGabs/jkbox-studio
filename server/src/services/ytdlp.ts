import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AudioFormat } from '../config.js';
import type { SearchResult } from '../types.js';
import { normalizeYoutubeMetadata } from '../lib/metadata.js';
import { YOUTUBE_ID_RE } from '../lib/validate.js';
import { YtdlpError } from '../lib/ytdlpErrors.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface DownloadResult {
  filePath: string;
}

export interface ExtractedPlaylist {
  title: string;
  description?: string | null;
  thumbnail?: string | null;
  totalCount?: number | null;
  tracks: SearchResult[];
}

/** Abstraction over yt-dlp so the rest of the app (and tests) don't depend on the binary. */
export interface MediaProvider {
  search(query: string, limit?: number): Promise<SearchResult[]>;
  getVideo(videoId: string): Promise<SearchResult>;
  getPlaylist(url: string, limit?: number): Promise<SearchResult[]>;
  getPlaylistDetails?(url: string, limit?: number): Promise<ExtractedPlaylist>;
  download(videoId: string, outputBase: string, onProgress: (fraction: number) => void): Promise<DownloadResult>;
  downloadVideo?(
    videoId: string,
    outputBase: string,
    maxHeight: number,
    onProgress: (fraction: number) => void,
  ): Promise<DownloadResult>;
  version(): Promise<string>;
  /** Metadata-only probe against YouTube; rejects with a classified error when blocked. */
  selfTest?(): Promise<void>;
}

interface YtThumbnail {
  url: string;
  width?: number;
}

interface YtEntry {
  id: string;
  title?: string;
  channel?: string;
  uploader?: string;
  artist?: string;
  track?: string;
  album?: string;
  duration?: number;
  age_limit?: number | null;
  thumbnail?: string;
  thumbnails?: YtThumbnail[];
}

interface YtPlaylistPayload {
  id?: string;
  title?: string;
  description?: string;
  thumbnail?: string;
  thumbnails?: YtThumbnail[];
  playlist_count?: number;
  entries?: YtEntry[];
}

const PROGRESS_PREFIX = 'jkbox-progress:';

function pickBestThumbnail(thumbnail?: string, thumbnails?: YtThumbnail[]): string | null {
  if (thumbnail?.trim()) return thumbnail.trim();
  const sorted = [...(thumbnails ?? [])].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  return sorted[0]?.url ?? null;
}

export function entryToResult(entry: YtEntry): SearchResult {
  const bestThumb =
    pickBestThumbnail(entry.thumbnail, entry.thumbnails) ?? `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`;
  const { title, artist, explicit: titleExplicit } = normalizeYoutubeMetadata({
    title: entry.title ?? entry.id,
    track: entry.track,
    artist: entry.artist,
    channel: entry.channel ?? entry.uploader,
  });
  const explicit = typeof entry.age_limit === 'number' && entry.age_limit >= 18 ? true : titleExplicit;
  return {
    source: 'youtube',
    sourceId: entry.id,
    title: title || entry.id,
    artist,
    album: entry.album ?? null,
    durationSec: typeof entry.duration === 'number' ? Math.round(entry.duration) : null,
    thumbnail: bestThumb,
    ...(explicit !== undefined ? { explicit } : {}),
  };
}

/** Parses a progress line emitted by our --progress-template. Returns a 0..1 fraction or null. */
export function parseProgressLine(line: string): number | null {
  const idx = line.indexOf(PROGRESS_PREFIX);
  if (idx === -1) return null;
  const [downloaded, total, estimate] = line
    .slice(idx + PROGRESS_PREFIX.length)
    .trim()
    .split(':')
    .map((v) => Number.parseFloat(v));
  const size = Number.isFinite(total) && total > 0 ? total : estimate;
  if (!Number.isFinite(downloaded) || !Number.isFinite(size) || size <= 0) return null;
  return Math.min(1, Math.max(0, downloaded / size));
}

/** Builds the yt-dlp format selector for audio downloads, preferring native stream copy when available. */
export function buildAudioFormatSelector(audioFormat: AudioFormat): string {
  if (audioFormat === 'm4a') return 'bestaudio[ext=m4a]/bestaudio/best';
  if (audioFormat === 'opus') return 'bestaudio[acodec=opus]/bestaudio/best';
  return 'bestaudio/best';
}

/** Builds the yt-dlp format selector for lightweight video-only MP4 clips up to `maxHeight`. */
export function buildVideoFormatSelector(maxHeight: number): string {
  const height = Math.max(144, Math.round(maxHeight));
  return `bestvideo[height<=${height}][ext=mp4][vcodec^=avc1]/bestvideo[height<=${height}][ext=mp4]/best[height<=${height}][ext=mp4]`;
}

/** Resolves a fast temporary directory (tmpfs `/tmp` when available, otherwise `os.tmpdir()`). */
export function resolveTempDir(): string {
  const preferred = '/tmp/jkbox-ytdlp';
  try {
    if (fs.existsSync('/tmp')) {
      fs.mkdirSync(preferred, { recursive: true });
      return preferred;
    }
  } catch {
    // Fall back to os.tmpdir() when /tmp is unavailable or not writable.
  }
  const fallback = path.join(os.tmpdir(), 'jkbox-ytdlp');
  try {
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  } catch {
    return os.tmpdir();
  }
}

/** Picks the most informative stderr line (the last `ERROR:` line, else the last non-empty line). */
export function lastErrorLine(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return [...lines].reverse().find((line) => line.startsWith('ERROR:')) ?? lines.at(-1) ?? '';
}

/** Defense in depth: never interpolate anything but a canonical video id into a yt-dlp URL. */
function assertVideoId(videoId: string): void {
  if (!YOUTUBE_ID_RE.test(videoId)) throw new Error(`ID de vídeo do YouTube inválido: ${videoId.slice(0, 32)}`);
}

export interface YtDlpOptions {
  /** Netscape cookies file passed via `--cookies` whenever it exists (checked on every call). */
  cookiesFile?: string | null;
  /** Chromium profile directory passed via `--cookies-from-browser chromium:<dir>` when logged into YouTube on the TV. */
  kioskProfileDir?: string | null;
  /** Minimum delay in seconds between yt-dlp HTTP sub-requests (`--sleep-requests`). */
  sleepRequestsSec?: number;
  /** Waits (ms) before each retry after a transient YouTube bot check. Default: 4s, then 12s. */
  botCheckRetryDelaysMs?: number[];
  /** Minimum gap (ms) between two yt-dlp launches, so bursts don't look like a bot. Default: 1200. */
  minSpacingMs?: number;
}

export interface KioskYoutubeSessionInfo {
  connected: boolean;
  account: string | null;
  updatedAt: number | null;
}

const YOUTUBE_AUTH_COOKIE_NAMES = [
  'LOGIN_INFO',
  'SAPISID',
  '__Secure-3PSID',
  '__Secure-1PSID',
  'SID',
  'SSID',
  'HSID',
] as const;

function resolveChromiumCookiesDbPath(profileDir: string): string | null {
  for (const rel of [path.join('Network', 'Cookies'), 'Cookies']) {
    const candidate = path.join(profileDir, rel);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Ignore unreadable path
    }
  }
  return null;
}

function readChromiumAccountLabel(profileDir: string): string | null {
  const prefsPath = path.join(profileDir, 'Preferences');
  try {
    if (!fs.existsSync(prefsPath)) return null;
    const raw = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) as {
      account_info?: Array<{ email?: unknown; full_name?: unknown }>;
      google?: { services?: { username?: unknown; last_username?: unknown } };
      signin?: { allowed_username?: unknown };
    };
    const first = Array.isArray(raw.account_info) ? raw.account_info[0] : undefined;
    for (const candidate of [
      first?.email,
      first?.full_name,
      raw.google?.services?.username,
      raw.google?.services?.last_username,
      raw.signin?.allowed_username,
    ]) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim();
      }
    }
  } catch {
    // Ignore malformed or missing Preferences
  }
  return null;
}

/**
 * Inspects a Chromium profile directory (`~/.config/chromium/Default`) without locking it
 * to detect whether an authenticated YouTube/Google session exists.
 */
export function inspectKioskYoutubeSession(profileDir?: string | null): KioskYoutubeSessionInfo {
  if (!profileDir) return { connected: false, account: null, updatedAt: null };
  const dbPath = resolveChromiumCookiesDbPath(profileDir);
  if (!dbPath) return { connected: false, account: null, updatedAt: null };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-kiosk-cookies-'));
  try {
    const tmpDb = path.join(tmpDir, 'Cookies');
    fs.copyFileSync(dbPath, tmpDb);
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sidecar = `${dbPath}${suffix}`;
      if (fs.existsSync(sidecar)) {
        try {
          fs.copyFileSync(sidecar, `${tmpDb}${suffix}`);
        } catch {
          // Best-effort sidecar copy
        }
      }
    }

    const db = new DatabaseSync(tmpDb, { open: true });
    try {
      const placeholders = YOUTUBE_AUTH_COOKIE_NAMES.map(() => '?').join(', ');
      const row = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM cookies
           WHERE (host_key LIKE '%youtube.com' OR host_key LIKE '%google.com')
             AND name IN (${placeholders})`,
        )
        .get(...YOUTUBE_AUTH_COOKIE_NAMES) as { cnt?: number } | undefined;
      const connected = typeof row?.cnt === 'number' && row.cnt > 0;
      if (!connected) {
        return { connected: false, account: null, updatedAt: null };
      }
      const stat = fs.statSync(dbPath);
      return {
        connected: true,
        account: readChromiumAccountLabel(profileDir),
        updatedAt: Math.round(stat.mtimeMs),
      };
    } finally {
      db.close();
    }
  } catch {
    return { connected: false, account: null, updatedAt: null };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export const DEFAULT_BOT_CHECK_RETRY_DELAYS_MS = [4_000, 12_000];
export const DEFAULT_MIN_SPACING_MS = 1_200;

/** Stable, public, short video used to probe whether YouTube accepts this machine. */
export const SELF_TEST_VIDEO_ID = 'jNQXAC9IVRw';

export class YtDlp implements MediaProvider {
  private readonly cookiesFile: string | null;
  private readonly kioskProfileDir: string | null;
  private readonly sleepRequestsSec: number;
  private readonly retryDelaysMs: number[];
  private readonly minSpacingMs: number;
  /** Earliest time the next yt-dlp process may start (shared by every call of this instance). */
  private nextSlotAt = 0;

  constructor(
    private readonly bin: string,
    private readonly audioFormat: AudioFormat,
    private readonly extraArgs: string[] = [],
    options: YtDlpOptions = {},
  ) {
    this.cookiesFile = options.cookiesFile ?? null;
    this.kioskProfileDir = options.kioskProfileDir ?? null;
    this.sleepRequestsSec =
      typeof options.sleepRequestsSec === 'number' && Number.isFinite(options.sleepRequestsSec) && options.sleepRequestsSec > 0
        ? options.sleepRequestsSec
        : 0;
    this.retryDelaysMs = options.botCheckRetryDelaysMs ?? DEFAULT_BOT_CHECK_RETRY_DELAYS_MS;
    this.minSpacingMs = options.minSpacingMs ?? DEFAULT_MIN_SPACING_MS;
  }

  /** Reserves the next launch slot; resolves once the minimum spacing since the previous launch has passed. */
  private async waitForSlot(): Promise<void> {
    const now = Date.now();
    const startAt = Math.max(now, this.nextSlotAt);
    this.nextSlotAt = startAt + this.minSpacingMs;
    if (startAt > now) await sleep(startAt - now);
  }

  private cookieArgs(): string[] {
    const hasCustomCookies = this.extraArgs.some(
      (arg) =>
        arg === '--cookies' ||
        arg.startsWith('--cookies=') ||
        arg === '--cookies-from-browser' ||
        arg.startsWith('--cookies-from-browser='),
    );
    if (hasCustomCookies) {
      return [];
    }
    if (this.cookiesFile && fs.existsSync(this.cookiesFile)) {
      return ['--cookies', this.cookiesFile];
    }
    if (this.kioskProfileDir && inspectKioskYoutubeSession(this.kioskProfileDir).connected) {
      return ['--cookies-from-browser', `chromium:${this.kioskProfileDir}`];
    }
    return [];
  }

  private sleepArgs(): string[] {
    if (this.sleepRequestsSec <= 0) return [];
    if (this.extraArgs.some((arg) => arg === '--sleep-requests' || arg.startsWith('--sleep-requests='))) {
      return [];
    }
    return ['--sleep-requests', String(this.sleepRequestsSec)];
  }

  private baseArgs(): string[] {
    // yt-dlp needs a JavaScript runtime for YouTube; Node is always available in our image.
    return ['--no-warnings', '--js-runtimes', 'node', ...this.cookieArgs(), ...this.sleepArgs(), ...this.extraArgs];
  }

  /** Probes YouTube with a metadata-only request; resolves on success, rejects with a classified YtdlpError. */
  async selfTest(): Promise<void> {
    await this.run(['--simulate', '--skip-download', '--no-playlist', '-q', `https://www.youtube.com/watch?v=${SELF_TEST_VIDEO_ID}`]);
  }

  /**
   * Runs yt-dlp, retrying with growing waits when YouTube answers with a (usually transient) bot check.
   * Any other failure is returned immediately.
   */
  private async run(args: string[], onLine?: (line: string) => void): Promise<string> {
    for (let attempt = 0; ; attempt += 1) {
      await this.waitForSlot();
      try {
        return await this.runOnce(args, onLine);
      } catch (err) {
        const retryable = err instanceof YtdlpError && err.kind === 'bot_check';
        const delay = this.retryDelaysMs[attempt];
        if (!retryable || delay === undefined) throw err;
        await sleep(delay);
      }
    }
  }

  private runOnce(args: string[], onLine?: (line: string) => void): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.bin, [...this.baseArgs(), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let buffer = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
        if (!onLine) return;
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        lines.forEach(onLine);
      });
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', (err) => reject(new YtdlpError(`Falha ao executar yt-dlp (${this.bin}): ${err.message}`)));
      child.on('close', (code) => {
        if (buffer && onLine) onLine(buffer);
        if (code === 0) resolve(stdout);
        else reject(new YtdlpError(lastErrorLine(stderr) || `yt-dlp saiu com código ${code}`));
      });
    });
  }

  async version(): Promise<string> {
    return (await this.run(['--version'])).trim();
  }

  async search(query: string, limit = 10): Promise<SearchResult[]> {
    const out = await this.run([`ytsearch${limit}:${query}`, '--flat-playlist', '-J']);
    const data = JSON.parse(out) as { entries?: YtEntry[] };
    return (data.entries ?? []).filter((e) => e?.id).map(entryToResult);
  }

  async getVideo(videoId: string): Promise<SearchResult> {
    assertVideoId(videoId);
    const out = await this.run(['-J', '--no-playlist', `https://www.youtube.com/watch?v=${videoId}`]);
    return entryToResult(JSON.parse(out) as YtEntry);
  }

  async getPlaylist(url: string, limit = 50): Promise<SearchResult[]> {
    const out = await this.run([url, '--flat-playlist', '-J', '--playlist-end', String(limit)]);
    const data = JSON.parse(out) as YtPlaylistPayload;
    return (data.entries ?? []).filter((e) => e?.id).map(entryToResult);
  }

  async getPlaylistDetails(url: string, limit = 500): Promise<ExtractedPlaylist> {
    const maxTracks = Math.max(1, limit);
    const out = await this.run([url, '--flat-playlist', '-J', '--playlist-end', String(maxTracks)]);
    const data = JSON.parse(out) as YtPlaylistPayload;
    const tracks = (data.entries ?? []).filter((e) => e?.id).map(entryToResult).slice(0, maxTracks);
    const totalCount =
      typeof data.playlist_count === 'number' && Number.isFinite(data.playlist_count)
        ? data.playlist_count
        : tracks.length;
    return {
      title: data.title?.trim() || 'Playlist YouTube',
      description: data.description?.trim() || null,
      thumbnail: pickBestThumbnail(data.thumbnail, data.thumbnails) ?? tracks[0]?.thumbnail ?? null,
      totalCount,
      tracks,
    };
  }

  private async runDownload(
    videoId: string,
    outputBase: string,
    fallbackExt: string,
    formatArgs: string[],
    onProgress: (fraction: number) => void,
  ): Promise<DownloadResult> {
    assertVideoId(videoId);
    const homeDir = path.dirname(outputBase);
    const baseName = path.basename(outputBase);
    const tempDir = resolveTempDir();
    let filePath = '';
    await this.run(
      [
        `https://www.youtube.com/watch?v=${videoId}`,
        '--no-playlist',
        '-N',
        '4',
        ...formatArgs,
        '--paths',
        `home:${homeDir}`,
        '--paths',
        `temp:${tempDir}`,
        '--progress',
        '--newline',
        '--progress-template',
        `download:${PROGRESS_PREFIX}%(progress.downloaded_bytes)s:%(progress.total_bytes)s:%(progress.total_bytes_estimate)s`,
        '--print',
        'after_move:filepath',
        '-o',
        `${baseName}.%(ext)s`,
      ],
      (line) => {
        const fraction = parseProgressLine(line);
        if (fraction !== null) onProgress(fraction);
        else if (line.startsWith('/') || /^[A-Za-z]:\\/.test(line)) filePath = line.trim();
      },
    );
    if (!filePath) filePath = `${outputBase}.${fallbackExt}`;
    return { filePath };
  }

  async download(videoId: string, outputBase: string, onProgress: (fraction: number) => void): Promise<DownloadResult> {
    return this.runDownload(
      videoId,
      outputBase,
      this.audioFormat,
      [
        '-f',
        buildAudioFormatSelector(this.audioFormat),
        '-x',
        '--audio-format',
        this.audioFormat,
        '--audio-quality',
        '0',
        '--embed-metadata',
      ],
      onProgress,
    );
  }

  async downloadVideo(
    videoId: string,
    outputBase: string,
    maxHeight: number,
    onProgress: (fraction: number) => void,
  ): Promise<DownloadResult> {
    return this.runDownload(
      videoId,
      outputBase,
      'mp4',
      ['-f', buildVideoFormatSelector(maxHeight)],
      onProgress,
    );
  }
}
