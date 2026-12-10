import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { setup, ytResult } from './helpers.js';

function makeApp(env: Record<string, string> = {}) {
  const ctx = setup({ HOST_PIN: '4321', ...env });
  return { ...ctx, app: createApp({ config: ctx.config, jukebox: ctx.jukebox }) };
}

describe('Track deletion (DELETE /api/tracks/:id & POST /api/tracks/batch-delete)', () => {
  it('requires Host authentication for both individual and batch delete', async () => {
    const { app, jukebox } = makeApp();
    try {
      const track = jukebox.tracks.upsertFromResult(ytResult('del001'));
      jukebox.tracks.update(track.id, { status: 'ready', progress: 1 });

      await request(app).delete(`/api/tracks/${track.id}`).expect(403);
      await request(app).post('/api/tracks/batch-delete').send({ trackIds: [track.id] }).expect(403);

      // Still exists
      expect(jukebox.tracks.get(track.id)).not.toBeNull();
    } finally {
      jukebox.stop();
    }
  });

  it('deletes a single track, skips nowPlaying, cleans DB/playlists/history and removes files within DATA_DIR', async () => {
    const { app, jukebox, config } = makeApp();
    try {
      const audio1 = path.join(config.musicDir, 't1.m4a');
      const video1 = path.join(config.musicDir, 't1.mp4');
      const audio2 = path.join(config.musicDir, 't2.m4a');
      const coverName = '0123456789abcdef0123456789abcdef.jpg';
      const cover1 = path.join(config.coversDir, coverName);
      fs.mkdirSync(config.musicDir, { recursive: true });
      fs.mkdirSync(config.coversDir, { recursive: true });
      fs.writeFileSync(audio1, 'audio-1');
      fs.writeFileSync(video1, 'video-1');
      fs.writeFileSync(audio2, 'audio-2');
      fs.writeFileSync(cover1, 'cover-1');

      const t1 = jukebox.tracks.insertLocal(audio1, {
        title: 'Tocando Agora',
        artist: 'Banda A',
      });
      jukebox.tracks.update(t1.id, {
        videoPath: video1,
        thumbnail: `/api/covers/${coverName}`,
      });
      const t2 = jukebox.tracks.insertLocal(audio2, {
        title: 'Proxima Faixa',
        artist: 'Banda B',
      });

      const pl = jukebox.playlists!.create({ name: 'Minha Playlist' });
      jukebox.playlists!.addTrack(pl.id, t1.id);

      // Enqueue t1 (becomes nowPlaying) then t2 (queued)
      jukebox.queue.enqueue(t1.id, 'host', 'Host');
      jukebox.queue.enqueue(t2.id, 'guest-1', 'Ana');
      expect(jukebox.queue.state().nowPlaying?.item.track.id).toBe(t1.id);

      const res = await request(app)
        .delete(`/api/tracks/${t1.id}`)
        .set('x-host-pin', '4321')
        .expect(200);
      expect(res.body).toMatchObject({ deleted: true, deletedCount: 1, trackIds: [t1.id] });

      // Skipped to t2
      expect(jukebox.queue.state().nowPlaying?.item.track.id).toBe(t2.id);
      // DB & playlist cleaned
      expect(jukebox.tracks.get(t1.id)).toBeNull();
      expect(jukebox.playlists!.getDetail(pl.id)?.items).toHaveLength(0);
      // Files removed from DATA_DIR
      expect(fs.existsSync(audio1)).toBe(false);
      expect(fs.existsSync(video1)).toBe(false);
      expect(fs.existsSync(cover1)).toBe(false);
      // t2 file untouched
      expect(fs.existsSync(audio2)).toBe(true);

      // 404 on deleting again
      await request(app).delete(`/api/tracks/${t1.id}`).set('x-host-pin', '4321').expect(404);
    } finally {
      jukebox.stop();
    }
  });

  it('batch-deletes tracks, validates payload, and skips nowPlaying directly to surviving track', async () => {
    const { app, jukebox, config } = makeApp();
    try {
      await request(app).post('/api/tracks/batch-delete').set('x-host-pin', '4321').send({}).expect(400);
      await request(app)
        .post('/api/tracks/batch-delete')
        .set('x-host-pin', '4321')
        .send({ trackIds: [] })
        .expect(400);

      fs.mkdirSync(config.musicDir, { recursive: true });
      const makeLocal = (n: number) => {
        const fp = path.join(config.musicDir, `batch-${n}.m4a`);
        fs.writeFileSync(fp, `audio-${n}`);
        return jukebox.tracks.insertLocal(fp, {
          title: `Batch ${n}`,
          artist: 'Artista',
        });
      };

      const t1 = makeLocal(1);
      const t2 = makeLocal(2);
      const t3 = makeLocal(3);

      jukebox.queue.enqueue(t1.id, 'host', 'Host');
      jukebox.queue.enqueue(t2.id, 'host', 'Host');
      jukebox.queue.enqueue(t3.id, 'host', 'Host');
      expect(jukebox.queue.state().nowPlaying?.item.track.id).toBe(t1.id);

      // Delete t1 (nowPlaying) and t2 (next in queue) together -> should advance directly to t3
      const res = await request(app)
        .post('/api/tracks/batch-delete')
        .set('x-host-pin', '4321')
        .send({ trackIds: [t1.id, t2.id, t1.id] })
        .expect(200);
      expect(res.body.deletedCount).toBe(2);
      expect(res.body.trackIds).toEqual(expect.arrayContaining([t1.id, t2.id]));

      expect(jukebox.queue.state().nowPlaying?.item.track.id).toBe(t3.id);
      expect(jukebox.tracks.get(t1.id)).toBeNull();
      expect(jukebox.tracks.get(t2.id)).toBeNull();
      expect(jukebox.tracks.get(t3.id)).not.toBeNull();
      expect(fs.existsSync(t1.filePath!)).toBe(false);
      expect(fs.existsSync(t2.filePath!)).toBe(false);
      expect(fs.existsSync(t3.filePath!)).toBe(true);
    } finally {
      jukebox.stop();
    }
  });

  it('never unlinks files outside DATA_DIR (path traversal / symlink protection) and preserves shared files', async () => {
    const { app, jukebox, config } = makeApp();
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jkbox-outside-'));
    const outsideFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(outsideFile, 'do-not-delete');

    try {
      fs.mkdirSync(config.musicDir, { recursive: true });
      const symlinkPath = path.join(config.musicDir, 'escape-link.m4a');
      fs.symlinkSync(outsideFile, symlinkPath);

      const sharedAudio = path.join(config.musicDir, 'shared.m4a');
      fs.writeFileSync(sharedAudio, 'shared');

      const traversalTrack = jukebox.tracks.insertLocal(outsideFile, {
        title: 'Traversal',
        artist: 'Test',
      });
      jukebox.tracks.update(traversalTrack.id, { videoPath: symlinkPath });

      const twinA = jukebox.tracks.upsertFromResult(ytResult('twin-a'));
      jukebox.tracks.update(twinA.id, { filePath: sharedAudio, status: 'ready', progress: 1 });
      const twinB = jukebox.tracks.upsertFromResult(ytResult('twin-b'));
      jukebox.tracks.update(twinB.id, { filePath: sharedAudio, status: 'ready', progress: 1 });

      await request(app).delete(`/api/tracks/${traversalTrack.id}`).set('x-host-pin', '4321').expect(200);
      expect(fs.existsSync(outsideFile)).toBe(true);

      // Deleting twinA must keep sharedAudio because twinB still references it
      await request(app).delete(`/api/tracks/${twinA.id}`).set('x-host-pin', '4321').expect(200);
      expect(fs.existsSync(sharedAudio)).toBe(true);

      // Deleting twinB removes sharedAudio now that no track references it
      await request(app).delete(`/api/tracks/${twinB.id}`).set('x-host-pin', '4321').expect(200);
      expect(fs.existsSync(sharedAudio)).toBe(false);
    } finally {
      jukebox.stop();
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('cancels active/pending download when track is deleted', async () => {
    const { app, jukebox } = makeApp();
    try {
      const res = await request(app)
        .post('/api/queue')
        .send({ result: ytResult('cancelDel01'), clientId: 'host', name: 'Host' })
        .expect(201);
      const trackId = res.body.item.track.id as string;

      await request(app).delete(`/api/tracks/${trackId}`).set('x-host-pin', '4321').expect(200);
      await jukebox.downloads.idle();

      expect(jukebox.tracks.get(trackId)).toBeNull();
    } finally {
      jukebox.stop();
    }
  });
});
