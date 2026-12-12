import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import type { Writable } from 'node:stream';

/**
 * "Modo rádio" (#157): re-broadcasts the Jukebox local output as one continuous MP3 stream.
 *
 * Pipeline: [decoder ffmpeg: current track from its position, paced with -re] or [silence clock]
 *   → raw PCM → [persistent encoder ffmpeg: PCM → MP3] → every connected listener (Alexa/Echo).
 *
 * The kiosk stays the playback clock: the radio only follows the queue snapshot (track, position,
 * paused). Keeping one encoder alive means listeners never see a reconnect between tracks.
 */

export interface RadioNowPlaying {
  /** Stable id of the playing entry (queue id); a change means "new track". */
  key: string;
  filePath: string;
  positionSec: number;
  paused: boolean;
}

export interface RadioListener extends Writable {
  writableLength: number;
}

type SpawnFn = (command: string, args: readonly string[]) => ChildProcess;

export interface RadioDeps {
  /** What should be on air right now; `null` → silence (idle, Spotify output, track not ready). */
  current: () => RadioNowPlaying | null;
  /** Subscribe to state changes; returns an unsubscribe function. */
  subscribe: (onChange: () => void) => () => void;
  ffmpegPath?: string;
  bitrateKbps?: number;
  spawn?: SpawnFn;
  /** Stop the encoder this long after the last listener leaves. */
  idleGraceMs?: number;
  /** Periodic re-sync (catches output switches and seeks not signalled by events). */
  resyncIntervalMs?: number;
  /** Restart the decoder when the reported position drifts more than this from what we feed. */
  driftToleranceSec?: number;
  /** Drop listeners whose unsent buffer exceeds this many bytes (stalled clients). */
  maxListenerBacklogBytes?: number;
  now?: () => number;
  log?: (message: string) => void;
}

export const PCM_SAMPLE_RATE = 44_100;
export const PCM_CHANNELS = 2;
const BYTES_PER_FRAME = PCM_CHANNELS * 2; // s16le
const BYTES_PER_MS = (PCM_SAMPLE_RATE * BYTES_PER_FRAME) / 1000;
const SILENCE_TICK_MS = 50;
/** Burst sent to new listeners so the Echo starts quickly (~4 s at 128 kbps). */
const RING_BYTES = 64 * 1024;

export function encoderArgs(bitrateKbps: number): string[] {
  return [
    '-hide_banner', '-loglevel', 'error',
    '-f', 's16le', '-ar', String(PCM_SAMPLE_RATE), '-ac', String(PCM_CHANNELS), '-i', 'pipe:0',
    '-c:a', 'libmp3lame', '-b:a', `${bitrateKbps}k`,
    '-flush_packets', '1', '-f', 'mp3', 'pipe:1',
  ];
}

export function decoderArgs(filePath: string, positionSec: number): string[] {
  const start = Math.max(0, Number.isFinite(positionSec) ? positionSec : 0);
  return [
    '-hide_banner', '-loglevel', 'error',
    '-re', '-ss', start.toFixed(3), '-i', filePath,
    '-vn', '-f', 's16le', '-ar', String(PCM_SAMPLE_RATE), '-ac', String(PCM_CHANNELS), 'pipe:1',
  ];
}

interface DecoderState {
  proc: ChildProcess;
  key: string;
  startPositionSec: number;
  startedAt: number;
  /** Last position reported by the kiosk; drift is only acted on when it moves (fresh report). */
  lastReportedSec: number;
}

const RESTART_MIN_MS = 1_000;
const RESTART_MAX_MS = 30_000;
/** The encoder must stay up this long before a crash resets the restart backoff. */
const STABLE_UPTIME_MS = 30_000;

export class RadioService {
  private readonly listeners = new Set<RadioListener>();
  private ring: Buffer = Buffer.alloc(0);
  private encoder: ChildProcess | null = null;
  private decoder: DecoderState | null = null;
  private silenceTimer: NodeJS.Timeout | null = null;
  private silenceLastAt = 0;
  private silenceCarry = 0;
  private resyncTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  private running = false;
  private restartDelayMs = RESTART_MIN_MS;
  /** Entry whose decoder hit EOF before the kiosk reported "ended" (avoids replaying its tail). */
  private lastFinishedKey: string | null = null;

