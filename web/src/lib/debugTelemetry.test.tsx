import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDebugTelemetry } from './debugTelemetry';
import { DebugPanel } from '../components/DebugPanel';

function installMockWindow() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const mockWin = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(type: string, ev: unknown) {
      for (const fn of listeners.get(type) ?? []) fn(ev);
    },
  };
  (globalThis as unknown as { window: unknown }).window = mockWin;
  return mockWin;
}

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
});

describe('createDebugTelemetry', () => {
  it('does not queue or send events when disabled', async () => {
    const win = installMockWindow();
    const send = vi.fn().mockResolvedValue({ ok: true });
    const client = createDebugTelemetry({
      page: 'remote',
      isEnabled: () => false,
      send,
    });

    client.report({ kind: 'error', event: 'media_audio_error', level: 'error' });
    win.dispatchEvent('error', { message: 'Ignored error' });
    await client.flush();

    expect(send).not.toHaveBeenCalled();
    client.destroy();
  });

  it('captures window errors, unhandled rejections and batches events when enabled', async () => {
    const win = installMockWindow();
    const send = vi.fn().mockResolvedValue({ ok: true });
    const client = createDebugTelemetry({
      page: 'kiosk',
      isEnabled: () => true,
      send,
      flushIntervalMs: 60_000,
    });

    win.dispatchEvent('error', { message: 'Uncaught test error', lineno: 42 });
    win.dispatchEvent('unhandledrejection', { reason: new Error('Rejected promise') });
    client.report({ kind: 'feature', event: 'hamburger_menu_open', level: 'info' });
    await client.flush();

    expect(send).toHaveBeenCalledTimes(1);
    const batch = send.mock.calls[0][0];
    expect(batch).toHaveLength(3);
    expect(batch[0]).toMatchObject({
      kind: 'error',
      event: 'window_error',
      page: 'kiosk',
      data: expect.objectContaining({ message: 'Uncaught test error', lineno: 42 }),
    });
    expect(batch[1]).toMatchObject({
      kind: 'error',
      event: 'unhandled_rejection',
      page: 'kiosk',
      data: expect.objectContaining({ message: 'Rejected promise' }),
    });
    expect(batch[2]).toMatchObject({
      kind: 'feature',
      event: 'hamburger_menu_open',
      page: 'kiosk',
    });

    client.destroy();
  });

  it('enforces per-minute client-side rate limit', async () => {
    installMockWindow();
    const send = vi.fn().mockResolvedValue({ ok: true });
    const client = createDebugTelemetry({
      page: 'remote',
      isEnabled: () => true,
      send,
      maxEventsPerMinute: 3,
      now: () => 1_000_000,
    });

    for (let i = 0; i < 6; i++) {
      client.report({ kind: 'feature', event: `ev_${i}` });
    }
    await client.flush();

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toHaveLength(3);
    client.destroy();
  });
});

describe('DebugPanel', () => {
  it('renders toggle, download button and env badge when controlled by .env', () => {
    const html = renderToStaticMarkup(
      <DebugPanel
        debugMode={true}
        debugModeSource="env"
        onToast={() => {}}
      />,
    );
    expect(html).toContain('Modo Debug');
    expect(html).toContain('via .env');
    expect(html).toContain('Baixar logs de debug');
    expect(html).toContain('aria-checked="true"');
  });
});
