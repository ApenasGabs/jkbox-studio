import path from 'node:path';

export type AudioFormat = 'm4a' | 'mp3' | 'opus';
export type VideoMode = 'off' | 'cache' | 'embed';

export interface Config {
  port: number;
  legacyRedirectPort: number | null;
  kioskPreferPort80: boolean;
  publicUrl: string;
  dataDir: string;
  musicDir: string;
  coversDir: string;
  dbPath: string;
  webDir: string;
  audioFormat: AudioFormat;
  videoMode: VideoMode;
  videoMaxHeight: number;
  downloadConcurrency: number;
  playlistImportMaxTracks: number;
  /** Background cover review/caching backfill on startup (COVER_BACKFILL=false opts out). */
  coverBackfill: boolean;
  /** Background lyrics prefetch after downloads/imports + startup backfill (LYRICS_PREFETCH=false opts out). */
  lyricsPrefetch: boolean;
  /** Max simultaneous background LRCLIB lookups. */
  lyricsPrefetchConcurrency: number;
  /** Minimum spacing (ms) between background LRCLIB lookups to respect its rate limit. */
  lyricsPrefetchIntervalMs: number;
  hostPin: string;
  /** Auto-generate a persisted 4-digit Host PIN when HOST_PIN is empty (HOST_PIN_AUTO=false opts out). */
  hostPinAuto: boolean;
  ytdlpPath: string;
  ytdlpExtraArgs: string[];
  /** Netscape cookies.txt used by yt-dlp when present (uploaded by the Host to pass YouTube bot checks). */
  ytdlpCookiesFile: string;
  /** Kiosk Chromium profile directory inspected for YouTube session cookies (`--cookies-from-browser`). */
  ytdlpKioskProfileDir: string;
  /** Kiosk browser helper script used to open/close the TV YouTube login window (`os/jkbox-kiosk-browser.sh`). */
  kioskBrowserHelper: string;
  /** Display power helper script used to turn the TV/monitor off/on via CEC/DPMS (`os/jkbox-display.sh`). */
  displayHelper: string;
  /** Localhost-only Chrome DevTools Protocol port used to mirror YouTube login into `/remote` (#125). */
  youtubeLoginCdpPort: number;
  /** Local bgutil PO token HTTP provider base URL (`http://127.0.0.1:4416`). */
  ytdlpPotProviderUrl: string;
  /** Minimum delay (seconds) between yt-dlp HTTP sub-requests (`--sleep-requests`). */
  ytdlpSleepRequestsSec: number;
  /** Minimum spacing (ms) between consecutive YouTube download starts in DownloadManager. */
  downloadMinIntervalMs: number;
  mdnsHostname: string;
  mdnsEnabled: boolean;
  hostnameHelper: string;
  updateRepo: string;
  versionFile: string;
  /** Optional env override for Modo Debug (`DEBUG_MODE=true|false`), null when controlled by Host settings (#193). */
  debugModeEnv: boolean | null;
  /** Alexa "modo rádio" (#157): dedicated listener exposing only the radio stream + skill endpoint. */
  alexa: AlexaConfig;
  spotify: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    playlistName: string;
    importIntervalSec: number;
  };
}

export interface AlexaConfig {
  /** True only when skill id, public HTTPS URL and radio token are all valid. */
  enabled: boolean;
  /** Human-readable reasons the feature stayed off despite partial configuration. */
  problems: string[];
  port: number;
  skillId: string;
  /** Public HTTPS base URL that reaches `port` through the tunnel (no trailing slash). */
  publicUrl: string;
  radioToken: string;
  /** Alexa request signature verification; only disable for local debugging. */
  verifySignature: boolean;
  bitrateKbps: number;
}

export const RADIO_TOKEN_MIN_LENGTH = 24;

