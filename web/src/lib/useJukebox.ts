import { useCallback, useEffect, useRef, useState } from 'react';
import {
  KIOSK_COMMANDS,
  type AppConfig,
  type AutoDjConfig,
  type ExplicitFilterConfig,
  type GuestLimitsConfig,
  type JukeboxState,
  type KioskCommand,
  type KioskInputEvent,
  type KioskControl,
  type KioskInputPhase,
  type KioskSettings,
  type MdnsStatus,
  type NetworkInfo,
  type PlaybackOutput,
  type ServerMessage,
  type SmartShuffleState,
  type SpotifyFollowState,
  type Track,
  type TrackStatus,
  type YoutubeLoginStateEvent,
} from './types';
import {
  appendIncomingReaction,
  type LiveReaction,
  MAX_VISIBLE_REACTIONS,
  REACTION_TTL_MS,
} from './liveReactions';

export type { LiveReaction } from './liveReactions';

const ALLOWED_COMMANDS = new Set<string>(KIOSK_COMMANDS);
const ALLOWED_PHASES = new Set<string>(['press', 'down', 'up']);

export interface DownloadInfo {
  status: TrackStatus;
  progress: number;
  error: string | null;
}

export interface LyricsOffsetEvent {
  trackId: string;
  offsetMs: number;
  seq: number;
}

export interface JukeboxNotice {
  seq: number;
  message: string;
  error: boolean;
  /** Only this guest should see the toast (e.g. who requested a skipped track). */
  targetClientId?: string;
}

/** Applies live WebSocket Auto-DJ configuration updates onto the loaded AppConfig. */
export function mergeAutoDjIntoConfig(prev: AppConfig | null, autoDj: AutoDjConfig | null): AppConfig | null {
  if (!prev || !autoDj) return prev;
  if (
    prev.autoDjEnabled === autoDj.enabled &&
    prev.autoDjMode === autoDj.mode &&
    prev.autoDjCategory === autoDj.category &&
    prev.autoDjSubgenre === autoDj.subgenre &&
    prev.autoDjPlaylistId === autoDj.playlistId
  ) {
    return prev;
  }
  return {
    ...prev,
    autoDjEnabled: autoDj.enabled,
    autoDjMode: autoDj.mode,
    autoDjCategory: autoDj.category,
    autoDjSubgenre: autoDj.subgenre,
    autoDjPlaylistId: autoDj.playlistId,
  };
}

/** Applies live WebSocket Smart Shuffle updates onto the loaded AppConfig. */
export function mergeSmartShuffleIntoConfig(
  prev: AppConfig | null,
  smartShuffle: SmartShuffleState | null,
): AppConfig | null {
  if (!prev || !smartShuffle) return prev;
  if (
    prev.smartShuffle?.enabled === smartShuffle.enabled &&
    prev.smartShuffleEnabled === smartShuffle.enabled
  ) {
    return prev;
  }
  return {
    ...prev,
    smartShuffle: { enabled: smartShuffle.enabled },
    smartShuffleEnabled: smartShuffle.enabled,
  };
}

/** Resolves effective Smart Shuffle state from live WebSocket state and initial AppConfig. */
export function resolveSmartShuffleEnabled(
  smartShuffle: SmartShuffleState | null,
  config: AppConfig | null,
): boolean {
  if (smartShuffle) return smartShuffle.enabled;
  if (config?.smartShuffle) return config.smartShuffle.enabled;
  return Boolean(config?.smartShuffleEnabled);
}

/** Resolves effective playback output from live WebSocket state and loaded AppConfig. */
export function resolvePlaybackOutput(
  livePlaybackOutput: PlaybackOutput | null | undefined,
  config: AppConfig | null | undefined,
  fallback: PlaybackOutput = { type: 'local' },
): PlaybackOutput {
  return livePlaybackOutput ?? config?.playbackOutput ?? fallback;
}

