import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { setup } from './helpers.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoPublicDir = path.resolve(currentDir, '../../web/public');

function prepareTempWebDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-pwa-web-'));
  fs.cpSync(repoPublicDir, dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html lang="pt-BR"><head><title>jkbox-studio</title></head><body><div id="root"></div></body></html>',
  );
  return dir;
}

describe('Infraestrutura HTTP de PWA (manifest, service worker, ícones e offline)', () => {
  it('serve /sw.js com Cache-Control no-cache, no-store, must-revalidate e Service-Worker-Allowed /', async () => {
    const webDir = prepareTempWebDir();
    const { config, jukebox } = setup({ WEB_DIR: webDir });
    const app = createApp({ config, jukebox });

    const res = await request(app).get('/sw.js');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-cache, no-store, must-revalidate');
    expect(res.headers['service-worker-allowed']).toBe('/');
    expect(res.text).toContain('SKIP_WAITING');
    expect(res.text).toContain('/offline.html');
  });

  it('serve /manifest.webmanifest válido com start_url /remote?source=pwa, standalone e ícones maskable', async () => {
    const webDir = prepareTempWebDir();
    const { config, jukebox } = setup({ WEB_DIR: webDir });
    const app = createApp({ config, jukebox });

    const res = await request(app).get('/manifest.webmanifest');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/manifest+json');
    expect(res.headers['cache-control']).toBe('no-cache');

    const manifest = JSON.parse(res.text) as {
      name: string;
      short_name: string;
      start_url: string;
      display: string;
      icons: Array<{ src: string; sizes: string; purpose?: string }>;
    };
    expect(manifest.short_name).toBe('jkbox-studio');
    expect(manifest.start_url).toBe('/remote?source=pwa');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'any')).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable')).toBe(true);
  });

  it('serve /offline.html e os ícones PNG/SVG com assinatura binária PNG válida', async () => {
    const webDir = prepareTempWebDir();
    const { config, jukebox } = setup({ WEB_DIR: webDir });
    const app = createApp({ config, jukebox });

    const offline = await request(app).get('/offline.html');
    expect(offline.status).toBe(200);
    expect(offline.text).toContain('Sem conexão com a Jukebox');

    for (const iconPath of [
      '/icons/icon-192.png',
      '/icons/icon-512.png',
      '/icons/icon-maskable-512.png',
      '/icons/apple-touch-icon.png',
    ]) {
      const iconRes = await request(app).get(iconPath).buffer(true);
      expect(iconRes.status).toBe(200);
      expect(iconRes.headers['content-type']).toContain('image/png');
      const buf = iconRes.body as Buffer;
      expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    }

    const svgRes = await request(app).get('/icons/icon.svg');
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers['content-type']).toContain('image/svg+xml');

    const dotParent = path.join(os.tmpdir(), `.jkbox-dotdir-${Date.now()}`, 'web');
    fs.mkdirSync(dotParent, { recursive: true });
    fs.cpSync(webDir, dotParent, { recursive: true });
    const dotSetup = setup({ WEB_DIR: dotParent });
    const dotApp = createApp({ config: dotSetup.config, jukebox: dotSetup.jukebox });
    const spaRes = await request(dotApp).get('/remote');
    expect(spaRes.status).toBe(200);
    expect(spaRes.text).toContain('jkbox-studio');
  });
});
