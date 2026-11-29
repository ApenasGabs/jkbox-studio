import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { classifyYtdlpError, YtdlpError, ytdlpErrorMessage } from '../src/lib/ytdlpErrors.js';
import { CookiesValidationError, MediaHealthService, validateYoutubeCookies } from '../src/services/mediaHealth.js';
import { lastErrorLine, YtDlp } from '../src/services/ytdlp.js';
import { FakeMedia, setup } from './helpers.js';

const BOT_CHECK =
  'ERROR: [youtube] ePjtnSPFWK8: Sign in to confirm you’re not a bot. This helps protect our community. Use --cookies-from-browser or --cookies for the authentication.';

const COOKIES = [
  '# Netscape HTTP Cookie File',
  '.youtube.com\tTRUE\t/\tTRUE\t1830000000\tPREF\tf6=40000000',
  '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1830000000\tLOGIN_INFO\tabc',
  '',
].join('\n');

const tmpFile = (name: string) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-media-')), name);

describe('yt-dlp error classification (#92)', () => {
  it('classifies real yt-dlp failures into actionable kinds', () => {
    expect(classifyYtdlpError(BOT_CHECK)).toBe('bot_check');
    expect(classifyYtdlpError('ERROR: [youtube] x: nsig extraction failed: You may experience throttling')).toBe('outdated');
    expect(classifyYtdlpError('ERROR: [youtube] x: Video unavailable. This video has been removed by the uploader')).toBe('unavailable');
    expect(classifyYtdlpError('ERROR: Unable to download webpage: <urlopen error [Errno -3] Temporary failure in name resolution>')).toBe('network');
    expect(classifyYtdlpError('Falha ao executar yt-dlp (yt-dlp): spawn yt-dlp ENOENT')).toBe('missing');
    expect(classifyYtdlpError('ERROR: something odd')).toBe('unknown');
  });

  it('exposes a PT-BR message and keeps the raw stderr only in detail', () => {
    const err = new YtdlpError(BOT_CHECK);
    expect(err.kind).toBe('bot_check');
    expect(err.message).toBe(ytdlpErrorMessage('bot_check'));
    expect(err.message).toMatch(/cookies do YouTube/);
    expect(err.message).not.toMatch(/Sign in|ERROR/);
    expect(err.detail).toBe(BOT_CHECK);
  });

  it('picks the last ERROR line from noisy stderr', () => {
    expect(lastErrorLine(`[youtube] Extracting URL\nWARNING: foo\n${BOT_CHECK}\n`)).toBe(BOT_CHECK);
    expect(lastErrorLine('only warning\n')).toBe('only warning');
  });
});

describe('YtDlp cookies (#92)', () => {
  const baseArgs = (ytdlp: YtDlp) => (ytdlp as unknown as { baseArgs(): string[] }).baseArgs();

  it('passes --cookies only while the file exists, checked on every call', () => {
    const cookiesFile = tmpFile('youtube-cookies.txt');
    const ytdlp = new YtDlp('yt-dlp', 'm4a', [], { cookiesFile });
    expect(baseArgs(ytdlp)).not.toContain('--cookies');
    fs.writeFileSync(cookiesFile, COOKIES);
    expect(baseArgs(ytdlp)).toEqual(expect.arrayContaining(['--cookies', cookiesFile]));
    fs.rmSync(cookiesFile);
    expect(baseArgs(ytdlp)).not.toContain('--cookies');
  });

  it('never duplicates --cookies when YTDLP_EXTRA_ARGS already sets it', () => {
    const cookiesFile = tmpFile('youtube-cookies.txt');
    fs.writeFileSync(cookiesFile, COOKIES);
    const ytdlp = new YtDlp('yt-dlp', 'm4a', ['--cookies', '/data/other.txt'], { cookiesFile });
    expect(baseArgs(ytdlp).filter((arg) => arg === '--cookies')).toHaveLength(1);
    expect(baseArgs(ytdlp)).toContain('/data/other.txt');
  });
});

