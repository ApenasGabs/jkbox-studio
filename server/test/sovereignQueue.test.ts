import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createJukebox } from '../src/container.js';
import { setup, ytResult } from './helpers.js';

function makeApp(env: Record<string, string> = {}) {
  const ctx = setup(env);
  return { ...ctx, app: createApp({ config: ctx.config, jukebox: ctx.jukebox }) };
}

describe('Sovereign Host Queue, Play Next, Reorder & Vote Boost (#76)', () => {
  it('enforces Host PIN on POST /api/queue (playNext), POST /api/queue/:id/play-next, and PUT /api/queue/reorder', async () => {
    const { app, jukebox, media } = makeApp({ HOST_PIN: '1234' });
    media.hold();

    const g1 = await request(app)
      .post('/api/queue')
      .send({ result: ytResult('aaaaaaaaaaa'), clientId: 'guest-1', name: 'Ana' })
      .expect(201);
    const g2 = await request(app)
      .post('/api/queue')
      .send({ result: ytResult('bbbbbbbbbbb'), clientId: 'guest-2', name: 'Beto' })
      .expect(201);

    // Invalid playNext type -> 400
    await request(app)
      .post('/api/queue')
      .set('x-host-pin', '1234')
      .send({ result: ytResult('ccccccccccc'), clientId: 'host', playNext: 'yes' })
      .expect(400);

    // Guest without PIN or wrong PIN -> 403
    await request(app)
      .post('/api/queue')
      .send({ result: ytResult('ccccccccccc'), clientId: 'guest-3', playNext: true })
      .expect(403);
    await request(app)
      .post('/api/queue')
      .set('x-host-pin', '9999')
      .send({ result: ytResult('ccccccccccc'), clientId: 'guest-3', playNext: true })
      .expect(403);
    await request(app).post(`/api/queue/${g2.body.item.id}/play-next`).expect(403);
    await request(app)
      .put('/api/queue/reorder')
      .send({ orderedIds: [g2.body.item.id, g1.body.item.id] })
      .expect(403);

    // Host with valid PIN succeeds and puts track at #1 with pinnedByHost = true
    const hostNext = await request(app)
      .post('/api/queue')
      .set('x-host-pin', '1234')
      .send({ result: ytResult('ccccccccccc'), clientId: 'host', name: 'ADM', playNext: true })
      .expect(201);

    expect(hostNext.body.item).toMatchObject({
      pinnedByHost: true,
      hostOrder: 0,
      boostChance: 0,
    });
    expect(jukebox.queue.state().queue.map((q) => q.track.sourceId)).toEqual([
      'ccccccccccc',
      'aaaaaaaaaaa',
      'bbbbbbbbbbb',
    ]);

    media.release();
    await jukebox.downloads.idle();
  });

  it('keeps consecutive Play Next tracks at #1 and promotes already-queued duplicates to #1', async () => {
    const { app, jukebox, media } = makeApp({ HOST_PIN: '1234' });
    media.hold();

    await request(app).post('/api/queue').send({ result: ytResult('aaaaaaaaaaa'), clientId: 'g1' }).expect(201);
    const second = await request(app)
      .post('/api/queue')
      .send({ result: ytResult('bbbbbbbbbbb'), clientId: 'g2' })
      .expect(201);
    await request(app).post('/api/queue').send({ result: ytResult('ccccccccccc'), clientId: 'g3' }).expect(201);

    // Promote existing queued item via POST /api/queue/:id/play-next
    const promoted = await request(app)
      .post(`/api/queue/${second.body.item.id}/play-next`)
      .set('x-host-pin', '1234')
      .expect(200);
    expect(promoted.body.item.pinnedByHost).toBe(true);
    expect(promoted.body.queue.map((q: { track: { sourceId: string } }) => q.track.sourceId)).toEqual([
      'bbbbbbbbbbb',
      'aaaaaaaaaaa',
      'ccccccccccc',
    ]);

    // Enqueue a brand-new track with playNext: true -> becomes the new #1 ahead of bbbbbbbbbbb
    await request(app)
      .post('/api/queue')
      .set('x-host-pin', '1234')
      .send({ result: ytResult('ddddddddddd'), clientId: 'host', playNext: true })
      .expect(201);
    expect(jukebox.queue.state().queue.map((q) => q.track.sourceId)).toEqual([
      'ddddddddddd',
      'bbbbbbbbbbb',
      'aaaaaaaaaaa',
      'ccccccccccc',
    ]);

    // Calling POST /api/queue with playNext: true on an already-queued guest item promotes it to #1 (200 duplicate)
    const dupPromote = await request(app)
      .post('/api/queue')
      .set('x-host-pin', '1234')
      .send({ result: ytResult('ccccccccccc'), clientId: 'host', playNext: true })
      .expect(200);
    expect(dupPromote.body.duplicate).toBe(true);
    expect(dupPromote.body.item.pinnedByHost).toBe(true);

    // Even if guests flood votes on aaaaaaaaaaa, sovereign block remains untouchable at the top
    const guestA = jukebox.queue.state().queue.find((q) => q.track.sourceId === 'aaaaaaaaaaa')!;
    for (const voter of ['v1', 'v2', 'v3', 'v4', 'v5']) {
      await request(app).post(`/api/queue/${guestA.id}/vote`).send({ clientId: voter }).expect(200);
    }

    const finalQueue = jukebox.queue.state().queue;
    expect(finalQueue.map((q) => q.track.sourceId)).toEqual([
      'ccccccccccc',
      'ddddddddddd',
      'bbbbbbbbbbb',
      'aaaaaaaaaaa',
    ]);
    expect(finalQueue[3]).toMatchObject({ votes: 5, boostChance: 90, pinnedByHost: false });

    media.release();
    await jukebox.downloads.idle();
  });

  it('reorders atomically via PUT /api/queue/reorder ({ orderedIds } and { id, toIndex }) and persists across DB reopen', async () => {
    const { app, config, jukebox, media } = makeApp({ HOST_PIN: '1234' });
    const playingNow = jukebox.tracks.insertLocal('/tmp/playing-now.mp3', { title: 'Playing', artist: 'DJ' });
    jukebox.queue.enqueue(playingNow.id, 'host', 'ADM');
    media.hold();

    const q1 = (await request(app).post('/api/queue').send({ result: ytResult('11111111111'), clientId: 'g1' })).body.item.id;
    const q2 = (await request(app).post('/api/queue').send({ result: ytResult('22222222222'), clientId: 'g2' })).body.item.id;
    const q3 = (await request(app).post('/api/queue').send({ result: ytResult('33333333333'), clientId: 'g3' })).body.item.id;
    const q4 = (await request(app).post('/api/queue').send({ result: ytResult('44444444444'), clientId: 'g4' })).body.item.id;

    // Validation checks
    await request(app).put('/api/queue/reorder').set('x-host-pin', '1234').send({ orderedIds: [] }).expect(400);
    await request(app).put('/api/queue/reorder').set('x-host-pin', '1234').send({ orderedIds: [q1, q1] }).expect(400);
    await request(app).put('/api/queue/reorder').set('x-host-pin', '1234').send({ orderedIds: [99999] }).expect(404);

    // Move q4 to index 1 (second position): [q1, q4, q2, q3]
    // q1 and q4 become pinnedByHost = true; untouched tail [q2, q3] stays collaborative (pinnedByHost = false)!
    const reordered = await request(app)
      .put('/api/queue/reorder')
      .set('x-host-pin', '1234')
      .send({ orderedIds: [q1, q4, q2, q3] })
      .expect(200);

    expect(reordered.body.queue.map((q: { id: number; pinnedByHost: boolean }) => [q.id, q.pinnedByHost])).toEqual([
      [q1, true],
      [q4, true],
      [q2, false],
      [q3, false],
    ]);

    // Positional move { id, toIndex }: move q3 to index 0 -> [q3, q1, q4, q2]
    const moved = await request(app)
      .put('/api/queue/reorder')
      .set('x-host-pin', '1234')
      .send({ id: q3, toIndex: 0 })
      .expect(200);

    expect(moved.body.queue.map((q: { id: number; pinnedByHost: boolean }) => [q.id, q.pinnedByHost])).toEqual([
      [q3, true],
      [q1, true],
      [q4, true],
      [q2, false],
    ]);

    media.release();
    await jukebox.downloads.idle();
    jukebox.stop();

    // Reopen SQLite DB from disk and confirm pinnedByHost + hostOrder survived intact
    const reopened = createJukebox(config, { media, log: () => {} });
    expect(reopened.queue.state().queue.map((q) => [q.id, q.pinnedByHost])).toEqual([
      [q3, true],
      [q1, true],
      [q4, true],
      [q2, false],
    ]);
    reopened.stop();
  });

  it('applies deterministic vote boost on QueueService transitions while respecting sovereign tracks', async () => {
    const { jukebox } = makeApp();
    const t0 = jukebox.tracks.insertLocal('/tmp/t0.mp3', { title: 'Playing Now', artist: 'A' });
    const t1 = jukebox.tracks.insertLocal('/tmp/t1.mp3', { title: 'Base #1', artist: 'A' });
    const t2 = jukebox.tracks.insertLocal('/tmp/t2.mp3', { title: 'Guest #2', artist: 'B' });
    const t3 = jukebox.tracks.insertLocal('/tmp/t3.mp3', { title: 'Voted #3', artist: 'C' });
    const tHost = jukebox.tracks.insertLocal('/tmp/thost.mp3', { title: 'Host Sovereign', artist: 'ADM' });

    // Start t0 immediately
    jukebox.queue.enqueue(t0.id, 'u0', 'U0');
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(t0.id);

    // Queue t1, t2, t3; give t3 two votes (55% boost chance) and add tHost as playNext
    jukebox.queue.enqueue(t1.id, 'u1', 'U1');
    jukebox.queue.enqueue(t2.id, 'u2', 'U2');
    const q3 = jukebox.queue.enqueue(t3.id, 'u3', 'U3').item;
    jukebox.queue.vote(q3.id, 'voter-1');
    jukebox.queue.vote(q3.id, 'voter-2');
    jukebox.queue.enqueue(tHost.id, 'host', 'ADM', { playNext: true });

    // 1) Sovereign track wins 100% even with random = () => 0.01
    jukebox.queue.skip(() => 0.01);
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(tHost.id);

    // 2) Now queue is [t1 (0v), t2 (0v), t3 (2v -> 55%)]
    // With random = () => 0.80 (>= 0.55), base #1 (t1) plays!
    jukebox.queue.skip(() => 0.8);
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(t1.id);

    // 3) Remaining queue is [t2 (0v), t3 (2v -> 55%)]
    // With random = () => 0.25 (< 0.55), voted track t3 jumps ahead of t2!
    jukebox.queue.skip(() => 0.25);
    expect(jukebox.queue.state().nowPlaying?.item.trackId).toBe(t3.id);
  });
});
