import { EventEmitter } from 'node:events';
import http from 'node:http';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { attachRealtime } from '../src/realtime.js';
import { HostAuth, memorySettings } from '../src/services/hostAuth.js';
import { MediaHealthService } from '../src/services/mediaHealth.js';
import { YoutubeRemoteLoginService, type CdpSocketLike } from '../src/services/youtubeRemoteLogin.js';
import { setup } from './helpers.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

class FakeCdpSocket extends EventEmitter implements CdpSocketLike {
  readyState: number = WebSocket.OPEN;
  sent: Array<{ id: number; method: string; params: Record<string, unknown> }> = [];
  currentUrl = 'https://accounts.google.com/ServiceLogin?service=youtube';
  cookies: Array<{ name: string; domain: string }> = [];

  constructor() {
    super();
    setTimeout(() => this.emit('open'), 5);
  }

  send(raw: string): void {
    const cmd = JSON.parse(raw) as { id: number; method: string; params?: Record<string, unknown> };
    this.sent.push({ id: cmd.id, method: cmd.method, params: cmd.params ?? {} });

    let result: unknown = {};
    if (cmd.method === 'Page.getNavigationHistory') {
      result = { currentIndex: 0, entries: [{ id: 1, url: this.currentUrl }] };
    } else if (cmd.method === 'Network.getCookies') {
      result = { cookies: this.cookies };
    }
    setTimeout(() => {
      this.emit('message', JSON.stringify({ id: cmd.id, result }));
    }, 2);
  }

  emitFrame(data = 'ZmFrZS1qcGVn') {
    this.emit(
      'message',
      JSON.stringify({
        method: 'Page.screencastFrame',
        params: {
          data,
          sessionId: 7,
          metadata: { deviceWidth: 460, deviceHeight: 740 },
        },
      }),
    );
  }

  navigateToYoutubeWithAuth() {
    this.currentUrl = 'https://www.youtube.com/';
    this.cookies = [{ name: 'LOGIN_INFO', domain: '.youtube.com' }];
    this.emit(
      'message',
      JSON.stringify({
        method: 'Page.frameNavigated',
        params: { frame: { url: 'https://www.youtube.com/' } },
      }),
    );
  }

  close(): void {
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }
}

