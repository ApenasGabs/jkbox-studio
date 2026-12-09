import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type FetchFn = typeof fetch;

const MAX_COVER_BYTES = 5 * 1024 * 1024;
const COVER_FETCH_TIMEOUT_MS = 10_000;
const SAFE_FILENAME_RE = /^[a-f0-9]{16,64}\.(jpg|jpeg|png|webp)$/;
const LOCAL_PREFIX = '/api/covers/';

const EXT_TO_CONTENT_TYPE: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function extFromContentType(contentType: string | null): 'jpg' | 'png' | 'webp' | null {
  const mime = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpg';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return null;
}

function extFromUrl(url: string): 'jpg' | 'png' | 'webp' {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (pathname.endsWith('.png')) return 'png';
    if (pathname.endsWith('.webp')) return 'webp';
  } catch {
    // Default to jpg for opaque CDN URLs (e.g. Spotify /image/<hash>).
  }
  return 'jpg';
}

/**
 * Persists remote track cover images on local disk (`DATA_DIR/covers`) and serves them via
 * `/api/covers/<hash>.<ext>` so offline parties never lose album art (#124).
 */
export class CoverCacheService {
  private readonly inFlight = new Map<string, Promise<string | null>>();

  constructor(
    readonly coversDir: string,
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  isLocalUrl(url: string | null | undefined): boolean {
    return typeof url === 'string' && url.startsWith(LOCAL_PREFIX);
  }

  /** Returns the validated absolute path for a requested `/api/covers/:filename`, or null if missing/invalid. */
  resolveFilePath(filename: string): string | null {
    if (!SAFE_FILENAME_RE.test(filename)) return null;
    const full = path.join(this.coversDir, filename);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile() && stat.size > 0) return full;
    } catch {
      // Missing file
    }
    return null;
  }

  contentTypeFor(filePath: string): string {
    return EXT_TO_CONTENT_TYPE[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  }

  /** True when `url` points to `/api/covers/<file>` and the cached image exists and is non-empty on disk. */
  hasValidLocalFile(url: string | null | undefined): boolean {
    if (!this.isLocalUrl(url)) return false;
    return this.resolveFilePath(url!.slice(LOCAL_PREFIX.length)) !== null;
  }

  /**
   * Downloads `remoteUrl` into `coversDir` (deduplicated by hash + in-flight map) and returns
   * its local `/api/covers/<hash>.<ext>` URL, or `null` if fetching/saving fails.
   */
  async ensureDownloaded(remoteUrl: string, options: { force?: boolean; dedupeKey?: string } = {}): Promise<string | null> {
    const trimmed = remoteUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) return null;

    const hash = createHash('sha256')
      .update(options.dedupeKey?.trim() || trimmed)
      .digest('hex')
      .slice(0, 32);

    if (!options.force) {
      for (const ext of ['jpg', 'png', 'webp'] as const) {
        const existing = `${hash}.${ext}`;
        if (this.resolveFilePath(existing)) return `${LOCAL_PREFIX}${existing}`;
      }
    }

    const inflightKey = `${hash}:${options.force ? 'force' : 'reuse'}`;
    const existingPromise = this.inFlight.get(inflightKey);
    if (existingPromise) return existingPromise;

    const task = this.downloadAndStore(trimmed, hash).finally(() => {
      this.inFlight.delete(inflightKey);
    });
    this.inFlight.set(inflightKey, task);
    return task;
  }

  private async downloadAndStore(remoteUrl: string, hash: string): Promise<string | null> {
    try {
      const res = await this.fetchFn(remoteUrl, {
        headers: { Accept: 'image/webp,image/jpeg,image/png,image/*;q=0.8' },
        signal: AbortSignal.timeout(COVER_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) return null;

      const ct = res.headers.get('content-type');
      // Reject non-image responses (e.g. HTML error pages or JSON payloads).
      if (ct && !ct.toLowerCase().trim().startsWith('image/')) return null;

      const contentLength = Number(res.headers.get('content-length') ?? '0');
      if (Number.isFinite(contentLength) && contentLength > MAX_COVER_BYTES) return null;

      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length === 0 || bytes.length > MAX_COVER_BYTES) return null;

      const ext = extFromContentType(ct) ?? extFromUrl(remoteUrl);
      const filename = `${hash}.${ext}`;
      const target = path.join(this.coversDir, filename);
      fs.mkdirSync(this.coversDir, { recursive: true });
      const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
      try {
        fs.writeFileSync(tmp, bytes);
        fs.renameSync(tmp, target);
      } catch (err) {
        fs.rmSync(tmp, { force: true });
        throw err;
      }
      return `${LOCAL_PREFIX}${filename}`;
    } catch {
      return null;
    }
  }
}
