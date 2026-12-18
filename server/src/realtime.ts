import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { KioskControl } from './lib/kioskControl.js';
import type { GuestLimitsConfig } from './lib/guestLimits.js';
import type { KioskSettings } from './lib/kioskSettings.js';
import { type EffectivePublicUrlResult, resolveEffectivePublicUrl } from './lib/networkUrl.js';
import type { HostAuth } from './services/hostAuth.js';
import type { Jukebox } from './services/jukebox.js';
import type { YoutubeLoginStateEvent } from './services/mediaHealth.js';
import type { MdnsService, MdnsStatus } from './services/mdns.js';
import {
  ALLOWED_REMOTE_KEYS,
  type AllowedRemoteKey,
  type YoutubeRemoteLoginFrame,
  type YoutubeRemoteLoginStatus,
} from './services/youtubeRemoteLogin.js';
import {
  type AutoDjConfig,
  type ExplicitFilterConfig,
  type PlaybackOutput,
  REACTION_EMOJIS,
  type ReactionEmoji,
  type SmartShuffleState,
  type SpotifyFollowState,
  type Track,
} from './types.js';

export const KIOSK_COMMANDS = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'SELECT', 'PLAY', 'BACK', 'MENU', 'SKIP'] as const;
export type KioskCommand = (typeof KIOSK_COMMANDS)[number];
export type KioskInputPhase = 'press' | 'down' | 'up';

const ALLOWED_REACTION_EMOJIS = new Set<string>(REACTION_EMOJIS);
const ALLOWED_KIOSK_COMMANDS = new Set<string>(KIOSK_COMMANDS);
const ALLOWED_INPUT_PHASES = new Set<string>(['press', 'down', 'up']);
const DEFAULT_REACTION_MAX_COUNT = 5;
const DEFAULT_REACTION_WINDOW_MS = 5_000;
const MAX_CLIENT_BUCKETS = 1000;

export interface ReactionRateLimitOptions {
  maxCount?: number;
  windowMs?: number;
  now?: () => number;
}

export interface RealtimeOptions {
  reactionRateLimit?: ReactionRateLimitOptions;
  mdns?: MdnsService;
  hostAuth?: HostAuth;
  port?: number;
  publicUrl?: string;
  getLanIps?: () => string[];
  networkPollIntervalMs?: number;
}

export type ServerMessage =
  | {
      type: 'state';
      state: ReturnType<Jukebox['queue']['state']>;
      playbackOutput: PlaybackOutput;
      spotifyFollow: SpotifyFollowState;
      autoDj: AutoDjConfig;
      autoDjNext: Track | null;
      smartShuffle: SmartShuffleState;
      kioskSettings: KioskSettings;
      guestLimits: GuestLimitsConfig;
      explicitFilter: ExplicitFilterConfig;
      standby: boolean;
    }
  | { type: 'standby'; standby: boolean }
  | { type: 'spotify_follow'; spotifyFollow: SpotifyFollowState }
  | { type: 'spotify_follow_progress'; positionSec: number; paused: boolean }
  | { type: 'smart_shuffle'; smartShuffle: SmartShuffleState }
  | { type: 'kiosk_settings'; kioskSettings: KioskSettings }
  | { type: 'guest_limits'; guestLimits: GuestLimitsConfig }
  | { type: 'explicit_filter'; explicitFilter: ExplicitFilterConfig }
  | { type: 'progress'; positionSec: number; paused: boolean }
  | { type: 'download'; trackId: string; status: string; progress: number; error: string | null }
  | { type: 'download_queue'; activeCount: number }
  | { type: 'lyrics_offset'; trackId: string; offsetMs: number }
  | { type: 'reaction'; emoji: ReactionEmoji; senderName?: string }
  | { type: 'notice'; message: string; error?: boolean; targetClientId?: string }
  | { type: 'input'; command: KioskCommand; phase: KioskInputPhase; source?: string }
  | { type: 'mdns'; mdns: MdnsStatus }
  | { type: 'network'; network: EffectivePublicUrlResult }
  | { type: 'kiosk_control'; control: KioskControl }
  | { type: 'youtube_login'; youtubeLogin: YoutubeLoginStateEvent }
  | { type: 'library_updated'; deletedTrackIds: string[] }
  | { type: 'debug_mode'; debugMode: boolean };

export type ClientMessage =
  | { type: 'progress'; queueId: number; positionSec: number; paused: boolean }
  | { type: 'reaction'; emoji: ReactionEmoji; senderName?: string; clientId?: string }
  | { type: 'input'; command: KioskCommand; phase?: KioskInputPhase; source?: string };

