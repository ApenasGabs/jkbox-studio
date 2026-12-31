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

  it('invalidates cached autoDjNextTrack when the vibe shifts and follows new human requests / clearQueue safeguard', async () => {
    const { config, jukebox } = setup();
    fs.writeFileSync(path.join(config.musicDir, 'Rock 1.mp3'), Buffer.alloc(128, 1));
    fs.writeFileSync(path.join(config.musicDir, 'Rock 2.mp3'), Buffer.alloc(128, 2));
    fs.writeFileSync(path.join(config.musicDir, 'Pagode 1.mp3'), Buffer.alloc(128, 3));
    fs.writeFileSync(path.join(config.musicDir, 'Pagode 2.mp3'), Buffer.alloc(128, 4));

    const rock1 = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Rock 1.mp3'), {
      title: 'Rock 1',
      artist: 'Banda Rock 1',
      genre: 'Rock',
    });
    const rock2 = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Rock 2.mp3'), {
      title: 'Rock 2',
      artist: 'Banda Rock 2',
      genre: 'Rock',
    });
    const pagode1 = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Pagode 1.mp3'), {
      title: 'Pagode 1',
      artist: 'Grupo Pagode 1',
      genre: 'Samba & Pagode',
    });
    const pagode2 = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Pagode 2.mp3'), {
      title: 'Pagode 2',
      artist: 'Grupo Pagode 2',
      genre: 'Samba & Pagode',
    });

    // 1. Rock playing -> autoDjNextTrack caches rock2 in pendingAutoDjTrackId
    jukebox.queue.enqueue(rock1.id, 'guest-1', 'Ana');
    jukebox.setAutoDjEnabled(true);
    expect(jukebox.autoDjNextTrack?.id).toBe(rock2.id);

    // 2. Guest shifts the vibe by queueing pagode1 -> prediction must flip to pagode2
    jukebox.queue.enqueue(pagode1.id, 'guest-2', 'Beto');
    const playingRock = jukebox.queue.state().nowPlaying!;
    jukebox.queue.ended(playingRock.item.id);
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(pagode1.id);
    expect(jukebox.autoDjNextTrack?.id).toBe(pagode2.id);

    // 3. When pagode1 finishes, Auto-DJ must enqueue pagode2 (NOT stale rock2)
    const playingPagode = jukebox.queue.state().nowPlaying!;
    jukebox.queue.ended(playingPagode.item.id);
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(pagode2.id);

    // 4. Clearing an idle queue (e.g. pending non-playable track) must NOT immediately refill via Auto-DJ
    //    even if a background download completes during the undo window.
    const pendingTrack = jukebox.tracks.upsertFromResult({
      source: 'youtube',
      sourceId: 'pending-yt-1',
      title: 'Ainda Baixando',
      artist: 'Exaltasamba',
    });
    jukebox.setStandby(true);
    jukebox.queue.skip();
    jukebox.queue.enqueue(pendingTrack.id, 'guest-3', 'Cris');
    jukebox.setStandby(false);
    expect(jukebox.queue.state().nowPlaying).toBeNull();
    expect(jukebox.queue.state().queue).toHaveLength(1);
    const cleared = jukebox.queue.clearQueue();
    expect(cleared.removed).toBe(1);
    expect(jukebox.queue.state().nowPlaying).toBeNull();
    expect(jukebox.queue.state().queue).toHaveLength(0);

    // Simulate background download completion while undo window is still active
    jukebox.downloads.emit('ready', pendingTrack);
    expect(jukebox.queue.state().nowPlaying).toBeNull();
    expect(jukebox.queue.state().queue).toHaveLength(0);
  });

  it('ignores unclassified recent track gaps and prioritizes queued human vibe over skipped Auto-DJ tracks', () => {
    const { config, jukebox } = setup();
    fs.writeFileSync(path.join(config.musicDir, 'Rock A.mp3'), Buffer.alloc(128, 1));
    fs.writeFileSync(path.join(config.musicDir, 'Rock B.mp3'), Buffer.alloc(128, 2));
    fs.writeFileSync(path.join(config.musicDir, 'Pagode A.mp3'), Buffer.alloc(128, 3));
    fs.writeFileSync(path.join(config.musicDir, 'Pagode B.mp3'), Buffer.alloc(128, 4));
    fs.writeFileSync(path.join(config.musicDir, 'Sem Genero.mp3'), Buffer.alloc(128, 5));

    const rockA = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Rock A.mp3'), {
      title: 'Rock A',
      artist: 'Banda A',
      genre: 'Rock',
    });
    jukebox.tracks.insertLocal(path.join(config.musicDir, 'Rock B.mp3'), {
      title: 'Rock B',
      artist: 'Banda B',
      genre: 'Rock',
    });
    const pagodeA = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Pagode A.mp3'), {
      title: 'Pagode A',
      artist: 'Grupo A',
      genre: 'Samba & Pagode',
    });
    const pagodeB = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Pagode B.mp3'), {
      title: 'Pagode B',
      artist: 'Grupo B',
      genre: 'Samba & Pagode',
    });
    const noGenre = jukebox.tracks.insertLocal(path.join(config.musicDir, 'Sem Genero.mp3'), {
      title: 'Sem Genero',
      artist: 'Artista X',
      genre: null,
    });

    // Play Pagode A, then an unclassified track -> Auto-DJ should still remember Pagode A and pick Pagode B
    jukebox.queue.enqueue(pagodeA.id, 'guest-1', 'Ana');
    jukebox.queue.enqueue(noGenre.id, 'guest-1', 'Ana');
    jukebox.queue.ended(jukebox.queue.state().nowPlaying!.item.id);
    jukebox.queue.ended(jukebox.queue.state().nowPlaying!.item.id);

    // Suppose an old Auto-DJ Rock track was skipped while a human Pagode track is absent/pending:
    // skipped Auto-DJ must NOT override the most recent human Pagode anchor.
    jukebox.queue.enqueue(rockA.id, 'auto-dj', 'Auto-DJ');
    jukebox.queue.skip();

    jukebox.setAutoDjEnabled(true);
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(pagodeB.id);
  });
});
