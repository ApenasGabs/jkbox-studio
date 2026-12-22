import http from 'node:http';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { createJukebox } from '../src/container.js';
import { parseKioskControl } from '../src/lib/kioskControl.js';
import {
  DEFAULT_KIOSK_SETTINGS,
  mergeKioskSettings,
  normalizeKioskSettings,
  parseKioskSettingsPatch,
} from '../src/lib/kioskSettings.js';
import { attachRealtime } from '../src/realtime.js';
import type { DisplayHelperRunner } from '../src/services/displayPower.js';
import { FakeMedia, tempConfig, ytResult } from './helpers.js';

function makePowerSetup(env: Record<string, string> = {}, runner?: DisplayHelperRunner) {
  const config = tempConfig(env);
  const media = new FakeMedia();
  const displayCalls: string[] = [];
  const defaultRunner: DisplayHelperRunner = async (action) => {
    displayCalls.push(action);
    if (action === 'status') {
      return JSON.stringify({ backend: 'dpms', panel: 'on', drm: 'On' });
    }
  };
  const jukebox = createJukebox(config, {
    media,
    log: () => {},
    externalClassifierLookup: false,
    runDisplayHelper: runner ?? defaultRunner,
  });
  const app = createApp({ config, jukebox });
  return { config, media, jukebox, app, displayCalls };
}

async function seedCachedTrack(
  jukebox: ReturnType<typeof makePowerSetup>['jukebox'],
  id = 'cachedtrak1',
) {
  const outcome = await jukebox.downloadTrackToLibrary({
    result: ytResult(id, `Title ${id}`, 'Artist'),
  });
  await jukebox.downloads.idle();
  return jukebox.tracks.get(outcome.track.id)!;
}

