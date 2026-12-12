import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decoderArgs, encoderArgs, RadioService, type RadioListener, type RadioNowPlaying } from '../src/services/radio.js';

class FakeProc extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killedWith: string | null = null;
  written: Buffer[] = [];
  constructor(readonly args: readonly string[]) {
    super();
    this.stdin.on('data', (chunk: Buffer) => this.written.push(chunk));
  }
  get isEncoder() {
    return this.args.includes('pipe:0');
  }
  kill(signal = 'SIGTERM') {
    this.killedWith = signal;
    this.emit('exit', null, signal);
    return true;
  }
}

function setup(initial: RadioNowPlaying | null) {
  let current = initial;
  let notify: () => void = () => undefined;
  const procs: FakeProc[] = [];
  const logs: string[] = [];
  const radio = new RadioService({
    current: () => current,
    subscribe: (fn) => {
      notify = fn;
      return () => {
        notify = () => undefined;
      };
    },
    spawn: (_cmd, args) => {
      const p = new FakeProc(args);
      procs.push(p);
      return p as unknown as ChildProcess;
    },
    idleGraceMs: 1_000,
    resyncIntervalMs: 500,
    driftToleranceSec: 8,
    maxListenerBacklogBytes: 100,
    now: () => Date.now(),
    log: (m) => logs.push(m),
  });
  return {
    radio,
    procs,
    logs,
    set(next: RadioNowPlaying | null) {
      current = next;
      notify();
    },
    encoders: () => procs.filter((p) => p.isEncoder),
    decoders: () => procs.filter((p) => !p.isEncoder),
  };
}

function listener() {
  const stream = new PassThrough();
  const received: Buffer[] = [];
  stream.on('data', (c: Buffer) => received.push(c));
  return { stream: stream as unknown as RadioListener, received, raw: stream };
}

const TRACK_A: RadioNowPlaying = { key: '1', filePath: '/music/a.m4a', positionSec: 42, paused: false };
const TRACK_B: RadioNowPlaying = { key: '2', filePath: '/music/b.m4a', positionSec: 0, paused: false };

