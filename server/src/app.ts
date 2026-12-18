import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { Config } from './config.js';
import { parseKioskControl } from './lib/kioskControl.js';
import { parseExplicitFilterPatch } from './lib/explicit.js';
import { parseGuestLimitsPatch } from './lib/guestLimits.js';
import { parseKioskSettingsPatch } from './lib/kioskSettings.js';
import { parseMetadataPatch } from './lib/metadata.js';
import { resolveEffectivePublicUrl } from './lib/networkUrl.js';
import { streamFile } from './lib/stream.js';
import { SPOTIFY_ID_RE } from './lib/validate.js';
import { DiscoveryError } from './services/discovery.js';
import { isDownloadPriority } from './services/downloads.js';
import { HostAuth, HostAuthError, memorySettings } from './services/hostAuth.js';
import type { Jukebox, SearchSource } from './services/jukebox.js';
import { scanLibrary } from './services/library.js';
import { LyricsError } from './services/lyrics.js';
import { CookiesValidationError, KioskLoginError, MAX_COOKIES_BYTES } from './services/mediaHealth.js';
import { MdnsError, type MdnsService } from './services/mdns.js';
import { PlaylistError } from './services/playlists.js';
import { QueueError } from './services/queue.js';
import { SpotifyError } from './services/spotify.js';
import { SystemUpdateError, SystemUpdateService } from './services/systemUpdate.js';
import type { Track } from './types.js';

const SEARCH_SOURCES = new Set<SearchSource>(['all', 'youtube', 'spotify', 'local']);

