#!/usr/bin/env node
/**
 * Watchdog leve via Chrome DevTools Protocol (CDP) para o Chromium em modo kiosk.
 * Detecta abas presas em `about:blank`, `chrome-error://` ou título vazio quando
 * o backend `/api/health` já está saudável e dispara `Page.navigate` para `KIOSK_URL`.
 */
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DEFAULT_CDP_PORT = 9223;
const DEFAULT_INTERVAL_MS = 5000;
const DEFAULT_THRESHOLD = 2;
const LOGIN_HOST_RE = /^https:\/\/([a-z0-9-]+\.)?(accounts\.google\.com|youtube\.com)(\/|$)/i;

/**
 * Parses CLI arguments for the CDP watchdog process.
 */
export function parseWatchdogArgs(argv, env = process.env) {
  let cdpPort = Number.parseInt(env.JKBOX_YOUTUBE_LOGIN_CDP_PORT || String(DEFAULT_CDP_PORT), 10);
  if (!Number.isInteger(cdpPort) || cdpPort < 1024 || cdpPort > 65535) {
    cdpPort = DEFAULT_CDP_PORT;
  }
  let kioskUrl = env.JKBOX_KIOSK_URL || '';
  let healthUrl = '';
  let powerUrl = env.JKBOX_KIOSK_POWER_URL || '';
  let intervalMs = Number.parseInt(env.JKBOX_KIOSK_WATCHDOG_INTERVAL_MS || String(DEFAULT_INTERVAL_MS), 10);
  if (!Number.isInteger(intervalMs) || intervalMs < 50) {
    intervalMs = DEFAULT_INTERVAL_MS;
  }
  let threshold = Number.parseInt(env.JKBOX_KIOSK_WATCHDOG_THRESHOLD || String(DEFAULT_THRESHOLD), 10);
  if (!Number.isInteger(threshold) || threshold < 1) {
    threshold = DEFAULT_THRESHOLD;
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--cdp-port' && i + 1 < argv.length) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) {
        cdpPort = parsed;
      }
    } else if (arg === '--kiosk-url' && i + 1 < argv.length) {
      kioskUrl = argv[++i];
    } else if (arg === '--health-url' && i + 1 < argv.length) {
      healthUrl = argv[++i];
    } else if (arg === '--power-url' && i + 1 < argv.length) {
      powerUrl = argv[++i];
    } else if (arg === '--interval-ms' && i + 1 < argv.length) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(parsed) && parsed >= 50) {
        intervalMs = parsed;
      }
    } else if (arg === '--threshold' && i + 1 < argv.length) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isInteger(parsed) && parsed >= 1) {
        threshold = parsed;
      }
    }
  }

  if (!powerUrl && healthUrl) {
    powerUrl = derivePowerUrl(healthUrl);
  }

  return { cdpPort, kioskUrl, healthUrl, powerUrl, intervalMs, threshold };
}

/**
 * Returns true if the CDP target is a candidate kiosk page (excludes DevTools,
 * extensions, non-page targets, and YouTube/Google login windows).
 */
export function isKioskTabCandidate(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.type !== 'page') return false;
  if (typeof target.webSocketDebuggerUrl !== 'string' || !target.webSocketDebuggerUrl) return false;
  const url = typeof target.url === 'string' ? target.url.trim() : '';
  if (url.startsWith('devtools://') || url.startsWith('chrome-extension://')) return false;
  if (LOGIN_HOST_RE.test(url)) return false;
  return true;
}

/**
 * Selects the primary kiosk page target from CDP `/json/list` results.
 */
export function selectKioskPage(targets, kioskUrl) {
  if (!Array.isArray(targets)) return null;
  const candidates = targets.filter(isKioskTabCandidate);
  if (candidates.length === 0) return null;

  let kioskOrigin = '';
  try {
    kioskOrigin = new URL(kioskUrl).origin;
  } catch {
    kioskOrigin = '';
  }

  if (kioskOrigin) {
    const matching = candidates.find(
      (t) => typeof t.url === 'string' && t.url.trim().startsWith(kioskOrigin),
    );
    if (matching) return matching;
  }

  return candidates[0];
}

/**
 * Returns true if the kiosk tab is stuck on `about:blank`, `chrome-error://`,
 * or has an empty title.
 */
export function isPageBroken(target) {
  if (!target || typeof target !== 'object') return true;
  const url = typeof target.url === 'string' ? target.url.trim() : '';
  const title = typeof target.title === 'string' ? target.title.trim() : '';

  if (!url) return true;
  if (url === 'about:blank' || url.startsWith('about:blank#')) return true;
  if (url.startsWith('chrome-error://')) return true;
  if (title.length === 0) return true;
  return false;
}

/**
 * Derives `/api/kiosk/power` URL from a `/api/health` URL on the same origin.
 */
export function derivePowerUrl(healthUrl) {
  if (!healthUrl) return '';
  try {
    const url = new URL(healthUrl);
    url.pathname = '/api/kiosk/power';
    url.search = '';
    return url.toString();
  } catch {
    return '';
  }
}

/**
 * Checks whether the backend reports standby mode via `/api/kiosk/power` or `/api/health`.
 */
export async function isBackendInStandby({ healthUrl = '', powerUrl = '', fetchFn = fetch } = {}) {
  const candidates = [powerUrl, healthUrl].filter(Boolean);
  for (const url of candidates) {
    try {
      const res = await fetchFn(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && (data.standby === true || data.kioskStandby === true)) {
        return true;
      }
    } catch {
      // ignore unreachable/unsupported endpoint and try next candidate
    }
  }
  return false;
}

