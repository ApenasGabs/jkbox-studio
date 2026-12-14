import { api } from './api';
import type { ClientDebugEvent } from './types';

export interface DebugTelemetryOptions {
  page: 'remote' | 'kiosk';
  isEnabled: () => boolean;
  send?: (events: ClientDebugEvent[]) => Promise<unknown>;
  flushIntervalMs?: number;
  maxEventsPerMinute?: number;
  now?: () => number;
}

export interface DebugTelemetryClient {
  report: (event: Omit<ClientDebugEvent, 'page'>) => void;
  flush: () => Promise<void>;
  destroy: () => void;
}

const DEFAULT_FLUSH_INTERVAL_MS = 5000;
const DEFAULT_MAX_EVENTS_PER_MINUTE = 20;
const MAX_BATCH_SIZE = 20;

export function createDebugTelemetry(options: DebugTelemetryOptions): DebugTelemetryClient {
  const {
    page,
    isEnabled,
    send = (events) => api.sendDebugClientEvents(events),
    flushIntervalMs = DEFAULT_FLUSH_INTERVAL_MS,
    maxEventsPerMinute = DEFAULT_MAX_EVENTS_PER_MINUTE,
    now = () => Date.now(),
  } = options;

  let queue: ClientDebugEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let windowStartedAt = 0;
  let windowCount = 0;
  let destroyed = false;

  const allowEvent = (): boolean => {
    const t = now();
    if (t - windowStartedAt >= 60_000) {
      windowStartedAt = t;
      windowCount = 0;
    }
    if (windowCount >= maxEventsPerMinute) return false;
    windowCount += 1;
    return true;
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flush = async (): Promise<void> => {
    clearTimer();
    if (!isEnabled() || queue.length === 0) {
      queue = [];
      return;
    }
    const batch = queue.slice(0, MAX_BATCH_SIZE);
    queue = queue.slice(MAX_BATCH_SIZE);
    try {
      await send(batch);
    } catch {
      // Telemetry must never surface errors or impact UX.
    }
  };

  const report = (event: Omit<ClientDebugEvent, 'page'>): void => {
    if (destroyed || !isEnabled()) return;
    if (!allowEvent()) return;
    if (queue.length >= MAX_BATCH_SIZE) return;
    queue.push({ ...event, page });
    if (queue.length >= 10) {
      void flush();
      return;
    }
    if (timer === null) {
      timer = setTimeout(() => {
        void flush();
      }, flushIntervalMs);
    }
  };

  const onWindowError = (ev: ErrorEvent) => {
    if (!isEnabled()) return;
    report({
      kind: 'error',
      event: 'window_error',
      level: 'error',
      data: {
        message: ev.message || 'Erro desconhecido',
        filename: ev.filename || undefined,
        lineno: ev.lineno || undefined,
        colno: ev.colno || undefined,
      },
    });
  };

  const onUnhandledRejection = (ev: PromiseRejectionEvent) => {
    if (!isEnabled()) return;
    const reason = ev.reason;
    const message = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'Promise rejection';
    report({
      kind: 'error',
      event: 'unhandled_rejection',
      level: 'error',
      data: { message },
    });
  };

  const onPageHide = () => {
    if (queue.length > 0 && isEnabled()) {
      void flush();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    window.addEventListener('pagehide', onPageHide);
  }

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    clearTimer();
    if (typeof window !== 'undefined') {
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      window.removeEventListener('pagehide', onPageHide);
    }
    queue = [];
  };

  return { report, flush, destroy };
}
