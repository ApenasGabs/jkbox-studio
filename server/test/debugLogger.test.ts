import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb, Settings } from '../src/db.js';
import { DebugLogger } from '../src/services/debugLogger.js';

const tempDirs: string[] = [];

function makeTempLogsDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-debug-test-'));
  tempDirs.push(dir);
  return path.join(dir, 'logs');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('DebugLogger', () => {
  it('writes nothing when disabled (zero-overhead)', () => {
    const logsDir = makeTempLogsDir();
    const logger = new DebugLogger({ logsDir });

    expect(logger.isEnabled()).toBe(false);
    logger.recordFeature('search_youtube', { query: 'rock' });
    logger.recordError('http_error', 'http_500', { status: 500 });

    expect(fs.existsSync(logsDir)).toBe(false);
    const summary = logger.getSummary();
    expect(summary.totalEvents).toBe(0);
    expect(summary.fileCount).toBe(0);
  });

  it('persists toggle in SQLite settings and supports env override', () => {
    const logsDir = makeTempLogsDir();
    const db = openDb(':memory:');
    const settings = new Settings(db);

    const logger1 = new DebugLogger({ logsDir, settings });
    expect(logger1.isEnabled()).toBe(false);
    expect(logger1.source()).toBe('settings');

    logger1.setEnabled(true);
    expect(logger1.isEnabled()).toBe(true);

    // New instance reads persisted setting.
    const logger2 = new DebugLogger({ logsDir, settings });
    expect(logger2.isEnabled()).toBe(true);

    // Env override takes precedence over settings.
    const loggerEnvOn = new DebugLogger({ logsDir, settings, envOverride: true });
    expect(loggerEnvOn.isEnabled()).toBe(true);
    expect(loggerEnvOn.source()).toBe('env');
    loggerEnvOn.setEnabled(false);
    expect(loggerEnvOn.isEnabled()).toBe(true);
  });

  it('sanitizes OAuth tokens, cookies, HOST_PIN, passwords and Authorization headers', () => {
    const logsDir = makeTempLogsDir();
    const fixedNow = () => new Date('2026-12-14T12:00:00.000Z');
    const logger = new DebugLogger({ logsDir, envOverride: true, now: fixedNow });

    const circular: Record<string, unknown> = { ok: true };
    circular.self = circular;

    logger.record('system', 'sanitization_test', 'info', {
      authorization: 'Bearer secret-oauth-token-123',
      hostPin: '9999',
      cookie: 'SID=abc; HSID=xyz',
      password: 'my-password',
      nested: {
        access_token: 'tok-123',
        refresh_token: 'ref-456',
        url: 'https://example.com/cb?access_token=abc123&pin=4321&ok=1',
        headerLine: 'Authorization: Bearer my-jwt-token',
      },
      circular,
    });

    const exported = logger.exportLogs('jsonl');
    expect(exported).not.toContain('secret-oauth-token-123');
    expect(exported).not.toContain('9999');
    expect(exported).not.toContain('SID=abc');
    expect(exported).not.toContain('my-password');
    expect(exported).not.toContain('tok-123');
    expect(exported).not.toContain('ref-456');
    expect(exported).not.toContain('abc123');
    expect(exported).not.toContain('4321');
    expect(exported).not.toContain('my-jwt-token');
    expect(exported).toContain('[REDACTED]');
    expect(exported).toContain('[Circular]');
  });

  it('rotates files older than 7 days and enforces total byte cap', () => {
    const logsDir = makeTempLogsDir();
    fs.mkdirSync(logsDir, { recursive: true });

    // Create an 8-day-old file and a 2-day-old file.
    const oldFile = path.join(logsDir, 'debug-2026-12-01.jsonl');
    const recentFile = path.join(logsDir, 'debug-2026-12-12.jsonl');
    fs.writeFileSync(oldFile, '{"ts":"2026-12-01T00:00:00.000Z","category":"system","event":"old","level":"info"}\n');
    fs.writeFileSync(recentFile, '{"ts":"2026-12-12T00:00:00.000Z","category":"system","event":"recent","level":"info"}\n');

    const logger = new DebugLogger({
      logsDir,
      envOverride: true,
      maxAgeDays: 7,
      maxTotalBytes: 1500,
      rotateEveryWrites: 1,
      now: () => new Date('2026-12-14T12:00:00.000Z'),
    });

    // 2026-12-01 is >7 days before 2026-12-14 so it must be deleted on startup rotate.
    expect(fs.existsSync(oldFile)).toBe(false);
    expect(fs.existsSync(recentFile)).toBe(true);

    // Write enough events to exceed 1500 bytes; oldest file (2026-12-12) should be evicted first,
    // and today's file should stay <= maxTotalBytes.
    for (let i = 0; i < 20; i++) {
      logger.recordFeature('bulk_event', { index: i, padding: 'x'.repeat(80) });
    }

    expect(fs.existsSync(recentFile)).toBe(false);
    const summary = logger.getSummary();
    expect(summary.totalSizeBytes).toBeLessThanOrEqual(1500);
  });

  it('builds summary with topFeatures, errorCounts, recentErrors (max 50) and clears logs', () => {
    const logsDir = makeTempLogsDir();
    const logger = new DebugLogger({ logsDir, envOverride: true });

    logger.recordFeature('search_youtube');
    logger.recordFeature('search_youtube');
    logger.recordFeature('enqueue_guest');
    for (let i = 0; i < 60; i++) {
      logger.recordError('http_error', 'http_500', { seq: i });
    }
    logger.record('health', 'health_snapshot', 'info', { queueSize: 3 });

    const summary = logger.getSummary({ downloadsActive: 1 });
    expect(summary.topFeatures[0]).toEqual({ feature: 'search_youtube', count: 2 });
    expect(summary.topFeatures[1]).toEqual({ feature: 'enqueue_guest', count: 1 });
    expect(summary.errorCounts['http_error:http_500']).toBe(60);
    expect(summary.recentErrors).toHaveLength(50);
    expect(summary.recentErrors[0].data?.seq).toBe(59);
    expect(summary.lastHealth?.data?.queueSize).toBe(3);
    expect(summary.liveHealth?.downloadsActive).toBe(1);

    const jsonExport = JSON.parse(logger.exportLogs('json')) as { events: unknown[]; summary: unknown };
    expect(Array.isArray(jsonExport.events)).toBe(true);
    expect(jsonExport.events.length).toBeGreaterThan(60);

    const cleared = logger.clear();
    expect(cleared.deletedFiles).toBe(1);
    expect(logger.getSummary().totalEvents).toBe(0);
  });
});
