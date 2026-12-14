import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SpotifyAccountPanel } from '../components/HostControls';
import { SpotifyConnectSelector } from '../components/SpotifyConnectSelector';
import type { AppConfig, SpotifyStatus } from './types';
import { formatRateLimitDuration, resolveRateLimitRemainingSec, startRateLimitCountdown } from './useSpotifyRateLimit';

afterEach(() => {
  vi.useRealTimers();
});

const baseSpotify: SpotifyStatus = {
  configured: true,
  connected: true,
  playbackAuthorized: true,
  playbackReadAuthorized: true,
  playlistId: null,
  playlistUrl: null,
  redirectUri: 'http://localhost:3000/api/spotify/callback',
  rateLimitedUntil: null,
  rateLimitRemainingSec: 0,
};

function makeConfig(spotify: SpotifyStatus): AppConfig {
  return {
    publicUrl: 'http://localhost:3000',
    audioFormat: 'm4a',
    videoMode: 'cache',
    hostPinRequired: false,
    autoDjEnabled: false,
    autoDjMode: 'vibe',
    autoDjCategory: null,
    autoDjSubgenre: null,
    autoDjPlaylistId: null,
    smartShuffleEnabled: false,
    playbackOutput: { type: 'local' },
    spotify,
  };
}

describe('Spotify 429 cooldown countdown (#185)', () => {
  it('computes remaining seconds from rateLimitRemainingSec or falls back to rateLimitedUntil', () => {
    expect(resolveRateLimitRemainingSec(undefined, 10_000)).toBe(0);
    expect(resolveRateLimitRemainingSec({ rateLimitRemainingSec: 0, rateLimitedUntil: 50_000 }, 10_000)).toBe(0);
    expect(resolveRateLimitRemainingSec({ rateLimitRemainingSec: 12.2, rateLimitedUntil: 50_000 }, 10_000)).toBe(13);
    expect(resolveRateLimitRemainingSec({ rateLimitedUntil: 15_400 }, 10_000)).toBe(6);
    expect(resolveRateLimitRemainingSec({ rateLimitedUntil: 9_000 }, 10_000)).toBe(0);
  });

  it('decrements every second down to 0 and stops firing once expired', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T12:00:00Z'));

    const ticks: number[] = [];
    const stop = startRateLimitCountdown(3, (sec) => ticks.push(sec));

    vi.advanceTimersByTime(1_000);
    expect(ticks).toEqual([2]);

    vi.advanceTimersByTime(1_000);
    expect(ticks).toEqual([2, 1]);

    vi.advanceTimersByTime(1_000);
    expect(ticks).toEqual([2, 1, 0]);

    // Timer must have auto-cleared after reaching 0
    vi.advanceTimersByTime(5_000);
    expect(ticks).toEqual([2, 1, 0]);
    stop();
  });

  it('renders 429 banner in SpotifyAccountPanel and SpotifyConnectSelector only while remainingSec > 0', () => {
    const activeHtml = renderToStaticMarkup(
      <SpotifyAccountPanel
        spotify={{ ...baseSpotify, rateLimitRemainingSec: 42, rateLimitedUntil: Date.now() + 42_000 }}
        onChanged={vi.fn()}
        run={vi.fn(async () => {})}
      />,
    );
    expect(activeHtml).toContain('data-testid="spotify-rate-limit-banner"');
    expect(activeHtml).toContain('42s');

    const clearedHtml = renderToStaticMarkup(
      <SpotifyAccountPanel
        spotify={{ ...baseSpotify, rateLimitRemainingSec: 0, rateLimitedUntil: null }}
        onChanged={vi.fn()}
        run={vi.fn(async () => {})}
      />,
    );
    expect(clearedHtml).not.toContain('data-testid="spotify-rate-limit-banner"');

    const selectorActiveHtml = renderToStaticMarkup(
      <SpotifyConnectSelector
        config={makeConfig({ ...baseSpotify, rateLimitRemainingSec: 19, rateLimitedUntil: Date.now() + 19_000 })}
        playbackOutput={{ type: 'local' }}
        volume={50}
        onVolumeChange={vi.fn()}
      />,
    );
    expect(selectorActiveHtml).toContain('data-testid="spotify-connect-rate-limit-banner"');
    expect(selectorActiveHtml).toContain('19s');

    const selectorClearedHtml = renderToStaticMarkup(
      <SpotifyConnectSelector
        config={makeConfig({ ...baseSpotify, rateLimitRemainingSec: 0, rateLimitedUntil: null })}
        playbackOutput={{ type: 'local' }}
        volume={50}
        onVolumeChange={vi.fn()}
      />,
    );
    expect(selectorClearedHtml).not.toContain('data-testid="spotify-connect-rate-limit-banner"');
  });

  it('formats multi-hour and multi-minute cooldowns cleanly and reassures YouTube/local still work (#191)', () => {
    expect(formatRateLimitDuration(45)).toBe('45s');
    expect(formatRateLimitDuration(120)).toBe('2min');
    expect(formatRateLimitDuration(125)).toBe('2min 05s');
    expect(formatRateLimitDuration(7200)).toBe('2h');
    expect(formatRateLimitDuration(14834)).toBe('4h 07min');

    const longHtml = renderToStaticMarkup(
      <SpotifyAccountPanel
        spotify={{ ...baseSpotify, rateLimitRemainingSec: 14834, rateLimitedUntil: Date.now() + 14_834_000 }}
        onChanged={vi.fn()}
        run={vi.fn(async () => {})}
      />,
    );
    expect(longHtml).toContain('4h 07min');
    expect(longHtml).toContain('YouTube e Acervo Local continuam funcionando normalmente');
  });
});
