import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { MediaHealthService } from '../src/services/mediaHealth.js';
import {
  selectKioskTabId,
  selectLoginTabIds,
  YoutubeRemoteLoginService,
  type CdpSocketLike,
} from '../src/services/youtubeRemoteLogin.js';
import {
  closeLoginTabs,
  parseCdpPort,
  selectKioskTabId as selectKioskFromHelper,
  selectLoginTabIds as selectFromHelper,
} from '../../os/lib/kiosk-close-login-tabs.mjs';

const KIOSK = { id: 'kiosk', type: 'page', url: 'http://127.0.0.1/?kiosk=1', webSocketDebuggerUrl: 'ws://kiosk' };
const YT_HOME = { id: 'yt', type: 'page', url: 'https://www.youtube.com/', webSocketDebuggerUrl: 'ws://yt' };

/** Fake CDP HTTP endpoint: /json/list, /json/close/<id>, /json/new. */
function fakeCdpHttp(initial: Array<Record<string, string>>) {
  const targets = [...initial];
  const closed: string[] = [];
  const activated: string[] = [];
  const fetchFn = vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url.endsWith('/json/list')) return new Response(JSON.stringify(targets), { status: 200 });
    const close = url.match(/\/json\/close\/(.+)$/);
    if (close) {
      const id = decodeURIComponent(close[1]!);
      closed.push(id);
      const idx = targets.findIndex((t) => t.id === id);
      if (idx >= 0) targets.splice(idx, 1);
      return new Response('Target is closing', { status: 200 });
    }
    const activate = url.match(/\/json\/activate\/(.+)$/);
    if (activate) {
      activated.push(decodeURIComponent(activate[1]!));
      return new Response('Target activated', { status: 200 });
    }
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchFn, targets, closed, activated };
}

class FakeCdpSocket extends EventEmitter implements CdpSocketLike {
  readyState: number = WebSocket.OPEN;
  methods: string[] = [];
  currentUrl = 'https://accounts.google.com/ServiceLogin?service=youtube';
  cookies: Array<{ name: string; domain: string }> = [];
  constructor() {
    super();
    setTimeout(() => this.emit('open'), 2);
  }
  send(raw: string): void {
    const cmd = JSON.parse(raw) as { id: number; method: string };
    this.methods.push(cmd.method);
    let result: unknown = {};
    if (cmd.method === 'Page.getNavigationHistory') result = { currentIndex: 0, entries: [{ url: this.currentUrl }] };
    else if (cmd.method === 'Network.getCookies') result = { cookies: this.cookies };
    setTimeout(() => this.emit('message', JSON.stringify({ id: cmd.id, result })), 1);
  }
  close(): void {
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }
}

function fakeMediaHealth() {
  return {
    cdpPort: 9223,
    startTvLogin: vi.fn(async () => ({})),
    finishTvLogin: vi.fn(async () => ({ youtube: { status: 'ok' }, kioskLogin: { connected: true } })),
    cancelTvLogin: vi.fn(async () => ({})),
    status: vi.fn(async () => ({})),
  };
}