function isLoopbackRemote(address: string | undefined): boolean {
  if (!address) return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function isLocalInputConnection(req: IncomingMessage | undefined): boolean {
  if (!req) return false;
  if (req.headers['x-forwarded-for']) return false;
  return isLoopbackRemote(req.socket.remoteAddress);
}

function sanitizeInputSource(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 32);
  return clean || undefined;
}

function sanitizeSenderName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 40);
  return clean || undefined;
}

function createReactionLimiter(options: ReactionRateLimitOptions = {}) {
  const maxCount = Math.max(1, options.maxCount ?? DEFAULT_REACTION_MAX_COUNT);
  const windowMs = Math.max(1, options.windowMs ?? DEFAULT_REACTION_WINDOW_MS);
  const nowFn = options.now ?? Date.now;
  const socketBuckets = new WeakMap<WebSocket, number[]>();
  const clientBuckets = new Map<string, number[]>();

  const prune = (timestamps: number[] | undefined, cutoff: number): number[] =>
    timestamps ? timestamps.filter((ts) => ts > cutoff) : [];

  const cleanupClientBuckets = (cutoff: number) => {
    if (clientBuckets.size <= MAX_CLIENT_BUCKETS) return;
    for (const [id, timestamps] of clientBuckets) {
      const fresh = prune(timestamps, cutoff);
      if (fresh.length === 0) clientBuckets.delete(id);
      else clientBuckets.set(id, fresh);
    }
  };

  return (socket: WebSocket, clientId: string): boolean => {
    const now = nowFn();
    const cutoff = now - windowMs;
    const sockHits = prune(socketBuckets.get(socket), cutoff);
    if (sockHits.length >= maxCount) {
      socketBuckets.set(socket, sockHits);
      return false;
    }

    let clientHits: number[] | null = null;
    if (clientId) {
      clientHits = prune(clientBuckets.get(clientId), cutoff);
      if (clientHits.length >= maxCount) {
        clientBuckets.set(clientId, clientHits);
        return false;
      }
    }

    sockHits.push(now);
    socketBuckets.set(socket, sockHits);
    if (clientId && clientHits) {
      clientHits.push(now);
      clientBuckets.set(clientId, clientHits);
      cleanupClientBuckets(cutoff);
    }
    return true;
  };
}