describe('YoutubeRemoteLoginService & /ws/youtube-login (#125)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('rejects unauthenticated clients on /ws/youtube-login, forwards Host input to CDP, streams frames, and auto-completes login', async () => {
    const helperCalls: string[][] = [];
    const logs: string[] = [];
    const { config, jukebox, media } = setup({ HOST_PIN: '4321' });
    cleanups.push(() => jukebox.stop());

    const fakeCdp = new FakeCdpSocket();
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/json/list')) {
        return new Response(
          JSON.stringify([
            {
              id: 'page-1',
              type: 'page',
              url: 'https://accounts.google.com/ServiceLogin?service=youtube',
              webSocketDebuggerUrl: 'ws://127.0.0.1:9223/devtools/page/page-1',
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const mediaHealth = new MediaHealthService(media, config.ytdlpCookiesFile, (m) => logs.push(m), Date.now, {
      runKioskBrowser: async (args) => {
        helperCalls.push(args);
      },
      cdpPort: 9223,
    });
    const remoteLogin = new YoutubeRemoteLoginService(mediaHealth, {
      cdpPort: 9223,
      fetchFn: fetchMock,
      createSocket: () => fakeCdp,
      log: (m) => logs.push(m),
      authPollIntervalMs: 50,
      cookieFlushDelayMs: 10,
      connectTimeoutMs: 1000,
    });
    jukebox.mediaHealth = mediaHealth;
    jukebox.youtubeRemoteLogin = remoteLogin;

    const hostAuth = new HostAuth('4321', memorySettings(), false);
    const app = createApp({ config, jukebox, hostAuth });
    const server = http.createServer(app);
    const wss = attachRealtime(server, jukebox, { hostAuth });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const addr = server.address() as { port: number };

    // 1) Wrong PIN is rejected with close code 4403
    const badWs = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/youtube-login`);
    const badClose = new Promise<number>((resolve) => badWs.on('close', (code) => resolve(code)));
    await new Promise<void>((resolve) => badWs.on('open', resolve));
    badWs.send(JSON.stringify({ type: 'auth', pin: '0000' }));
    expect(await badClose).toBe(4403);

    // 2) Kiosk connected on `/ws` receives `youtube_login` active/inactive broadcasts
    const kioskEvents: Array<{ active: boolean }> = [];
    const kioskWs = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
    await new Promise<void>((resolve) => kioskWs.on('open', resolve));
    cleanups.push(() => kioskWs.close());
    kioskWs.on('message', (raw) => {
      const parsed = JSON.parse(String(raw)) as { type?: string; youtubeLogin?: { active: boolean } };
      if (parsed.type === 'youtube_login' && parsed.youtubeLogin) {
        kioskEvents.push(parsed.youtubeLogin);
      }
    });

    // 3) Valid Host authenticates, starts remote login, receives frames, sends click/text/key
    const hostWs = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/youtube-login`);
    cleanups.push(() => hostWs.close());
    const received: Array<Record<string, unknown>> = [];
    hostWs.on('message', (raw) => received.push(JSON.parse(String(raw)) as Record<string, unknown>));
    await new Promise<void>((resolve) => hostWs.on('open', resolve));

    hostWs.send(JSON.stringify({ type: 'auth', pin: '4321' }));
    await vi.waitFor(() => expect(received.some((m) => m.type === 'auth_ok')).toBe(true));

    hostWs.send(JSON.stringify({ type: 'start' }));
    await vi.waitFor(() =>
      expect(
        received.some((m) => m.type === 'status' && (m.status as { phase?: string })?.phase === 'ready'),
      ).toBe(true),
    );

    expect(helperCalls[0]).toEqual(['--youtube-login', '--remote-login', '--cdp-port', '9223']);
    await vi.waitFor(() => expect(kioskEvents.some((e) => e.active === true)).toBe(true));

    // Stream frame reaches `/remote`
    fakeCdp.emitFrame('aGVsbG8=');
    await vi.waitFor(() =>
      expect(received.some((m) => m.type === 'frame' && (m.frame as { data?: string })?.data === 'aGVsbG8=')).toBe(true),
    );

    // Host sends click + sensitive text + Enter key
    hostWs.send(JSON.stringify({ type: 'click', x: 120, y: 240 }));
    hostWs.send(JSON.stringify({ type: 'type', text: 'super-secret-password!' }));
    hostWs.send(JSON.stringify({ type: 'key', key: 'Enter' }));

    await vi.waitFor(() => {
      expect(fakeCdp.sent.some((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mousePressed')).toBe(
        true,
      );
      expect(fakeCdp.sent.some((c) => c.method === 'Input.insertText' && c.params.text === 'super-secret-password!')).toBe(
        true,
      );
      expect(fakeCdp.sent.some((c) => c.method === 'Input.dispatchKeyEvent' && c.params.key === 'Enter')).toBe(true);
    });

    // Sensitive text must NEVER appear in logs
    expect(logs.join('\n')).not.toContain('super-secret-password!');

    // 4) Google finishes login -> navigates to youtube.com with auth cookie -> auto-closes & notifies completed
    fakeCdp.navigateToYoutubeWithAuth();
    await vi.waitFor(() => expect(received.some((m) => m.type === 'completed')).toBe(true));
    expect(helperCalls.some((args) => args[0] === '--youtube-close')).toBe(true);
    await vi.waitFor(() => expect(kioskEvents.at(-1)?.active).toBe(false));
  });

  it('jkbox-kiosk-browser.sh --dry-run exposes localhost-only CDP flags in --remote-login mode', async () => {
    const script = path.join(REPO_ROOT, 'os', 'jkbox-kiosk-browser.sh');
    const { stdout } = await execFileAsync('bash', [script, '--dry-run', '--youtube-login', '--remote-login', '--cdp-port', '9225']);
    expect(stdout).toContain('MODE=youtube-login');
    expect(stdout).toContain('REMOTE_LOGIN=1');
    expect(stdout).toContain('CDP_PORT=9225');
    expect(stdout).toContain('REMOTE_DEBUGGING_ADDRESS=127.0.0.1');

    // Invalid CDP port is rejected
    await expect(
      execFileAsync('bash', [script, '--dry-run', '--youtube-login', '--cdp-port', '80']),
    ).rejects.toThrow();
  });
});