export interface AppDeps {
  config: Config;
  jukebox: Jukebox;
  mdns?: MdnsService;
  hostAuth?: HostAuth;
  systemUpdate?: SystemUpdateService;
  version?: string;
  /** Overridable for tests when `mdns` is omitted. */
  getLanIps?: () => string[];
  /** Overridable warning logger for tests. */
  warn?: (msg: string) => void;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export const createApp = ({
  config,
  jukebox,
  mdns,
  hostAuth: providedHostAuth,
  systemUpdate: providedSystemUpdate,
  version = '0.1.0',
  getLanIps,
  warn,
}: AppDeps): express.Express => {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(express.json({ limit: '100kb' }));

  const warnLog = warn ?? (process.env.NODE_ENV === 'test' ? undefined : console.warn);
  let lastAppPublicUrlWarning: string | null = null;
  if (mdns) {
    mdns.setConfiguredPublicUrl(config.publicUrl);
  }
  const resolveAppNetwork = () => {
    if (mdns && !getLanIps && !warn) {
      return mdns.networkStatus();
    }
    const resolved = resolveEffectivePublicUrl({
      publicUrl: config.publicUrl,
      port: config.port,
      lanIps: getLanIps ? getLanIps() : undefined,
    });
    if (resolved.publicUrlWarning && resolved.publicUrlWarning !== lastAppPublicUrlWarning) {
      lastAppPublicUrlWarning = resolved.publicUrlWarning;
      warnLog?.(`[jkbox] AVISO: ${resolved.publicUrlWarning}`);
    } else if (!resolved.publicUrlWarning) {
      lastAppPublicUrlWarning = null;
    }
    return resolved;
  };
  resolveAppNetwork();

  const { tracks, queue, downloads, spotify, lyrics, playlists } = jukebox;
  const hostAuth = providedHostAuth ?? new HostAuth(config.hostPin, jukebox.settings ?? memorySettings(), config.hostPinAuto);
  const systemUpdate =
    providedSystemUpdate ??
    new SystemUpdateService({
      repo: config.updateRepo,
      fallbackVersion: version,
      versionFile: config.versionFile,
    });
  const isHost = (req: Request) => hostAuth.verify(req.get('x-host-pin'));
  const requireHost = (req: Request, res: Response, next: NextFunction) => {
    if (isHost(req)) return next();
    res.status(403).json({ error: 'PIN do host inválido' });
  };
  // OS helpers on the jukebox machine (USB automount) may trigger host-safe maintenance via loopback.
  const requireHostOrLoopback = (req: Request, res: Response, next: NextFunction) => {
    if (isHost(req) || isLoopbackRequest(req)) return next();
    res.status(403).json({ error: 'PIN do host inválido' });
  };
  const requireSpotify = (_req: Request, res: Response, next: NextFunction) => {
    if (spotify.configured) return next();
    res.status(503).json({ error: 'Spotify não configurado (defina SPOTIFY_CLIENT_ID e SPOTIFY_CLIENT_SECRET)' });
  };

  const api = express.Router();

  // Log HTTP 4xx/5xx responses with latency when Modo Debug is enabled (#193).
  api.use((req, res, next) => {
    const logger = jukebox.debugLogger;
    if (!logger?.isEnabled()) return next();
    const startedAt = Date.now();
    res.on('finish', () => {
      if (!logger.isEnabled() || res.statusCode < 400) return;
      const routePath = (req.route as { path?: string } | undefined)?.path ?? req.path;
      logger.record('http_error', `http_${res.statusCode}`, res.statusCode >= 500 ? 'error' : 'warn', {
        method: req.method,
        path: routePath,
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
      });
    });
    next();
  });

  // Simple per-IP rate limiter for client debug telemetry batches (#193).
  const clientDebugBuckets = new Map<string, { count: number; resetAt: number }>();
  const allowClientDebugBatch = (ip: string): boolean => {
    const now = Date.now();
    if (clientDebugBuckets.size > 500) {
      for (const [key, entry] of clientDebugBuckets) {
        if (entry.resetAt <= now) clientDebugBuckets.delete(key);
      }
    }
    const existing = clientDebugBuckets.get(ip);
    if (!existing || existing.resetAt <= now) {
      clientDebugBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    if (existing.count >= 30) return false;
    existing.count += 1;
    return true;
  };

  api.get('/health', (_req, res) => {
    res.json({ ok: true, version, downloadsActive: downloads.activeCount });
  });

  api.get('/config', (_req, res) => {
    const net = resolveAppNetwork();
    res.json({
      publicUrl: net.publicUrl,
      lanIps: net.lanIps,
      lanUrl: net.lanUrl,
      publicUrlWarning: net.publicUrlWarning,
      hostPinRequired: hostAuth.required,
      audioFormat: config.audioFormat,
      videoMode: config.videoMode,
      autoDjEnabled: jukebox.autoDjEnabled,
      autoDjMode: jukebox.autoDjMode,
      autoDjCategory: jukebox.autoDjCategory,
      autoDjSubgenre: jukebox.autoDjSubgenre,
      autoDjPlaylistId: jukebox.autoDjPlaylistId,
      autoDjNext: jukebox.autoDjNextTrack,
      smartShuffle: jukebox.smartShuffleState,
      smartShuffleEnabled: jukebox.smartShuffleEnabled,
      playbackOutput: jukebox.playbackOutput,
      spotifyFollow: jukebox.spotifyFollowState,
      kioskSettings: jukebox.kioskSettings,
      guestLimits: jukebox.guestLimits,
      explicitFilter: jukebox.explicitFilter,
      standby: jukebox.standby,
      debugMode: jukebox.debugMode,
      debugModeSource: jukebox.debugModeSource,
      spotify: spotify.status(),
      mdns: mdns?.status() ?? null,
    });
  });

  api.patch('/config/hostname', requireHost, async (req, res, next) => {
    try {
      if (!mdns) return void res.status(503).json({ error: 'Serviço mDNS não inicializado' });
      const { hostname, useForQr } = req.body ?? {};
      if (hostname === undefined && useForQr === undefined) {
        return void res.status(400).json({ error: 'Informe hostname ou useForQr' });
      }
      const status = await mdns.update({ hostname, useForQr });
      res.json({ mdns: status });
    } catch (err) {
      if (err instanceof MdnsError) {
        return void res.status(err.status).json({ error: err.message });
      }
      next(err);
    }
  });

  api.get('/system/update', requireHost, async (req, res, next) => {
    try {
      const refresh = str(req.query.refresh).trim().toLowerCase();
      const forceRefresh = refresh === '1' || refresh === 'true';
      res.json(await systemUpdate.check({ forceRefresh }));
    } catch (err) {
      next(err);
    }
  });

  api.post('/system/update/apply', requireHost, async (_req, res, next) => {
    try {
      const result = await systemUpdate.apply();
      res.status(result.supported && (result.started || result.alreadyRunning) ? 202 : 200).json(result);
    } catch (err) {
      next(err);
    }
  });

  const requireMediaHealth = (_req: Request, res: Response, next: NextFunction) => {
    if (jukebox.mediaHealth) return next();
    res.status(503).json({ error: 'Diagnóstico do yt-dlp indisponível' });
  };

  api.get('/system/media', requireHost, requireMediaHealth, async (_req, res, next) => {
    try {
      res.json(await jukebox.mediaHealth!.status());
    } catch (err) {
      next(err);
    }
  });

  api.post('/system/media/check', requireHost, requireMediaHealth, async (_req, res, next) => {
    try {
      res.json(await jukebox.mediaHealth!.check());
    } catch (err) {
      next(err);
    }
  });

  api.put(
    '/system/youtube-cookies',
    requireHost,
    requireMediaHealth,
    express.text({ type: () => true, limit: MAX_COOKIES_BYTES + 1024 }),
    async (req, res, next) => {
      try {
        res.json(await jukebox.mediaHealth!.saveCookies(typeof req.body === 'string' ? req.body : ''));
      } catch (err) {
        if (err instanceof CookiesValidationError) return void res.status(400).json({ error: err.message });
        next(err);
      }
    },
  );

  api.delete('/system/youtube-cookies', requireHost, requireMediaHealth, async (_req, res, next) => {
    try {
      res.json(await jukebox.mediaHealth!.removeCookies());
    } catch (err) {
      next(err);
    }
  });

  api.post('/system/youtube-tv-login/start', requireHost, requireMediaHealth, async (req, res, next) => {
    try {
      const remote = req.body?.remote === true;
      // The script closes the current login tab first; detach CDP so that isn't read as "finished" (#171).
      if (!remote) jukebox.youtubeRemoteLogin?.prepareForTvLogin();
      const status = await jukebox.mediaHealth!.startTvLogin({ remote });
      if (!remote && jukebox.youtubeRemoteLogin) {
        // Login typed on the TV itself: watch it and close the tab once YouTube cookies exist (#171).
        void jukebox.youtubeRemoteLogin.watchTvLogin().catch(() => undefined);
      }
      res.json(status);
    } catch (err) {
      if (err instanceof KioskLoginError) return void res.status(err.status).json({ error: err.message });
      next(err);
    }
  });

  api.post('/system/youtube-tv-login/cancel', requireHost, requireMediaHealth, async (_req, res, next) => {
    try {
      if (jukebox.youtubeRemoteLogin) {
        await jukebox.youtubeRemoteLogin.cancelSession();
        res.json(await jukebox.mediaHealth!.status());
      } else {
        res.json(await jukebox.mediaHealth!.cancelTvLogin());
      }
    } catch (err) {
      if (err instanceof KioskLoginError) return void res.status(err.status).json({ error: err.message });
      next(err);
    }
  });

  api.post('/system/youtube-tv-login/finish', requireHost, requireMediaHealth, async (_req, res, next) => {
    try {
      if (jukebox.youtubeRemoteLogin?.status.active) {
        res.json(await jukebox.youtubeRemoteLogin.finishSession());
      } else {
        res.json(await jukebox.mediaHealth!.finishTvLogin());
      }
    } catch (err) {
      if (err instanceof KioskLoginError) return void res.status(err.status).json({ error: err.message });
      next(err);
    }
  });

  api.delete('/system/youtube-tv-login', requireHost, requireMediaHealth, async (_req, res, next) => {
    try {
      res.json(await jukebox.mediaHealth!.logoutTv());
    } catch (err) {
      if (err instanceof KioskLoginError) return void res.status(err.status).json({ error: err.message });
      next(err);
    }
  });

  api.post('/host/verify', (req, res) => {
    const bodyPin = req.body?.pin;
    res.json({ ok: typeof bodyPin === 'string' ? hostAuth.verify(bodyPin.trim()) : isHost(req) });
  });

  // The TV (Kiosk running on the same machine) may read the PIN to show the Main Controller QR;
  // remote guests only get it back when they already prove to be the Host.
  api.get('/host/pin', (req, res) => {
    if (!isHost(req) && !isLoopbackRequest(req)) return void res.status(403).json({ error: 'PIN do host inválido' });
    res.json(hostAuth.status());
  });

  api.patch('/host/pin', requireHost, (req, res) => {
    try {
      res.json(hostAuth.update(req.body ?? {}));
    } catch (err) {
      if (err instanceof HostAuthError) return void res.status(err.status).json({ error: err.message });
      throw err;
    }
  });

  api.post('/kiosk/control', requireHost, (req, res) => {
    const parsed = parseKioskControl(req.body);
    if (!parsed.ok) return void res.status(400).json({ error: parsed.error });
    if (parsed.control.action === 'reactions') {
      jukebox.updateKioskSettings({ reactionsEnabled: parsed.control.value });
    } else if (parsed.control.action === 'videoLyricsOverlay') {
      jukebox.updateKioskSettings({ videoLyricsOverlay: parsed.control.value });
    } else if (parsed.control.action === 'standby') {
      jukebox.setStandby(true, 'kiosk_control');
    } else if (parsed.control.action === 'wake') {
      jukebox.setStandby(false, 'kiosk_control');
    } else if (
      (parsed.control.action === 'play' || parsed.control.action === 'toggle') &&
      jukebox.playbackOutput.type === 'local'
    ) {
      jukebox.wakeFromStandby('kiosk_control');
    }
    jukebox.emit('kiosk_control', parsed.control);
    res.json({ ok: true, control: parsed.control });
  });

  api.post('/kiosk/standby', requireHost, (req, res) => {
    const on = req.body?.on;
    if (typeof on !== 'boolean') {
      return void res.status(400).json({ error: 'on deve ser booleano' });
    }
    jukebox.setStandby(on, 'api');
    jukebox.debugLogger?.recordFeature('standby_toggle', { on });
    res.json({ ok: true, standby: jukebox.standby });
  });

  api.get('/kiosk/power', async (_req, res, next) => {
    try {
      res.json(await jukebox.getPowerStatus());
    } catch (err) {
      next(err);
    }
  });

  api.patch('/kiosk/settings', requireHost, (req, res) => {
    const parsed = parseKioskSettingsPatch(req.body);
    if (!parsed.ok) return void res.status(400).json({ error: parsed.error });
    const kioskSettings = jukebox.updateKioskSettings(parsed.patch);
    if (parsed.patch.localRadioMode !== undefined) {
      jukebox.debugLogger?.recordFeature('local_radio_toggle', { enabled: kioskSettings.localRadioMode });
    } else {
      jukebox.debugLogger?.recordFeature('kiosk_settings_update');
    }
    res.json({ kioskSettings });
  });

  api.patch('/guest-limits', requireHost, (req, res) => {
    const parsed = parseGuestLimitsPatch(req.body);
    if (!parsed.ok) return void res.status(400).json({ error: parsed.error });
    const guestLimits = jukebox.updateGuestLimits(parsed.patch);
    res.json({ guestLimits });
  });

  api.patch('/content-filter', requireHost, (req, res) => {
    const parsed = parseExplicitFilterPatch(req.body);
    if (!parsed.ok) return void res.status(400).json({ error: parsed.error });
    const result = jukebox.updateExplicitFilter(parsed.patch);
    res.json(result);
  });

  api.patch('/host/settings', requireHost, (req, res) => {
    const { autoDjEnabled, debugMode } = req.body ?? {};
    if (autoDjEnabled === undefined && debugMode === undefined) {
      return void res.status(400).json({ error: 'autoDjEnabled ou debugMode deve ser informado' });
    }
    if (autoDjEnabled !== undefined && typeof autoDjEnabled !== 'boolean') {
      return void res.status(400).json({ error: 'autoDjEnabled deve ser booleano' });
    }
    if (debugMode !== undefined && typeof debugMode !== 'boolean') {
      return void res.status(400).json({ error: 'debugMode deve ser booleano' });
    }
    if (typeof autoDjEnabled === 'boolean') {
      jukebox.setAutoDjEnabled(autoDjEnabled);
      jukebox.debugLogger?.recordFeature('autodj_toggle', { enabled: autoDjEnabled });
    }
    if (typeof debugMode === 'boolean') {
      jukebox.setDebugMode(debugMode);
    }
    res.json({
      autoDjEnabled: jukebox.autoDjEnabled,
      ...(debugMode !== undefined
        ? { debugMode: jukebox.debugMode, debugModeSource: jukebox.debugModeSource }
        : {}),
    });
  });

  api.post('/config/autodj', requireHost, (req, res) => {
    const body = req.body ?? {};
    const rawEnabled = body.enabled !== undefined ? body.enabled : body.autoDjEnabled;
    const rawMode = body.mode !== undefined ? body.mode : body.autoDjMode;
    const rawCategory = body.category !== undefined ? body.category : body.autoDjCategory;
    const rawSubgenre = body.subgenre !== undefined ? body.subgenre : body.autoDjSubgenre;
    const rawPlaylistId = body.playlistId !== undefined ? body.playlistId : body.autoDjPlaylistId;

    if (rawEnabled !== undefined && typeof rawEnabled !== 'boolean') {
      return void res.status(400).json({ error: 'enabled deve ser booleano' });
    }
    if (
      rawMode !== undefined &&
      rawMode !== 'vibe' &&
      rawMode !== 'category' &&
      rawMode !== 'playlist' &&
      rawMode !== 'random'
    ) {
      return void res.status(400).json({ error: 'mode deve ser vibe, category, playlist ou random' });
    }
    if (rawCategory !== undefined && rawCategory !== null && typeof rawCategory !== 'string') {
      return void res.status(400).json({ error: 'category deve ser texto ou null' });
    }
    if (rawSubgenre !== undefined && rawSubgenre !== null && typeof rawSubgenre !== 'string') {
      return void res.status(400).json({ error: 'subgenre deve ser texto ou null' });
    }
    if (rawPlaylistId !== undefined && rawPlaylistId !== null && typeof rawPlaylistId !== 'string') {
      return void res.status(400).json({ error: 'playlistId deve ser texto ou null' });
    }

    const nextMode = rawMode ?? jukebox.autoDjMode;
    const nextCategory =
      rawCategory !== undefined ? (rawCategory === null ? null : rawCategory.trim() || null) : jukebox.autoDjCategory;
    const categoryChanged = rawCategory !== undefined && nextCategory !== jukebox.autoDjCategory;
    const nextSubgenre =
      !nextCategory
        ? null
        : rawSubgenre !== undefined
          ? rawSubgenre === null
            ? null
            : rawSubgenre.trim() || null
          : categoryChanged
            ? null
            : jukebox.autoDjSubgenre;
    const shouldUpdateSubgenre = rawSubgenre !== undefined || categoryChanged || !nextCategory;
    const nextPlaylistId =
      rawPlaylistId !== undefined
        ? rawPlaylistId === null
          ? null
          : rawPlaylistId.trim() || null
        : jukebox.autoDjPlaylistId;

    if (nextMode === 'category' && !nextCategory) {
      return void res.status(400).json({ error: 'Selecione uma categoria para travar o Auto-DJ' });
    }
    if (nextMode === 'playlist') {
      if (!nextPlaylistId) {
        return void res.status(400).json({ error: 'Selecione uma playlist interna para travar o Auto-DJ' });
      }
      if (!playlists?.get(nextPlaylistId)) {
        return void res.status(404).json({ error: 'Playlist não encontrada' });
      }
    }

    jukebox.setAutoDjConfig({
      ...(rawEnabled !== undefined ? { enabled: rawEnabled } : {}),
      ...(rawMode !== undefined ? { mode: rawMode } : {}),
      ...(rawCategory !== undefined ? { category: nextCategory } : {}),
      ...(shouldUpdateSubgenre ? { subgenre: nextSubgenre } : {}),
      ...(rawPlaylistId !== undefined ? { playlistId: nextPlaylistId } : {}),
    });
    jukebox.debugLogger?.recordFeature('autodj_config', {
      enabled: jukebox.autoDjEnabled,
      mode: jukebox.autoDjMode,
    });

    res.json({
      autoDjEnabled: jukebox.autoDjEnabled,
      autoDjMode: jukebox.autoDjMode,
      autoDjCategory: jukebox.autoDjCategory,
      autoDjSubgenre: jukebox.autoDjSubgenre,
      autoDjPlaylistId: jukebox.autoDjPlaylistId,
    });
  });

  api.get('/smart-shuffle', (_req, res) => {
    res.json(jukebox.smartShuffleState);
  });

  api.put('/smart-shuffle', requireHost, (req, res) => {
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') {
      return void res.status(400).json({ error: 'enabled deve ser booleano' });
    }
    res.json(jukebox.setSmartShuffleEnabled(enabled));
    jukebox.debugLogger?.recordFeature('smart_shuffle_toggle', { enabled });
  });

  api.get('/state', (_req, res) => {
    res.json({
      ...queue.state(),
      playbackOutput: jukebox.playbackOutput,
      spotifyFollow: jukebox.spotifyFollowState,
      autoDj: jukebox.autoDjConfig,
      autoDjNext: jukebox.autoDjNextTrack,
      guestLimits: jukebox.guestLimits,
      explicitFilter: jukebox.explicitFilter,
      standby: jukebox.standby,
    });
  });

  api.get('/search', async (req, res, next) => {
    try {
      const source = (str(req.query.source) || 'all') as SearchSource;
      if (!SEARCH_SOURCES.has(source)) return void res.status(400).json({ error: 'Fonte inválida' });
      if (source === 'spotify' && !spotify.configured) {
        return void res.status(503).json({ error: 'Spotify não configurado', results: [], errors: {} });
      }
      const searchRes = await jukebox.search(str(req.query.q), source);
      jukebox.debugLogger?.recordFeature(`search_${source}`, {
        source,
        resultCount: searchRes.results.length,
      });
      res.json(searchRes);
    } catch (err) {
      next(err);
    }
  });

  api.get('/library', (req, res) => {
    res.json({ results: tracks.searchLibrary(str(req.query.q), 200).map((t) => jukebox.trackToResult(t)) });
  });

  api.post('/library/rescan', requireHostOrLoopback, async (_req, res, next) => {
    try {
      const added = await scanLibrary(tracks, config.musicDir);
      if (added > 0) {
        void jukebox.autocategorizeLibrary().catch((err) => {
          console.warn(`[jkbox] falha na auto-categorização pós-rescan: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
      res.json({ added });
    } catch (err) {
      next(err);
    }
  });

  api.post('/library/lyrics/prefetch', requireHost, async (_req, res, next) => {
    try {
      res.json(await jukebox.prefetchMissingLyrics());
    } catch (err) {
      next(err);
    }
  });

  api.get('/covers/:filename', (req, res) => {
    const filePath = jukebox.coverCache?.resolveFilePath(str(req.params.filename));
    if (!filePath) return void res.status(404).json({ error: 'Capa não encontrada' });
    res.setHeader('Content-Type', jukebox.coverCache!.contentTypeFor(filePath));
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(filePath);
  });

  api.post('/covers/review', requireHost, async (req, res, next) => {
    try {
      const body = req.body ?? {};
      const scope = body.scope;
      if (
        scope !== 'library' &&
        scope !== 'playlist' &&
        scope !== 'category' &&
        scope !== 'artist' &&
        scope !== 'album' &&
        scope !== 'tracks'
      ) {
        return void res.status(400).json({ error: 'scope deve ser library, playlist, category, artist, album ou tracks' });
      }
      if (body.force !== undefined && typeof body.force !== 'boolean') {
        return void res.status(400).json({ error: 'force deve ser booleano' });
      }
      if (body.trackIds !== undefined && !Array.isArray(body.trackIds)) {
        return void res.status(400).json({ error: 'trackIds deve ser uma lista de IDs' });
      }
      res.json(
        await jukebox.reviewCovers({
          scope,
          playlistId: typeof body.playlistId === 'string' ? body.playlistId : undefined,
          category: typeof body.category === 'string' ? body.category : undefined,
          subgenre: typeof body.subgenre === 'string' ? body.subgenre : body.subgenre === null ? null : undefined,
          artist: typeof body.artist === 'string' ? body.artist : undefined,
          album: typeof body.album === 'string' ? body.album : undefined,
          trackIds: Array.isArray(body.trackIds) ? body.trackIds : undefined,
          force: body.force === true,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  api.post('/library/review-covers', requireHost, async (req, res, next) => {
    try {
      const rawForce = req.body?.force;
      if (rawForce !== undefined && typeof rawForce !== 'boolean') {
        return void res.status(400).json({ error: 'force deve ser booleano' });
      }
      res.json(await jukebox.reviewLibraryCovers({ force: rawForce === true }));
    } catch (err) {
      next(err);
    }
  });

  api.post('/library/autocategorize', requireHost, async (req, res, next) => {
    try {
      const rawForce = req.body?.force;
      if (rawForce !== undefined && typeof rawForce !== 'boolean') {
        res.status(400).json({ error: 'force deve ser booleano' });
        return;
      }
      res.json(await jukebox.autocategorizeLibrary({ force: rawForce === true }));
    } catch (err) {
      next(err);
    }
  });

  api.get('/library/explicit-stats', (_req, res) => {
    res.json(jukebox.getExplicitStats());
  });

  api.post('/library/detect-explicit', requireHost, async (req, res, next) => {
    try {
      const rawForce = req.body?.force;
      if (rawForce !== undefined && typeof rawForce !== 'boolean') {
        res.status(400).json({ error: 'force deve ser booleano' });
        return;
      }
      res.json(await jukebox.detectExplicitLibrary({ force: rawForce === true }));
    } catch (err) {
      next(err);
    }
  });

  // --- Discovery (#35) ----------------------------------------------------
  api.post('/discovery/suggest', requireHost, async (req, res, next) => {
    try {
      if (!jukebox.discovery) throw new DiscoveryError('Serviço de descoberta indisponível', 500);
      const body = req.body ?? {};
      const mode = body.mode;
      const playlistId = typeof body.playlistId === 'string' ? body.playlistId : undefined;
      const category = typeof body.category === 'string' ? body.category : undefined;
      const subgenre = typeof body.subgenre === 'string' ? body.subgenre : body.subgenre === null ? null : undefined;
      const limit = body.limit;
      if (body.playlistId !== undefined && typeof body.playlistId !== 'string') {
        throw new DiscoveryError('playlistId deve ser texto', 400);
      }
      if (body.category !== undefined && typeof body.category !== 'string') {
        throw new DiscoveryError('category deve ser texto', 400);
      }
      if (body.subgenre !== undefined && body.subgenre !== null && typeof body.subgenre !== 'string') {
        throw new DiscoveryError('subgenre deve ser texto ou null', 400);
      }
      res.json(
        await jukebox.discovery.suggest({
          mode,
          playlistId,
          category,
          subgenre,
          limit,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  api.post('/discovery/populate', requireHost, async (req, res, next) => {
    try {
      if (!jukebox.discovery) throw new DiscoveryError('Serviço de descoberta indisponível', 500);
      const body = req.body ?? {};
      if (body.playlistId !== undefined && typeof body.playlistId !== 'string') {
        throw new DiscoveryError('playlistId deve ser texto', 400);
      }
      res.json(
        await jukebox.discovery.populate({
          tracks: body.tracks,
          target: body.target,
          playlistId: typeof body.playlistId === 'string' ? body.playlistId : undefined,
          requesterId: str(body.clientId) || undefined,
          requesterName: str(body.name) || undefined,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  // --- Catalog (#10, #27) -------------------------------------------------
  const toResults = (list: Track[]) => list.map((t) => jukebox.trackToResult(t));

  api.get('/catalog/categories', (_req, res) => {
    res.json({ categories: tracks.listCategories() });
  });

  api.get('/catalog/categories/:name/tracks', (req, res) => {
    const name = str(req.params.name);
    const subgenre = str(req.query.subgenre);
    res.json({
      category: name,
      subcategories: tracks.subcategoriesForCategory(name),
      tracks: toResults(tracks.tracksByCategory(name, subgenre)),
    });
  });

  api.get('/catalog/albums', (req, res) => {
    res.json({ albums: tracks.listAlbums({ q: str(req.query.q), category: str(req.query.category) }) });
  });

  api.get('/catalog/albums/:name/tracks', (req, res) => {
    const name = str(req.params.name);
    const artist = str(req.query.artist);
    res.json({ album: name, artist: artist || null, tracks: toResults(tracks.albumTracks(name, artist)) });
  });

  api.get('/catalog/artists', (_req, res) => {
    res.json({ artists: tracks.listArtists() });
  });

  api.get('/catalog/artists/:name', (req, res) => {
    const artist = tracks.getArtist(str(req.params.name));
    if (!artist) return void res.status(404).json({ error: 'Artista não encontrado' });
    res.json({ ...artist, tracks: toResults(artist.tracks) });
  });

  // --- Internal Playlists (#28) -------------------------------------------
  api.get('/playlists', (req, res) => {
    if (!playlists) return void res.json({ playlists: [] });
    const trackId = str(req.query.trackId).trim() || undefined;
    res.json({ playlists: playlists.list(trackId) });
  });

  api.get('/playlists/:id', (req, res) => {
    if (!playlists) return void res.status(404).json({ error: 'Playlist não encontrada' });
    const detail = playlists.getDetail(str(req.params.id));
    if (!detail) return void res.status(404).json({ error: 'Playlist não encontrada' });
    res.json({
      ...detail.summary,
      tracks: detail.items.map((item) => ({
        ...jukebox.trackToResult(item.track),
        position: item.position,
        addedAt: item.addedAt,
      })),
    });
  });

  api.post('/playlists', requireHost, (req, res, next) => {
    try {
      if (!playlists) throw new PlaylistError('Serviço de playlists indisponível', 500);
      const { name, description } = req.body ?? {};
      res.status(201).json(playlists.create({ name, description }));
    } catch (err) {
      next(err);
    }
  });

  api.post('/playlists/import', async (req, res, next) => {
    try {
      const body = req.body ?? {};
      const outcome = await jukebox.importPlaylist({
        url: body.url ?? body.link ?? body.playlistUrl,
        requesterId: str(body.clientId),
        requesterName: str(body.name),
        enqueue: body.enqueue,
        priority: body.priority,
      });
      res.status(outcome.created ? 201 : 200).json(outcome);
    } catch (err) {
      next(err);
    }
  });

  api.patch('/playlists/:id', requireHost, (req, res, next) => {
    try {
      if (!playlists) throw new PlaylistError('Serviço de playlists indisponível', 500);
      const { name, description } = req.body ?? {};
      res.json(playlists.update(str(req.params.id), { name, description }));
    } catch (err) {
      next(err);
    }
  });

  api.delete('/playlists/:id', requireHost, (req, res, next) => {
    try {
      if (!playlists) throw new PlaylistError('Serviço de playlists indisponível', 500);
      const id = str(req.params.id).trim();
      if (!playlists.delete(id)) return void res.status(404).json({ error: 'Playlist não encontrada' });
      jukebox.clearAutoDjPlaylistIfMatches(id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  api.post('/playlists/:id/tracks', requireHost, (req, res, next) => {
    try {
      if (!playlists) throw new PlaylistError('Serviço de playlists indisponível', 500);
      const outcome = playlists.addTrack(str(req.params.id), req.body?.trackId);
      res.status(outcome.duplicate ? 200 : 201).json(outcome);
    } catch (err) {
      next(err);
    }
  });

  api.delete('/playlists/:id/tracks/:trackId', requireHost, (req, res, next) => {
    try {
      if (!playlists) throw new PlaylistError('Serviço de playlists indisponível', 500);
      playlists.removeTrack(str(req.params.id), str(req.params.trackId));
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  api.post('/playlists/:id/enqueue', (req, res, next) => {
    try {
      const body = req.body ?? {};
      const shuffle = body.shuffle;
      if (shuffle !== undefined && typeof shuffle !== 'boolean') {
        return void res.status(400).json({ error: 'shuffle deve ser booleano' });
      }
      const rawCount = body.count ?? body.limit;
      let count: number | undefined;
      if (rawCount !== undefined && rawCount !== null) {
        if (typeof rawCount !== 'number' || !Number.isInteger(rawCount) || rawCount < 1 || rawCount > 200) {
          return void res.status(400).json({ error: 'count deve ser um inteiro entre 1 e 200' });
        }
        count = rawCount;
      }
      const outcome = jukebox.enqueuePlaylist(str(req.params.id), {
        requesterId: str(body.clientId),
        requesterName: str(body.name),
        shuffle: Boolean(shuffle),
        count,
      });
      res.json(outcome);
    } catch (err) {
      next(err);
    }
  });

  api.post('/tracks/download', requireHost, async (req, res, next) => {
    try {
      const body = req.body ?? {};
      if (body.priority !== undefined && !isDownloadPriority(body.priority)) {
        return void res.status(400).json({ error: 'Prioridade de download inválida' });
      }
      if (body.url !== undefined && typeof body.url !== 'string') {
        return void res.status(400).json({ error: 'url deve ser texto' });
      }
      const outcome = await jukebox.downloadTrackToLibrary({
        result: body.result,
        url: body.url,
        priority: body.priority,
      });
      res.status(outcome.cached ? 200 : 201).json(outcome);
    } catch (err) {
      next(err);
    }
  });

  api.patch('/tracks/:id/links', requireHost, async (req, res, next) => {
    try {
      const body = req.body ?? {};
      if (body.updateSpotifyMetadata !== undefined && typeof body.updateSpotifyMetadata !== 'boolean') {
        return void res.status(400).json({ error: 'updateSpotifyMetadata deve ser booleano' });
      }
      const patch: { youtubeId?: string | null; spotifyUri?: string | null; updateSpotifyMetadata?: boolean } = {
        updateSpotifyMetadata: body.updateSpotifyMetadata,
      };
      if (Object.prototype.hasOwnProperty.call(body, 'youtubeId')) patch.youtubeId = body.youtubeId;
      if (Object.prototype.hasOwnProperty.call(body, 'spotifyUri')) patch.spotifyUri = body.spotifyUri;
      res.json(await jukebox.updateTrackLinks(str(req.params.id), patch));
    } catch (err) {
      next(err);
    }
  });

  api.patch('/tracks/:id/metadata', requireHost, (req, res) => {
    const track = tracks.get(str(req.params.id));
    if (!track) return void res.status(404).json({ error: 'Faixa não encontrada' });
    const parsed = parseMetadataPatch(req.body);
    if (!parsed.ok) return void res.status(400).json({ error: parsed.error });
    const isGenreEdited = 'genre' in parsed.patch || 'subgenre' in parsed.patch;
    const isExplicitEdited = 'explicit' in parsed.patch;
    tracks.update(track.id, {
      ...parsed.patch,
      ...(isGenreEdited ? { genreManual: true } : {}),
      ...(isExplicitEdited ? { explicitManual: true, explicitSource: 'manual' } : {}),
    });
    // Queue/now-playing views embed the track: push the new metadata to connected clients.
    queue.emit('change');
    res.json(tracks.get(track.id));
  });

  api.post('/tracks/:id/mark-explicit', requireHost, (req, res, next) => {
    try {
      const body = req.body ?? {};
      const explicit = body.explicit !== undefined ? body.explicit : true;
      if (typeof explicit !== 'boolean') {
        return void res.status(400).json({ error: 'explicit deve ser booleano' });
      }
      if (body.skipIfPlaying !== undefined && typeof body.skipIfPlaying !== 'boolean') {
        return void res.status(400).json({ error: 'skipIfPlaying deve ser booleano' });
      }
      if (body.removeFromQueue !== undefined && typeof body.removeFromQueue !== 'boolean') {
        return void res.status(400).json({ error: 'removeFromQueue deve ser booleano' });
      }
      const outcome = jukebox.markTrackExplicit(str(req.params.id), {
        explicit,
        skipIfPlaying: body.skipIfPlaying === true,
        removeFromQueue: body.removeFromQueue === true,
      });
      res.json(outcome);
    } catch (err) {
      next(err);
    }
  });

  api.post('/tracks/:id/detect-explicit', requireHost, async (req, res, next) => {
    try {
      const rawForce = req.body?.force;
      if (rawForce !== undefined && typeof rawForce !== 'boolean') {
        return void res.status(400).json({ error: 'force deve ser booleano' });
      }
      res.json(await jukebox.detectExplicitForTrack(str(req.params.id), { force: rawForce === true }));
    } catch (err) {
      next(err);
    }
  });

  api.post('/tracks/batch-delete', requireHost, (req, res) => {
    const rawIds = req.body?.trackIds;
    if (!Array.isArray(rawIds)) {
      return void res.status(400).json({ error: 'trackIds deve ser uma lista de IDs' });
    }
    const trackIds = rawIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    if (trackIds.length === 0) {
      return void res.status(400).json({ error: 'Informe ao menos uma faixa válida' });
    }
    if (trackIds.length > 2000) {
      return void res.status(400).json({ error: 'Limite de 2000 faixas por exclusão em lote' });
    }
    res.json(jukebox.deleteTracks(trackIds));
  });

  api.delete('/tracks/:id', requireHost, (req, res) => {
    const id = str(req.params.id).trim();
    if (!id || !tracks.get(id)) {
      return void res.status(404).json({ error: 'Faixa não encontrada' });
    }
    const result = jukebox.deleteTracks([id]);
    res.json({ deleted: result.deletedCount > 0, ...result });
  });

  api.get('/downloads', (_req, res) => {
    res.json({ downloads: jukebox.downloadQueue(), activeCount: downloads.activeCount });
  });

  api.post('/downloads/retry-failed', requireHost, (_req, res) => {
    res.json({ ok: true, ...jukebox.retryFailedDownloads() });
  });

  api.patch('/downloads/:trackId/priority', requireHost, (req, res, next) => {
    try {
      const body = req.body ?? {};
      if (body.retryFailed !== undefined && typeof body.retryFailed !== 'boolean') {
        return void res.status(400).json({ error: 'retryFailed deve ser booleano' });
      }
      res.json(jukebox.setTrackDownloadPriority(str(req.params.trackId), body.priority, body.retryFailed ?? true));
    } catch (err) {
      next(err);
    }
  });

  api.post('/playlists/:id/prioritize-downloads', requireHost, (req, res, next) => {
    try {
      const body = req.body ?? {};
      res.json(jukebox.prioritizePlaylistDownloads(str(req.params.id).trim(), body.priority, body.retryFailed));
    } catch (err) {
      next(err);
    }
  });

  api.post('/playlists/:id/review-covers', requireHost, async (req, res, next) => {
    try {
      const rawForce = req.body?.force;
      if (rawForce !== undefined && typeof rawForce !== 'boolean') {
        return void res.status(400).json({ error: 'force deve ser booleano' });
      }
      res.json(
        await jukebox.reviewPlaylistCovers(
          str(req.params.id).trim(),
          rawForce !== undefined ? { force: rawForce } : undefined,
        ),
      );
    } catch (err) {
      next(err);
    }
  });

  api.post('/queue', async (req, res, next) => {
    try {
      const { result, clientId, name, playNext, force } = req.body ?? {};
      if (playNext !== undefined && typeof playNext !== 'boolean') {
        return void res.status(400).json({ error: 'playNext deve ser booleano' });
      }
      if (force !== undefined && typeof force !== 'boolean') {
        return void res.status(400).json({ error: 'force deve ser booleano' });
      }
      if ((playNext === true || force === true) && !isHost(req)) {
        return void res.status(403).json({ error: 'PIN do host inválido' });
      }
      // #94: refuse tracks the active output would skip, unless the Host confirms (force).
      if (force !== true && (await jukebox.playableOnOutput(result)) === false) {
        return void res.status(409).json({
          error: 'Esta música não está disponível no Spotify e seria pulada.',
          code: 'unavailable_on_output',
          playable: false,
        });
      }
      const outcome = jukebox.enqueue({
        result,
        requesterId: str(clientId),
        requesterName: str(name),
        playNext: playNext === true,
        bypassGuestLimits: isHost(req),
        force: force === true,
      });
      if (playNext === true && jukebox.playbackOutput.type === 'local') {
        jukebox.wakeFromStandby('play_next');
      }
      jukebox.debugLogger?.recordFeature(isHost(req) ? 'enqueue_host' : 'enqueue_guest', {
        source: result?.source ?? outcome.item?.track?.source ?? 'unknown',
        duplicate: outcome.duplicate,
        playNext: playNext === true,
      });
      res.status(outcome.duplicate ? 200 : 201).json(outcome);
    } catch (err) {
      next(err);
    }
  });

  api.post('/queue/clear-explicit', requireHost, (req, res) => {
    const rawSkip = req.body?.skipCurrent;
    if (rawSkip !== undefined && typeof rawSkip !== 'boolean') {
      return void res.status(400).json({ error: 'skipCurrent deve ser booleano' });
    }
    res.json(jukebox.clearExplicitFromQueue({ skipCurrent: rawSkip === true }));
  });

  api.put('/queue/reorder', requireHost, (req, res, next) => {
    try {
      const body = req.body ?? {};
      if (Array.isArray(body.orderedIds)) {
        const orderedIds = body.orderedIds;
        if (orderedIds.some((id: unknown) => typeof id !== 'number' || !Number.isInteger(id) || id < 1)) {
          throw new QueueError('orderedIds deve conter apenas IDs inteiros positivos', 400);
        }
        queue.reorderByIds(orderedIds as number[]);
        return void res.json(queue.state());
      }
      const rawId = body.id ?? body.queueId;
      const rawToIndex = body.toIndex;
      if (
        typeof rawId === 'number' &&
        Number.isInteger(rawId) &&
        rawId >= 1 &&
        typeof rawToIndex === 'number' &&
        Number.isInteger(rawToIndex) &&
        rawToIndex >= 0
      ) {
        queue.moveItem(rawId, rawToIndex);
        return void res.json(queue.state());
      }
      throw new QueueError('Informe orderedIds ou { id, toIndex }', 400);
    } catch (err) {
      next(err);
    }
  });

  api.post('/queue/:id/play-next', requireHost, (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1) throw new QueueError('ID inválido', 400);
      const item = queue.playNext(id);
      if (jukebox.playbackOutput.type === 'local') {
        jukebox.wakeFromStandby('play_next');
      }
      res.json({ item, ...queue.state() });
    } catch (err) {
      next(err);
    }
  });

  api.post('/queue/:id/vote', (req, res, next) => {
    try {
      const clientId = str(req.body?.clientId);
      if (!clientId) throw new QueueError('clientId obrigatório');
      res.json({ voted: queue.vote(Number(req.params.id), clientId) });
    } catch (err) {
      next(err);
    }
  });

  api.post('/queue/retry-failed', requireHost, (_req, res) => {
    res.json(jukebox.retryFailedQueue());
  });

  api.delete('/queue/failed', requireHost, (_req, res) => {
    res.json({ removed: queue.clearFailed() });
  });

  api.delete('/queue', requireHost, (_req, res) => {
    jukebox.debugLogger?.recordFeature('clear_queue');
    res.json(queue.clearQueue());
  });

  api.post('/queue/restore', requireHost, (req, res, next) => {
    try {
      const undoToken = str(req.body?.undoToken).trim();
      if (!undoToken) throw new QueueError('undoToken obrigatório', 400);
      jukebox.debugLogger?.recordFeature('restore_queue');
      res.json(queue.restoreClearedQueue(undoToken));
    } catch (err) {
      next(err);
    }
  });

  api.delete('/queue/:id', (req, res, next) => {
    try {
      queue.remove(Number(req.params.id), str(req.body?.clientId) || str(req.query.clientId), isHost(req));
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  api.get('/history', (req, res) => {
    const rawLimit = str(req.query.limit).trim();
    const parsed = rawLimit === '' ? 30 : Number(rawLimit);
    const limit = Number.isFinite(parsed) ? Math.min(100, Math.max(1, Math.trunc(parsed))) : 30;
    const requesterId = str(req.query.clientId).trim() || undefined;
    res.json({ history: queue.history(limit, requesterId) });
  });

  api.post('/player/skip', requireHost, (_req, res) => {
    if (jukebox.playbackOutput.type === 'spotify_follow') {
      return void res.status(409).json({
        error: 'Modo Acompanhar Spotify ativo (somente leitura). Controle a reprodução pelo app do Spotify.',
      });
    }
    queue.skip();
    res.json(queue.state());
  });

  api.post('/player/ended', (req, res) => {
    queue.ended(Number(req.body?.queueId));
    res.json(queue.state());
  });

  api.get('/tracks/:id', (req, res) => {
    const track = tracks.get(req.params.id);
    if (!track) return void res.status(404).json({ error: 'Faixa não encontrada' });
    res.json(track);
  });

  api.post('/tracks/:id/retry', (req, res, next) => {
    try {
      res.json(jukebox.retryTrack(req.params.id));
    } catch (err) {
      next(err);
    }
  });

  const stream = (req: Request<{ id: string }>, res: Response) => {
    const track = tracks.get(req.params.id);
    if (!track) return void res.status(404).json({ error: 'Faixa não encontrada' });
    if (track.status !== 'ready' || !track.filePath) {
      return void res.status(409).json({ error: 'Faixa ainda não está pronta', status: track.status });
    }
    streamFile(req, res, track.filePath);
  };
  api.get('/tracks/:id/stream', stream);
  api.head('/tracks/:id/stream', stream);

  const streamVideo = (req: Request<{ id: string }>, res: Response) => {
    const track = tracks.get(req.params.id);
    if (!track) return void res.status(404).json({ error: 'Faixa não encontrada' });
    if (track.videoPath && fs.existsSync(track.videoPath)) {
      const ext = path.extname(track.videoPath).toLowerCase();
      const contentType = ext === '.webm' ? 'video/webm' : 'video/mp4';
      return void streamFile(req, res, track.videoPath, contentType);
    }
    if (track.status !== 'ready') {
      return void res.status(409).json({ error: 'Faixa ainda não está pronta', status: track.status });
    }
    return void res.status(404).json({ error: 'Vídeo não disponível para esta faixa' });
  };
  api.get('/tracks/:id/video', streamVideo);
  api.head('/tracks/:id/video', streamVideo);

  api.get('/tracks/:id/lyrics', async (req, res, next) => {
    try {
      const track = tracks.get(req.params.id);
      if (!track) return void res.status(404).json({ error: 'Faixa não encontrada' });
      res.json(await lyrics.getForTrack(track));
    } catch (err) {
      next(err);
    }
  });

  api.patch('/tracks/:id/lyrics/offset', requireHost, async (req, res, next) => {
    try {
      const track = tracks.get(str(req.params.id));
      if (!track) return void res.status(404).json({ error: 'Faixa não encontrada' });
      res.json(await lyrics.updateOffset(track, req.body?.offsetMs));
    } catch (err) {
      next(err);
    }
  });

  api.delete('/tracks/:id/lyrics', requireHost, (req, res) => {
    const track = tracks.get(str(req.params.id));
    if (!track) return void res.status(404).json({ error: 'Faixa não encontrada' });
    lyrics.clear(track.id);
    res.status(204).end();
  });

  // --- Spotify ------------------------------------------------------------
  api.get('/spotify/status', (_req, res) => {
    res.json(spotify.status());
  });

  api.get('/spotify/auth', requireHostOrQueryPin(hostAuth), (_req, res, next) => {
    try {
      res.redirect(spotify.getAuthUrl());
    } catch (err) {
      next(err);
    }
  });

  api.get('/spotify/callback', async (req, res) => {
    const target = (ok: boolean, message?: string) =>
      `/?spotify=${ok ? 'connected' : 'error'}${message ? `&message=${encodeURIComponent(message)}` : ''}`;
    if (req.query.error) return void res.redirect(target(false, str(req.query.error)));
    try {
      await spotify.handleCallback(str(req.query.code), str(req.query.state));
      await spotify.ensurePlaylist();
      res.redirect(target(true));
    } catch (err) {
      res.redirect(target(false, err instanceof Error ? err.message : 'erro'));
    }
  });

  api.post('/spotify/playlist', requireSpotify, requireHost, async (req, res, next) => {
    try {
      const raw = str(req.body?.playlist).trim();
      if (raw) {
        const id = raw.match(/playlist[/:]([A-Za-z0-9]+)/)?.[1] ?? raw;
        if (!SPOTIFY_ID_RE.test(id)) return void res.status(400).json({ error: 'Link ou ID de playlist do Spotify inválido' });
        await spotify.linkPlaylist(id);
      } else {
        await spotify.ensurePlaylist();
      }
      res.json(spotify.status());
    } catch (err) {
      next(err);
    }
  });

  api.post('/spotify/sync', requireSpotify, requireHost, async (_req, res, next) => {
    try {
      const { nowPlaying, queue: items } = queue.state();
      const entries = [...(nowPlaying ? [nowPlaying.item] : []), ...items];
      for (const entry of entries) await jukebox.syncToSpotify(entry.track);
      res.json({ synced: entries.length, ...spotify.status() });
    } catch (err) {
      next(err);
    }
  });

  api.post('/spotify/import', requireSpotify, requireHost, async (_req, res, next) => {
    try {
      res.json({ imported: await jukebox.importFromSpotify() });
    } catch (err) {
      next(err);
    }
  });

  api.post('/spotify/disconnect', requireHost, (_req, res) => {
    jukebox.disconnectSpotify();
    res.json(spotify.status());
  });

  api.get('/spotify/devices', requireSpotify, requireHost, async (req, res, next) => {
    try {
      const forceRefresh = req.query.force === '1' || req.query.force === 'true' || req.query.refresh === '1';
      res.json(await jukebox.getSpotifyDevices(forceRefresh));
    } catch (err) {
      next(err);
    }
  });

  api.post('/spotify/device', requireHost, async (req, res, next) => {
    try {
      const raw = req.body?.deviceId;
      if (raw !== null && (typeof raw !== 'string' || !raw.trim() || raw.length > 128)) {
        return void res.status(400).json({ error: 'deviceId deve ser uma string não vazia ou null' });
      }
      const deviceId = raw === null ? null : raw.trim();
      if (deviceId !== null && !spotify.configured) {
        return void res.status(503).json({ error: 'Spotify não configurado (defina SPOTIFY_CLIENT_ID e SPOTIFY_CLIENT_SECRET)' });
      }
      const playbackOutput = await jukebox.setPlaybackOutput(deviceId);
      jukebox.debugLogger?.recordFeature('spotify_connect_device', { active: deviceId !== null });
      res.json({ playbackOutput });
    } catch (err) {
      next(err);
    }
  });

  api.post('/spotify/follow', requireSpotify, requireHost, async (_req, res, next) => {
    try {
      const playbackOutput = await jukebox.setSpotifyFollowMode();
      jukebox.debugLogger?.recordFeature('spotify_follow_mode');
      res.json({ playbackOutput, spotifyFollow: jukebox.spotifyFollowState });
    } catch (err) {
      next(err);
    }
  });

  api.post('/spotify/player/pause', requireSpotify, requireHost, async (_req, res, next) => {
    try {
      await jukebox.pauseSpotifyPlayback();
      res.json({ ok: true, paused: true });
    } catch (err) {
      next(err);
    }
  });

  api.post('/spotify/player/resume', requireSpotify, requireHost, async (_req, res, next) => {
    try {
      await jukebox.resumeSpotifyPlayback();
      res.json({ ok: true, paused: false });
    } catch (err) {
      next(err);
    }
  });

  api.post('/spotify/player/volume', requireSpotify, requireHost, async (req, res, next) => {
    try {
      const volume = req.body?.volume;
      if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 100) {
        return void res.status(400).json({ error: 'volume deve ser um número entre 0 e 100' });
      }
      const applied = await jukebox.setSpotifyVolume(volume);
      res.json({ ok: true, volume: applied });
    } catch (err) {
      next(err);
    }
  });

  // --- Debug & Telemetry (#193) -------------------------------------------
  api.post('/debug/client-events', (req, res) => {
    const logger = jukebox.debugLogger;
    if (!logger?.isEnabled()) {
      return void res.status(204).end();
    }
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    if (!allowClientDebugBatch(ip)) {
      return void res.status(429).json({ error: 'Limite de eventos de debug atingido' });
    }
    const rawEvents = Array.isArray(req.body?.events) ? req.body.events : [];
    const batch = rawEvents.slice(0, 20);
    let recorded = 0;
    for (const item of batch) {
      if (!item || typeof item !== 'object') continue;
      const ev = item as Record<string, unknown>;
      const kind = ev.kind === 'feature' ? 'feature' : 'client_error';
      const eventName = typeof ev.event === 'string' && ev.event.trim() ? ev.event.trim().slice(0, 80) : 'client_event';
      const page = ev.page === 'kiosk' || ev.page === 'remote' ? ev.page : 'unknown';
      const level = ev.level === 'info' || ev.level === 'warn' || ev.level === 'error'
        ? ev.level
        : kind === 'feature'
          ? 'info'
          : 'error';
      const data: Record<string, unknown> = {
        page,
        ...(ev.data && typeof ev.data === 'object' && !Array.isArray(ev.data)
          ? (ev.data as Record<string, unknown>)
          : {}),
      };
      logger.record(kind, eventName, level, data);
      recorded += 1;
    }
    res.status(202).json({ ok: true, recorded });
  });

  api.get('/debug/summary', requireHost, (_req, res) => {
    if (!jukebox.debugLogger) {
      return void res.status(503).json({ error: 'Logger de debug não inicializado' });
    }
    res.json(jukebox.debugLogger.getSummary(jukebox.collectHealthSnapshot()));
  });

  api.get('/debug/export', requireHost, (req, res) => {
    if (!jukebox.debugLogger) {
      return void res.status(503).json({ error: 'Logger de debug não inicializado' });
    }
    const format = req.query.format === 'json' ? 'json' : 'jsonl';
    const dateStamp = new Date().toISOString().slice(0, 10);
    const content = jukebox.debugLogger.exportLogs(format, jukebox.collectHealthSnapshot());
    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="jkbox-debug-${dateStamp}.json"`);
    } else {
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="jkbox-debug-${dateStamp}.jsonl"`);
    }
    res.send(content);
  });

  api.post('/debug/clear', requireHost, (_req, res) => {
    if (!jukebox.debugLogger) {
      return void res.status(503).json({ error: 'Logger de debug não inicializado' });
    }
    const result = jukebox.debugLogger.clear();
    res.json({ ok: true, ...result });
  });

  api.use((_req, res) => {
    res.status(404).json({ error: 'Rota não encontrada' });
  });

  app.use('/api', api);

  // --- Frontend (SPA) -----------------------------------------------------
  const indexHtml = path.join(config.webDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    app.use(
      express.static(config.webDir, {
        index: false,
        maxAge: '1h',
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (base === 'sw.js') {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Service-Worker-Allowed', '/');
          } else if (base === 'manifest.webmanifest') {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get(/^(?!\/api\/|\/ws).*/, (_req, res) => res.sendFile('index.html', { root: config.webDir }));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SpotifyError) {
      return void res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
    if (err instanceof QueueError) {
      return void res.status(err.status).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.details ?? {}),
      });
    }
    if (
      err instanceof LyricsError ||
      err instanceof PlaylistError ||
      err instanceof DiscoveryError ||
      err instanceof SystemUpdateError
    ) {
      return void res.status(err.status).json({ error: err.message });
    }
    if ((err as { type?: string } | null)?.type === 'entity.too.large') {
      return void res.status(413).json({ error: 'Arquivo grande demais' });
    }
    console.error(err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Erro interno' });
  });

  return app;
}

/** Browser redirects can't send headers, so the OAuth start accepts the PIN as a query param. */
function requireHostOrQueryPin(hostAuth: HostAuth) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (hostAuth.verify(req.get('x-host-pin')) || hostAuth.verify(req.query.pin)) return next();
    res.status(403).json({ error: 'PIN do host inválido' });
  };
}

/** Direct loopback connection (no reverse proxy in between): the Kiosk on the jukebox machine itself. */
function isLoopbackRequest(req: Request): boolean {
  if (req.get('x-forwarded-for')) return false;
  const address = req.socket.remoteAddress;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}