export function loadAlexaConfig(env: NodeJS.ProcessEnv): AlexaConfig {
  const skillId = (env.ALEXA_SKILL_ID ?? '').trim();
  const publicUrl = (env.ALEXA_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  const radioToken = (env.RADIO_TOKEN ?? '').trim();
  const rawPort = int(env.ALEXA_PORT, 3010);
  const port = rawPort >= 1 && rawPort <= 65535 ? rawPort : 3010;
  const bitrate = int(env.RADIO_BITRATE_KBPS, 128);
  const bitrateKbps = [64, 96, 128, 160, 192, 256, 320].includes(bitrate) ? bitrate : 128;
  const verifySignature = (env.ALEXA_VERIFY_SIGNATURE ?? 'true').trim().toLowerCase() !== 'false';

  const problems: string[] = [];
  const anySet = !!(skillId || publicUrl || radioToken);
  if (anySet) {
    if (!skillId) problems.push('ALEXA_SKILL_ID ausente');
    if (!publicUrl) problems.push('ALEXA_PUBLIC_URL ausente');
    else if (!/^https:\/\/[^/\s]+/i.test(publicUrl)) problems.push('ALEXA_PUBLIC_URL precisa ser https:// (exigência da Alexa)');
    if (!radioToken) problems.push('RADIO_TOKEN ausente');
    else if (radioToken.length < RADIO_TOKEN_MIN_LENGTH) {
      problems.push(`RADIO_TOKEN precisa ter pelo menos ${RADIO_TOKEN_MIN_LENGTH} caracteres`);
    }
  }

  return {
    enabled: anySet && problems.length === 0,
    problems,
    port,
    skillId,
    publicUrl,
    radioToken,
    verifySignature,
    bitrateKbps,
  };
}

function int(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function float(value: string | undefined, fallback: number): number {
  const parsed = Number.parseFloat(value ?? '');
  return Number.isFinite(parsed) ? parsed : fallback;
}

function splitArgs(value: string | undefined): string[] {
  if (!value) return [];
  // Simple shell-like split that respects single/double quotes.
  const matches = value.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  return matches.map((m) => m.replace(/^['"]|['"]$/g, ''));
}

const parseOptionalPort = (value: string | undefined): number | null => {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed === '0' || trimmed === 'false' || trimmed === 'off' || trimmed === 'none') {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : null;
};

const parseOptionalBooleanFlag = (value: string | undefined): boolean | null => {
  const normalized = (value ?? '').trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') return true;
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') return false;
  return null;
};

const parseBooleanFlag = (value: string | undefined): boolean => {
  return parseOptionalBooleanFlag(value) === true;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = int(env.PORT, 3000);
  const legacyRedirectPort = parseOptionalPort(env.LEGACY_REDIRECT_PORT);
  const kioskPreferPort80 = parseBooleanFlag(env.KIOSK_PREFER_PORT_80);
  const rawPublicUrl = (env.PUBLIC_URL ?? '').replace(/\/+$/, '');
  const publicUrl = port === 80 ? rawPublicUrl.replace(/:80(?=\/|$)/, '') : rawPublicUrl;
  const dataDir = path.resolve(env.DATA_DIR || './data');
  const format = (env.AUDIO_FORMAT || 'm4a').toLowerCase();
  const audioFormat: AudioFormat = format === 'mp3' || format === 'opus' ? format : 'm4a';
  const rawVideoMode = (env.VIDEO_MODE || 'cache').trim().toLowerCase();
  const videoMode: VideoMode = rawVideoMode === 'off' || rawVideoMode === 'embed' ? rawVideoMode : 'cache';
  const rawMaxHeight = int(env.VIDEO_MAX_HEIGHT, 720);
  const videoMaxHeight = rawMaxHeight > 0 ? rawMaxHeight : 720;
  const callbackBase = publicUrl || (port === 80 ? 'http://127.0.0.1' : `http://127.0.0.1:${port}`);

  return {
    port,
    legacyRedirectPort,
    kioskPreferPort80,
    publicUrl,
    dataDir,
    musicDir: path.resolve(env.MUSIC_DIR || path.join(dataDir, 'music')),
    coversDir: path.resolve(env.COVERS_DIR || path.join(dataDir, 'covers')),
    dbPath: path.resolve(env.DB_PATH || path.join(dataDir, 'jkbox.db')),
    webDir: path.resolve(env.WEB_DIR || path.join(import.meta.dirname, '..', '..', 'web', 'dist')),
    audioFormat,
    videoMode,
    videoMaxHeight,
    downloadConcurrency: Math.max(1, int(env.DOWNLOAD_CONCURRENCY, 2)),
    playlistImportMaxTracks: Math.min(2000, Math.max(1, int(env.PLAYLIST_IMPORT_MAX_TRACKS, 500))),
    coverBackfill: (env.COVER_BACKFILL ?? 'true').toLowerCase() !== 'false',
    lyricsPrefetch: (env.LYRICS_PREFETCH ?? 'true').toLowerCase() !== 'false',
    lyricsPrefetchConcurrency: Math.min(8, Math.max(1, int(env.LYRICS_PREFETCH_CONCURRENCY, 2))),
    lyricsPrefetchIntervalMs: Math.max(0, int(env.LYRICS_PREFETCH_INTERVAL_MS, 250)),
    hostPin: (env.HOST_PIN ?? '').trim(),
    hostPinAuto: (env.HOST_PIN_AUTO ?? 'true').toLowerCase() !== 'false',
    ytdlpPath: env.YTDLP_PATH || 'yt-dlp',
    ytdlpExtraArgs: splitArgs(env.YTDLP_EXTRA_ARGS),
    ytdlpCookiesFile: path.resolve(env.YTDLP_COOKIES_FILE || path.join(dataDir, 'youtube-cookies.txt')),
    ytdlpKioskProfileDir: path.resolve(
      env.YTDLP_KIOSK_PROFILE_DIR || path.join(env.HOME || '/home/jkbox', '.config', 'chromium', 'Default'),
    ),
    kioskBrowserHelper:
      (env.JKBOX_KIOSK_BROWSER_HELPER ?? '').trim() ||
      path.join(env.JKBOX_BASE_DIR || '/opt/jkbox', 'current', 'os', 'jkbox-kiosk-browser.sh'),
    displayHelper:
      (env.JKBOX_DISPLAY_HELPER ?? '').trim() ||
      path.join(env.JKBOX_BASE_DIR || '/opt/jkbox', 'current', 'os', 'jkbox-display.sh'),
    youtubeLoginCdpPort: (() => {
      const p = int(env.JKBOX_YOUTUBE_LOGIN_CDP_PORT, 9223);
      return p >= 1024 && p <= 65535 ? p : 9223;
    })(),
    ytdlpPotProviderUrl: (env.YTDLP_POT_PROVIDER_URL || 'http://127.0.0.1:4416').trim().replace(/\/+$/, ''),
    ytdlpSleepRequestsSec: Math.max(0, float(env.YTDLP_SLEEP_REQUESTS_SEC, 0.75)),
    downloadMinIntervalMs: Math.max(0, int(env.DOWNLOAD_MIN_INTERVAL_MS, 1500)),
    mdnsHostname: (env.MDNS_HOSTNAME || 'jkbox').trim(),
    mdnsEnabled: (env.MDNS_ENABLED ?? 'true').toLowerCase() !== 'false',
    hostnameHelper: (env.JKBOX_HOSTNAME_HELPER ?? '').trim(),
    updateRepo: (env.JKBOX_REPO || 'ApenasGabs/jkbox-studio').trim(),
    versionFile: env.JKBOX_VERSION_FILE || path.join(env.JKBOX_BASE_DIR || '/opt/jkbox', 'current', 'VERSION'),
    debugModeEnv: parseOptionalBooleanFlag(env.DEBUG_MODE),
    alexa: loadAlexaConfig(env),
    spotify: {
      clientId: env.SPOTIFY_CLIENT_ID ?? '',
      clientSecret: env.SPOTIFY_CLIENT_SECRET ?? '',
      redirectUri: env.SPOTIFY_REDIRECT_URI || `${callbackBase}/api/spotify/callback`,
      playlistName: env.SPOTIFY_PLAYLIST_NAME || 'jkbox-studio',
      importIntervalSec: Math.max(0, int(env.SPOTIFY_IMPORT_INTERVAL, 900)),
    },
  };
}