/** Live jukebox state over WebSocket with automatic reconnection. */
export function useJukebox() {
  const [state, setState] = useState<JukeboxState>({ nowPlaying: null, queue: [] });
  const [playbackOutput, setPlaybackOutput] = useState<PlaybackOutput>({ type: 'local' });
  const [livePlaybackOutput, setLivePlaybackOutput] = useState<PlaybackOutput | null>(null);
  const [spotifyFollow, setSpotifyFollow] = useState<SpotifyFollowState | null>(null);
  const [followPosition, setFollowPosition] = useState({ positionSec: 0, paused: true });
  const [autoDj, setAutoDj] = useState<AutoDjConfig | null>(null);
  const [autoDjNext, setAutoDjNext] = useState<Track | null>(null);
  const [smartShuffle, setSmartShuffle] = useState<SmartShuffleState | null>(null);
  const [kioskSettings, setKioskSettings] = useState<KioskSettings | null>(null);
  const [guestLimits, setGuestLimits] = useState<GuestLimitsConfig | null>(null);
  const [explicitFilter, setExplicitFilter] = useState<ExplicitFilterConfig | null>(null);
  const [standby, setStandby] = useState(false);
  const [debugMode, setDebugMode] = useState<boolean | null>(null);
  const [position, setPosition] = useState({ positionSec: 0, paused: false });
  const [downloads, setDownloads] = useState<Record<string, DownloadInfo>>({});
  /** Bumped whenever the server's download queue order/priorities change (refetch GET /api/downloads). */
  const [downloadQueue, setDownloadQueue] = useState<{ version: number; activeCount: number | null }>({
    version: 0,
    activeCount: null,
  });
  const [libraryVersion, setLibraryVersion] = useState(0);
  const [lyricsOffset, setLyricsOffset] = useState<LyricsOffsetEvent | null>(null);
  const [mdns, setMdns] = useState<MdnsStatus | null>(null);
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [reactions, setReactions] = useState<LiveReaction[]>([]);
  const [notice, setNotice] = useState<JukeboxNotice | null>(null);
  const [youtubeLogin, setYoutubeLogin] = useState<YoutubeLoginStateEvent | null>(null);
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const offsetSeqRef = useRef(0);
  const reactionSeqRef = useRef(0);
  const noticeSeqRef = useRef(0);
  const reactionTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const inputSubscribersRef = useRef<Set<(event: KioskInputEvent) => void>>(new Set());

  const kioskControlSubscribersRef = useRef<Set<(control: KioskControl) => void>>(new Set());
  const subscribeKioskControl = useCallback((handler: (control: KioskControl) => void) => {
    kioskControlSubscribersRef.current.add(handler);
    return () => {
      kioskControlSubscribersRef.current.delete(handler);
    };
  }, []);
  const subscribeInput = useCallback((handler: (event: KioskInputEvent) => void) => {
    inputSubscribersRef.current.add(handler);
    return () => {
      inputSubscribersRef.current.delete(handler);
    };
  }, []);

  useEffect(() => {
    let closed = false;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout>;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${window.location.host}/ws`);
      socketRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        setConnected(true);
      };
      ws.onmessage = (event) => {
        let msg: ServerMessage;
        try {
          msg = JSON.parse(event.data) as ServerMessage;
        } catch {
          return; // ignore malformed frames
        }
        if (msg.type === 'state') {
          setState(msg.state);
          if (msg.playbackOutput) {
            setPlaybackOutput(msg.playbackOutput);
            setLivePlaybackOutput(msg.playbackOutput);
          }
          if (msg.spotifyFollow) {
            setSpotifyFollow(msg.spotifyFollow);
            setFollowPosition({
              positionSec: msg.spotifyFollow.nowPlaying?.positionSec ?? 0,
              paused: msg.spotifyFollow.nowPlaying?.paused ?? true,
            });
          }
          if (msg.autoDj) setAutoDj(msg.autoDj);
          if ('autoDjNext' in msg) setAutoDjNext(msg.autoDjNext ?? null);
          if (msg.smartShuffle) setSmartShuffle(msg.smartShuffle);
          if (msg.kioskSettings) setKioskSettings(msg.kioskSettings);
          if (msg.guestLimits) setGuestLimits(msg.guestLimits);
          if (msg.explicitFilter) setExplicitFilter(msg.explicitFilter);
          if (typeof msg.standby === 'boolean') setStandby(msg.standby);
          setPosition({ positionSec: msg.state.nowPlaying?.positionSec ?? 0, paused: msg.state.nowPlaying?.paused ?? false });
        } else if (msg.type === 'standby') {
          if (typeof msg.standby === 'boolean') setStandby(msg.standby);
        } else if (msg.type === 'spotify_follow') {
          setSpotifyFollow(msg.spotifyFollow);
          setFollowPosition({
            positionSec: msg.spotifyFollow.nowPlaying?.positionSec ?? 0,
            paused: msg.spotifyFollow.nowPlaying?.paused ?? true,
          });
        } else if (msg.type === 'spotify_follow_progress') {
          setFollowPosition({ positionSec: msg.positionSec, paused: msg.paused });
        } else if (msg.type === 'smart_shuffle') {
          if (msg.smartShuffle && typeof msg.smartShuffle.enabled === 'boolean') {
            setSmartShuffle({ enabled: msg.smartShuffle.enabled });
          }
        } else if (msg.type === 'kiosk_settings') {
          if (msg.kioskSettings && typeof msg.kioskSettings === 'object') {
            setKioskSettings(msg.kioskSettings);
          }
        } else if (msg.type === 'guest_limits') {
          if (msg.guestLimits && typeof msg.guestLimits === 'object') {
            setGuestLimits(msg.guestLimits);
          }
        } else if (msg.type === 'explicit_filter') {
          if (msg.explicitFilter && typeof msg.explicitFilter === 'object') {
            setExplicitFilter(msg.explicitFilter);
          }
        } else if (msg.type === 'progress') {
          setPosition({ positionSec: msg.positionSec, paused: msg.paused });
        } else if (msg.type === 'download') {
          setDownloads((prev) => ({ ...prev, [msg.trackId]: { status: msg.status, progress: msg.progress, error: msg.error } }));
        } else if (msg.type === 'download_queue') {
          setDownloadQueue((prev) => ({ version: prev.version + 1, activeCount: msg.activeCount }));
        } else if (msg.type === 'library_updated') {
          setLibraryVersion((v) => v + 1);
        } else if (msg.type === 'lyrics_offset') {
          offsetSeqRef.current += 1;
          setLyricsOffset({ trackId: msg.trackId, offsetMs: msg.offsetMs, seq: offsetSeqRef.current });
        } else if (msg.type === 'mdns') {
          setMdns(msg.mdns);
        } else if (msg.type === 'network') {
          setNetwork(msg.network);
        } else if (msg.type === 'notice') {
          noticeSeqRef.current += 1;
          setNotice({
            seq: noticeSeqRef.current,
            message: msg.message,
            error: Boolean(msg.error),
            ...(msg.targetClientId ? { targetClientId: msg.targetClientId } : {}),
          });
        } else if (msg.type === 'reaction') {
          const id = ++reactionSeqRef.current;
          const createdAt = Date.now();
          setReactions((prev) =>
            appendIncomingReaction(
              prev,
              { id, emoji: msg.emoji, senderName: msg.senderName, createdAt },
              MAX_VISIBLE_REACTIONS,
            ),
          );
          const expireTimer = setTimeout(() => {
            reactionTimersRef.current.delete(expireTimer);
            setReactions((prev) => prev.filter((item) => item.id !== id));
          }, REACTION_TTL_MS);
          reactionTimersRef.current.add(expireTimer);
        } else if (msg.type === 'input') {
          const command = typeof msg.command === 'string' ? msg.command.trim().toUpperCase() : '';
          if (!ALLOWED_COMMANDS.has(command)) return;
          const phase = msg.phase === undefined ? 'press' : String(msg.phase).trim().toLowerCase();
          if (!ALLOWED_PHASES.has(phase)) return;
          const inputEvent: KioskInputEvent = {
            command: command as KioskCommand,
            phase: phase as KioskInputPhase,
            ...(typeof msg.source === 'string' ? { source: msg.source } : {}),
          };
          for (const listener of inputSubscribersRef.current) listener(inputEvent);
        } else if (msg.type === 'kiosk_control') {
          if (!msg.control || typeof msg.control !== 'object') return;
          for (const listener of kioskControlSubscribersRef.current) listener(msg.control);
        } else if (msg.type === 'youtube_login') {
          if (msg.youtubeLogin && typeof msg.youtubeLogin === 'object') {
            setYoutubeLogin(msg.youtubeLogin);
          }
        } else if (msg.type === 'debug_mode') {
          setDebugMode(Boolean(msg.debugMode));
        }
      };
      ws.onclose = () => {
        setConnected(false);
        if (closed) return;
        timer = setTimeout(connect, Math.min(10_000, 500 * 2 ** retry++));
      };
      ws.onerror = () => ws.close();
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      for (const expireTimer of reactionTimersRef.current) clearTimeout(expireTimer);
      reactionTimersRef.current.clear();
      socketRef.current?.close();
    };
  }, []);

  const send = useCallback((message: unknown) => {
    const ws = socketRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }, []);

  return {
    state,
    playbackOutput,
    livePlaybackOutput,
    spotifyFollow,
    followPosition,
    autoDj,
    autoDjNext,
    smartShuffle,
    setSmartShuffle,
    kioskSettings,
    setKioskSettings,
    guestLimits,
    setGuestLimits,
    explicitFilter,
    setExplicitFilter,
    standby,
    setStandby,
    debugMode,
    setDebugMode,
    position,
    downloads,
    downloadQueue,
    libraryVersion,
    lyricsOffset,
    mdns,
    setMdns,
    network,
    reactions,
    notice,
    youtubeLogin,
    connected,
    send,
    subscribeInput,
    subscribeKioskControl,
  };
}
