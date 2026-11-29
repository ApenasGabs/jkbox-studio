import { describe, expect, it } from 'vitest';
import {
  orderQueue,
  pickNextPlayableWithBoost,
  voteBoostChance,
  voteBoostPercent,
} from '../src/lib/fairQueue.js';

const item = (
  id: number,
  requesterId: string,
  votes = 0,
  opts: { addedAt?: number; pinnedByHost?: boolean; hostOrder?: number | null } = {},
) => ({
  id,
  requesterId,
  addedAt: opts.addedAt ?? id,
  votes,
  pinnedByHost: opts.pinnedByHost ?? false,
  hostOrder: opts.hostOrder ?? null,
});

describe('orderQueue', () => {
  it('keeps insertion order for a single requester', () => {
    expect(orderQueue([item(2, 'a'), item(1, 'a'), item(3, 'a')]).map((i) => i.id)).toEqual([1, 2, 3]);
  });

  it('round-robins between requesters so nobody floods the queue', () => {
    const order = orderQueue([item(1, 'a'), item(2, 'a'), item(3, 'a'), item(4, 'b'), item(5, 'c')]);
    expect(order.map((i) => i.id)).toEqual([1, 4, 5, 2, 3]);
  });

  it('keeps fair round-robin + arrival order without 1 vote jumping to #1, breaking simultaneous ties by votes', () => {
    const order = orderQueue([item(1, 'a'), item(2, 'b'), item(3, 'c', 2), item(4, 'd', 1)]);
    expect(order.map((i) => i.id)).toEqual([1, 2, 3, 4]);

    const sameTimestamp = orderQueue([
      item(1, 'a', 0, { addedAt: 100 }),
      item(2, 'b', 2, { addedAt: 100 }),
      item(3, 'c', 1, { addedAt: 100 }),
    ]);
    expect(sameTimestamp.map((i) => i.id)).toEqual([2, 3, 1]);
  });

  it('places all pinnedByHost items in the sovereign top block ordered by hostOrder ASC, never overtaken by votes', () => {
    const order = orderQueue([
      item(1, 'guest-1', 15),
      item(2, 'host', 0, { pinnedByHost: true, hostOrder: 2 }),
      item(3, 'guest-2', 5),
      item(4, 'host', 0, { pinnedByHost: true, hostOrder: -1 }),
      item(5, 'host', 0, { pinnedByHost: true, hostOrder: 0 }),
    ]);
    expect(order.map((i) => i.id)).toEqual([4, 5, 2, 1, 3]);
  });
});

describe('voteBoostChance & voteBoostPercent', () => {
  it('maps vote counts to exact probabilities and percentages', () => {
    expect(voteBoostChance(-2)).toBe(0);
    expect(voteBoostChance(0)).toBe(0);
    expect(voteBoostChance(1)).toBe(0.3);
    expect(voteBoostChance(2)).toBe(0.55);
    expect(voteBoostChance(3)).toBe(0.75);
    expect(voteBoostChance(4)).toBe(0.9);
    expect(voteBoostChance(9)).toBe(0.9);

    expect(voteBoostPercent(0)).toBe(0);
    expect(voteBoostPercent(1)).toBe(30);
    expect(voteBoostPercent(2)).toBe(55);
    expect(voteBoostPercent(3)).toBe(75);
    expect(voteBoostPercent(4)).toBe(90);
    expect(voteBoostPercent(12)).toBe(90);
  });
});

describe('pickNextPlayableWithBoost', () => {
  it('returns null for an empty playable list', () => {
    expect(pickNextPlayableWithBoost([])).toBeNull();
  });

  it('always picks sovereign pinnedByHost track #1 regardless of votes or random roll', () => {
    const playable = [
      item(10, 'host', 0, { pinnedByHost: true, hostOrder: 0 }),
      item(11, 'guest', 10),
    ];
    expect(pickNextPlayableWithBoost(playable, () => 0)?.id).toBe(10);
    expect(pickNextPlayableWithBoost(playable, () => 0.5)?.id).toBe(10);
    expect(pickNextPlayableWithBoost(playable, () => 0.99)?.id).toBe(10);
  });

  it('applies exact 30%, 55%, 75%, and 90% boost thresholds for a voted challenger', () => {
    const base = item(1, 'a', 0);

    const oneVote = [base, item(2, 'b', 1)];
    expect(pickNextPlayableWithBoost(oneVote, () => 0.29)?.id).toBe(2);
    expect(pickNextPlayableWithBoost(oneVote, () => 0.3)?.id).toBe(1);

    const twoVotes = [base, item(2, 'b', 2)];
    expect(pickNextPlayableWithBoost(twoVotes, () => 0.54)?.id).toBe(2);
    expect(pickNextPlayableWithBoost(twoVotes, () => 0.55)?.id).toBe(1);

    const threeVotes = [base, item(2, 'b', 3)];
    expect(pickNextPlayableWithBoost(threeVotes, () => 0.74)?.id).toBe(2);
    expect(pickNextPlayableWithBoost(threeVotes, () => 0.75)?.id).toBe(1);

    const fourVotes = [base, item(2, 'b', 4)];
    expect(pickNextPlayableWithBoost(fourVotes, () => 0.89)?.id).toBe(2);
    expect(pickNextPlayableWithBoost(fourVotes, () => 0.9)?.id).toBe(1);
  });

  it('distributes boosted picks proportionally to votes among multiple voted challengers', () => {
    const playable = [item(1, 'a', 0), item(2, 'b', 1), item(3, 'c', 3)];
    // maxVotes = 3 -> boostProb = 0.75; totalVotes = 4 -> item 2 gets [0, 0.1875), item 3 gets [0.1875, 0.75), item 1 gets [0.75, 1)
    expect(pickNextPlayableWithBoost(playable, () => 0.1)?.id).toBe(2);
    expect(pickNextPlayableWithBoost(playable, () => 0.19)?.id).toBe(3);
    expect(pickNextPlayableWithBoost(playable, () => 0.74)?.id).toBe(3);
    expect(pickNextPlayableWithBoost(playable, () => 0.75)?.id).toBe(1);
  });
});