describe('RadioService (#157)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('builds ffmpeg args: persistent MP3 encoder and real-time decoder from the position', () => {
    expect(encoderArgs(128)).toEqual(expect.arrayContaining(['-f', 's16le', 'pipe:0', 'libmp3lame', '128k', 'mp3', 'pipe:1']));
    const args = decoderArgs('/music/a.m4a', 42.5);
    expect(args.slice(args.indexOf('-re'), args.indexOf('-i') + 2)).toEqual(['-re', '-ss', '42.500', '-i', '/music/a.m4a']);
    expect(decoderArgs('/x', Number.NaN)).toContain('0.000');
  });

  it('starts encoder + decoder on the first listener and relays MP3 with a ring burst for late joiners', async () => {
    const t = setup(TRACK_A);
    const first = listener();
    t.radio.addListener(first.stream);
    expect(t.radio.isRunning).toBe(true);
    expect(t.encoders()).toHaveLength(1);
    expect(t.decoders()).toHaveLength(1);
    expect(t.decoders()[0]!.args).toContain('42.000');
    expect(t.radio.onAirKey).toBe('1');

    t.decoders()[0]!.stdout.write(Buffer.from([1, 2, 3, 4]));
    await vi.advanceTimersByTimeAsync(0);
    expect(Buffer.concat(t.encoders()[0]!.written)).toEqual(Buffer.from([1, 2, 3, 4]));

    t.encoders()[0]!.stdout.write(Buffer.from('mp3-frame'));
    await vi.advanceTimersByTimeAsync(0);
    expect(Buffer.concat(first.received).toString()).toBe('mp3-frame');

    const late = listener();
    t.radio.addListener(late.stream);
    await vi.advanceTimersByTimeAsync(0);
    expect(Buffer.concat(late.received).toString()).toBe('mp3-frame');
    expect(t.encoders()).toHaveLength(1);
  });

  it('switches the decoder when the track changes, ignoring late data from the old one', async () => {
    const t = setup(TRACK_A);
    t.radio.addListener(listener().stream);
    const oldDecoder = t.decoders()[0]!;
    t.set(TRACK_B);
    expect(oldDecoder.killedWith).toBe('SIGKILL');
    expect(t.decoders()).toHaveLength(2);
    expect(t.radio.onAirKey).toBe('2');
    oldDecoder.stdout.write(Buffer.from('stale'));
    await vi.advanceTimersByTimeAsync(0);
    expect(Buffer.concat(t.encoders()[0]!.written).toString()).not.toContain('stale');
  });

  it('feeds real-time PCM silence while paused/idle and resumes at the reported position', async () => {
    const t = setup(TRACK_A);
    t.radio.addListener(listener().stream);
    t.set({ ...TRACK_A, paused: true, positionSec: 50 });
    expect(t.radio.onAirKey).toBeNull();
    const before = Buffer.concat(t.encoders()[0]!.written).length;
    await vi.advanceTimersByTimeAsync(1_000);
    const silence = Buffer.concat(t.encoders()[0]!.written).subarray(before);
    // 1 s of 44.1 kHz stereo s16le = 176 400 bytes, frame aligned and all zeros.
    expect(silence.length).toBeGreaterThanOrEqual(176_400 - 4 * 441);
    expect(silence.length).toBeLessThanOrEqual(176_400);
    expect(silence.length % 4).toBe(0);
    expect(silence.every((b) => b === 0)).toBe(true);

    t.set({ ...TRACK_A, paused: false, positionSec: 50 });
    expect(t.decoders().at(-1)!.args).toContain('50.000');
    const afterResume = Buffer.concat(t.encoders()[0]!.written).length;
    await vi.advanceTimersByTimeAsync(500);
    expect(Buffer.concat(t.encoders()[0]!.written).length).toBe(afterResume); // silence stopped
  });

  it('silences without replaying when the decoder hits EOF before the kiosk reports the end', async () => {
    const t = setup(TRACK_A);
    t.radio.addListener(listener().stream);
    t.decoders()[0]!.emit('exit', 0, null);
    expect(t.radio.onAirKey).toBeNull();
    await vi.advanceTimersByTimeAsync(2_000); // periodic resync must not respawn the same entry
    expect(t.decoders()).toHaveLength(1);
    t.set(TRACK_B);
    expect(t.decoders()).toHaveLength(2);
  });

  it('restarts the decoder when the reported position drifts (seek on the kiosk)', async () => {
    const t = setup(TRACK_A);
    t.radio.addListener(listener().stream);
    await vi.advanceTimersByTimeAsync(5_000);
    t.set({ ...TRACK_A, positionSec: 47 }); // 42 + 5 s → in sync
    expect(t.decoders()).toHaveLength(1);
    t.set({ ...TRACK_A, positionSec: 120 });
    expect(t.decoders()).toHaveLength(2);
    expect(t.decoders()[1]!.args).toContain('120.000');
  });

  it('drops stalled listeners instead of buffering unbounded memory', async () => {
    const t = setup(TRACK_A);
    const slow = new PassThrough();
    Object.defineProperty(slow, 'writableLength', { get: () => 1_000 });
    t.radio.addListener(slow as unknown as RadioListener);
    t.encoders()[0]!.stdout.write(Buffer.from('frame'));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.radio.listenerCount).toBe(0);
    expect(slow.destroyed).toBe(true);
    expect(t.logs).toContain('[radio] ouvinte lento desconectado');
  });

  it('stops after the idle grace when the only listener is dropped for being slow', async () => {
    const t = setup(TRACK_A);
    const slow = new PassThrough();
    Object.defineProperty(slow, 'writableLength', { get: () => 1_000 });
    t.radio.addListener(slow as unknown as RadioListener);
    t.encoders()[0]!.stdout.write(Buffer.from('frame'));
    await vi.advanceTimersByTimeAsync(999);
    expect(t.radio.isRunning).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.radio.isRunning).toBe(false);
    expect(t.encoders()[0]!.killedWith).toBe('SIGTERM');
  });

  it('never seeks back in a loop when the kiosk position freezes (kiosk closed while playing)', async () => {
    const t = setup(TRACK_A); // reported position stays 42 forever
    t.radio.addListener(listener().stream);
    for (let i = 0; i < 15; i += 1) {
      await vi.advanceTimersByTimeAsync(2_000);
      t.set({ ...TRACK_A });
    }
    expect(t.decoders()).toHaveLength(1);
    expect(t.decoders()[0]!.killedWith).toBeNull();
  });

  it('treats a spawn error without exit as a crash and backs off exponentially', async () => {
    const t = setup(null);
    t.radio.addListener(listener().stream);
    t.encoders()[0]!.emit('error', new Error('spawn ffmpeg ENOENT'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.encoders()).toHaveLength(2);
    t.encoders()[1]!.emit('error', new Error('spawn ffmpeg ENOENT'));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(t.encoders()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.encoders()).toHaveLength(3);
    expect(t.logs.some((m) => m.includes('ENOENT'))).toBe(true);
  });

  it('keeps backing off for an encoder that crashes soon after producing output; resets after stable uptime', async () => {
    const t = setup(null);
    t.radio.addListener(listener().stream);
    t.encoders()[0]!.stdout.write(Buffer.from('frame')); // output before crashing must NOT reset the backoff
    t.encoders()[0]!.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.encoders()).toHaveLength(2);
    t.encoders()[1]!.stdout.write(Buffer.from('frame'));
    t.encoders()[1]!.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(t.encoders()).toHaveLength(2); // 2 s backoff, not reset to 1 s
    await vi.advanceTimersByTimeAsync(1);
    expect(t.encoders()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(30_000); // stable for 30 s
    t.encoders()[2]!.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.encoders()).toHaveLength(4);
  });

  it('restarts a crashed encoder while listeners remain', async () => {
    const t = setup(null);
    t.radio.addListener(listener().stream);
    t.encoders()[0]!.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(999);
    expect(t.encoders()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.encoders()).toHaveLength(2);
  });

  it('stops everything after the idle grace once the last listener leaves, and restarts on demand', async () => {
    const t = setup(TRACK_A);
    const l = listener();
    t.radio.addListener(l.stream);
    l.raw.emit('close');
    await vi.advanceTimersByTimeAsync(999);
    expect(t.radio.isRunning).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.radio.isRunning).toBe(false);
    expect(t.encoders()[0]!.killedWith).toBe('SIGTERM');
    expect(t.decoders()[0]!.killedWith).toBe('SIGKILL');

    t.set(TRACK_B); // unsubscribed: no spawn while stopped
    expect(t.procs).toHaveLength(2);
    t.radio.addListener(listener().stream);
    expect(t.encoders()).toHaveLength(2);
    expect(t.radio.onAirKey).toBe('2');
  });

  it('a listener reconnecting within the grace period keeps the same encoder', async () => {
    const t = setup(TRACK_A);
    const l = listener();
    t.radio.addListener(l.stream);
    l.raw.emit('close');
    await vi.advanceTimersByTimeAsync(500);
    t.radio.addListener(listener().stream);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.radio.isRunning).toBe(true);
    expect(t.encoders()).toHaveLength(1);
  });
});