describe('MediaHealthService (#92)', () => {
  it('validates Netscape cookies exports for YouTube only', () => {
    expect(validateYoutubeCookies(COOKIES.trimEnd())).toBe(COOKIES);
    expect(() => validateYoutubeCookies('')).toThrow(CookiesValidationError);
    expect(() => validateYoutubeCookies('{"cookies": []}')).toThrow(/Netscape/);
    expect(() => validateYoutubeCookies('.example.com\tTRUE\t/\tTRUE\t0\ta\tb\n')).toThrow(/youtube\.com/);
    expect(() => validateYoutubeCookies(`${'x'.repeat(600 * 1024)}`)).toThrow(/grande/);
  });

  it('stores cookies atomically with 0600, re-probes YouTube and can remove them', async () => {
    const media = new FakeMedia();
    const cookiesFile = tmpFile('youtube-cookies.txt');
    const service = new MediaHealthService(media, cookiesFile, () => {}, () => 1_700_000_000_000);

    media.selfTestFailure = BOT_CHECK;
    expect((await service.check()).youtube).toEqual({
      status: 'bot_check',
      message: ytdlpErrorMessage('bot_check'),
      checkedAt: 1_700_000_000_000,
    });

    media.selfTestFailure = null;
    const saved = await service.saveCookies(COOKIES);
    expect(saved.cookies.present).toBe(true);
    expect(saved.youtube?.status).toBe('ok');
    expect(saved.ytdlpVersion).toBe('fake');
    expect(fs.statSync(cookiesFile).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(cookiesFile, 'utf8')).toBe(COOKIES);

    const removed = await service.removeCookies();
    expect(removed.cookies.present).toBe(false);
    expect(removed.youtube).toBeNull();
    expect(fs.existsSync(cookiesFile)).toBe(false);
  });

  it('joins concurrent checks into a single probe', async () => {
    const media = new FakeMedia();
    const service = new MediaHealthService(media, tmpFile('c.txt'));
    await Promise.all([service.check(), service.check(), service.check()]);
    expect(media.selfTests).toBe(1);
  });
});

describe('HTTP API /api/system/media + /api/system/youtube-cookies (#92)', () => {
  const makeApp = () => {
    const ctx = setup({ HOST_PIN: '4321' });
    return { ...ctx, app: createApp({ config: ctx.config, jukebox: ctx.jukebox }) };
  };

  it('requires the Host PIN for every diagnostics/cookies route', async () => {
    const { app } = makeApp();
    await request(app).get('/api/system/media').expect(403);
    await request(app).post('/api/system/media/check').expect(403);
    await request(app).put('/api/system/youtube-cookies').set('Content-Type', 'text/plain').send(COOKIES).expect(403);
    await request(app).delete('/api/system/youtube-cookies').expect(403);
  });

  it('reports status, runs a check and manages cookies end to end', async () => {
    const { app, media, config } = makeApp();
    media.selfTestFailure = BOT_CHECK;

    const initial = await request(app).get('/api/system/media').set('x-host-pin', '4321').expect(200);
    expect(initial.body).toEqual({
      ytdlpVersion: 'fake',
      cookies: { present: false, updatedAt: null, sizeBytes: null },
      youtube: null,
    });

    const checked = await request(app).post('/api/system/media/check').set('x-host-pin', '4321').expect(200);
    expect(checked.body.youtube.status).toBe('bot_check');

    await request(app)
      .put('/api/system/youtube-cookies')
      .set('x-host-pin', '4321')
      .set('Content-Type', 'text/plain')
      .send('not a cookies file')
      .expect(400);
    expect(fs.existsSync(config.ytdlpCookiesFile)).toBe(false);

    media.selfTestFailure = null;
    const saved = await request(app)
      .put('/api/system/youtube-cookies')
      .set('x-host-pin', '4321')
      .set('Content-Type', 'text/plain')
      .send(COOKIES)
      .expect(200);
    expect(saved.body.cookies.present).toBe(true);
    expect(saved.body.youtube.status).toBe('ok');
    expect(fs.statSync(config.ytdlpCookiesFile).mode & 0o777).toBe(0o600);

    const removed = await request(app).delete('/api/system/youtube-cookies').set('x-host-pin', '4321').expect(200);
    expect(removed.body.cookies.present).toBe(false);
  });

  it('rejects oversized uploads with 413', async () => {
    const { app } = makeApp();
    await request(app)
      .put('/api/system/youtube-cookies')
      .set('x-host-pin', '4321')
      .set('Content-Type', 'text/plain')
      .send('x'.repeat(600 * 1024))
      .expect(413);
  });

  it('never leaks raw yt-dlp stderr in search errors', async () => {
    const { app, media } = makeApp();
    media.getVideo = async () => {
      throw new YtdlpError(BOT_CHECK);
    };
    const res = await request(app).get('/api/search').query({ q: 'https://www.youtube.com/watch?v=ePjtnSPFWK8' }).expect(200);
    expect(res.body.errors.youtube).toBe(ytdlpErrorMessage('bot_check'));
    expect(JSON.stringify(res.body)).not.toMatch(/Sign in to confirm/);
  });
});