/** Pushes queue/player/download/reaction updates to every connected screen and phone. */
export function attachRealtime(server: Server, jukebox: Jukebox, options: RealtimeOptions = {}): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });
  const youtubeLoginWss = new WebSocketServer({ noServer: true });
  const { queue, downloads, lyrics } = jukebox;
  const allowReaction = createReactionLimiter(options.reactionRateLimit);

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let pathname = '';
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname === '/ws') {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    } else if (pathname === '/ws/youtube-login') {
      youtubeLoginWss.handleUpgrade(req, socket, head, (ws) => youtubeLoginWss.emit('connection', ws, req));
    } else {
      socket.destroy();
    }
  };
  server.on('upgrade', onUpgrade);

  const broadcast = (message: ServerMessage) => {
    const data = JSON.stringify(message);
    for (const client of wss.clients) if (client.readyState === WebSocket.OPEN) client.send(data);
  };

  // Coalesce bursts of changes (enqueue + advance + vote...) into one state push.
  let pending: NodeJS.Immediate | null = null;
  const pushState = () => {
    if (pending) return;
    pending = setImmediate(() => {
      pending = null;
      broadcast({
        type: 'state',
        state: queue.state(),
        playbackOutput: jukebox.playbackOutput,
        spotifyFollow: jukebox.spotifyFollowState,
        autoDj: jukebox.autoDjConfig,
        autoDjNext: jukebox.autoDjNextTrack,
        smartShuffle: jukebox.smartShuffleState,
        kioskSettings: jukebox.kioskSettings,
        guestLimits: jukebox.guestLimits,
        explicitFilter: jukebox.explicitFilter,
        standby: jukebox.standby,
      });
    });
  };

  queue.on('change', pushState);
  jukebox.on('output', pushState);
  const onSpotifyFollow = (spotifyFollow: SpotifyFollowState) =>
    broadcast({ type: 'spotify_follow', spotifyFollow });
  const onSpotifyFollowProgress = (positionSec: number, paused: boolean) =>
    broadcast({ type: 'spotify_follow_progress', positionSec, paused });
  jukebox.on('follow', onSpotifyFollow);
  jukebox.on('follow_progress', onSpotifyFollowProgress);
  jukebox.on('notice', (message, error, targetClientId) =>
    broadcast({ type: 'notice', message, error, ...(targetClientId ? { targetClientId } : {}) }),
  );
  const onKioskControl = (control: KioskControl) => broadcast({ type: 'kiosk_control', control });
  jukebox.on('kiosk_control', onKioskControl);
  const onKioskSettings = (kioskSettings: KioskSettings) => broadcast({ type: 'kiosk_settings', kioskSettings });
  jukebox.on('kiosk_settings', onKioskSettings);
  const onGuestLimits = (guestLimits: GuestLimitsConfig) => broadcast({ type: 'guest_limits', guestLimits });
  jukebox.on('guest_limits', onGuestLimits);
  const onExplicitFilter = (explicitFilter: ExplicitFilterConfig) =>
    broadcast({ type: 'explicit_filter', explicitFilter });
  jukebox.on('explicit_filter', onExplicitFilter);
  const onSmartShuffle = (smartShuffle: SmartShuffleState) =>
    broadcast({ type: 'smart_shuffle', smartShuffle });
  jukebox.on('smart_shuffle', onSmartShuffle);
  const onLibraryDeleted = (deletedTrackIds: string[]) =>
    broadcast({ type: 'library_updated', deletedTrackIds });
  jukebox.on('library_deleted', onLibraryDeleted);
  const onStandby = (standby: boolean) => broadcast({ type: 'standby', standby });
  jukebox.on('standby', onStandby);
  const onDebugMode = (debugMode: boolean) => broadcast({ type: 'debug_mode', debugMode });
  jukebox.on('debug_mode', onDebugMode);
  queue.on('progress', (positionSec, paused) => broadcast({ type: 'progress', positionSec, paused }));
  const onDownload = (track: { id: string; status: string; progress: number; error: string | null }) =>
    broadcast({ type: 'download', trackId: track.id, status: track.status, progress: track.progress, error: track.error });
  const onTrackUpdated = (track: { id: string; status: string; progress: number; error: string | null }) => {
    onDownload(track);
    pushState();
  };
  downloads.on('progress', onDownload);
  downloads.on('ready', onTrackUpdated);
  downloads.on('video', onTrackUpdated);
  downloads.on('failed', onTrackUpdated);
  // Download queue order/priority changed: clients refetch GET /api/downloads (bursty on big imports).
  let downloadQueueTimer: ReturnType<typeof setTimeout> | null = null;
  downloads.on('queue', () => {
    if (downloadQueueTimer) return;
    downloadQueueTimer = setTimeout(() => {
      downloadQueueTimer = null;
      broadcast({ type: 'download_queue', activeCount: downloads.activeCount });
    }, 250);
    downloadQueueTimer.unref?.();
  });
  lyrics.on('offset', (trackId, offsetMs) => broadcast({ type: 'lyrics_offset', trackId, offsetMs }));
  const onMdnsChange = (mdns: MdnsStatus) => broadcast({ type: 'mdns', mdns });
  const onNetworkChange = (network: EffectivePublicUrlResult) => broadcast({ type: 'network', network });
  const onYoutubeLoginState = (youtubeLogin: YoutubeLoginStateEvent) =>
    broadcast({ type: 'youtube_login', youtubeLogin });
  options.mdns?.on('change', onMdnsChange);
  options.mdns?.on('network', onNetworkChange);
  jukebox.mediaHealth?.on('login_state', onYoutubeLoginState);

  const hasCustomNetworkProbe =
    !options.mdns && (options.getLanIps !== undefined || options.port !== undefined || options.publicUrl !== undefined);
  const readCurrentNetwork = (): EffectivePublicUrlResult | null => {
    if (options.mdns) return options.mdns.networkStatus();
    if (!hasCustomNetworkProbe) return null;
    return resolveEffectivePublicUrl({
      publicUrl: options.publicUrl ?? '',
      port: options.port ?? 3000,
      lanIps: options.getLanIps ? options.getLanIps() : undefined,
    });
  };

  let lastCustomNetworkKey: string | null = null;
  let customNetworkTimer: ReturnType<typeof setInterval> | null = null;
  if (hasCustomNetworkProbe) {
    const initialNet = readCurrentNetwork();
    lastCustomNetworkKey = initialNet ? JSON.stringify(initialNet) : null;
    const pollMs = options.networkPollIntervalMs ?? 0;
    if (pollMs > 0) {
      customNetworkTimer = setInterval(() => {
        const nextNet = readCurrentNetwork();
        if (!nextNet) return;
        const nextKey = JSON.stringify(nextNet);
        if (nextKey !== lastCustomNetworkKey) {
          lastCustomNetworkKey = nextKey;
          broadcast({ type: 'network', network: nextNet });
        }
      }, pollMs);
      customNetworkTimer.unref();
    }
  }

  wss.on('connection', (socket, req) => {
    const localInputAllowed = isLocalInputConnection(req);
    socket.send(
      JSON.stringify({
        type: 'state',
        state: queue.state(),
        playbackOutput: jukebox.playbackOutput,
        spotifyFollow: jukebox.spotifyFollowState,
        autoDj: jukebox.autoDjConfig,
        autoDjNext: jukebox.autoDjNextTrack,
        smartShuffle: jukebox.smartShuffleState,
        kioskSettings: jukebox.kioskSettings,
        guestLimits: jukebox.guestLimits,
        explicitFilter: jukebox.explicitFilter,
        standby: jukebox.standby,
      } satisfies ServerMessage),
    );
    socket.send(
      JSON.stringify({
        type: 'smart_shuffle',
        smartShuffle: jukebox.smartShuffleState,
      } satisfies ServerMessage),
    );
    socket.send(
      JSON.stringify({
        type: 'debug_mode',
        debugMode: jukebox.debugMode,
      } satisfies ServerMessage),
    );
    if (options.mdns) {
      socket.send(JSON.stringify({ type: 'mdns', mdns: options.mdns.status() } satisfies ServerMessage));
    }
    const currentNet = readCurrentNetwork();
    if (currentNet) {
      socket.send(JSON.stringify({ type: 'network', network: currentNet } satisfies ServerMessage));
    }
    if (jukebox.mediaHealth) {
      socket.send(
        JSON.stringify({
          type: 'youtube_login',
          youtubeLogin: jukebox.mediaHealth.getLoginState(),
        } satisfies ServerMessage),
      );
    }
    socket.on('message', (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(raw)) as ClientMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'progress' && queue.state().nowPlaying?.item.id === msg.queueId) {
        queue.reportProgress(Number(msg.positionSec) || 0, !!msg.paused);
      } else if (msg.type === 'reaction') {
        if (typeof msg.emoji !== 'string' || !ALLOWED_REACTION_EMOJIS.has(msg.emoji)) return;
        const clientId = typeof msg.clientId === 'string' ? msg.clientId.trim().slice(0, 128) : '';
        if (!allowReaction(socket, clientId)) return;
        const senderName = sanitizeSenderName(msg.senderName);
        broadcast({
          type: 'reaction',
          emoji: msg.emoji as ReactionEmoji,
          ...(senderName ? { senderName } : {}),
        });
      } else if (msg.type === 'input') {
        if (!localInputAllowed) return;
        const command = typeof msg.command === 'string' ? msg.command.trim().toUpperCase() : '';
        if (!ALLOWED_KIOSK_COMMANDS.has(command)) return;
        const phase = msg.phase === undefined ? 'press' : String(msg.phase).trim().toLowerCase();
        if (!ALLOWED_INPUT_PHASES.has(phase)) return;
        const source = sanitizeInputSource(msg.source);
        jukebox.wakeFromStandby('kiosk_input');
        broadcast({
          type: 'input',
          command: command as KioskCommand,
          phase: phase as KioskInputPhase,
          ...(source ? { source } : {}),
        });
      }
    });
  });

  // Keep-alive so idle proxies don't drop connections.
  const alive = new WeakMap<WebSocket, boolean>();
  wss.on('connection', (socket) => {
    alive.set(socket, true);
    socket.on('pong', () => alive.set(socket, true));
  });
  const interval = setInterval(() => {
    for (const socket of wss.clients) {
      if (!alive.get(socket)) {
        socket.terminate();
        continue;
      }
      alive.set(socket, false);
      socket.ping();
    }
  }, 30_000);
  interval.unref();
  // Authenticated interactive YouTube login stream (`/ws/youtube-login`) (#125).
  youtubeLoginWss.on('connection', (socket) => {
    let authed = !options.hostAuth?.enabled;
    const remoteLogin = jukebox.youtubeRemoteLogin;

    const safeSend = (payload: unknown) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(payload));
      }
    };

    const onStatus = (status: YoutubeRemoteLoginStatus) => safeSend({ type: 'status', status });
    const onFrame = (frame: YoutubeRemoteLoginFrame) => safeSend({ type: 'frame', frame });
    const onCompleted = (mediaStatus: unknown) => safeSend({ type: 'completed', mediaStatus });

    let subscribed = false;
    const subscribe = () => {
      if (subscribed || !remoteLogin) return;
      subscribed = true;
      remoteLogin.on('status', onStatus);
      remoteLogin.on('frame', onFrame);
      remoteLogin.on('completed', onCompleted);
      safeSend({ type: 'status', status: remoteLogin.status });
      if (remoteLogin.latestFrame) safeSend({ type: 'frame', frame: remoteLogin.latestFrame });
    };

    const unsubscribe = () => {
      if (!subscribed || !remoteLogin) return;
      subscribed = false;
      remoteLogin.off('status', onStatus);
      remoteLogin.off('frame', onFrame);
      remoteLogin.off('completed', onCompleted);
    };

    if (authed) {
      safeSend({ type: 'auth_ok' });
      subscribe();
    }

    socket.on('close', unsubscribe);
    socket.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'auth') {
        const pin = typeof msg.pin === 'string' ? msg.pin.trim() : '';
        if (options.hostAuth && !options.hostAuth.verify(pin)) {
          safeSend({ type: 'error', code: 'forbidden', message: 'PIN do host inválido' });
          socket.close(4403, 'Forbidden');
          return;
        }
        authed = true;
        safeSend({ type: 'auth_ok' });
        subscribe();
        return;
      }

      if (!authed) {
        safeSend({ type: 'error', code: 'forbidden', message: 'Autentique com o PIN do host primeiro' });
        socket.close(4403, 'Forbidden');
        return;
      }

      if (!remoteLogin) {
        safeSend({ type: 'error', message: 'Login interativo do YouTube indisponível neste servidor.' });
        return;
      }

      const handleErr = (err: unknown) => {
        safeSend({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      };

      if (msg.type === 'start') {
        void remoteLogin.startSession().catch(handleErr);
      } else if (msg.type === 'click') {
        const x = Number(msg.x);
        const y = Number(msg.y);
        if (Number.isFinite(x) && Number.isFinite(y)) void remoteLogin.click(x, y).catch(handleErr);
      } else if (msg.type === 'scroll') {
        const x = Number(msg.x);
        const y = Number(msg.y);
        const deltaY = Number(msg.deltaY);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(deltaY)) {
          void remoteLogin.scroll(x, y, deltaY).catch(handleErr);
        }
      } else if (msg.type === 'type') {
        // Never log `msg.text`: may contain account email, password or 2FA code.
        if (typeof msg.text === 'string' && msg.text.length > 0) {
          void remoteLogin.typeText(msg.text).catch(handleErr);
        }
      } else if (msg.type === 'key') {
        if (typeof msg.key === 'string' && ALLOWED_REMOTE_KEYS.has(msg.key as AllowedRemoteKey)) {
          void remoteLogin.pressKey(msg.key as AllowedRemoteKey).catch(handleErr);
        }
      } else if (msg.type === 'back') {
        void remoteLogin.goBack().catch(handleErr);
      } else if (msg.type === 'reload') {
        void remoteLogin.reload().catch(handleErr);
      } else if (msg.type === 'finish') {
        void remoteLogin.finishSession().catch(handleErr);
      } else if (msg.type === 'cancel') {
        void remoteLogin.cancelSession().catch(handleErr);
      }
    });
  });

  wss.on('close', () => {
    clearInterval(interval);
    if (customNetworkTimer) clearInterval(customNetworkTimer);
    server.off('upgrade', onUpgrade);
    for (const client of youtubeLoginWss.clients) client.terminate();
    youtubeLoginWss.close();
    options.mdns?.off('change', onMdnsChange);
    options.mdns?.off('network', onNetworkChange);
    jukebox.mediaHealth?.off('login_state', onYoutubeLoginState);
    jukebox.off('kiosk_control', onKioskControl);
    jukebox.off('kiosk_settings', onKioskSettings);
    jukebox.off('guest_limits', onGuestLimits);
    jukebox.off('explicit_filter', onExplicitFilter);
    jukebox.off('smart_shuffle', onSmartShuffle);
    jukebox.off('library_deleted', onLibraryDeleted);
    jukebox.off('follow', onSpotifyFollow);
    jukebox.off('follow_progress', onSpotifyFollowProgress);
  });

  return wss;
}
