import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import {
  createWatchdogState,
  isPageBroken,
  selectKioskPage,
  sendCdpNavigate,
} from '../../os/lib/kiosk-cdp-watchdog.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const BROWSER_SCRIPT = path.join(REPO_ROOT, 'os', 'jkbox-kiosk-browser.sh');

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe('os/jkbox-kiosk-browser.sh & os/lib/kiosk-cdp-watchdog.mjs (#132)', () => {
  it('preserves --dry-run output for PORT=3000 without KIOSK_PREFER_PORT_80', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-kiosk-dry-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const env3000 = path.join(tmp, 'jkbox.env');
    fs.writeFileSync(env3000, 'PORT=3000\n');

    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv.PORT;
    delete cleanEnv.JKBOX_KIOSK_URL;
    delete cleanEnv.KIOSK_PREFER_PORT_80;
    delete cleanEnv.LEGACY_REDIRECT_PORT;

    const { stdout } = await execFileAsync('bash', [BROWSER_SCRIPT, '--dry-run'], {
      env: { ...cleanEnv, JKBOX_ENV_FILE: env3000 },
    });
    expect(stdout).toContain('KIOSK_URL=http://127.0.0.1:3000/?kiosk=1');
    expect(stdout).toContain('HEALTH_URL=http://127.0.0.1:3000/api/health');
  });

  it('prioritizes port 80 before PORT=3000 and LEGACY_REDIRECT_PORT during real boot', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-kiosk-port80-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const envFile = path.join(tmp, 'jkbox.env');
    fs.writeFileSync(envFile, 'PORT=3000\nLEGACY_REDIRECT_PORT=3000\n');

    const curlLog = path.join(tmp, 'curl.log');
    const browserLog = path.join(tmp, 'browser.log');

    const mockCurl = path.join(tmp, 'mock-curl');
    fs.writeFileSync(
      mockCurl,
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "${curlLog}"
url="\${@: -1}"
if [ "$url" = "http://127.0.0.1/api/health" ]; then
  printf '{"ok":true,"version":"0.1.0","downloadsActive":0}'
  exit 0
fi
exit 7
`,
      { mode: 0o755 },
    );

    const mockBrowser = path.join(tmp, 'mock-browser');
    fs.writeFileSync(
      mockBrowser,
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${browserLog}"
exit 0
`,
      { mode: 0o755 },
    );

    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv.PORT;
    delete cleanEnv.JKBOX_KIOSK_URL;
    delete cleanEnv.KIOSK_PREFER_PORT_80;
    delete cleanEnv.LEGACY_REDIRECT_PORT;

    await execFileAsync('bash', [BROWSER_SCRIPT], {
      env: {
        ...cleanEnv,
        JKBOX_ENV_FILE: envFile,
        JKBOX_CURL_BIN: mockCurl,
        JKBOX_BROWSER_BIN: mockBrowser,
        JKBOX_NODE_BIN: '',
        JKBOX_CHROMIUM_PROFILE_DIR: path.join(tmp, 'profile'),
        JKBOX_KIOSK_MAX_RUNS: '1',
      },
    });

    const curlCalls = fs.readFileSync(curlLog, 'utf8').trim().split('\n');
    expect(curlCalls[0]).toContain('-fsSL');
    expect(curlCalls[0]).toContain('http://127.0.0.1/api/health');

    const browserArgs = fs.readFileSync(browserLog, 'utf8');
    expect(browserArgs).toContain('http://127.0.0.1/?kiosk=1');
    expect(browserArgs).not.toContain('http://127.0.0.1:3000/?kiosk=1');
  });

  it('waits resiliently until /api/health returns { ok: true } without launching Chromium prematurely', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-kiosk-wait-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    let healthChecks = 0;
    let browserLaunchTime = 0;
    let healthyResponseTime = 0;

    const server = http.createServer((req, res) => {
      if (req.url === '/api/health') {
        healthChecks += 1;
        if (healthChecks < 3) {
          res.writeHead(503, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        healthyResponseTime = Date.now();
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, version: '0.1.0', downloadsActive: 0 }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const addr = server.address() as { port: number };

    const envFile = path.join(tmp, 'jkbox.env');
    fs.writeFileSync(envFile, `PORT=${addr.port}\n`);

    const browserLog = path.join(tmp, 'browser.log');
    const mockBrowser = path.join(tmp, 'mock-browser');
    fs.writeFileSync(
      mockBrowser,
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${browserLog}"
exit 0
`,
      { mode: 0o755 },
    );

    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv.PORT;
    delete cleanEnv.JKBOX_KIOSK_URL;
    delete cleanEnv.KIOSK_PREFER_PORT_80;
    delete cleanEnv.LEGACY_REDIRECT_PORT;

    await execFileAsync('bash', [BROWSER_SCRIPT], {
      env: {
        ...cleanEnv,
        JKBOX_ENV_FILE: envFile,
        JKBOX_BROWSER_BIN: mockBrowser,
        JKBOX_NODE_BIN: '',
        JKBOX_CHROMIUM_PROFILE_DIR: path.join(tmp, 'profile'),
        JKBOX_KIOSK_HEALTH_INTERVAL_SEC: '0.05',
        JKBOX_KIOSK_MAX_RUNS: '1',
      },
    });

    browserLaunchTime = fs.statSync(browserLog).mtimeMs;
    expect(healthChecks).toBeGreaterThanOrEqual(3);
    expect(healthyResponseTime).toBeGreaterThan(0);
    expect(browserLaunchTime).toBeGreaterThanOrEqual(healthyResponseTime - 20);
    expect(fs.readFileSync(browserLog, 'utf8')).toContain(`http://127.0.0.1:${addr.port}/?kiosk=1`);
  });

  it('detects broken pages, ignores YouTube login tabs, and heals via CDP Page.navigate after 2 checks', async () => {
    expect(isPageBroken({ url: 'about:blank', title: '' })).toBe(true);
    expect(isPageBroken({ url: 'chrome-error://chromewebdata/', title: '127.0.0.1' })).toBe(true);
    expect(isPageBroken({ url: 'http://127.0.0.1/?kiosk=1', title: '' })).toBe(true);
    expect(isPageBroken({ url: 'http://127.0.0.1/?kiosk=1', title: 'jkbox-studio' })).toBe(false);

    const targetsWithLogin = [
      { type: 'service_worker', url: 'http://127.0.0.1/sw.js', webSocketDebuggerUrl: 'ws://127.0.0.1:9223/sw' },
      {
        type: 'page',
        url: 'https://accounts.google.com/ServiceLogin?service=youtube',
        title: '',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9223/devtools/page/login',
      },
      {
        type: 'page',
        url: 'about:blank',
        title: '',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9223/devtools/page/kiosk',
      },
    ];
    expect(selectKioskPage(targetsWithLogin, 'http://127.0.0.1/?kiosk=1')?.webSocketDebuggerUrl).toBe(
      'ws://127.0.0.1:9223/devtools/page/kiosk',
    );

    const onlyLoginTarget = [
      {
        type: 'page',
        url: 'https://www.youtube.com/',
        title: '',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9223/devtools/page/yt',
      },
    ];
    expect(selectKioskPage(onlyLoginTarget, 'http://127.0.0.1/?kiosk=1')).toBeNull();

    // Real WebSocket CDP server test
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => wss.once('listening', resolve));
    cleanups.push(() => new Promise<void>((resolve) => wss.close(() => resolve())));
    const wsPort = (wss.address() as { port: number }).port;
    const receivedNavigations: Array<{ method: string; url: string }> = [];

    wss.on('connection', (socket) => {
      socket.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.method === 'Page.navigate') {
          receivedNavigations.push({ method: msg.method, url: msg.params?.url });
          socket.send(JSON.stringify({ id: msg.id, result: { frameId: 'main' } }));
        }
      });
    });

    let currentTargets = [
      {
        type: 'page',
        url: 'about:blank',
        title: '',
        webSocketDebuggerUrl: `ws://127.0.0.1:${wsPort}/devtools/page/1`,
      },
    ];
    let backendOk = false;

    const fakeFetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/json/list')) {
        return new Response(JSON.stringify(currentTargets), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/health')) {
        return new Response(JSON.stringify({ ok: backendOk }), {
          status: backendOk ? 200 : 503,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const tick = createWatchdogState({
      cdpPort: 9223,
      kioskUrl: 'http://127.0.0.1/?kiosk=1',
      healthUrl: 'http://127.0.0.1/api/health',
      threshold: 2,
      fetchFn: fakeFetch,
      navigateFn: sendCdpNavigate,
      log: () => {},
    });

    // Check 1: broken pending
    expect((await tick()).action).toBe('broken_pending');
    expect(receivedNavigations).toHaveLength(0);

    // Check 2 while backend unhealthy: does not navigate
    expect((await tick()).action).toBe('backend_unhealthy');
    expect(receivedNavigations).toHaveLength(0);

    // Check 3 when backend healthy: heals via Page.navigate
    backendOk = true;
    expect((await tick()).action).toBe('healed');
    expect(receivedNavigations).toEqual([{ method: 'Page.navigate', url: 'http://127.0.0.1/?kiosk=1' }]);

    // Check 4 when page is healthy: no-op
    currentTargets = [
      {
        type: 'page',
        url: 'http://127.0.0.1/?kiosk=1',
        title: 'jkbox-studio',
        webSocketDebuggerUrl: `ws://127.0.0.1:${wsPort}/devtools/page/1`,
      },
    ];
    expect((await tick()).action).toBe('healthy');
    expect(receivedNavigations).toHaveLength(1);
  });

  it('spawns CDP watchdog in background and cleans up child processes without orphans on SIGTERM', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-kiosk-e2e-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const navigatedUrls: string[] = [];
    const wss = new WebSocketServer({ noServer: true });
    wss.on('connection', (socket) => {
      socket.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.method === 'Page.navigate') {
          navigatedUrls.push(msg.params?.url);
          socket.send(JSON.stringify({ id: msg.id, result: { frameId: 'main' } }));
        }
      });
    });

    let cdpPort = 0;
    const cdpServer = http.createServer((req, res) => {
      if (req.url === '/json/list' || req.url === '/json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              type: 'page',
              url: 'about:blank',
              title: '',
              webSocketDebuggerUrl: `ws://127.0.0.1:${cdpPort}/devtools/page/main`,
            },
          ]),
        );
        return;
      }
      res.writeHead(404).end();
    });
    cdpServer.on('upgrade', (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    });
    await new Promise<void>((resolve) => cdpServer.listen(0, '127.0.0.1', resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          wss.close();
          cdpServer.close(() => resolve());
        }),
    );
    cdpPort = (cdpServer.address() as { port: number }).port;

    const healthServer = http.createServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => healthServer.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => healthServer.close(() => resolve())));
    const healthPort = (healthServer.address() as { port: number }).port;

    const envFile = path.join(tmp, 'jkbox.env');
    fs.writeFileSync(envFile, `PORT=${healthPort}\n`);

    const browserPidFile = path.join(tmp, 'browser.pid');
    const mockBrowser = path.join(tmp, 'mock-browser');
    fs.writeFileSync(
      mockBrowser,
      `#!/usr/bin/env bash
printf '%s\\n' "$$" > "${browserPidFile}"
trap 'exit 0' TERM INT
while true; do sleep 0.1; done
`,
      { mode: 0o755 },
    );

    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv.PORT;
    delete cleanEnv.JKBOX_KIOSK_URL;
    delete cleanEnv.KIOSK_PREFER_PORT_80;
    delete cleanEnv.LEGACY_REDIRECT_PORT;

    const child = spawn('bash', [BROWSER_SCRIPT, '--cdp-port', String(cdpPort)], {
      env: {
        ...cleanEnv,
        JKBOX_ENV_FILE: envFile,
        JKBOX_BROWSER_BIN: mockBrowser,
        JKBOX_CHROMIUM_PROFILE_DIR: path.join(tmp, 'profile'),
        JKBOX_KIOSK_HEALTH_INTERVAL_SEC: '0.05',
        JKBOX_KIOSK_WATCHDOG_INTERVAL_MS: '60',
        JKBOX_KIOSK_WATCHDOG_THRESHOLD: '2',
      },
      stdio: 'ignore',
    });

    const deadline = Date.now() + 5000;
    while (navigatedUrls.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(navigatedUrls).toContain(`http://127.0.0.1:${healthPort}/?kiosk=1`);

    const browserPid = Number.parseInt(fs.readFileSync(browserPidFile, 'utf8').trim(), 10);
    expect(Number.isInteger(browserPid)).toBe(true);

    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      setTimeout(resolve, 3000);
    });

    // Verify mock browser process was terminated cleanly (no orphan)
    let stillAlive = true;
    try {
      process.kill(browserPid, 0);
    } catch {
      stillAlive = false;
    }
    expect(stillAlive).toBe(false);
  });

  it('inicia o loop do kiosk-cdp-watchdog.mjs quando invocado através de um symlink (/opt/jkbox/current)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-watchdog-symlink-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const repoRoot = path.resolve(path.dirname(BROWSER_SCRIPT), '..');
    const currentLink = path.join(tmp, 'current');
    fs.symlinkSync(repoRoot, currentLink, 'dir');

    const symlinkedWatchdog = path.join(currentLink, 'os', 'lib', 'kiosk-cdp-watchdog.mjs');
    const child = spawn(
      process.execPath,
      [
        symlinkedWatchdog,
        '--cdp-port',
        '65432',
        '--kiosk-url',
        'http://127.0.0.1/?kiosk=1',
        '--health-url',
        'http://127.0.0.1/api/health',
        '--interval-ms',
        '100',
      ],
      { stdio: 'ignore' },
    );

    let exitedEarly = false;
    child.once('exit', () => {
      exitedEarly = true;
    });

    await new Promise((r) => setTimeout(r, 350));
    expect(exitedEarly).toBe(false);

    const exitPromise = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
      setTimeout(() => resolve(null), 3000);
    });
    child.kill('SIGTERM');
    const exitCode = await exitPromise;
    expect(exitCode).toBe(0);
  });

  it('does not heal or reload Chromium when backend is in standby (/api/kiosk/power or /api/health)', async () => {
    let standbyViaPower = true;
    let standbyViaHealth = false;
    let navigateCalls = 0;

    const fakeFetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/json/list')) {
        return new Response(
          JSON.stringify([
            {
              type: 'page',
              url: 'about:blank',
              title: '',
              webSocketDebuggerUrl: 'ws://127.0.0.1:9223/devtools/page/1',
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/kiosk/power')) {
        return new Response(JSON.stringify({ standby: standbyViaPower }), {
          status: standbyViaPower ? 200 : 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/health')) {
        return new Response(JSON.stringify({ ok: true, standby: standbyViaHealth }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const tick = createWatchdogState({
      cdpPort: 9223,
      kioskUrl: 'http://127.0.0.1/?kiosk=1',
      healthUrl: 'http://127.0.0.1/api/health',
      threshold: 2,
      fetchFn: fakeFetch,
      navigateFn: async () => {
        navigateCalls += 1;
        return true;
      },
      log: () => {},
    });

    // Standby reported via /api/kiosk/power -> never heals
    expect((await tick()).action).toBe('standby');
    expect((await tick()).action).toBe('standby');
    expect((await tick()).action).toBe('standby');
    expect(navigateCalls).toBe(0);

    // Standby reported via /api/health even if /api/kiosk/power is 404
    standbyViaPower = false;
    standbyViaHealth = true;
    expect((await tick()).action).toBe('standby');
    expect(navigateCalls).toBe(0);

    // Once standby exits and page remains broken, normal threshold + heal resumes
    standbyViaHealth = false;
    expect((await tick()).action).toBe('broken_pending');
    expect((await tick()).action).toBe('healed');
    expect(navigateCalls).toBe(1);
  });
});
