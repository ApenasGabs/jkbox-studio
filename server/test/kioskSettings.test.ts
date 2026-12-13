import http from 'node:http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import {
  DEFAULT_KIOSK_SETTINGS,
  mergeKioskSettings,
  normalizeKioskSettings,
  parseKioskSettingsPatch,
} from '../src/lib/kioskSettings.js';
import { attachRealtime } from '../src/realtime.js';
import { setup } from './helpers.js';

describe('kioskSettings — parser, persistência, autorização Host e WebSocket', () => {
  it('valida campos de PATCH /api/kiosk/settings e rejeita entradas inválidas', () => {
    expect(parseKioskSettingsPatch(null).ok).toBe(false);
    expect(parseKioskSettingsPatch({}).ok).toBe(false);
    expect(parseKioskSettingsPatch({ defaultStageView: 'invalid' }).ok).toBe(false);
    expect(parseKioskSettingsPatch({ qrAddressMode: 'wan' }).ok).toBe(false);
    expect(parseKioskSettingsPatch({ gesture: { dwellMs: 9999 } }).ok).toBe(false);
    expect(parseKioskSettingsPatch({ gesture: { minHandScale: 0.9 } }).ok).toBe(false);
    expect(parseKioskSettingsPatch({ gesture: { minHandScale: 0.02 } }).ok).toBe(false);
    expect(parseKioskSettingsPatch({ gesture: { longRange: 'yes' } }).ok).toBe(false);
    expect(parseKioskSettingsPatch({ localRadioMode: 'sim' }).ok).toBe(false);
    expect(parseKioskSettingsPatch({ localRadioDelaySec: -0.5 }).ok).toBe(false);
    expect(parseKioskSettingsPatch({ localRadioDelaySec: 15.5 }).ok).toBe(false);
    expect(parseKioskSettingsPatch({ localRadioDelaySec: Number.NaN }).ok).toBe(false);

    const radioParsed = parseKioskSettingsPatch({ localRadioMode: true, localRadioDelaySec: 6.3 });
    expect(radioParsed.ok).toBe(true);
    if (radioParsed.ok) {
      const merged = mergeKioskSettings(DEFAULT_KIOSK_SETTINGS, radioParsed.patch);
      expect(merged.localRadioMode).toBe(true);
      expect(merged.localRadioDelaySec).toBe(6.5);
    }

    const parsed = parseKioskSettingsPatch({
      defaultStageView: 'video-lyrics',
      reactionsEnabled: false,
      qrAddressMode: 'ip',
      gesture: { enabled: true, resolution: '480p', hudMode: 'compact', dwellMs: 420, minHandScale: 0.22 },
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const merged = mergeKioskSettings(DEFAULT_KIOSK_SETTINGS, parsed.patch);
      expect(merged.defaultStageView).toBe('video-lyrics');
      expect(merged.videoLyricsOverlay).toBe(true);
      expect(merged.reactionsEnabled).toBe(false);
      expect(merged.qrAddressMode).toBe('ip');
      expect(merged.gesture).toEqual({
        enabled: true,
        resolution: '480p',
        hudMode: 'compact',
        dwellMs: 420,
        minHandScale: 0.22,
        longRange: false,
      });
    }

    const longRangeParsed = parseKioskSettingsPatch({
      gesture: { enabled: true, resolution: '720p', minHandScale: 0.06, longRange: true },
    });
    expect(longRangeParsed.ok).toBe(true);
    if (longRangeParsed.ok) {
      const merged = mergeKioskSettings(DEFAULT_KIOSK_SETTINGS, longRangeParsed.patch);
      expect(merged.gesture).toEqual({
        enabled: true,
        resolution: '720p',
        hudMode: 'skeleton',
        dwellMs: 360,
        minHandScale: 0.06,
        longRange: true,
      });
    }

    // Legacy persisted SQLite payloads without longRange default safely to false
    const legacy = normalizeKioskSettings({ gesture: { enabled: true, resolution: '480p' } });
    expect(legacy.gesture.longRange).toBe(false);
    expect(legacy.gesture.resolution).toBe('480p');
  });

  it('protege PATCH /api/kiosk/settings com PIN do Host e persiste alterações no /api/config', async () => {
    const { config, jukebox } = setup({ HOST_PIN: '4242' });
    const app = createApp({ config, jukebox });

    const forbidden = await request(app)
      .patch('/api/kiosk/settings')
      .send({ defaultStageView: 'lyrics' });
    expect(forbidden.status).toBe(403);

    const bad = await request(app)
      .patch('/api/kiosk/settings')
      .set('x-host-pin', '4242')
      .send({ defaultStageView: 'nope' });
    expect(bad.status).toBe(400);

    const ok = await request(app)
      .patch('/api/kiosk/settings')
      .set('x-host-pin', '4242')
      .send({
        defaultStageView: 'video-lyrics',
        qrAddressMode: 'mdns',
        gesture: { enabled: true, hudMode: 'video' },
      });
    expect(ok.status).toBe(200);
    expect(ok.body.kioskSettings.defaultStageView).toBe('video-lyrics');
    expect(ok.body.kioskSettings.videoLyricsOverlay).toBe(true);
    expect(ok.body.kioskSettings.qrAddressMode).toBe('mdns');
    expect(ok.body.kioskSettings.gesture.enabled).toBe(true);
    expect(ok.body.kioskSettings.gesture.hudMode).toBe('video');

    const cfg = await request(app).get('/api/config');
    expect(cfg.status).toBe(200);
    expect(cfg.body.kioskSettings.defaultStageView).toBe('video-lyrics');
    expect(cfg.body.kioskSettings.gesture.enabled).toBe(true);

    // POST /api/kiosk/control com videoLyricsOverlay e reactions também sincroniza kioskSettings
    const ctrl = await request(app)
      .post('/api/kiosk/control')
      .set('x-host-pin', '4242')
      .send({ action: 'videoLyricsOverlay', value: false });
    expect(ctrl.status).toBe(200);
    expect(jukebox.kioskSettings.videoLyricsOverlay).toBe(false);
  });

  it('envia kioskSettings no state inicial do WebSocket e faz broadcast em tempo real ao atualizar', async () => {
    const { config, jukebox } = setup({ HOST_PIN: '1234' });
    const app = createApp({ config, jukebox });
    const server = http.createServer(app);
    const wss = attachRealtime(server, jukebox);

    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;

    const messages: Array<{ type: string; kioskSettings?: { defaultStageView: string; reactionsEnabled: boolean } }> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    await new Promise<void>((resolve, reject) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as (typeof messages)[number];
        messages.push(msg);
        if (msg.type === 'state') resolve();
      });
      ws.on('error', reject);
    });

    expect(messages[0]?.type).toBe('state');
    expect(messages[0]?.kioskSettings?.defaultStageView).toBe('cover');

    const updatePromise = new Promise<(typeof messages)[number]>((resolve) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as (typeof messages)[number];
        if (msg.type === 'kiosk_settings') resolve(msg);
      });
    });

    await request(app)
      .patch('/api/kiosk/settings')
      .set('x-host-pin', '1234')
      .send({ defaultStageView: 'lyrics', reactionsEnabled: false });

    const pushed = await updatePromise;
    expect(pushed.kioskSettings?.defaultStageView).toBe('lyrics');
    expect(pushed.kioskSettings?.reactionsEnabled).toBe(false);

    ws.close();
    wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