/**
 * Checks whether `/api/health` responds HTTP 200 OK with `{ ok: true }`.
 */
export async function isBackendHealthy(healthUrl, fetchFn = fetch) {
  if (!healthUrl) return false;
  try {
    const res = await fetchFn(healthUrl, {
      redirect: 'follow',
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data && data.ok === true);
  } catch {
    return false;
  }
}

/**
 * Sends a single `Page.navigate` command over CDP WebSocket and closes cleanly.
 */
export async function sendCdpNavigate(
  wsUrl,
  targetUrl,
  { WebSocketImpl = globalThis.WebSocket, timeoutMs = 4000 } = {},
) {
  if (typeof WebSocketImpl !== 'function') {
    throw new Error('WebSocket implementation unavailable');
  }

  return new Promise((resolve, reject) => {
    const ws = new WebSocketImpl(wsUrl);
    let settled = false;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (ws.readyState === 0 || ws.readyState === 1) {
          ws.close();
        }
      } catch {
        // ignore close errors
      }
      if (err) reject(err);
      else resolve(true);
    };

    const timer = setTimeout(() => {
      finish(new Error(`CDP Page.navigate timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    ws.addEventListener('open', () => {
      try {
        ws.send(JSON.stringify({ id: 1, method: 'Page.navigate', params: { url: targetUrl } }));
      } catch (err) {
        finish(err);
      }
    });

    ws.addEventListener('message', (event) => {
      try {
        const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '');
        const msg = JSON.parse(raw);
        if (msg && msg.id === 1) {
          if (msg.error) {
            finish(new Error(msg.error.message || 'CDP Page.navigate error'));
          } else {
            finish(null);
          }
        }
      } catch {
        // ignore unrelated CDP events
      }
    });

    ws.addEventListener('error', () => {
      finish(new Error('CDP WebSocket error'));
    });

    ws.addEventListener('close', () => {
      finish(new Error('CDP WebSocket closed before response'));
    });
  });
}

/**
 * Creates a stateful watchdog tick runner that heals the kiosk tab after
 * `threshold` consecutive broken observations while `/api/health` is healthy.
 */
export function createWatchdogState({
  cdpPort,
  kioskUrl,
  healthUrl,
  powerUrl,
  threshold = DEFAULT_THRESHOLD,
  fetchFn = fetch,
  navigateFn = sendCdpNavigate,
  log = console.error,
}) {
  let consecutiveBroken = 0;
  const resolvedPowerUrl = powerUrl ?? derivePowerUrl(healthUrl);

  return async function tick() {
    let targets;
    try {
      const res = await fetchFn(`http://127.0.0.1:${cdpPort}/json/list`, {
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) {
        consecutiveBroken = 0;
        return { action: 'cdp_unavailable' };
      }
      targets = await res.json();
    } catch {
      consecutiveBroken = 0;
      return { action: 'cdp_unavailable' };
    }

    const page = selectKioskPage(targets, kioskUrl);
    if (!page) {
      consecutiveBroken = 0;
      return { action: 'no_page' };
    }

    if (!isPageBroken(page)) {
      consecutiveBroken = 0;
      return { action: 'healthy' };
    }

    if (await isBackendInStandby({ healthUrl, powerUrl: resolvedPowerUrl, fetchFn })) {
      consecutiveBroken = 0;
      return { action: 'standby' };
    }

    consecutiveBroken += 1;
    if (consecutiveBroken < threshold) {
      return { action: 'broken_pending', consecutiveBroken };
    }

    const healthy = await isBackendHealthy(healthUrl, fetchFn);
    if (!healthy) {
      return { action: 'backend_unhealthy', consecutiveBroken };
    }

    try {
      await navigateFn(page.webSocketDebuggerUrl, kioskUrl);
      consecutiveBroken = 0;
      log(
        `[jkbox-kiosk-browser] Auto-cura CDP: aba em "${page.url || 'vazia'}" (title="${page.title || ''}") redirecionada para ${kioskUrl}`,
      );
      return { action: 'healed', previousUrl: page.url || '', previousTitle: page.title || '' };
    } catch (err) {
      return {
        action: 'heal_failed',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };
}

/**
 * Starts the periodic watchdog loop until SIGTERM/SIGINT.
 */
export async function runWatchdogLoop(config) {
  if (!config.kioskUrl || !config.healthUrl) {
    console.error('[jkbox-kiosk-browser] Watchdog CDP: --kiosk-url e --health-url são obrigatórios.');
    process.exit(2);
  }

  const tick = createWatchdogState(config);
  let stopped = false;
  let running = false;

  const stop = () => {
    stopped = true;
    clearInterval(timer);
    process.exit(0);
  };

  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  const timer = setInterval(async () => {
    if (stopped || running) return;
    running = true;
    try {
      await tick();
    } finally {
      running = false;
    }
  }, config.intervalMs);
}

/**
 * Checks whether the current module is being executed as the CLI entrypoint,
 * resolving symlinks such as `/opt/jkbox/current/os/lib/kiosk-cdp-watchdog.mjs`.
 */
export function isMainModule(entryPath, moduleUrl = import.meta.url) {
  if (!entryPath) return false;
  try {
    return moduleUrl === pathToFileURL(realpathSync(entryPath)).href;
  } catch {
    return moduleUrl === pathToFileURL(entryPath).href;
  }
}

if (isMainModule(process.argv[1])) {
  runWatchdogLoop(parseWatchdogArgs(process.argv.slice(2)));
}
