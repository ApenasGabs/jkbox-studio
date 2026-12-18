import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Remote } from '../pages/Remote';
import type { AppConfig, JukeboxState } from './types';

const CONFIG: AppConfig = {
  publicUrl: null,
  hostPinRequired: true,
  audioFormat: 'm4a',
  videoMode: 'cache',
  autoDjEnabled: false,
  playbackOutput: { type: 'local' },
  spotify: {
    configured: true,
    connected: true,
    playbackAuthorized: true,
    playlistId: null,
    playlistUrl: null,
    redirectUri: null,
  },
};

const STATE_WITH_TRACK: JukeboxState = {
  nowPlaying: {
    item: {
      id: 1,
      trackId: 't-1',
      requesterId: 'guest-1',
      requesterName: 'Maria',
      addedAt: 1,
      votes: 0,
      voters: [],
      pinnedByHost: false,
      boostChance: 0,
      track: {
        id: 't-1',
        source: 'youtube',
        sourceId: 'yt-1',
        title: 'Evidências',
        artist: 'Chitãozinho & Xororó',
        album: null,
        durationSec: 279,
        thumbnail: 'https://example.com/cover.jpg',
        status: 'ready',
        progress: 1,
        error: null,
      },
    },
    startedAt: 1,
    positionSec: 45,
    paused: false,
  },
  queue: [],
};

describe('/remote v2 layout (Boards 03, 04, 05)', () => {
  it('renders AmbientCoverGlow, Vinyl Peek mini-player, and Desktop Palco Vivo stage on search view', () => {
    const html = renderToStaticMarkup(
      <Remote
        initialView="search"
        initialState={STATE_WITH_TRACK}
        initialConfig={CONFIG}
        initialHostVerified={false}
        clientId="guest-1"
      />,
    );

    expect(html).toContain('data-testid="ambient-cover-glow"');
    expect(html).toContain('data-intensity="subtle"');
    expect(html).toContain('data-testid="remote-vinyl-peek"');
    expect(html).toContain('data-testid="remote-desktop-stage"');
    expect(html).toContain('jk-font-display');
    expect(html).toContain('data-testid="remote-menu-trigger"');
  });

  it('renders stage AmbientCoverGlow and dedicated non-overlapping reactions bar on lyrics view', () => {
    const html = renderToStaticMarkup(
      <Remote
        initialView="lyrics"
        initialState={STATE_WITH_TRACK}
        initialConfig={CONFIG}
        initialHostVerified={false}
        clientId="guest-1"
      />,
    );

    expect(html).toContain('data-testid="ambient-cover-glow"');
    expect(html).toContain('data-intensity="stage"');
    expect(html).toContain('data-testid="remote-reactions-bar"');
    expect(html).not.toContain('data-testid="remote-vinyl-peek"');
  });
});
