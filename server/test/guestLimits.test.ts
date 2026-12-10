import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createJukebox } from '../src/container.js';
import { DEFAULT_GUEST_LIMITS } from '../src/lib/guestLimits.js';
import { FakeMedia, tempConfig } from './helpers.js';

function ytResult(id: string, title = 'Song', durationSec = 180) {
  return {
    source: 'youtube' as const,
    sourceId: id,
    title: `${title} ${id}`,
    artist: 'Artist',
    durationSec,
    thumbnail: 'https://img/x.jpg',
  };
}

describe('guest request limits (#144)', () => {
  it('exposes defaults in /api/config and /api/state and allows Host to update via PATCH /api/guest-limits', async () => {
    const media = new FakeMedia();
    const cfg = tempConfig({ HOST_PIN: '1234' });
    const jukebox = createJukebox(cfg, { media });
    const app = createApp({ config: cfg, jukebox });

    const resCfg = await request(app).get('/api/config').expect(200);
    expect(resCfg.body.guestLimits).toEqual(DEFAULT_GUEST_LIMITS);

    const st = await request(app).get('/api/state').expect(200);
    expect(st.body.guestLimits).toEqual(DEFAULT_GUEST_LIMITS);

    await request(app).patch('/api/guest-limits').send({ maxDurationSec: 480 }).expect(403);
    await request(app)
      .patch('/api/guest-limits')
      .set('x-host-pin', '1234')
      .send({ maxDurationSec: 10 })
      .expect(400);

    const updated = await request(app)
      .patch('/api/guest-limits')
      .set('x-host-pin', '1234')
      .send({ maxDurationSec: 480, maxActivePerGuest: 2, repeatCooldownMin: 15 })
      .expect(200);
    expect(updated.body.guestLimits).toEqual({
      maxDurationSec: 480,
      maxActivePerGuest: 2,
      repeatCooldownMin: 15,
    });

    const cleared = await request(app)
      .patch('/api/guest-limits')
      .set('x-host-pin', '1234')
      .send({ maxDurationSec: null })
      .expect(200);
    expect(cleared.body.guestLimits.maxDurationSec).toBeNull();
    jukebox.stop();
  });

  it('enforces maxDurationSec, maxActivePerGuest, and repeatCooldownMin for guests while keeping Host unblocked', async () => {
    const media = new FakeMedia();
    media.hold();
    const cfg = tempConfig({ HOST_PIN: '1234' });
    const jukebox = createJukebox(cfg, { media });
    const app = createApp({ config: cfg, jukebox });

    await request(app)
      .patch('/api/guest-limits')
      .set('x-host-pin', '1234')
      .send({ maxDurationSec: 480, maxActivePerGuest: 2, repeatCooldownMin: 30 })
      .expect(200);

    // 1. Duration limit blocks guest on 12-min track, but Host can enqueue it
    const tooLong = await request(app)
      .post('/api/queue')
      .send({ result: ytResult('longtrack01', 'Album Mix', 720), clientId: 'guest-1', name: 'Ana' })
      .expect(422);
    expect(tooLong.body.code).toBe('guest_limit_duration');

    await request(app)
      .post('/api/queue')
      .set('x-host-pin', '1234')
      .send({ result: ytResult('longtrack01', 'Album Mix', 720), clientId: 'host-1', name: 'Host' })
      .expect(201);

    // 2. Max active per guest (2) blocks 3rd request from guest-2, while allowing vote on existing queued song
    await request(app)
      .post('/api/queue')
      .send({ result: ytResult('guest2song1'), clientId: 'guest-2', name: 'Bia' })
      .expect(201);
    await request(app)
      .post('/api/queue')
      .send({ result: ytResult('guest2song2'), clientId: 'guest-2', name: 'Bia' })
      .expect(201);

    const overActive = await request(app)
      .post('/api/queue')
      .send({ result: ytResult('guest2song3'), clientId: 'guest-2', name: 'Bia' })
      .expect(422);
    expect(overActive.body.code).toBe('guest_limit_active');

    // Voting on an already-queued track (longtrack01) still works
    const voteDup = await request(app)
      .post('/api/queue')
      .send({ result: ytResult('longtrack01', 'Album Mix', 720), clientId: 'guest-2', name: 'Bia' })
      .expect(200);
    expect(voteDup.body.duplicate).toBe(true);

    // 3. Repeat cooldown blocks re-requesting a recently played track for guests, but Host bypasses it
    media.release();
    await jukebox.downloads.idle();
    const firstPlaying = jukebox.queue.state().nowPlaying!;
    expect(firstPlaying.item.track.sourceId).toBe('longtrack01');
    await request(app).post('/api/player/ended').send({ queueId: firstPlaying.item.id }).expect(200);

    const playing = jukebox.queue.state().nowPlaying!;
    expect(playing.item.track.sourceId).toBe('guest2song1');
    await request(app).post('/api/player/ended').send({ queueId: playing.item.id }).expect(200);

    const repeatBlocked = await request(app)
      .post('/api/queue')
      .send({
        result: {
          source: playing.item.track.source,
          sourceId: playing.item.track.sourceId,
          title: playing.item.track.title,
          artist: playing.item.track.artist,
          durationSec: playing.item.track.durationSec ?? 180,
        },
        clientId: 'guest-3',
        name: 'Caio',
      })
      .expect(422);
    expect(repeatBlocked.body.code).toBe('guest_limit_repeat');

    await request(app)
      .post('/api/queue')
      .set('x-host-pin', '1234')
      .send({
        result: {
          source: playing.item.track.source,
          sourceId: playing.item.track.sourceId,
          title: playing.item.track.title,
          artist: playing.item.track.artist,
          durationSec: playing.item.track.durationSec ?? 180,
        },
        clientId: 'host-1',
        name: 'Host',
      })
      .expect(201);

    jukebox.stop();
  });
});
