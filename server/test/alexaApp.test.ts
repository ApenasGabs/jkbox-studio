import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAlexaApp, nowPlayingLabel, radioSnapshot, radioStreamUrl, tokenMatches } from '../src/alexaApp.js';
import type { AlexaConfig } from '../src/config.js';
import { AlexaVerificationError } from '../src/lib/alexaVerify.js';
import type { RadioListener } from '../src/services/radio.js';
import type { JukeboxState, Track } from '../src/types.js';

const TOKEN = 'tok-'.padEnd(32, 'x');
const config: AlexaConfig = {
  enabled: true,
  problems: [],
  port: 0,
  skillId: 'amzn1.ask.skill.test',
  publicUrl: 'https://jkbox.example.ts.net',
  radioToken: TOKEN,
  verifySignature: true,
  bitrateKbps: 128,
};

function makeApp(verify: (raw: Buffer) => Promise<Record<string, unknown>>) {
  const listeners: RadioListener[] = [];
  const radio = {
    addListener: vi.fn((l: RadioListener) => {
      listeners.push(l);
      l.write(Buffer.from('ID3'));
      l.end();
    }),
  };
  const app = createAlexaApp({
    config,
    radio,
    verifier: { verify: vi.fn(verify) },
    skill: { nowPlayingLabel: () => 'Artista — Música', skip: () => true },
    log: () => undefined,
  });
  return { app, radio };
}

const state = (track: Partial<Track> | null, extra: Partial<{ positionSec: number; paused: boolean }> = {}): JukeboxState => ({
  queue: [],
  nowPlaying: track
    ? {
        item: { id: 7, track: { title: 'Música', artist: 'Artista', status: 'ready', filePath: '/m/a.m4a', ...track } as Track } as never,
        startedAt: 0,
        positionSec: extra.positionSec ?? 12,
        paused: extra.paused ?? false,
      }
    : null,
});

describe('alexaApp helpers (#157)', () => {
  it('radioSnapshot only broadcasts ready tracks on the local output', () => {
    expect(radioSnapshot(state({}), { type: 'local' })).toEqual({ key: '7', filePath: '/m/a.m4a', positionSec: 12, paused: false });
    expect(radioSnapshot(state({}), { type: 'spotify', deviceId: 'd', deviceName: 'Sala' })).toBeNull();
    expect(radioSnapshot(state({}), { type: 'spotify_follow', deviceName: null })).toBeNull();
    expect(radioSnapshot(state({ status: 'downloading' } as Partial<Track>), { type: 'local' })).toBeNull();
    expect(radioSnapshot(state({ filePath: null }), { type: 'local' })).toBeNull();
    expect(radioSnapshot(state(null), { type: 'local' })).toBeNull();
  });

  it('nowPlayingLabel formats artist — title', () => {
    expect(nowPlayingLabel(state({}))).toBe('Artista — Música');
    expect(nowPlayingLabel(state({ artist: ' ' }))).toBe('Música');
    expect(nowPlayingLabel(state(null))).toBeNull();
  });

  it('radioStreamUrl encodes the token and tokenMatches is strict', () => {
    expect(radioStreamUrl({ publicUrl: 'https://x.ts.net', radioToken: 'a b&c' })).toBe(
      'https://x.ts.net/radio/live.mp3?token=a%20b%26c',
    );
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(TOKEN, `${TOKEN}x`)).toBe(false);
    expect(tokenMatches(TOKEN, ['a'])).toBe(false);
    expect(tokenMatches('', '')).toBe(false);
  });
});

describe('createAlexaApp (#157)', () => {
  it('serves the radio only with a valid token', async () => {
    const { app, radio } = makeApp(async () => ({}));
    await request(app).get('/radio/live.mp3').expect(401);
    await request(app).get('/radio/live.mp3?token=errado').expect(401);
    const res = await request(app).get(`/radio/live.mp3?token=${TOKEN}`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('audio/mpeg');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(String(res.body)).toBe('ID3');
    expect(radio.addListener).toHaveBeenCalledOnce();
  });

  it('HEAD returns stream headers without attaching a listener', async () => {
    const { app, radio } = makeApp(async () => ({}));
    const res = await request(app).head(`/radio/live.mp3?token=${TOKEN}`).expect(200);
    expect(res.headers['content-type']).toBe('audio/mpeg');
    expect(radio.addListener).not.toHaveBeenCalled();
  });

  it('never exposes the Jukebox API on this port', async () => {
    const { app } = makeApp(async () => ({}));
    for (const path of ['/api/state', '/api/queue', '/', '/remote']) {
      await request(app).get(path).expect(404);
    }
    expect((await request(app).get('/')).headers['x-powered-by']).toBeUndefined();
  });

  it('answers the skill after verification, passing the raw body and signature headers', async () => {
    const verify = vi.fn(async (raw: Buffer) => JSON.parse(raw.toString()) as Record<string, unknown>);
    const { app } = makeApp(verify);
    const res = await request(app)
      .post('/alexa')
      .set('Content-Type', 'application/json; charset=utf-8')
      .set('SignatureCertChainUrl', 'https://s3.amazonaws.com/echo.api/echo-api-cert.pem')
      .set('Signature-256', 'c2ln')
      .send(JSON.stringify({ request: { type: 'LaunchRequest' } }))
      .expect(200);
    const directive = res.body.response.directives[0];
    expect(directive.type).toBe('AudioPlayer.Play');
    expect(directive.audioItem.stream.url).toBe(`https://jkbox.example.ts.net/radio/live.mp3?token=${TOKEN}`);
  });

  it('rejects requests that fail verification with 400 and unexpected errors with 500', async () => {
    const rejected = makeApp(async () => {
      throw new AlexaVerificationError('assinatura inválida');
    });
    await request(rejected.app).post('/alexa').send('{}').expect(400, { error: 'requisição Alexa inválida' });
    const broken = makeApp(async () => {
      throw new Error('boom');
    });
    await request(broken.app).post('/alexa').send('{}').expect(500);
  });

  it('caps the skill request body size', async () => {
    const { app } = makeApp(async () => ({}));
    await request(app).post('/alexa').set('Content-Type', 'application/json').send('x'.repeat(70 * 1024)).expect(413);
  });
});
