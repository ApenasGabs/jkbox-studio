import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createJukebox } from '../src/container.js';
import { FakeMedia, tempConfig } from './helpers.js';

const cleanups: Array<() => void> = [];

function setupApp(hostPin = '1234') {
  const config = tempConfig({ HOST_PIN: hostPin });
  const jukebox = createJukebox(config, { media: new FakeMedia(), externalClassifierLookup: false });
  cleanups.push(() => jukebox.stop());
  const app = createApp({ config, jukebox });
  return { app, jukebox };
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe('Debug API & requireHost protection', () => {
  it('protects summary, export, clear and host/settings with requireHost', async () => {
    const { app } = setupApp('1234');

    await request(app).get('/api/debug/summary').expect(403);
    await request(app).get('/api/debug/export').expect(403);
    await request(app).post('/api/debug/clear').expect(403);
    await request(app).patch('/api/host/settings').send({ debugMode: true }).expect(403);

    const cfgBefore = await request(app).get('/api/config').expect(200);
    expect(cfgBefore.body.debugMode).toBe(false);

    const toggleRes = await request(app)
      .patch('/api/host/settings')
      .set('x-host-pin', '1234')
      .send({ debugMode: true })
      .expect(200);
    expect(toggleRes.body.debugMode).toBe(true);

    const cfgAfter = await request(app).get('/api/config').expect(200);
    expect(cfgAfter.body.debugMode).toBe(true);

    const summary = await request(app).get('/api/debug/summary').set('x-host-pin', '1234').expect(200);
    expect(summary.body.enabled).toBe(true);

    const exported = await request(app)
      .get('/api/debug/export?format=jsonl')
      .set('x-host-pin', '1234')
      .expect(200);
    expect(exported.headers['content-disposition']).toContain('jkbox-debug-');

    await request(app).post('/api/debug/clear').set('x-host-pin', '1234').expect(200);
  });

  it('records client events only when active and enforces rate-limit', async () => {
    const { app } = setupApp('1234');

    // Disabled -> 204 no-op
    await request(app)
      .post('/api/debug/client-events')
      .send({ events: [{ kind: 'error', event: 'window_error', page: 'remote' }] })
      .expect(204);

    // Enable debug mode
    await request(app)
      .patch('/api/host/settings')
      .set('x-host-pin', '1234')
      .send({ debugMode: true })
      .expect(200);

    const res = await request(app)
      .post('/api/debug/client-events')
      .send({
        events: [
          {
            kind: 'error',
            event: 'window_error',
            page: 'remote',
            data: { message: 'Boom', token: 'should-redact' },
          },
          { kind: 'feature', event: 'hamburger_menu_open', page: 'remote' },
        ],
      })
      .expect(202);
    expect(res.body.recorded).toBe(2);

    const summary = await request(app).get('/api/debug/summary').set('x-host-pin', '1234').expect(200);
    expect(summary.body.errorCounts['client_error:window_error']).toBe(1);
    expect(summary.body.topFeatures.some((f: { feature: string }) => f.feature === 'hamburger_menu_open')).toBe(true);

    const exported = await request(app)
      .get('/api/debug/export?format=jsonl')
      .set('x-host-pin', '1234')
      .expect(200);
    expect(exported.text).not.toContain('should-redact');
    expect(exported.text).toContain('[REDACTED]');

    // Exhaust 30 req/min rate limit (1 already sent)
    for (let i = 0; i < 29; i++) {
      await request(app).post('/api/debug/client-events').send({ events: [] }).expect(202);
    }
    await request(app).post('/api/debug/client-events').send({ events: [] }).expect(429);
  });

  it('collects backend feature usage and HTTP 4xx/5xx errors when enabled', async () => {
    const { app } = setupApp('1234');

    await request(app)
      .patch('/api/host/settings')
      .set('x-host-pin', '1234')
      .send({ debugMode: true })
      .expect(200);

    await request(app).get('/api/search?q=queen&source=youtube').expect(200);
    await request(app).get('/api/nonexistent-route').expect(404);

    const summary = await request(app).get('/api/debug/summary').set('x-host-pin', '1234').expect(200);
    expect(summary.body.topFeatures.some((f: { feature: string }) => f.feature === 'search_youtube')).toBe(true);
    expect(summary.body.errorCounts['http_error:http_404']).toBe(1);
  });
});