const until = async (cond: () => boolean, timeoutMs = 2000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('Login do YouTube na TV não fica preso na tela (#171)', () => {
  it('selectLoginTabIds pega só abas https de Google/YouTube e nunca o kiosk', () => {
    const targets = [
      KIOSK,
      YT_HOME,
      { id: 'acc', type: 'page', url: 'https://accounts.google.com/ServiceLogin?x=1' },
      { id: 'other', type: 'page', url: 'https://example.com/' },
      { id: 'sw', type: 'service_worker', url: 'https://www.youtube.com/sw.js' },
      { id: 'fake', type: 'page', url: 'https://youtube.com.evil.example/' },
    ];
    expect(selectLoginTabIds(targets)).toEqual(['yt', 'acc']);
    expect(selectFromHelper(targets)).toEqual(['yt', 'acc']);
    expect(selectKioskTabId(targets)).toBe('kiosk');
    expect(selectKioskFromHelper(targets)).toBe('kiosk');
    expect(selectKioskTabId([YT_HOME, { id: 'x', type: 'page', url: 'http://evil.example/' }])).toBeNull();
  });

  it('concluir fecha a aba do YouTube criada por repasse ao kiosk (não "dedicada") e mantém o kiosk', async () => {
    const cdp = fakeCdpHttp([KIOSK, { ...YT_HOME, url: 'https://accounts.google.com/ServiceLogin', id: 'login' }]);
    const sock = new FakeCdpSocket();
    const mh = fakeMediaHealth();
    const svc = new YoutubeRemoteLoginService(mh as unknown as MediaHealthService, {
      fetchFn: cdp.fetchFn,
      createSocket: () => sock,
      authPollIntervalMs: 20,
      cookieFlushDelayMs: 0,
      connectTimeoutMs: 500,
    });
    await svc.startSession();
    sock.currentUrl = 'https://www.youtube.com/';
    sock.cookies = [{ name: 'LOGIN_INFO', domain: '.youtube.com' }];
    await until(() => mh.finishTvLogin.mock.calls.length > 0);
    expect(cdp.closed).toContain('login');
    expect(cdp.closed).not.toContain('kiosk');
    expect(cdp.targets.map((t) => t.id)).toEqual(['kiosk']);
    expect(cdp.activated).toEqual(['kiosk']); // jukebox volta para a frente
    svc.stop();
  });

  it('cancelar fecha as abas de login e NÃO vira conclusão quando o socket cai', async () => {
    const cdp = fakeCdpHttp([KIOSK, { ...YT_HOME, id: 'login', url: 'https://accounts.google.com/ServiceLogin' }]);
    const sock = new FakeCdpSocket();
    const mh = fakeMediaHealth();
    const svc = new YoutubeRemoteLoginService(mh as unknown as MediaHealthService, {
      fetchFn: cdp.fetchFn,
      createSocket: () => sock,
      authPollIntervalMs: 0,
      cookieFlushDelayMs: 0,
      connectTimeoutMs: 500,
    });
    await svc.startSession();
    await svc.cancelSession();
    expect(cdp.closed).toContain('login');
    expect(mh.cancelTvLogin).toHaveBeenCalledOnce();
    await new Promise((r) => setTimeout(r, 30));
    expect(mh.finishTvLogin).not.toHaveBeenCalled();
    expect(svc.status.active).toBe(false);
    svc.stop();
  });

  it('modo TV observa sem espelhar, conclui sozinho com cookies e fecha a aba', async () => {
    const cdp = fakeCdpHttp([KIOSK, { ...YT_HOME, id: 'login', url: 'https://accounts.google.com/ServiceLogin' }]);
    const sock = new FakeCdpSocket();
    const mh = fakeMediaHealth();
    const svc = new YoutubeRemoteLoginService(mh as unknown as MediaHealthService, {
      fetchFn: cdp.fetchFn,
      createSocket: () => sock,
      authPollIntervalMs: 20,
      cookieFlushDelayMs: 0,
      connectTimeoutMs: 500,
    });
    const st = await svc.watchTvLogin();
    expect(st).toMatchObject({ active: true, phase: 'ready' });
    expect(mh.startTvLogin).not.toHaveBeenCalled(); // a rota já abriu a janela
    expect(sock.methods).not.toContain('Page.startScreencast');
    expect(sock.methods).not.toContain('Emulation.setDeviceMetricsOverride');
    // ainda no Google: não conclui
    await new Promise((r) => setTimeout(r, 60));
    expect(mh.finishTvLogin).not.toHaveBeenCalled();
    sock.currentUrl = 'https://www.youtube.com/';
    sock.cookies = [{ name: 'SAPISID', domain: '.google.com' }];
    await until(() => mh.finishTvLogin.mock.calls.length > 0);
    expect(cdp.closed).toEqual(['login']);
    expect(svc.status).toMatchObject({ active: false, phase: 'done' });
    svc.stop();
  });

  it('tocar "Entrar pela TV" de novo durante o modo TV não conclui nem fecha a aba nova (regressão da revisão)', async () => {
    const cdp = fakeCdpHttp([KIOSK, { ...YT_HOME, id: 'login', url: 'https://accounts.google.com/ServiceLogin' }]);
    const sock = new FakeCdpSocket();
    const mh = fakeMediaHealth();
    const svc = new YoutubeRemoteLoginService(mh as unknown as MediaHealthService, {
      fetchFn: cdp.fetchFn,
      createSocket: () => sock,
      authPollIntervalMs: 0,
      cookieFlushDelayMs: 0,
      connectTimeoutMs: 500,
    });
    await svc.watchTvLogin();
    // A rota chama prepareForTvLogin() ANTES do script, que fecha a aba observada (o socket cai).
    svc.prepareForTvLogin();
    sock.close();
    await new Promise((r) => setTimeout(r, 30));
    expect(mh.finishTvLogin).not.toHaveBeenCalled();
    expect(cdp.closed).toEqual([]);
    expect(svc.status).toMatchObject({ active: false, phase: 'idle' });
    svc.stop();
  });

  it('pedir o espelho no celular enquanto o modo TV conecta sobe a sessão remota completa (screencast)', async () => {
    const cdp = fakeCdpHttp([KIOSK, { ...YT_HOME, id: 'login', url: 'https://accounts.google.com/ServiceLogin' }]);
    const sockets: FakeCdpSocket[] = [];
    const mh = fakeMediaHealth();
    const svc = new YoutubeRemoteLoginService(mh as unknown as MediaHealthService, {
      fetchFn: cdp.fetchFn,
      createSocket: () => {
        const s = new FakeCdpSocket();
        sockets.push(s);
        return s;
      },
      authPollIntervalMs: 0,
      cookieFlushDelayMs: 0,
      connectTimeoutMs: 500,
    });
    const watching = svc.watchTvLogin();
    const remote = await svc.startSession();
    await watching;
    expect(remote).toMatchObject({ active: true, phase: 'ready' });
    expect(mh.startTvLogin).toHaveBeenCalledWith({ remote: true });
    expect(sockets.at(-1)!.methods).toContain('Page.startScreencast');
    svc.stop();
  });

  it('modo TV não abre aba própria: espera a janela aberta pelo script e falha limpo se ela não aparecer', async () => {
    const cdp = fakeCdpHttp([KIOSK]);
    const mh = fakeMediaHealth();
    const logs: string[] = [];
    const svc = new YoutubeRemoteLoginService(mh as unknown as MediaHealthService, {
      fetchFn: cdp.fetchFn,
      createSocket: () => new FakeCdpSocket(),
      connectTimeoutMs: 120,
      log: (m) => logs.push(m),
    });
    await expect(svc.watchTvLogin()).rejects.toThrow();
    expect(svc.status).toMatchObject({ active: false, phase: 'error' });
    expect(logs.some((l) => l.includes('acompanhar o login na TV'))).toBe(true);
    expect(cdp.closed).toEqual([]);
  });

  it('helper .mjs fecha as abas de login via CDP e ignora CDP indisponível', async () => {
    const cdp = fakeCdpHttp([KIOSK, YT_HOME]);
    await expect(closeLoginTabs({ cdpPort: 9223, fetchFn: cdp.fetchFn })).resolves.toBe(1);
    expect(cdp.closed).toEqual(['yt']);
    expect(cdp.activated).toEqual(['kiosk']);
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    await expect(closeLoginTabs({ cdpPort: 9223, fetchFn: down })).resolves.toBe(0);
    expect(parseCdpPort(['--cdp-port', '9333'], {})).toBe(9333);
    expect(parseCdpPort(['--cdp-port', '80'], {})).toBe(9223);
    expect(parseCdpPort([], { JKBOX_YOUTUBE_LOGIN_CDP_PORT: '9400' })).toBe(9400);
  });
});
