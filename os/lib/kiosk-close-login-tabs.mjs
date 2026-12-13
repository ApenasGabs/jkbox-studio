#!/usr/bin/env node
/**
 * Closes the temporary YouTube/Google login tabs of the kiosk Chromium via the local CDP HTTP
 * endpoint (#171). `--youtube-login` launches Chromium with the kiosk profile, so the new process
 * hands the URL to the already-running kiosk browser and exits right away: killing the stored PID
 * closes nothing and the YouTube page stayed on top of the jukebox. Closing by target id works.
 *
 * Never touches the kiosk page (served over plain http://127.0.0.1).
 */
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DEFAULT_CDP_PORT = 9223;
const LOGIN_URL_RE = /^https:\/\/([a-z0-9-]+\.)?(google\.com|youtube\.com)(\/|$)/i;
const KIOSK_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i;

/**
 * Returns the ids of page targets that belong to a Google/YouTube login flow.
 * @param {Array<{id?: string, type?: string, url?: string}>} targets
 * @returns {string[]}
 */
export function selectLoginTabIds(targets) {
  if (!Array.isArray(targets)) return [];
  return targets
    .filter((t) => t && t.type === 'page' && typeof t.id === 'string' && typeof t.url === 'string' && LOGIN_URL_RE.test(t.url))
    .map((t) => t.id);
}

/**
 * Returns the id of the kiosk page (plain http on loopback), or null.
 * @param {Array<{id?: string, type?: string, url?: string}>} targets
 * @returns {string | null}
 */
export function selectKioskTabId(targets) {
  if (!Array.isArray(targets)) return null;
  const kiosk = targets.find(
    (t) => t && t.type === 'page' && typeof t.id === 'string' && typeof t.url === 'string' && KIOSK_URL_RE.test(t.url),
  );
  return kiosk ? kiosk.id : null;
}

/**
 * Parses `--cdp-port <port>` (or JKBOX_YOUTUBE_LOGIN_CDP_PORT), falling back to 9223.
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 */
export function parseCdpPort(argv, env = process.env) {
  const idx = argv.indexOf('--cdp-port');
  const raw = idx >= 0 ? argv[idx + 1] : env.JKBOX_YOUTUBE_LOGIN_CDP_PORT;
  const port = Number.parseInt(raw || String(DEFAULT_CDP_PORT), 10);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_CDP_PORT;
}

/**
 * Lists the kiosk Chromium targets and closes every login tab. Best-effort: never throws.
 * @param {{cdpPort: number, fetchFn?: typeof fetch, timeoutMs?: number}} options
 * @returns {Promise<number>} number of tabs asked to close
 */
export async function closeLoginTabs({ cdpPort, fetchFn = fetch, timeoutMs = 1500 }) {
  const base = `http://127.0.0.1:${cdpPort}`;
  let ids = [];
  let kioskId = null;
  try {
    const res = await fetchFn(`${base}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return 0;
    const targets = await res.json();
    ids = selectLoginTabIds(targets);
    kioskId = selectKioskTabId(targets);
  } catch {
    return 0; // CDP unavailable: browser not running or not a kiosk host.
  }
  for (const id of ids) {
    try {
      await fetchFn(`${base}/json/close/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      // best-effort
    }
  }
  if (ids.length > 0 && kioskId) {
    try {
      // Bring the jukebox back to front once the login tab is gone.
      await fetchFn(`${base}/json/activate/${encodeURIComponent(kioskId)}`, { signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      // best-effort
    }
  }
  return ids.length;
}

/**
 * Checks whether this module is the CLI entrypoint (resolves /opt/jkbox/current symlinks).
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
  const closed = await closeLoginTabs({ cdpPort: parseCdpPort(process.argv.slice(2)) });
  if (closed > 0) process.stdout.write(`[jkbox-kiosk-browser] ${closed} aba(s) de login fechada(s) via CDP\n`);
}