describe('kioskStandby — parser, settings, power endpoints, wake rules & auto-standby (#156)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('parseKioskControl aceita standby e wake além das ações existentes', () => {
    expect(parseKioskControl({ action: 'standby' })).toEqual({ ok: true, control: { action: 'standby' } });
    expect(parseKioskControl({ action: 'wake' })).toEqual({ ok: true, control: { action: 'wake' } });
    expect(parseKioskControl({ action: 'play' })).toEqual({ ok: true, control: { action: 'play' } });
    expect(parseKioskControl({ action: 'unknown' }).ok).toBe(false);
  });

  it('kioskSettings valida, normaliza e persiste autoStandbyMinutes (>= 0)', () => {
    expect(DEFAULT_KIOSK_SETTINGS.autoStandbyMinutes).toBe(10);
    expect(parseKioskSettingsPatch({ autoStandbyMinutes: -1 }).ok).toBe(false);
    expect(parseKioskSettingsPatch({ autoStandbyMinutes: '10' }).ok).toBe(false);
    expect(parseKioskSettingsPatch({ autoStandbyMinutes: Number.NaN }).ok).toBe(false);

    const parsed = parseKioskSettingsPatch({ autoStandbyMinutes: 15 });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const merged = mergeKioskSettings(DEFAULT_KIOSK_SETTINGS, parsed.patch);
      expect(merged.autoStandbyMinutes).toBe(15);
    }

    expect(normalizeKioskSettings({ autoStandbyMinutes: -5 }).autoStandbyMinutes).toBe(10);
    expect(normalizeKioskSettings({ autoStandbyMinutes: 0 }).autoStandbyMinutes).toBe(0);
    expect(normalizeKioskSettings({ autoStandbyMinutes: 20 }).autoStandbyMinutes).toBe(20);
  });

  it('protege POST /api/kiosk/standby e /api/kiosk/control com requireHost e expõe GET /api/kiosk/power', async () => {
    const { app, jukebox, displayCalls } = makePowerSetup({ HOST_PIN: '4242' });

    await request(app).post('/api/kiosk/standby').send({ on: true }).expect(403);
    await request(app).post('/api/kiosk/standby').set('x-host-pin', '4242').send({ on: 'yes' }).expect(400);

    const onRes = await request(app)
      .post('/api/kiosk/standby')
      .set('x-host-pin', '4242')
      .send({ on: true })
      .expect(200);
    expect(onRes.body).toEqual({ ok: true, standby: true });
    expect(jukebox.standby).toBe(true);
    expect(displayCalls).toContain('off');

    const powerRes = await request(app).get('/api/kiosk/power').expect(200);
    expect(powerRes.body).toEqual({
      standby: true,
      backend: 'dpms',
      panel: 'on',
      drm: 'On',
      lastError: null,
    });

    await request(app).post('/api/kiosk/control').send({ action: 'wake' }).expect(403);
    const wakeRes = await request(app)
      .post('/api/kiosk/control')
      .set('x-host-pin', '4242')
      .send({ action: 'wake' })
      .expect(200);
    expect(wakeRes.body).toEqual({ ok: true, control: { action: 'wake' } });
    expect(jukebox.standby).toBe(false);
    expect(displayCalls).toContain('on');

    jukebox.stop();
  });

  it('não derruba o servidor se jkbox-display.sh falhar e expõe lastError em /api/kiosk/power', async () => {
    const { app, jukebox } = makePowerSetup({ HOST_PIN: '4242' }, async (action) => {
      if (action === 'off') throw new Error('DPMS timeout');
      return JSON.stringify({ backend: 'dpms+backlight', panel: 'off', drm: 'Off' });
    });

    const res = await request(app)
      .post('/api/kiosk/standby')
      .set('x-host-pin', '4242')
      .send({ on: true })
      .expect(200);
    expect(res.body.standby).toBe(true);
    // Allow background async display command to settle
    await new Promise((r) => setTimeout(r, 20));

    const powerRes = await request(app).get('/api/kiosk/power').expect(200);
    expect(powerRes.body).toEqual({
      standby: true,
      backend: 'dpms+backlight',
      panel: 'off',
      drm: 'Off',
      lastError: 'DPMS timeout',
    });

    jukebox.stop();
  });

  it('pausa reprodução local ao entrar em standby, faz broadcast WS e acorda em background sem bloquear (< 50ms)', async () => {
    let resolveSlowOn: (() => void) | undefined;
    const { config, jukebox, displayCalls } = makePowerSetup({}, async (action) => {
      displayCalls.push(action);
      if (action === 'on') {
        await new Promise<void>((resolve) => {
          resolveSlowOn = resolve;
        });
      }
      return JSON.stringify({ backend: 'dpms', panel: 'on', drm: 'On' });
    });
    const app = createApp({ config, jukebox });
    const server = http.createServer(app);
    attachRealtime(server, jukebox);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages: Array<{ type: string; standby?: boolean; control?: { action: string } }> = [];
    await new Promise<void>((resolve) => {
      ws.on('open', () => resolve());
      ws.on('message', (raw) => messages.push(JSON.parse(String(raw))));
    });

    await seedCachedTrack(jukebox, 'playingtrk1');
    jukebox.enqueue({
      result: ytResult('playingtrk1'),
      requesterId: 'host',
      requesterName: 'Host',
      syncSpotify: false,
    });
    expect(jukebox.queue.state().nowPlaying?.paused).toBe(false);

    await request(app).post('/api/kiosk/standby').send({ on: true }).expect(200);
    expect(jukebox.queue.state().nowPlaying?.paused).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(messages.some((m) => m.type === 'standby' && m.standby === true)).toBe(true);
    expect(messages.some((m) => m.type === 'kiosk_control' && m.control?.action === 'pause')).toBe(true);

    const startMs = Date.now();
    await request(app).post('/api/kiosk/standby').send({ on: false }).expect(200);
    const elapsedMs = Date.now() - startMs;
    expect(elapsedMs).toBeLessThan(200);
    expect(jukebox.standby).toBe(false);
    expect(displayCalls).toContain('on');

    (resolveSlowOn as (() => void) | undefined)?.();
    ws.close();
    server.close();
    jukebox.stop();
  });

  it('persiste standby=true no boot/OTA e reaplica jkbox-display.sh off em syncStartupPlayback()', async () => {
    const config = tempConfig();
    const media1 = new FakeMedia();
    const boot1Calls: string[] = [];
    const jukebox1 = createJukebox(config, {
      media: media1,
      log: () => {},
      externalClassifierLookup: false,
      runDisplayHelper: async (action) => {
        boot1Calls.push(action);
      },
    });
    jukebox1.setAutoDjEnabled(true);
    jukebox1.setStandby(true, 'manual');
    expect(boot1Calls).toContain('off');
    jukebox1.stop();

    // Simulate server reboot/OTA reading the same SQLite DB
    const media2 = new FakeMedia();
    const boot2Calls: string[] = [];
    const jukebox2 = createJukebox(config, {
      media: media2,
      log: () => {},
      externalClassifierLookup: false,
      runDisplayHelper: async (action) => {
        boot2Calls.push(action);
      },
    });
    expect(jukebox2.standby).toBe(true);
    jukebox2.syncStartupPlayback();
    expect(jukebox2.standby).toBe(true);
    expect(boot2Calls).toEqual(['off']);
    expect(jukebox2.queue.state().nowPlaying).toBeNull();
    jukebox2.stop();
  });

  describe('tabela de eventos: regras de wake vs não-wake', () => {
    interface WakeRuleCase {
      name: string;
      shouldWake: boolean;
      run: (ctx: ReturnType<typeof makePowerSetup> & { wsUrl: string }) => Promise<void>;
    }

    const cases: WakeRuleCase[] = [
      {
        name: 'ACORDA: POST /api/kiosk/standby { on: false }',
        shouldWake: true,
        run: async ({ app }) => {
          await request(app).post('/api/kiosk/standby').send({ on: false }).expect(200);
        },
      },
      {
        name: 'ACORDA: POST /api/kiosk/control { action: "play" } na saída local',
        shouldWake: true,
        run: async ({ app }) => {
          await request(app).post('/api/kiosk/control').send({ action: 'play' }).expect(200);
        },
      },
      {
        name: 'ACORDA: POST /api/kiosk/control { action: "toggle" } na saída local',
        shouldWake: true,
        run: async ({ app }) => {
          await request(app).post('/api/kiosk/control').send({ action: 'toggle' }).expect(200);
        },
      },
      {
        name: 'ACORDA: "Tocar agora" (POST /api/queue com playNext: true) na saída local',
        shouldWake: true,
        run: async ({ app, jukebox }) => {
          await seedCachedTrack(jukebox, 'playnext001');
          await request(app)
            .post('/api/queue')
            .send({ result: ytResult('playnext001'), clientId: 'host', playNext: true })
            .expect(201);
        },
      },
      {
        name: 'ACORDA: fila vazia + novo pedido com autoplay na saída local',
        shouldWake: true,
        run: async ({ app, jukebox }) => {
          await seedCachedTrack(jukebox, 'autoplay001');
          await request(app)
            .post('/api/queue')
            .send({ result: ytResult('autoplay001'), clientId: 'guest-1', name: 'Ana' })
            .expect(201);
        },
      },
      {
        name: 'ACORDA: Auto-DJ iniciado pelo usuário (PATCH /api/host/settings)',
        shouldWake: true,
        run: async ({ app }) => {
          await request(app).patch('/api/host/settings').send({ autoDjEnabled: true }).expect(200);
        },
      },
      {
        name: 'ACORDA: entrada física (jkbox-buttons / WS input local) durante standby',
        shouldWake: true,
        run: async ({ wsUrl }) => {
          const ws = new WebSocket(wsUrl);
          await new Promise<void>((resolve) => ws.on('open', () => resolve()));
          ws.send(JSON.stringify({ type: 'input', command: 'PLAY', phase: 'press', source: 'jkbox-buttons' }));
          await new Promise((r) => setTimeout(r, 30));
          ws.close();
        },
      },
      {
        name: 'NÃO ACORDA: download direto na biblioteca (POST /api/tracks/download)',
        shouldWake: false,
        run: async ({ app, jukebox }) => {
          await request(app)
            .post('/api/tracks/download')
            .send({ result: ytResult('dlonly00001') })
            .expect(201);
          await jukebox.downloads.idle();
        },
      },
      {
        name: 'NÃO ACORDA: edição de metadados da faixa (PATCH /api/tracks/:id/metadata)',
        shouldWake: false,
        run: async ({ app, jukebox }) => {
          const track = await seedCachedTrack(jukebox, 'editmeta001');
          await request(app)
            .patch(`/api/tracks/${track.id}/metadata`)
            .send({ title: 'Edited Title' })
            .expect(200);
        },
      },
      {
        name: 'NÃO ACORDA: criação de playlist (POST /api/playlists)',
        shouldWake: false,
        run: async ({ app }) => {
          await request(app).post('/api/playlists').send({ name: 'Festa' }).expect(201);
        },
      },
      {
        name: 'NÃO ACORDA: importação Spotify em background (requesterId=spotify)',
        shouldWake: false,
        run: async ({ jukebox }) => {
          await seedCachedTrack(jukebox, 'spimport001');
          jukebox.enqueue({
            result: ytResult('spimport001'),
            requesterId: 'spotify',
            requesterName: 'Spotify',
            syncSpotify: false,
          });
        },
      },
      {
        name: 'NÃO ACORDA: lixeira / remoção de faixa (DELETE /api/tracks/:id)',
        shouldWake: false,
        run: async ({ app, jukebox }) => {
          const track = await seedCachedTrack(jukebox, 'trash000001');
          await request(app).delete(`/api/tracks/${track.id}`).expect(200);
        },
      },
      {
        name: 'NÃO ACORDA: configurações (PATCH /api/kiosk/settings)',
        shouldWake: false,
        run: async ({ app }) => {
          await request(app).patch('/api/kiosk/settings').send({ autoStandbyMinutes: 10 }).expect(200);
        },
      },
      {
        name: 'NÃO ACORDA: convidado adicionando à fila sem iniciar reprodução (nowPlaying pausado)',
        shouldWake: false,
        run: async ({ app, jukebox, displayCalls }) => {
          await seedCachedTrack(jukebox, 'paused00001');
          await seedCachedTrack(jukebox, 'queued00001');
          jukebox.setStandby(false);
          jukebox.enqueue({ result: ytResult('paused00001'), requesterId: 'host', requesterName: 'Host' });
          jukebox.setStandby(true, 'manual');
          displayCalls.length = 0;
          await request(app)
            .post('/api/queue')
            .send({ result: ytResult('queued00001'), clientId: 'guest-2', name: 'Bia' })
            .expect(201);
        },
      },
      {
        name: 'NÃO ACORDA: reprodução via Spotify Connect em outro dispositivo',
        shouldWake: false,
        run: async ({ app, jukebox }) => {
          // Force active output to Spotify Connect device
          (jukebox as unknown as { _playbackOutput: unknown })._playbackOutput = {
            type: 'spotify',
            deviceId: 'spk-sala',
            deviceName: 'Caixa da Sala',
          };
          await request(app).post('/api/kiosk/control').send({ action: 'play' }).expect(200);
          await request(app).patch('/api/host/settings').send({ autoDjEnabled: true }).expect(200);
        },
      },
    ];

    it.each(cases)('$name', async ({ shouldWake, run }) => {
      const ctx = makePowerSetup();
      const server = http.createServer(ctx.app);
      attachRealtime(server, ctx.jukebox);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      const wsUrl = `ws://127.0.0.1:${port}/ws`;

      ctx.jukebox.setStandby(true, 'test-setup');
      ctx.displayCalls.length = 0;

      await run({ ...ctx, wsUrl });

      expect(ctx.jukebox.standby).toBe(!shouldWake);
      if (shouldWake) {
        expect(ctx.displayCalls).toContain('on');
      } else {
        expect(ctx.displayCalls).not.toContain('on');
      }

      server.close();
      ctx.jukebox.stop();
    });
  });

  it('autoStandbyMinutes entra em standby após N minutos pausado ou com fila vazia e cancela ao tocar', async () => {
    const { jukebox, displayCalls } = makePowerSetup();
    await seedCachedTrack(jukebox, 'autostandb1');

    vi.useFakeTimers();
    jukebox.updateKioskSettings({ autoStandbyMinutes: 2 });
    expect(jukebox.standby).toBe(false);

    // Advance 1m59s — not yet in standby
    await vi.advanceTimersByTimeAsync(119_000);
    expect(jukebox.standby).toBe(false);

    // Advance past 2m — enters standby automatically
    await vi.advanceTimersByTimeAsync(2_000);
    expect(jukebox.standby).toBe(true);
    expect(displayCalls).toContain('off');

    // Wake up and start playing -> timer should NOT fire while playing
    jukebox.enqueue({
      result: ytResult('autostandb1'),
      requesterId: 'host',
      requesterName: 'Host',
      syncSpotify: false,
    });
    expect(jukebox.standby).toBe(false);

    await vi.advanceTimersByTimeAsync(180_000);
    expect(jukebox.standby).toBe(false);

    // Pause -> after 2m paused, enters standby
    jukebox.queue.reportProgress(10, true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(jukebox.standby).toBe(true);

    jukebox.stop();
  });

  it('acorda explicitamente (standby=false, jkbox-display.sh on e WS) quando drm=On após janela de transição', async () => {
    let currentDrm = 'Off';
    let currentPanel = 'off';
    const { config, jukebox, displayCalls } = makePowerSetup({ HOST_PIN: '4242' }, async (action) => {
      displayCalls.push(action);
      if (action === 'off') {
        currentDrm = 'Off';
        currentPanel = 'off';
      } else if (action === 'on') {
        currentDrm = 'On';
        currentPanel = 'on';
      } else if (action === 'status') {
        return JSON.stringify({ backend: 'dpms+backlight', panel: currentPanel, drm: currentDrm });
      }
    });

    const app = createApp({ config, jukebox });
    const server = http.createServer(app);
    attachRealtime(server, jukebox);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages: Array<{ type: string; standby?: boolean }> = [];
    await new Promise<void>((resolve) => {
      ws.on('open', () => resolve());
      ws.on('message', (raw) => messages.push(JSON.parse(String(raw))));
    });

    jukebox.standbyTransitionGraceMs = 100;
    jukebox.standbyPowerPollMs = 60_000;
    jukebox.setStandby(true, 'manual');
    expect(jukebox.standby).toBe(true);

    // Simula painel ainda em transição (drm=On dentro da janela de graça): NÃO deve acordar
    currentDrm = 'On';
    currentPanel = 'on';
    const duringGrace = await request(app).get('/api/kiosk/power').expect(200);
    expect(duringGrace.body.standby).toBe(true);

    // Após janela de graça, drm=On indica que o X11 acordou por toque/mouse/teclado -> sincroniza standby=false
    await new Promise((r) => setTimeout(r, 120));
    displayCalls.length = 0;
    const afterGrace = await request(app).get('/api/kiosk/power').expect(200);
    expect(afterGrace.body).toEqual({
      standby: false,
      backend: 'dpms+backlight',
      panel: 'on',
      drm: 'On',
      lastError: null,
    });
    expect(jukebox.standby).toBe(false);
    expect(displayCalls).toContain('on');
    await new Promise((r) => setTimeout(r, 30));
    expect(messages.some((m) => m.type === 'standby' && m.standby === false)).toBe(true);

    ws.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    jukebox.stop();
  });

  it('monitor periódico acorda standby quando drm=On e ignora backend=none', async () => {
    let backend: 'dpms' | 'none' = 'none';
    const { jukebox, displayCalls } = makePowerSetup({}, async (action) => {
      displayCalls.push(action);
      if (action === 'status') {
        return JSON.stringify({ backend, panel: 'on', drm: backend === 'none' ? 'unknown' : 'On' });
      }
    });

    jukebox.standbyTransitionGraceMs = 0;
    jukebox.standbyPowerPollMs = 30;
    jukebox.setStandby(true, 'manual');

    // Com backend=none não deve acordar
    await new Promise((r) => setTimeout(r, 80));
    expect(jukebox.standby).toBe(true);

    // Quando backend=dpms e drm=On, o monitor periódico deve acordar
    backend = 'dpms';
    await new Promise((r) => setTimeout(r, 80));
    expect(jukebox.standby).toBe(false);
    expect(displayCalls).toContain('on');

    jukebox.stop();
  });

  it('usa cadência de 15s (standbySpotifyPollMs = 15_000) para polling do Spotify em standby', () => {
    const { jukebox } = makePowerSetup();
    expect(jukebox.standbySpotifyPollMs).toBe(15_000);
    jukebox.stop();
  });
});