  private readonly spawn: SpawnFn;
  private readonly ffmpegPath: string;
  private readonly bitrateKbps: number;
  private readonly idleGraceMs: number;
  private readonly resyncIntervalMs: number;
  private readonly driftToleranceSec: number;
  private readonly maxBacklog: number;
  private readonly now: () => number;
  private readonly log: (message: string) => void;

  constructor(private readonly deps: RadioDeps) {
    this.spawn = deps.spawn ?? ((cmd, args) => nodeSpawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] }));
    this.ffmpegPath = deps.ffmpegPath ?? 'ffmpeg';
    this.bitrateKbps = deps.bitrateKbps ?? 128;
    this.idleGraceMs = deps.idleGraceMs ?? 30_000;
    this.resyncIntervalMs = deps.resyncIntervalMs ?? 2_000;
    this.driftToleranceSec = deps.driftToleranceSec ?? 8;
    this.maxBacklog = deps.maxListenerBacklogBytes ?? 1024 * 1024;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? ((m) => void process.stdout.write(`${m}\n`));
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Key of the entry currently being decoded (null → silence). Exposed for tests/diagnostics. */
  get onAirKey(): string | null {
    return this.decoder?.key ?? null;
  }

  addListener(listener: RadioListener): void {
    this.listeners.add(listener);
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (!this.running) this.start();
    if (this.ring.length > 0) listener.write(this.ring);
    const remove = () => this.removeListener(listener);
    listener.once('close', remove);
    listener.once('error', remove);
  }

  removeListener(listener: RadioListener): void {
    if (!this.listeners.delete(listener)) return;
    if (this.listeners.size === 0 && this.running && !this.idleTimer) {
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        if (this.listeners.size === 0) this.stop();
      }, this.idleGraceMs);
      this.idleTimer.unref?.();
    }
  }

  /** Re-evaluate what should be on air. Called on queue events and periodically. */
  sync(): void {
    if (!this.running) return;
    const want = this.deps.current();
    const wantOnAir = want && !want.paused ? want : null;
    const current = this.decoder;

    if (!wantOnAir) {
      if (current) this.stopDecoder();
      return;
    }
    if (current && current.key === wantOnAir.key) {
      // A frozen report (kiosk closed/crashed while "playing") must never seek us back in a loop:
      // only a position that moved since the last check is evidence of a real seek.
      if (wantOnAir.positionSec === current.lastReportedSec) return;
      current.lastReportedSec = wantOnAir.positionSec;
      const fedPosition = current.startPositionSec + (this.now() - current.startedAt) / 1000;
      if (Math.abs(fedPosition - wantOnAir.positionSec) <= this.driftToleranceSec) return;
    } else if (!current && this.lastFinishedKey === wantOnAir.key) {
      // Decoder reached EOF slightly before the kiosk reported "ended": keep silence, don't replay.
      return;
    }
    this.startDecoder(wantOnAir);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const timer of [this.resyncTimer, this.idleTimer, this.restartTimer]) if (timer) clearTimeout(timer);
    this.resyncTimer = this.idleTimer = this.restartTimer = null;
    this.stopSilence();
    this.stopDecoder();
    const encoder = this.encoder;
    this.encoder = null;
    if (encoder) {
      encoder.stdin?.end();
      encoder.kill('SIGTERM');
    }
    this.ring = Buffer.alloc(0);
    for (const listener of this.listeners) listener.end();
    this.listeners.clear();
    this.log('[radio] encoder parado');
  }

  private start(): void {
    this.running = true;
    this.restartDelayMs = RESTART_MIN_MS;
    this.lastFinishedKey = null;
    this.startEncoder();
    this.startSilence();
    this.unsubscribe = this.deps.subscribe(() => this.sync());
    this.resyncTimer = setInterval(() => this.sync(), this.resyncIntervalMs);
    this.resyncTimer.unref?.();
    this.sync();
    this.log('[radio] encoder iniciado');
  }

  private startEncoder(): void {
    const proc = this.spawn(this.ffmpegPath, encoderArgs(this.bitrateKbps));
    this.encoder = proc;
    const startedAt = this.now();
    proc.stdout?.on('data', (chunk: Buffer) => this.broadcast(chunk));
    proc.stderr?.on('data', (chunk: Buffer) => this.log(`[radio] ffmpeg(encoder): ${String(chunk).trim()}`));
    proc.stdin?.on('error', () => undefined); // EPIPE when the encoder dies; handled on 'exit'.
    // spawn failures (e.g. ENOENT) may emit 'error' without 'exit': both paths share one idempotent handler.
    const onGone = (reason: string) => {
      if (this.encoder !== proc) return;
      this.encoder = null;
      if (!this.running) return;
      if (this.now() - startedAt >= STABLE_UPTIME_MS) this.restartDelayMs = RESTART_MIN_MS; // was healthy
      const delay = this.restartDelayMs;
      this.restartDelayMs = Math.min(RESTART_MAX_MS, delay * 2);
      this.log(`[radio] encoder parou (${reason}); reiniciando em ${Math.round(delay / 1000)} s`);
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        if (this.running && !this.encoder) this.startEncoder();
      }, delay);
      this.restartTimer.unref?.();
    };
    proc.on('error', (err) => onGone(`erro: ${err.message}`));
    proc.on('exit', (code) => onGone(`código ${code ?? 'null'}`));
  }

  private writePcm(chunk: Buffer): void {
    const stdin = this.encoder?.stdin;
    if (stdin && !stdin.destroyed && stdin.writable) stdin.write(chunk);
  }

  private broadcast(chunk: Buffer): void {
    this.ring = this.ring.length + chunk.length <= RING_BYTES
      ? Buffer.concat([this.ring, chunk])
      : Buffer.concat([this.ring, chunk]).subarray(-RING_BYTES);
    for (const listener of this.listeners) {
      if (listener.writableLength > this.maxBacklog) {
        this.log('[radio] ouvinte lento desconectado');
        this.removeListener(listener); // arms the idle stop when it was the last one
        listener.destroy();
        continue;
      }
      listener.write(chunk);
    }
  }

  private startDecoder(target: RadioNowPlaying): void {
    this.stopDecoder();
    this.stopSilence();
    this.lastFinishedKey = null;
    const proc = this.spawn(this.ffmpegPath, decoderArgs(target.filePath, target.positionSec));
    const state: DecoderState = {
      proc,
      key: target.key,
      startPositionSec: target.positionSec,
      startedAt: this.now(),
      lastReportedSec: target.positionSec,
    };
    this.decoder = state;
    proc.stdout?.on('data', (chunk: Buffer) => {
      if (this.decoder === state) this.writePcm(chunk);
    });
    proc.stderr?.on('data', (chunk: Buffer) => this.log(`[radio] ffmpeg(decoder): ${String(chunk).trim()}`));
    proc.on('error', (err) => this.log(`[radio] falha ao decodificar faixa: ${err.message}`));
    proc.on('exit', () => {
      if (this.decoder !== state) return;
      this.decoder = null;
      this.lastFinishedKey = state.key;
      if (this.running) this.startSilence();
    });
  }

  private stopDecoder(): void {
    const current = this.decoder;
    this.decoder = null;
    if (current) current.proc.kill('SIGKILL');
    if (this.running) this.startSilence();
  }

  private startSilence(): void {
    if (this.silenceTimer || !this.running) return;
    this.silenceLastAt = this.now();
    this.silenceCarry = 0;
    this.silenceTimer = setInterval(() => {
      const at = this.now();
      const exact = (at - this.silenceLastAt) * BYTES_PER_MS + this.silenceCarry;
      this.silenceLastAt = at;
      const bytes = Math.floor(exact / BYTES_PER_FRAME) * BYTES_PER_FRAME;
      this.silenceCarry = exact - bytes;
      if (bytes > 0) this.writePcm(Buffer.alloc(bytes));
    }, SILENCE_TICK_MS);
    this.silenceTimer.unref?.();
  }

  private stopSilence(): void {
    if (this.silenceTimer) clearInterval(this.silenceTimer);
    this.silenceTimer = null;
  }
}
