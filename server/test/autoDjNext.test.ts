import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { setup } from './helpers.js';

describe('Auto-DJ nextTrack preview & requester history (#144)', () => {
  it('exposes autoDjNext when Auto-DJ is enabled and queue is empty, and enqueues that exact track on idle', async () => {
    const { config, jukebox } = setup();
    fs.writeFileSync(path.join(config.musicDir, 'Artist 1 - Song 1.mp3'), Buffer.alloc(128, 1));
    fs.writeFileSync(path.join(config.musicDir, 'Artist 2 - Song 2.mp3'), Buffer.alloc(128, 2));

    const t1 = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Artist 1 - Song 1.mp3'), {
      title: 'Song 1',
      artist: 'Artist 1',
    });
    const t2 = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Artist 2 - Song 2.mp3'), {
      title: 'Song 2',
      artist: 'Artist 2',
    });

    // Enqueue t1 so it's nowPlaying, and enable Auto-DJ.
    jukebox.queue.enqueue(t1.id, 'guest-1', 'Ana');
    jukebox.setAutoDjEnabled(true);

    // Queue is empty while t1 is playing -> autoDjNextTrack must predict t2 (not t1).
    const predicted = jukebox.autoDjNextTrack;
    expect(predicted?.id).toBe(t2.id);

    // End t1 -> Auto-DJ should enqueue the predicted track t2.
    const playing1 = jukebox.queue.state().nowPlaying!;
    jukebox.queue.ended(playing1.item.id);
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(t2.id);

    // When Auto-DJ is disabled, autoDjNextTrack is null.
    jukebox.setAutoDjEnabled(false);
    expect(jukebox.autoDjNextTrack).toBeNull();
  });

  it('filters GET /api/history by clientId when provided and includes autoDjNext in /api/state', async () => {
    const { config, jukebox } = setup();
    const app = createApp({ config, jukebox });

    fs.writeFileSync(path.join(config.musicDir, 'Artist A - Track A.mp3'), Buffer.alloc(128, 1));
    fs.writeFileSync(path.join(config.musicDir, 'Artist B - Track B.mp3'), Buffer.alloc(128, 2));
    const tA = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Artist A - Track A.mp3'), {
      title: 'Track A',
      artist: 'Artist A',
    });
    const tB = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Artist B - Track B.mp3'), {
      title: 'Track B',
      artist: 'Artist B',
    });

    jukebox.queue.enqueue(tA.id, 'guest-ana', 'Ana');
    jukebox.queue.enqueue(tB.id, 'guest-leo', 'Leo');

    const first = jukebox.queue.state().nowPlaying!;
    jukebox.queue.ended(first.item.id);
    const second = jukebox.queue.state().nowPlaying!;
    jukebox.queue.ended(second.item.id);

    const anaHistory = await request(app).get('/api/history?clientId=guest-ana');
    expect(anaHistory.status).toBe(200);
    expect(anaHistory.body.history).toHaveLength(1);
    expect(anaHistory.body.history[0].requesterId).toBe('guest-ana');

    jukebox.setAutoDjEnabled(true);
    const stateRes = await request(app).get('/api/state');
    expect(stateRes.status).toBe(200);
    expect(stateRes.body.autoDj.enabled).toBe(true);
    expect(stateRes.body.autoDjNext).not.toBeNull();
  });
});
