import { describe, expect, it } from 'vitest';
import { isDurationCompatible, pickYoutubeVideoCandidate } from '../src/lib/youtubeMatch.js';

describe('youtubeMatch — official clip ranking vs lyric videos (#147)', () => {
  it('prefers a plain music clip over an Official Lyric Video with identical duration', () => {
    const candidates = [
      {
        source: 'youtube' as const,
        sourceId: 'lyric111111',
        title: 'Kavinsky - Odd Look (Official Lyric Video)',
        artist: 'Lyrics Channel',
        durationSec: 250,
      },
      {
        source: 'youtube' as const,
        sourceId: 'clip2222222',
        title: 'Kavinsky - Odd Look',
        artist: 'KavinskyVEVO',
        durationSec: 252,
      },
    ];

    expect(
      pickYoutubeVideoCandidate(candidates, {
        title: 'Odd Look',
        artist: 'Kavinsky',
        durationSec: 250,
      })?.sourceId,
    ).toBe('clip2222222');
  });

  it('prefers an Official Music Video with cinematic intro/outro (+75s) over a Lyric Video', () => {
    const candidates = [
      {
        source: 'youtube' as const,
        sourceId: 'lyric333333',
        title: 'The Weeknd - Blinding Lights (Lyric Video)',
        artist: 'Pop Lyrics',
        durationSec: 200,
      },
      {
        source: 'youtube' as const,
        sourceId: 'official444',
        title: 'The Weeknd - Blinding Lights (Official Music Video)',
        artist: 'TheWeekndVEVO',
        durationSec: 275,
      },
    ];

    expect(
      pickYoutubeVideoCandidate(candidates, {
        title: 'Blinding Lights',
        artist: 'The Weeknd',
        durationSec: 200,
      })?.sourceId,
    ).toBe('official444');
  });

  it('still rejects overly long uploads (+180s) and short teasers even with Official Video tag', () => {
    expect(isDurationCompatible(380, 200, { isOfficialVideo: true })).toBe(false);
    expect(isDurationCompatible(90, 200, { isOfficialVideo: true })).toBe(false);
    expect(isDurationCompatible(280, 200, { isOfficialVideo: true })).toBe(true);
    expect(isDurationCompatible(280, 200, { isOfficialVideo: false })).toBe(false);
  });

  it('falls back to a lyric video when it is the only valid candidate', () => {
    const candidates = [
      {
        source: 'youtube' as const,
        sourceId: 'onlylyric55',
        title: 'Artist - Rare Track (Lyric Video)',
        artist: 'Artist',
        durationSec: 210,
      },
    ];

    expect(
      pickYoutubeVideoCandidate(candidates, {
        title: 'Rare Track',
        artist: 'Artist',
        durationSec: 210,
      })?.sourceId,
    ).toBe('onlylyric55');
  });
});
