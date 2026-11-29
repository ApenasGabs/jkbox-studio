import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { QueueList } from '../components/QueueList';
import { SmartShuffleToggle } from '../components/SmartShuffleToggle';
import { Remote } from '../pages/Remote';
import { SMART_SHUFFLE_REQUESTER_ID, type AppConfig, type JukeboxState, type QueueEntry } from './types';
import { mergeSmartShuffleIntoConfig, resolveSmartShuffleEnabled } from './useJukebox';

function makeEntry(
  overrides: Partial<QueueEntry> & { id: number; trackId: string; requesterId: string },
): QueueEntry {
  const { id, trackId, requesterId, track: trackOverride, ...rest } = overrides;
  return {
    id,
    trackId,
    requesterId,
    requesterName: requesterId === SMART_SHUFFLE_REQUESTER_ID ? '✨ Mistura IA' : 'Convidado',
    addedAt: 1_700_000_000_000 + id,
    votes: 0,
    voters: [],
    pinnedByHost: false,
    hostOrder: null,
    boostChance: 0,
    track: {
      id: trackId,
      source: 'deezer',
      sourceId: `dz-${trackId}`,
      title: `Faixa ${trackId}`,
      artist: 'Artista Teste',
      album: null,
      durationSec: 195,
      thumbnail: null,
      status: 'ready',
      progress: 1,
      error: null,
      ...trackOverride,
    },
    ...rest,
  };
}

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>>[] {
  const matches: ReactElement<Record<string, unknown>>[] = [];
  const visit = (cur: ReactNode) => {
    if (Array.isArray(cur)) {
      for (const item of cur) visit(item);
      return;
    }
    if (!isValidElement(cur)) return;
    const el = cur as ReactElement<Record<string, unknown>>;
    if (predicate(el)) matches.push(el);
    if (el.props) {
      for (const value of Object.values(el.props)) {
        if (isValidElement(value) || Array.isArray(value)) visit(value as ReactNode);
      }
    }
  };
  visit(node);
  return matches;
}

const BASE_CONFIG: AppConfig = {
  publicUrl: null,
  hostPinRequired: true,
  audioFormat: 'mp3',
  videoMode: 'off',
  autoDjEnabled: false,
  smartShuffle: { enabled: false },
  smartShuffleEnabled: false,
  playbackOutput: { type: 'local' },
  spotify: {
    configured: false,
    connected: false,
    playbackAuthorized: false,
    playlistId: null,
    playlistUrl: null,
    redirectUri: null,
  },
};

describe('SmartShuffleToggle & QueueList Smart Shuffle UI', () => {
  it('renders interactive switch for Host in both full and compact layouts and triggers onToggle', () => {
    const onToggle = vi.fn();
    const tree = SmartShuffleToggle({ enabled: false, isHost: true, onToggle });
    const switches = findElements(tree, (el) => el.props.role === 'switch');
    expect(switches).toHaveLength(1);
    expect(switches[0].props['aria-checked']).toBe(false);
    (switches[0].props.onClick as () => void)();
    expect(onToggle).toHaveBeenCalledWith(true);

    const activeHtml = renderToStaticMarkup(<SmartShuffleToggle enabled isHost onToggle={() => {}} />);
    expect(activeHtml).toContain('role="switch"');
    expect(activeHtml).toContain('aria-checked="true"');
    expect(activeHtml).toContain('Ativa');

    const compactHtml = renderToStaticMarkup(
      <SmartShuffleToggle enabled isHost compact busy onToggle={() => {}} />,
    );
    expect(compactHtml).toContain('role="switch"');
    expect(compactHtml).toContain('disabled=""');
    expect(compactHtml).toContain('Mistura IA');
  });

  it('shows discreet pill for Guests only when enabled and hides completely when disabled', () => {
    const offHtml = renderToStaticMarkup(<SmartShuffleToggle enabled={false} isHost={false} />);
    expect(offHtml).toBe('');

    const onHtml = renderToStaticMarkup(<SmartShuffleToggle enabled isHost={false} />);
    expect(onHtml).toContain('Mistura IA ativa');
    expect(onHtml).not.toContain('role="switch"');
  });

  it('marks smart-shuffle queue entries with ✨ Sugestão IA badge and adoption copy when voted', () => {
    const entries: QueueEntry[] = [
      makeEntry({
        id: 1,
        trackId: 'human-1',
        requesterId: 'guest-ana',
        requesterName: 'Ana',
      }),
      makeEntry({
        id: 2,
        trackId: 'ai-unvoted',
        requesterId: SMART_SHUFFLE_REQUESTER_ID,
        votes: 0,
      }),
      makeEntry({
        id: 3,
        trackId: 'ai-adopted',
        requesterId: SMART_SHUFFLE_REQUESTER_ID,
        votes: 2,
        voters: ['guest-ana', 'guest-bruno'],
      }),
    ];

    const html = renderToStaticMarkup(
      <QueueList queue={entries} downloads={{}} clientId="guest-carlos" onVote={() => {}} />,
    );
    expect(html).toContain('pedido por Ana');
    expect(html).toContain('Sugestão IA');
    expect(html).toContain('recomendada na vibe atual');
    expect(html).toContain('adotada pela galera');
  });

  it('integrates SmartShuffleToggle at the top of /remote Queue tab differently for Host and Guest', () => {
    const state: JukeboxState = {
      nowPlaying: null,
      queue: [makeEntry({ id: 10, trackId: 't10', requesterId: SMART_SHUFFLE_REQUESTER_ID })],
    };
    const activeConfig: AppConfig = {
      ...BASE_CONFIG,
      smartShuffle: { enabled: true },
      smartShuffleEnabled: true,
    };

    const guestHtml = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialState={state}
        initialConfig={activeConfig}
        initialHostVerified={false}
        clientId="guest-1"
      />,
    );
    expect(guestHtml).toContain('Mistura IA ativa');
    expect(guestHtml).not.toContain('data-testid="smart-shuffle-toggle"');
    expect(guestHtml).toContain('data-testid="smart-shuffle-badge"');

    const hostHtml = renderToStaticMarkup(
      <Remote
        initialView="queue"
        initialState={state}
        initialConfig={activeConfig}
        initialHostVerified
        clientId="host-1"
      />,
    );
    expect(hostHtml).toContain('data-testid="smart-shuffle-toggle"');
    expect(hostHtml).toContain('aria-checked="true"');
  });

  it('merges live WebSocket Smart Shuffle updates into AppConfig cleanly', () => {
    expect(resolveSmartShuffleEnabled(null, null)).toBe(false);
    expect(resolveSmartShuffleEnabled(null, BASE_CONFIG)).toBe(false);
    expect(resolveSmartShuffleEnabled({ enabled: true }, BASE_CONFIG)).toBe(true);

    const unchanged = mergeSmartShuffleIntoConfig(BASE_CONFIG, { enabled: false });
    expect(unchanged).toBe(BASE_CONFIG);

    const updated = mergeSmartShuffleIntoConfig(BASE_CONFIG, { enabled: true });
    expect(updated?.smartShuffle).toEqual({ enabled: true });
    expect(updated?.smartShuffleEnabled).toBe(true);
  });
});
