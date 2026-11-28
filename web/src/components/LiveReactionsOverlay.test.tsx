import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  appendIncomingReaction,
  type LiveReaction,
  MAX_VISIBLE_REACTIONS,
} from '../lib/liveReactions';
import { LiveReactionsOverlay } from './LiveReactionsOverlay';

function makeReaction(id: number, overrides: Partial<LiveReaction> = {}): LiveReaction {
  return {
    id,
    emoji: '🎉',
    createdAt: 100_000 + id * 2_500,
    isBurst: false,
    ...overrides,
  };
}

describe('LiveReactionsOverlay', () => {
  it('renders nothing when disabled or when there are no active reactions', () => {
    const sample = [makeReaction(1, { senderName: 'Ana' })];

    expect(renderToStaticMarkup(<LiveReactionsOverlay reactions={sample} enabled={false} />)).toBe('');
    expect(renderToStaticMarkup(<LiveReactionsOverlay reactions={[]} enabled={true} />)).toBe('');
  });

  it('renders a full-screen fixed inset-0 overlay with emojis, backdrop-blurred sender pills, and GPU CSS variables', () => {
    const reactions: LiveReaction[] = [
      makeReaction(1, { emoji: '🔥', senderName: 'Gabs' }),
      makeReaction(2, { emoji: '🎤' }),
      makeReaction(3, { emoji: '👏', senderName: '   ' }),
    ];

    const html = renderToStaticMarkup(<LiveReactionsOverlay reactions={reactions} enabled={true} />);

    expect(html).toContain('data-testid="live-reactions-overlay"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('fixed inset-0');
    expect(html).toContain('z-30');
    expect(html).toContain('pointer-events-none');
    expect(html).toContain('overflow-hidden');
    expect(html).toContain('select-none');

    expect(html).toContain('🔥');
    expect(html).toContain('🎤');
    expect(html).toContain('👏');
    expect(html).toContain('Gabs');
    expect(html).toContain('bg-zinc-950/75');
    expect(html).toContain('backdrop-blur-sm');
    expect(html).toContain('lg:text-6xl');

    expect(html).toContain('--rx-travel:');
    expect(html).toContain('--rx-sway-mid:');
    expect(html).toContain('--rx-sway-end:');
    expect(html).toContain('--rx-scale:');
    expect(html).toContain('--rx-rot:');
    expect(html).toContain('--rx-duration:');
    expect(html).toContain('data-burst="false"');
  });

  it('marks burst particles with festive aura and preserves burst state after earlier reactions expire', () => {
    let burstReactions: LiveReaction[] = [];
    burstReactions = appendIncomingReaction(burstReactions, { id: 1, emoji: '🔥', createdAt: 5_000 });
    burstReactions = appendIncomingReaction(burstReactions, { id: 2, emoji: '❤️', createdAt: 5_300 });
    burstReactions = appendIncomingReaction(burstReactions, {
      id: 3,
      emoji: '🎉',
      createdAt: 5_700,
      senderName: 'Turma',
    });

    const html = renderToStaticMarkup(<LiveReactionsOverlay reactions={burstReactions} enabled={true} />);
    expect(html).toContain('data-reaction-id="1" data-burst="false"');
    expect(html).toContain('data-reaction-id="2" data-burst="false"');
    expect(html).toContain('data-reaction-id="3" data-burst="true"');
    expect(html).toContain('Turma');
    expect(html).toContain('reaction-emoji-burst');
    expect(html).toContain('reaction-burst-aura');

    const afterFirstExpires = burstReactions.filter((item) => item.id !== 1);
    const htmlAfterExpire = renderToStaticMarkup(
      <LiveReactionsOverlay reactions={afterFirstExpires} enabled={true} />,
    );
    expect(htmlAfterExpire).toContain('data-reaction-id="3" data-burst="true"');
  });

  it('caps rendered DOM particles to MAX_VISIBLE_REACTIONS keeping the newest items', () => {
    const flood = Array.from({ length: 50 }, (_, idx) =>
      makeReaction(idx + 1, { emoji: '🔥', createdAt: 20_000 + idx * 100, isBurst: true }),
    );

    const html = renderToStaticMarkup(<LiveReactionsOverlay reactions={flood} enabled={true} />);
    const matches = html.match(/data-testid="live-reaction-particle"/g) ?? [];

    expect(matches).toHaveLength(MAX_VISIBLE_REACTIONS);
    expect(html).not.toContain('data-reaction-id="14"');
    expect(html).toContain('data-reaction-id="15"');
    expect(html).toContain('data-reaction-id="50"');
  });
});
