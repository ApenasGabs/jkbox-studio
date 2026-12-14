import fs from 'node:fs';
import path from 'node:path';
import type { Settings } from '../db.js';

export type DebugEventCategory =
  | 'feature'
  | 'http_error'
  | 'ytdlp_error'
  | 'spotify'
  | 'client_error'
  | 'health'
  | 'system';

export type DebugEventLevel = 'info' | 'warn' | 'error';

export interface DebugEvent {
  ts: string;
  category: DebugEventCategory;
  event: string;
  level: DebugEventLevel;
  data?: Record<string, unknown>;
}

export interface DebugSummary {
  enabled: boolean;
  source: 'env' | 'settings';
  totalEvents: number;
  totalSizeBytes: number;
  fileCount: number;
  topFeatures: Array<{ feature: string; count: number }>;
  errorCounts: Record<string, number>;
  recentErrors: DebugEvent[];
  lastHealth: DebugEvent | null;
  liveHealth?: Record<string, unknown>;
}

export interface DebugLoggerOptions {
  logsDir: string;
  settings?: Settings;
  envOverride?: boolean | null;
  maxAgeDays?: number;
  maxTotalBytes?: number;
  rotateEveryWrites?: number;
  now?: () => Date;
}

const SETTING_KEY = 'debug_mode';
const DEFAULT_MAX_AGE_DAYS = 7;
const DEFAULT_MAX_TOTAL_BYTES = 20 * 1024 * 1024; // 20 MB
const DEFAULT_ROTATE_EVERY_WRITES = 50;
const MAX_STRING_LENGTH = 2000;
const MAX_RECENT_ERRORS = 50;
const MAX_TOP_FEATURES = 20;

const DEBUG_FILE_RE = /^debug-(\d{4}-\d{2}-\d{2})\.jsonl$/;

const SENSITIVE_KEY_RE =
  /(pass(word)?|pin|host_?pin|token|secret|cookie|set-cookie|authorization|api_?key|credential|private_?key|session_?id)/i;

function sanitizeString(value: string): string {
  let out = value;
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]');
  out = out.replace(
    /([?&](?:access_token|refresh_token|id_token|token|pin|host_pin|secret|client_secret|code|radio_token|api_key)=)[^&\s#]+/gi,
    '$1[REDACTED]',
  );
  out = out.replace(
    /\b((?:HOST_PIN|RADIO_TOKEN|SPOTIFY_CLIENT_SECRET|ACCESS_TOKEN|REFRESH_TOKEN|AUTHORIZATION|X-HOST-PIN)\s*[:=]\s*)([^\s,;]+)/gi,
    '$1[REDACTED]',
  );
  if (out.length > MAX_STRING_LENGTH) {
    out = `${out.slice(0, MAX_STRING_LENGTH)}...[truncated]`;
  }
  return out;
}

export function sanitizeDebugValue(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    const stackLines = value.stack ? value.stack.split('\n').slice(0, 4).join('\n') : undefined;
    return {
      name: value.name,
      message: sanitizeString(value.message),
      ...(stackLines ? { stack: sanitizeString(stackLines) } : {}),
    };
  }
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return '[Circular]';
  if (depth > 6) return '[MaxDepth]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeDebugValue(item, seen, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = sanitizeDebugValue(val, seen, depth + 1);
    }
  }
  return out;
}

export function sanitizeDebugData(data?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!data) return undefined;
  const sanitized = sanitizeDebugValue(data);
  return sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)
    ? (sanitized as Record<string, unknown>)
    : undefined;
}

export class DebugLogger {
  private readonly logsDir: string;
  private readonly settings?: Settings;
  private readonly envOverride: boolean | null;
  private readonly maxAgeDays: number;
  private readonly maxTotalBytes: number;
  private readonly rotateEveryWrites: number;
  private readonly now: () => Date;

  private enabled: boolean;
  private dirReady = false;
  private writesSinceRotate = 0;
  private lastWrittenDate = '';

  constructor(options: DebugLoggerOptions) {
    this.logsDir = options.logsDir;
    this.settings = options.settings;
    this.envOverride = options.envOverride ?? null;
    this.maxAgeDays = Math.max(1, options.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS);
    this.maxTotalBytes = Math.max(1024, options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES);
    this.rotateEveryWrites = Math.max(1, options.rotateEveryWrites ?? DEFAULT_ROTATE_EVERY_WRITES);
    this.now = options.now ?? (() => new Date());

    this.enabled = this.computeEnabled();
    if (this.enabled) {
      this.rotate();
    }
  }

  private computeEnabled(): boolean {
    if (this.envOverride !== null) return this.envOverride;
    return this.settings?.get<boolean>(SETTING_KEY) === true;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  source(): 'env' | 'settings' {
    return this.envOverride !== null ? 'env' : 'settings';
  }

  setEnabled(next: boolean): boolean {
    this.settings?.set(SETTING_KEY, next);
    this.enabled = this.computeEnabled();
    if (this.enabled) {
      this.record('system', 'debug_mode_enabled', 'info', { source: this.source() });
      this.rotate();
    }
    return this.enabled;
  }

  record(
    category: DebugEventCategory,
    event: string,
    level: DebugEventLevel = 'info',
    data?: Record<string, unknown>,
  ): void {
    if (!this.enabled) return;

    const current = this.now();
    const dateKey = current.toISOString().slice(0, 10);
    const entry: DebugEvent = {
      ts: current.toISOString(),
      category,
      event: sanitizeString(event),
      level,
    };
    const sanitized = sanitizeDebugData(data);
    if (sanitized && Object.keys(sanitized).length > 0) {
      entry.data = sanitized;
    }

    try {
      if (!this.dirReady) {
        fs.mkdirSync(this.logsDir, { recursive: true });
        this.dirReady = true;
      }
      const filePath = path.join(this.logsDir, `debug-${dateKey}.jsonl`);
      fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
      this.writesSinceRotate += 1;

      if (this.lastWrittenDate !== dateKey || this.writesSinceRotate >= this.rotateEveryWrites) {
        this.lastWrittenDate = dateKey;
        this.writesSinceRotate = 0;
        this.rotate();
      }
    } catch {
      // Debug logging must never crash the application.
    }
  }

  recordFeature(feature: string, data?: Record<string, unknown>): void {
    if (!this.enabled) return;
    this.record('feature', feature, 'info', data);
  }

  recordError(category: DebugEventCategory, event: string, data?: Record<string, unknown>): void {
    if (!this.enabled) return;
    this.record(category, event, 'error', data);
  }

  private listLogFiles(): Array<{ name: string; filePath: string; date: string; size: number }> {
    if (!fs.existsSync(this.logsDir)) return [];
    const entries = fs.readdirSync(this.logsDir, { withFileTypes: true });
    const files: Array<{ name: string; filePath: string; date: string; size: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const match = DEBUG_FILE_RE.exec(entry.name);
      if (!match) continue;
      const filePath = path.join(this.logsDir, entry.name);
      try {
        const stat = fs.statSync(filePath);
        files.push({ name: entry.name, filePath, date: match[1], size: stat.size });
      } catch {
        // Ignore files that disappeared concurrently.
      }
    }
    files.sort((a, b) => a.date.localeCompare(b.date));
    return files;
  }

  rotate(): void {
    const files = this.listLogFiles();
    if (files.length === 0) return;

    const cutoffMs = this.now().getTime() - this.maxAgeDays * 86_400_000;
    const cutoffDate = new Date(cutoffMs).toISOString().slice(0, 10);

    const kept: typeof files = [];
    for (const file of files) {
      if (file.date < cutoffDate) {
        try {
          fs.unlinkSync(file.filePath);
        } catch {
          // Ignore unlink failure.
        }
      } else {
        kept.push(file);
      }
    }

    let totalBytes = kept.reduce((acc, f) => acc + f.size, 0);
    while (totalBytes > this.maxTotalBytes && kept.length > 1) {
      const oldest = kept.shift()!;
      totalBytes -= oldest.size;
      try {
        fs.unlinkSync(oldest.filePath);
      } catch {
        // Ignore unlink failure.
      }
    }

    if (kept.length === 1 && totalBytes > this.maxTotalBytes) {
      const only = kept[0];
      try {
        const content = fs.readFileSync(only.filePath, 'utf8');
        const targetBytes = Math.max(512, Math.floor(this.maxTotalBytes * 0.75));
        const lines = content.split('\n').filter(Boolean);
        let keptBytes = 0;
        const retained: string[] = [];
        for (let i = lines.length - 1; i >= 0; i--) {
          const lineBytes = Buffer.byteLength(lines[i], 'utf8') + 1;
          if (keptBytes + lineBytes > targetBytes && retained.length > 0) break;
          retained.push(lines[i]);
          keptBytes += lineBytes;
        }
        retained.reverse();
        fs.writeFileSync(only.filePath, retained.length > 0 ? `${retained.join('\n')}\n` : '', 'utf8');
      } catch {
        // Ignore truncation failure.
      }
    }
  }

  private readAllEvents(): { events: DebugEvent[]; totalSizeBytes: number; fileCount: number } {
    const files = this.listLogFiles();
    const events: DebugEvent[] = [];
    let totalSizeBytes = 0;
    for (const file of files) {
      totalSizeBytes += file.size;
      try {
        const content = fs.readFileSync(file.filePath, 'utf8');
        for (const line of content.split('\n')) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line) as DebugEvent;
            if (parsed && typeof parsed.ts === 'string' && typeof parsed.event === 'string') {
              events.push(parsed);
            }
          } catch {
            // Skip malformed JSONL lines.
          }
        }
      } catch {
        // Skip unreadable files.
      }
    }
    return { events, totalSizeBytes, fileCount: files.length };
  }

  getSummary(liveHealth?: Record<string, unknown>): DebugSummary {
    const { events, totalSizeBytes, fileCount } = this.readAllEvents();
    const featureCounts = new Map<string, number>();
    const errorCounts: Record<string, number> = {};
    const errors: DebugEvent[] = [];
    let lastHealth: DebugEvent | null = null;

    for (const ev of events) {
      if (ev.category === 'feature') {
        featureCounts.set(ev.event, (featureCounts.get(ev.event) ?? 0) + 1);
      }
      if (
        ev.level === 'error' ||
        ev.category === 'http_error' ||
        ev.category === 'ytdlp_error' ||
        ev.category === 'client_error'
      ) {
        const key = `${ev.category}:${ev.event}`;
        errorCounts[key] = (errorCounts[key] ?? 0) + 1;
        errors.push(ev);
      }
      if (ev.category === 'health') {
        lastHealth = ev;
      }
    }

    const topFeatures = Array.from(featureCounts.entries())
      .map(([feature, count]) => ({ feature, count }))
      .sort((a, b) => b.count - a.count || a.feature.localeCompare(b.feature))
      .slice(0, MAX_TOP_FEATURES);

    const recentErrors = errors.slice(-MAX_RECENT_ERRORS).reverse();

    return {
      enabled: this.enabled,
      source: this.source(),
      totalEvents: events.length,
      totalSizeBytes,
      fileCount,
      topFeatures,
      errorCounts,
      recentErrors,
      lastHealth,
      ...(liveHealth ? { liveHealth: sanitizeDebugData(liveHealth) } : {}),
    };
  }

  exportLogs(format: 'jsonl' | 'json' = 'jsonl', liveHealth?: Record<string, unknown>): string {
    if (format === 'json') {
      const { events } = this.readAllEvents();
      const summary = this.getSummary(liveHealth);
      return JSON.stringify(
        {
          exportedAt: this.now().toISOString(),
          summary,
          events,
        },
        null,
        2,
      );
    }

    const files = this.listLogFiles();
    const chunks: string[] = [];
    for (const file of files) {
      try {
        const content = fs.readFileSync(file.filePath, 'utf8');
        if (content) chunks.push(content.endsWith('\n') ? content : `${content}\n`);
      } catch {
        // Skip unreadable files.
      }
    }
    return chunks.join('');
  }

  clear(): { deletedFiles: number } {
    const files = this.listLogFiles();
    let deletedFiles = 0;
    for (const file of files) {
      try {
        fs.unlinkSync(file.filePath);
        deletedFiles += 1;
      } catch {
        // Ignore unlink failure.
      }
    }
    this.writesSinceRotate = 0;
    return { deletedFiles };
  }
}
